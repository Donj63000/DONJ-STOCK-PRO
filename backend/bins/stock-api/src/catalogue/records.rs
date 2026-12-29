//! Je partage la projection d'une fiche entre les listes, les transactions et l'audit.
//! Les jointures conservent les anciennes relations même quand un libellé est archivé.

use super::{ApiError, Product, text};
use serde_json::{Value, json};
use sqlx::PgConnection;
use uuid::Uuid;

/// Le serveur réunit les entités physiques et descriptives avant le tri ou le filtrage.
pub(super) const ENTRIES:&str="
    SELECT id,'UNIT'::text kind,label,NULL::int width_mm,NULL::int depth_mm,NULL::int height_mm,
        version,archived_at FROM public.quantity_units
    UNION ALL SELECT id,'SUPPORT',label,width_mm,depth_mm,height_mm,version,archived_at
        FROM public.pallet_supports
    UNION ALL SELECT id,kind,label,NULL,NULL,NULL,version,archived_at FROM public.catalogue_entries";
pub(super) const ENTRY: &str = "jsonb_build_object(
    'id',e.id,'kind',e.kind,'label',e.label,'widthMm',e.width_mm,'depthMm',e.depth_mm,
    'heightMm',e.height_mm,'version',e.version,'archivedAt',e.archived_at)";
pub(super) const LINKS: &str = "
    JOIN public.quantity_units u ON u.id=p.unit_id
    LEFT JOIN public.catalogue_entries f ON f.id=p.family_id
    LEFT JOIN public.catalogue_entries t ON t.id=p.format_id";
pub(super) const PRODUCT: &str = "jsonb_build_object(
    'id',p.id,'reference',p.reference,'name',p.name,'unitId',p.unit_id,'unitLabel',u.label,
    'familyId',p.family_id,'familyLabel',f.label,'formatId',p.format_id,'formatLabel',t.label,
    'version',p.version,'archivedAt',p.archived_at,'unitLockedAt',p.unit_locked_at)";

/// Une identité ne doit désigner qu'un seul référentiel. Une incohérence entre
/// deux tables ne doit jamais provoquer une modification du premier résultat.
pub(super) async fn entry(db: &mut PgConnection, id: Uuid) -> Result<Value, ApiError> {
    let mut rows = sqlx::query_scalar(&format!("SELECT {ENTRY} FROM ({ENTRIES}) e WHERE e.id=$1"))
        .bind(id)
        .fetch_all(db)
        .await?;
    if rows.len() > 1 {
        return Err(ApiError::Unavailable);
    }
    rows.pop().ok_or(ApiError::Missing("NOT_FOUND"))
}

/// Le verrou d'usage vient du premier enregistrement durable et ne dépend
/// plus des lignes de stock encore présentes aujourd'hui.
pub(super) async fn product(db: &mut PgConnection, id: Uuid) -> Result<Value, ApiError> {
    sqlx::query_scalar(&format!(
        "SELECT {PRODUCT} FROM public.products p {LINKS} WHERE p.id=$1"
    ))
    .bind(id)
    .fetch_optional(db)
    .await?
    .ok_or(ApiError::Missing("NOT_FOUND"))
}

/// Une propriété archivée peut rester sur un ancien produit. Il est interdit
/// d'en faire une nouvelle affectation. Je verrouille les références dans
/// l'ordre unité, famille, format pour stabiliser la décision jusqu'au commit.
pub(super) async fn validate_product(
    db: &mut PgConnection,
    mut input: Product,
    before: Option<&Value>,
) -> Result<Product, ApiError> {
    let reference = text(&input.reference, 80)?.to_uppercase();
    input.reference = text(&reference, 80)?.to_owned();
    input.name = text(&input.name, 160)?.to_owned();
    if let Some(old) = before
        && !old["unitLockedAt"].is_null()
        && (old["unitId"] != json!(input.unit_id) || old["reference"] != input.reference)
    {
        return Err(ApiError::Conflict(
            "CONFLICT",
            "Ce produit a déjà été utilisé. Sa référence et son unité sont définitives.",
        ));
    }
    for (id, kind, field) in [
        (Some(input.unit_id), "UNIT", "unitId"),
        (input.family_id, "FAMILY", "familyId"),
        (input.format_id, "FORMAT", "formatId"),
    ] {
        let Some(id) = id else { continue };
        if id.is_nil() {
            return Err(ApiError::Invalid);
        }
        let sql = if kind == "UNIT" {
            "SELECT 'UNIT'::text,archived_at IS NULL FROM public.quantity_units WHERE id=$1 FOR SHARE"
        } else {
            "SELECT kind,archived_at IS NULL FROM public.catalogue_entries WHERE id=$1 FOR SHARE"
        };
        let (actual, active) = sqlx::query_as::<_, (String, bool)>(sql)
            .bind(id)
            .fetch_optional(&mut *db)
            .await?
            .ok_or(ApiError::Missing("NOT_FOUND"))?;
        if actual != kind || (!active && !before.is_some_and(|old| old[field] == json!(id))) {
            return Err(ApiError::Conflict(
                "CONFLICT",
                "Cette propriété est archivée ou ne correspond pas au type demandé.",
            ));
        }
    }
    Ok(input)
}
