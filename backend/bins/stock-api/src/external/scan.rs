//! Je résous un code externe sans déduire une palette de sa référence produit.
//! Le moindre doute entre deux cibles suspend la lecture. Le scan interne reste
//! traité par la fiche, la carte ou le lecteur de quai habituels.

use super::{ApiError, external_kind, invalid};
use axum::http::StatusCode;
use serde_json::{Value, json};
use sqlx::{PgPool, Row};
use stock_domain::{DomainError, Scan, ScanKind, parse_scan};
use uuid::Uuid;

/// Un GTIN aboutit à un produit et ne déclenche jamais une recherche par
/// ressemblance dans les palettes. La provenance reste visible au poste.
pub(crate) enum Resolution {
    Internal(Scan, Option<Value>),
    Product(Value),
}

/// Le site représente le périmètre de l'étiquette externe. Une association
/// globale ne masque jamais un homonyme local. Deux résultats suffisent pour
/// détecter une ambiguïté, y compris si les deux objets ont le même libellé.
const LOOKUP: &str = r#"
    SELECT a.id,a.target_kind,coalesce(p.code,l.code,r.code,pr.reference) AS target,
        CASE WHEN pr.id IS NOT NULL THEN jsonb_build_object(
            'id',pr.id,'reference',pr.reference,'name',pr.name,'unitId',pr.unit_id,'unitLabel',u.label,
            'archivedAt',to_char(pr.archived_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')) END AS product
    FROM public.external_code_aliases a
    LEFT JOIN public.pallets p ON p.id=a.pallet_id
    LEFT JOIN public.locations l ON l.id=a.location_id
    LEFT JOIN public.racks r ON r.public_id=a.rack_id
    LEFT JOIN public.products pr ON pr.id=a.product_id
    LEFT JOIN public.quantity_units u ON u.id=pr.unit_id
    WHERE a.code_kind=$1 AND a.code=$2 AND a.archived_at IS NULL AND l.archived_at IS NULL AND r.archived_at IS NULL
        AND ($3::uuid IS NULL OR ((a.site_id IS NULL OR a.site_id=$3)
             AND EXISTS(SELECT FROM public.sites WHERE id=$3)))
    LIMIT 2
"#;

/// Je traite le format avant de consulter la base. Le numéro GS1 doit être
/// complet et sa clé valide, même si sa suite de chiffres existe ailleurs.
pub(crate) async fn resolve(
    db: &PgPool,
    raw: &str,
    site: Option<Uuid>,
) -> Result<Resolution, ApiError> {
    let parsed = parse_scan(raw).map_err(|error| match error {
        DomainError::InvalidCheckDigit => ApiError::Access(
            StatusCode::BAD_REQUEST,
            "INVALID_EXTERNAL_CODE",
            "La clé de contrôle GS1 est incorrecte.",
        ),
        DomainError::UnsupportedGs1 => invalid(),
        _ => ApiError::Invalid,
    })?;
    let Some(kind) = external_kind(parsed.kind) else {
        return Ok(Resolution::Internal(parsed, None));
    };
    if site.is_some_and(|id| id.is_nil()) {
        return Err(invalid());
    }
    let rows = sqlx::query(LOOKUP)
        .bind(kind)
        .bind(&parsed.code)
        .bind(site)
        .fetch_all(db)
        .await?;
    let row = match rows.as_slice() {
        [] => return Err(ApiError::Missing("EXTERNAL_CODE_UNKNOWN")),
        [row] => row,
        _ => {
            return Err(ApiError::Conflict(
                "EXTERNAL_CODE_AMBIGUOUS",
                "Plusieurs objets correspondent à ce code. Précisez le site ou contactez le responsable.",
            ));
        }
    };
    let code = row
        .try_get::<Option<String>, _>("target")?
        .ok_or(ApiError::Missing("EXTERNAL_CODE_TARGET_NOT_FOUND"))?;
    let source =
        json!({"aliasId":row.try_get::<Uuid,_>("id")?,"codeKind":kind,"value":parsed.code});
    let target = row.try_get::<&str, _>("target_kind")?;
    if target == "PRODUCT" {
        let product = row
            .try_get::<Option<Value>, _>("product")?
            .ok_or(ApiError::Missing("EXTERNAL_CODE_TARGET_NOT_FOUND"))?;
        return Ok(Resolution::Product(
            json!({"kind":"PRODUCT","code":code,"product":product,"resolvedFrom":source}),
        ));
    }
    let invalid_target = || {
        ApiError::Access(
            StatusCode::BAD_REQUEST,
            "EXTERNAL_CODE_TARGET_INVALID",
            "Le responsable doit vérifier la cible de cette association.",
        )
    };
    let internal = parse_scan(&code).map_err(|_| invalid_target())?;
    if internal.code != code
        || !matches!(
            (target, internal.kind),
            ("PALLET", ScanKind::Pallet)
                | ("RACK", ScanKind::Rack)
                | ("LOCATION", ScanKind::Location(_) | ScanKind::Dock)
        )
    {
        return Err(invalid_target());
    }
    Ok(Resolution::Internal(internal, Some(source)))
}
