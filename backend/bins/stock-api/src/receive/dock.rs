//! L'arrivée sur un quai exige un document et une position du même site.
//! Je conserve les mesures manquantes tant qu'elles sont permises par le quai.
//! Le contrôle ultérieur reste obligatoire avant tout rangement en rack.
use super::{ApiError, Checked, Request};
use axum::http::StatusCode;
use sqlx::PgConnection;
use uuid::Uuid;

pub(super) fn document_id(raw: &str) -> Result<i64, ApiError> {
    let id = raw.parse::<i64>().map_err(|_| ApiError::Invalid)?;
    if id <= 0 || id.to_string() != raw {
        return Err(ApiError::Invalid);
    }
    Ok(id)
}

/// Le document est toujours verrouillé avant la position. La vérification
/// d'occupation est une nouvelle lecture après le verrou, pour observer un
/// dépôt qui aurait été validé pendant notre attente.
pub(super) async fn admit(
    db: &mut PgConnection,
    input: &Request,
    checked: &Checked,
    id: i64,
) -> Result<i64, ApiError> {
    let scope = || {
        ApiError::Conflict(
            "OPERATION_SCOPE_MISMATCH",
            "Le document ouvert et le quai doivent appartenir au même site.",
        )
    };
    let (site, version) = sqlx::query_as::<_, (Uuid, i32)>(
        "SELECT site_id,version FROM public.receipts WHERE id=$1 AND status='OPEN'
         AND ($2::uuid IS NULL OR site_id=$2) FOR UPDATE",
    )
    .bind(id)
    .bind(input.site_id)
    .fetch_optional(&mut *db)
    .await?
    .ok_or_else(scope)?;
    if input.expected_receipt_version != Some(i64::from(version)) {
        return Err(ApiError::Conflict(
            "PALLET_VERSION_CONFLICT",
            "Le document de réception a changé. Rechargez-le.",
        ));
    }
    let count: i64 = sqlx::query_scalar("SELECT count(*) FROM public.pallets WHERE receipt_id=$1")
        .bind(id)
        .fetch_one(&mut *db)
        .await?;
    if count >= 500 {
        return Err(ApiError::Access(
            StatusCode::BAD_REQUEST,
            "INVALID_INPUT",
            "Ce document contient déjà 500 palettes.",
        ));
    }
    let position = check_position(db, input, checked, site).await?;
    // Cet incrément est annulé avec le reste si l'une des prochaines écritures échoue.
    sqlx::query("UPDATE public.receipts SET version=version+1 WHERE id=$1")
        .bind(id)
        .execute(db)
        .await?;
    Ok(position)
}

/// L'aperçu d'import ne crée aucun document et ne consomme aucun numéro.
/// Je partage le même contrôle d'adresse, de hauteur et de charge avec lui.
pub(super) async fn check_position(
    db: &mut PgConnection,
    input: &Request,
    checked: &Checked,
    site: Uuid,
) -> Result<i64, ApiError> {
    let scope = || {
        ApiError::Conflict(
            "OPERATION_SCOPE_MISMATCH",
            "Le quai est introuvable sur le site choisi.",
        )
    };
    let (position, ground, limit, height, available) =
        sqlx::query_as::<_, (i64, bool, Option<i64>, Option<i32>, bool)>(
            "SELECT id,ground,limit_g,height_mm,status='AVAILABLE' FROM public.receiving_positions
         WHERE kind='RECEIVING_DOCK' AND code=$1 AND site_id=$2 AND ($3::uuid IS NULL OR zone_id=$3) FOR UPDATE",
        )
        .bind(&input.location_code)
        .bind(site)
        .bind(input.zone_id)
        .fetch_optional(&mut *db)
        .await?
        .ok_or_else(scope)?;
    if !available {
        return Err(ApiError::Conflict(
            "LOCATION_UNAVAILABLE",
            "Cette position de quai est indisponible.",
        ));
    }
    let occupied: bool = sqlx::query_scalar(
        "SELECT EXISTS(SELECT FROM public.pallets WHERE receiving_position_id=$1)",
    )
    .bind(position)
    .fetch_one(&mut *db)
    .await?;
    if occupied {
        return Err(ApiError::Conflict(
            "LOCATION_ALREADY_OCCUPIED",
            "Cette position de quai est déjà occupée.",
        ));
    }
    let weight_ok = match limit {
        None => ground,
        Some(max) => checked
            .gross
            .is_some_and(|mass| mass.as_grams() <= max as u64),
    };
    if !weight_ok || height.is_some_and(|max| checked.height.is_none_or(|value| value > max)) {
        return Err(ApiError::Access(
            StatusCode::BAD_REQUEST,
            "INVALID_INPUT",
            "Vérifiez les mesures de la palette et les limites physiques du quai.",
        ));
    }
    Ok(position)
}
