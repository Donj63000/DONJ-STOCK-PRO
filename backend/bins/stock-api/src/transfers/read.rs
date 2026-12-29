//! Je rassemble l'état des deux dépôts dans une lecture cohérente. L'adresse
//! de départ reste historique même après rangement dans le nouveau dépôt.
use super::*;
use crate::operations::{READERS, reading};
use axum::extract::Query;

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub(super) struct Filter {
    site_id: Uuid,
    page: Option<i64>,
}

const HEADER: &str =
    "jsonb_build_object('id',t.id::text,'code',t.code,'sourceSiteId',s.id,'sourceSiteCode',s.code,
    'destinationSiteId',d.id,'destinationSiteCode',d.code,'externalReference',t.external_reference,
    'sourceSystem',t.source_system,'version',t.version,'status',t.status,'createdAt',t.created_at,
    'palletCount',counts.total,'receivedCount',counts.arrived,'inTransitCount',counts.on_road,
    'exceptionCount',counts.exceptions)";
const SITES:&str="JOIN public.sites s ON s.id=t.source_site_id JOIN public.sites d ON d.id=t.destination_site_id
    CROSS JOIN LATERAL (SELECT count(*) total,count(*) FILTER(WHERE state IN('RECEIVED','DAMAGED')) arrived,
        count(*) FILTER(WHERE state IN('IN_TRANSIT','MISSING')) on_road,
        count(*) FILTER(WHERE state IN('MISSING','DAMAGED')) exceptions
        FROM public.stock_transfer_pallets WHERE transfer_id=t.id) counts";

/// Chaque dépôt voit les arrivées et les départs. La page reste bornée.
pub(super) async fn list(
    Extension(ctx): Extension<Context>,
    headers: HeaderMap,
    query: Result<Query<Filter>, axum::extract::rejection::QueryRejection>,
) -> Result<Json<Value>, ApiError> {
    let mut tx = reading(&ctx, &headers, READERS).await?;
    let Filter { site_id, page } = query.map_err(|_| ApiError::Invalid)?.0;
    let page = page.unwrap_or(1);
    if !(1..=1_000_000).contains(&page) {
        return Err(ApiError::Invalid);
    }
    let total:i64=sqlx::query_scalar("SELECT count(*) FROM public.stock_transfers WHERE $1 IN(source_site_id,destination_site_id)")
        .bind(site_id).fetch_one(&mut *tx).await?;
    let query=format!("SELECT {HEADER} FROM (SELECT * FROM public.stock_transfers WHERE $1 IN(source_site_id,destination_site_id)
        ORDER BY id DESC LIMIT 50 OFFSET $2) t {SITES} ORDER BY t.id DESC");
    let rows = sqlx::query_scalar::<_, Value>(&query)
        .bind(site_id)
        .bind((page - 1) * 50)
        .fetch_all(&mut *tx)
        .await?;
    tx.commit().await?;
    Ok(Json(json!({"total":total,"transfers":rows})))
}

/// Le détail sert aussi de reçu permanent à l'intérieur de la transaction.
pub(super) async fn details(db: &mut PgConnection, id: i64) -> Result<Value, ApiError> {
    let sql=format!("SELECT {HEADER} || jsonb_build_object('pallets',
        (SELECT jsonb_agg(jsonb_build_object('id',i.id::text,'palletId',p.id,'palletCode',p.code,
        'palletVersion',p.version,'status',p.status,'state',i.state,'sourceLocationCode',l.code,
        'destinationLocationCode',q.code,'currentLocationCode',coalesce(current_slot.code,current_dock.code),
        'awaitingPutaway',coalesce(p.current_transfer_id=t.id AND p.receiving_position_id=q.id,false),
        'grossWeightKg',trim_scale(p.gross_g::numeric/1000)::text,'heightMm',p.height_mm,'items',i.content_snapshot)
        ORDER BY i.id) FROM public.stock_transfer_pallets i JOIN public.pallets p ON p.id=i.pallet_id
        JOIN public.locations l ON l.id=i.source_location_id
        LEFT JOIN public.receiving_positions q ON q.id=i.destination_position_id
        LEFT JOIN public.locations current_slot ON current_slot.id=p.location_id
        LEFT JOIN public.receiving_positions current_dock ON current_dock.id=p.receiving_position_id
        WHERE i.transfer_id=t.id)) FROM public.stock_transfers t {SITES} WHERE t.id=$1");
    sqlx::query_scalar(&sql)
        .bind(id)
        .fetch_optional(db)
        .await?
        .ok_or(ApiError::Missing("TRANSFER_NOT_FOUND"))
}

/// Je vérifie la session avant de révéler l'existence du bon.
pub(super) async fn get_one(
    Extension(ctx): Extension<Context>,
    headers: HeaderMap,
    Path(id): Path<String>,
) -> Result<Json<Value>, ApiError> {
    let mut tx = reading(&ctx, &headers, READERS).await?;
    let result = details(&mut tx, positive(&id)?).await?;
    tx.commit().await?;
    Ok(Json(result))
}
