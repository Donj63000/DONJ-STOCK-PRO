//! Je réceptionne au quai du site attendu. Un signalement de manque conserve
//! la palette en transit, sans recréer son contenu lors de l'arrivée tardive.
use super::*;
use sqlx::Row;
use stock_application::movement::Refusal;
use stock_domain::check_loaded_height;

/// Une masse inconnue n'est jamais un zéro. Après le verrou de la position,
/// je relis l'occupation pour voir l'arrivée éventuelle d'un autre camion.
async fn check_dock(
    db: &mut PgConnection,
    site: Uuid,
    code: &str,
    weight: Option<i64>,
    height: Option<i32>,
    current: Option<i64>,
) -> Result<i64, ApiError> {
    let (id,ground,limit,clearance)=sqlx::query_as::<_,(i64,bool,Option<i64>,Option<i32>)>(
        "SELECT id,ground,limit_g,height_mm FROM public.receiving_positions
            WHERE code=$1 AND site_id=$2 AND kind='TRANSFER_DOCK' AND status='AVAILABLE' FOR UPDATE")
        .bind(code).bind(site).fetch_optional(&mut *db).await?.ok_or(ApiError::Conflict("TRANSFER_DOCK_INVALID",
            "Scannez un quai de transfert disponible du site destinataire."))?;
    if current.is_some_and(|here| here != id) {
        return Err(stale());
    }
    if current.is_none()
        && sqlx::query_scalar::<_, bool>(
            "SELECT EXISTS(SELECT FROM public.pallets WHERE receiving_position_id=$1)",
        )
        .bind(id)
        .fetch_one(db)
        .await?
    {
        return Err(ApiError::Conflict(
            "LOCATION_ALREADY_OCCUPIED",
            "Ce quai est déjà occupé. Choisissez une autre position.",
        ));
    }
    if (!ground && limit.is_none())
        || limit.is_some_and(|max| weight.is_none_or(|v| v > max))
        || clearance.is_some_and(|max| height.is_none_or(|v| v > max))
        || (!ground && (height.is_none() || weight.is_none()))
    {
        return Err(ApiError::Conflict(
            "DOCK_LIMIT_EXCEEDED",
            "Contrôlez les mesures de la palette et les capacités du quai.",
        ));
    }
    Ok(id)
}

/// Le bon puis le support sont verrouillés. Je conserve l'état du dommage
/// lors d'une nouvelle mesure et l'identité de la palette pendant tout le trajet.
pub(super) async fn record(
    db: &mut PgConnection,
    doc: &Document,
    action: Action,
    input: &Update,
) -> Result<Uuid, ApiError> {
    let code = handling::pallet_code(input.pallet_code.as_deref().ok_or(ApiError::Invalid)?)?;
    let row=sqlx::query("SELECT p.id,p.status,p.version,p.receiving_position_id,q.code,i.state,i.content_snapshot,
        s.height_mm AS support_height,jsonb_build_object('grossGrams',p.gross_g,'heightMm',p.height_mm) AS before
        FROM public.stock_transfer_pallets i JOIN public.pallets p ON p.id=i.pallet_id
        JOIN public.pallet_supports s ON s.id=p.support_id
        LEFT JOIN public.receiving_positions q ON q.id=p.receiving_position_id
        WHERE i.transfer_id=$1 AND p.code=$2 AND p.current_transfer_id=$1 FOR UPDATE OF p,i")
        .bind(doc.id).bind(&code).fetch_optional(&mut *db).await?.ok_or_else(stale)?;
    let pallet: Uuid = row.try_get("id")?;
    let state = row.try_get::<&str, _>("state")?;
    let status = row.try_get::<&str, _>("status")?;
    if row.try_get::<i32, _>("version")?
        != input.expected_pallet_version.ok_or(ApiError::Invalid)?
        || handling::contents(db, pallet).await? != row.try_get::<Value, _>("content_snapshot")?
    {
        return Err(stale());
    }
    let current: Option<i64> = row.try_get("receiving_position_id")?;
    let mut trace = json!({"transferId":doc.id,"reason":input.reason,"priorState":state,"before":row.try_get::<Value,_>("before")?});
    let (kind, from, to, next) = if action == Action::Missing {
        if state != "IN_TRANSIT" || status != "IN_TRANSIT" {
            return Err(stale());
        }
        sqlx::query("UPDATE public.pallets SET version=version+1 WHERE id=$1")
            .bind(pallet)
            .execute(&mut *db)
            .await?;
        ("TRANSFER_MISSING", Place::None, Place::None, "MISSING")
    } else {
        let weight = input
            .gross_weight_kg
            .as_deref()
            .map(crate::operations::grams)
            .transpose()?;
        let height = input.height_mm;
        let check = action == Action::Check;
        let (address, next, physical) = if check {
            if !matches!(state, "DAMAGED" | "RECEIVED") || current.is_none() {
                return Err(stale());
            }
            if weight.is_none() || height.is_none() {
                return Err(ApiError::Invalid);
            }
            (row.try_get::<&str, _>("code")?, state, status)
        } else {
            if !matches!(state, "IN_TRANSIT" | "MISSING")
                || status != "IN_TRANSIT"
                || current.is_some()
            {
                return Err(stale());
            }
            let scan = input.verification.as_ref().ok_or(ApiError::Invalid)?;
            scan.verify(db, doc.actor, &code, &scan.location_code)
                .await?;
            match input.condition.as_deref() {
                Some("DAMAGED") => (scan.location_code.as_str(), "DAMAGED", "DAMAGED"),
                Some("OK") => (scan.location_code.as_str(), "RECEIVED", "IN_STOCK"),
                _ => return Err(ApiError::Invalid),
            }
        };
        if let Some(h) = height {
            if !(1..=100_000).contains(&h) {
                return Err(ApiError::Invalid);
            }
            check_loaded_height(Some(h), row.try_get("support_height")?)
                .map_err(Refusal::Physical)?;
        }
        if let Some(g) = weight
            && !sqlx::query_scalar::<_, bool>(
                "SELECT coalesce(sum(net_g),0)<=$2::bigint FROM public.pallet_lines
                WHERE pallet_id=$1 AND retired_at IS NULL",
            )
            .bind(pallet)
            .bind(g)
            .fetch_one(&mut *db)
            .await?
        {
            return Err(ApiError::Conflict(
                "NET_WEIGHT_EXCEEDED",
                "La masse brute est inférieure à la somme des masses nettes.",
            ));
        }

        let dock = check_dock(db, doc.destination, address, weight, height, current).await?;
        trace["after"] = json!({"state":next,"grossGrams":weight,"heightMm":height,"verification":input.verification});
        // Le déclencheur contrôle encore que le bon est en transit lors du dépôt.
        sqlx::query("UPDATE public.pallets SET version=version+1,status=$2,receiving_position_id=$3,gross_g=$4,height_mm=$5 WHERE id=$1")
            .bind(pallet).bind(physical).bind(dock).bind(weight).bind(height).execute(&mut *db).await?;
        if check {
            ("CORRECTION", Place::Dock(dock), Place::Dock(dock), next)
        } else {
            ("TRANSFER_RECEIVE", Place::None, Place::Dock(dock), next)
        }
    };
    let destination = match to {
        Place::Dock(id) => Some(id),
        _ => None,
    };
    sqlx::query("UPDATE public.stock_transfer_pallets SET state=$3,destination_position_id=$4,updated_at=clock_timestamp()
        WHERE transfer_id=$1 AND pallet_id=$2").bind(doc.id).bind(pallet).bind(next).bind(destination).execute(&mut *db).await?;
    Movement {
        actor: doc.actor,
        pallet,
        kind,
        from,
        to,
        transfer: Some(doc.id),
    }
    .record(db, trace)
    .await
}
