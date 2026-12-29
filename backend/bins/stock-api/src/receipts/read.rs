//! Je lis les positions et les documents à partir du stock réel. Une seule
//! requête garantit la cohérence entre compteurs, adresses et palettes.
use crate::ApiError;
use serde_json::Value;
use sqlx::{PgConnection, PgPool};
use uuid::Uuid;

// Le compteur d'attente inclut aussi les palettes déjà contrôlées mais encore
// présentes sur un quai. La fermeture ne signifie pas que le rangement est fini.
const SUMMARY:&str = "jsonb_build_object(
    'id',r.id::text,'code',r.code,'siteId',s.id,'siteCode',s.code,'externalReference',r.external_reference,
    'sourceSystem',r.source_system,'status',r.status,'version',r.version,'createdAt',r.created_at,
    'createdByDisplayName',a.display_name,
    'palletCount',(SELECT count(*) FROM public.pallets p WHERE p.receipt_id=r.id),
    'waitingCount',(SELECT count(*) FROM public.pallets p WHERE p.receipt_id=r.id AND p.dock_kind='RECEIVING_DOCK'))";

/// Le total du site est indépendant du nombre de résultats de la page.
pub(super) async fn page(db: &PgPool, site: Uuid, page: i32) -> Result<Value, ApiError> {
    let sql=format!(
        "WITH selected AS (SELECT * FROM public.receipts WHERE site_id=$1 ORDER BY id DESC LIMIT 50 OFFSET $2)
         SELECT jsonb_build_object('total',(SELECT count(*) FROM public.receipts WHERE site_id=$1),
           'receipts',coalesce(jsonb_agg({SUMMARY} ORDER BY r.id DESC),'[]'::jsonb))
         FROM selected r JOIN public.sites s ON s.id=r.site_id JOIN public.accounts a ON a.id=r.created_by"
    );
    Ok(sqlx::query_scalar(&sql)
        .bind(site)
        .bind((page - 1) * 50)
        .fetch_one(db)
        .await?)
}

/// Je relis aussi les palettes déjà rangées. Un poids encore inconnu reste nul,
/// tandis que les quantités connues gardent leur unité commerciale propre.
pub(crate) async fn detail(db: &mut PgConnection, id: i64) -> Result<Value, ApiError> {
    let sql=format!(
        "SELECT {SUMMARY} || jsonb_build_object('pallets',
           coalesce((SELECT jsonb_agg(jsonb_build_object(
              'id',p.id,'code',p.code,'version',p.version,'receiptState',p.receipt_state,
              'currentLocationCode',coalesce(q.code,l.code),
              'locationKind',CASE WHEN q.id IS NOT NULL THEN q.kind WHEN l.id IS NOT NULL THEN 'RACK_SLOT' END,
              'grossWeightKg',trim_scale(p.gross_g::numeric/1000)::text,'heightMm',p.height_mm,
              'palletSupportId',p.support_id,
              'productSummary',coalesce((SELECT string_agg(i.reference||' : '||
                trim_scale(i.quantity_milli::numeric/1000)::text||' '||i.unit,', ' ORDER BY i.line_no)
                FROM public.pallet_lines i WHERE i.pallet_id=p.id AND i.retired_at IS NULL),'')
           ) ORDER BY p.physical_id)
           FROM public.pallets p LEFT JOIN public.receiving_positions q ON q.id=p.receiving_position_id
           LEFT JOIN public.locations l ON l.id=p.location_id WHERE p.receipt_id=r.id),'[]'::jsonb))
         FROM public.receipts r JOIN public.sites s ON s.id=r.site_id
         JOIN public.accounts a ON a.id=r.created_by WHERE r.id=$1"
    );
    sqlx::query_scalar(&sql)
        .bind(id)
        .fetch_optional(db)
        .await?
        .ok_or(ApiError::Missing("RECEIPT_NOT_FOUND"))
}

/// Je limite la liste avant de produire le document JSON. Une position scannée
/// reste accessible directement, même au-delà de la première liste de 500 places.
async fn docks(
    db: &mut PgConnection,
    site: Option<Uuid>,
    id: Option<i64>,
    code: Option<&str>,
    kind: Option<&str>,
) -> Result<Value, ApiError> {
    Ok(sqlx::query_scalar(
        "WITH docks AS (
            SELECT * FROM public.receiving_positions
            WHERE ($1::uuid IS NULL OR site_id=$1) AND ($2::bigint IS NULL OR id=$2)
              AND ($3::text IS NULL OR code=$3) AND ($4::text IS NULL OR kind=$4) ORDER BY code LIMIT 500
         ) SELECT coalesce(jsonb_agg(jsonb_build_object(
            'id',d.id::text,'code',d.code,'kind',d.kind,'label',d.label,'version',d.version,
            'siteId',s.id,'siteCode',s.code,'zoneId',z.id,'zoneCode',z.code,
            'status',CASE WHEN p.id IS NOT NULL AND d.status='AVAILABLE' THEN 'OCCUPIED' WHEN d.reserved_for_id IS NOT NULL AND d.status='AVAILABLE' THEN 'RESERVED' ELSE d.status END,
            'isGroundLevel',d.ground,'maxWeightKg',trim_scale(d.limit_g::numeric/1000)::text,
            'heightMm',d.height_mm,'palletCode',p.code,'reservedForPalletCode',(SELECT code FROM public.pallets WHERE id=d.reserved_for_id)
         ) ORDER BY d.code),'[]'::jsonb)
         FROM docks d JOIN public.sites s ON s.id=d.site_id JOIN public.zones z ON z.id=d.zone_id
         LEFT JOIN public.pallets p ON p.receiving_position_id=d.id")
        .bind(site).bind(id).bind(code).bind(kind).fetch_one(db).await?)
}

/// Une création relit la place exacte et la liste exige toujours un site.
pub(super) async fn positions(
    db: &mut PgConnection,
    site: Uuid,
    id: Option<i64>,
    kind: &str,
) -> Result<Value, ApiError> {
    docks(db, Some(site), id, None, Some(kind)).await
}

/// Le scan utilise la même représentation, sans révéler un quai d'un autre site.
pub(crate) async fn position(
    db: &mut PgConnection,
    code: &str,
    site: Option<Uuid>,
) -> Result<Value, ApiError> {
    docks(db, site, None, Some(code), None)
        .await?
        .get(0)
        .cloned()
        .ok_or(ApiError::Missing("LOCATION_NOT_FOUND"))
}
