//! Les sommes de la commande comptent une seule fois chaque ligne physique.
//! Je conserve les quantités expédiées dans le cumul, y compris après un
//! départ partiel. Un solde annulé reste distinct d'une livraison complète.
use super::*;
use axum::extract::Query;

const HEADER:&str="jsonb_build_object('id',o.id::text,'code',o.code,'siteId',s.id,'siteCode',s.code,
    'destination',o.destination,'externalReference',o.external_reference,'sourceSystem',o.source_system,
    'requestedDepartureAt',o.requested_departure_at,'status',o.status,'version',o.version,'createdAt',o.created_at,
    'allocationCount',counts.total,'preparedCount',counts.prepared,'shippedCount',counts.shipped)";
const SITE:&str="JOIN public.sites s ON s.id=o.site_id CROSS JOIN LATERAL
    (SELECT count(*) FILTER(WHERE state<>'RELEASED') total,
    count(*) FILTER(WHERE state IN('PREPARED','LOADED')) prepared,count(*) FILTER(WHERE state='SHIPPED') shipped
    FROM public.outbound_allocations WHERE order_id=o.id) counts";

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub(super) struct Filter {
    site_id: Uuid,
    page: Option<i64>,
}

/// Je limite le calcul des compteurs aux cinquante bons affichés.
pub(super) async fn list(
    Extension(ctx): Extension<Context>,
    headers: HeaderMap,
    query: Result<Query<Filter>, axum::extract::rejection::QueryRejection>,
) -> Result<Json<Value>, ApiError> {
    let mut tx = operations::reading(&ctx, &headers, READERS).await?;
    let filter = query.map_err(|_| ApiError::Invalid)?.0;
    let page = filter.page.unwrap_or(1);
    if !(1..=1_000_000).contains(&page) {
        return Err(ApiError::Invalid);
    }
    let total: i64 =
        sqlx::query_scalar("SELECT count(*) FROM public.outbound_orders WHERE site_id=$1")
            .bind(filter.site_id)
            .fetch_one(&mut *tx)
            .await?;
    let sql = format!(
        "SELECT {HEADER} FROM (SELECT * FROM public.outbound_orders WHERE site_id=$1
        ORDER BY id DESC LIMIT 50 OFFSET $2) o {SITE} ORDER BY o.id DESC"
    );
    let orders = sqlx::query_scalar::<_, Value>(&sql)
        .bind(filter.site_id)
        .bind((page - 1) * 50)
        .fetch_all(&mut *tx)
        .await?;
    tx.commit().await?;
    Ok(Json(json!({"orders":orders,"total":total})))
}

/// Le détail et le bilan sont lus dans le même instant de la transaction.
pub(super) async fn get_one(
    Extension(ctx): Extension<Context>,
    headers: HeaderMap,
    Path(id): Path<String>,
) -> Result<Json<Value>, ApiError> {
    let mut tx = operations::reading(&ctx, &headers, READERS).await?;
    let result = details(&mut tx, positive(&id)?).await?;
    tx.commit().await?;
    Ok(Json(result))
}

/// Le stock déjà parti n'est jamais proposé une deuxième fois.
pub(super) async fn details(db: &mut PgConnection, id: i64) -> Result<Value, ApiError> {
    let sql=format!("SELECT {HEADER}||jsonb_build_object('approvedPolicyVersion',o.approval->'policy'->'version')
        FROM public.outbound_orders o {SITE} WHERE o.id=$1");
    let mut result: Value = sqlx::query_scalar(&sql)
        .bind(id)
        .fetch_optional(&mut *db)
        .await?
        .ok_or(ApiError::Missing("ORDER_NOT_FOUND"))?;
    let lines=sqlx::query_scalar::<_,Value>("WITH totals AS (
        SELECT (i->>'productId')::uuid product_id,(i->>'unitId')::uuid unit_id,
            sum((i->>'quantity')::numeric) allocated,coalesce(sum((i->>'quantity')::numeric)
                FILTER(WHERE a.state='SHIPPED'),0) shipped
        FROM public.outbound_allocations a CROSS JOIN LATERAL jsonb_array_elements(a.items) i
        WHERE a.order_id=$1 AND a.state<>'RELEASED' GROUP BY 1,2
    ) SELECT jsonb_build_object('id',l.id::text,'productId',p.id,'productReference',p.reference,'productName',p.name,
        'unitId',u.id,'unitLabel',u.label,'quantity',trim_scale(l.quantity_milli::numeric/1000)::text,
        'allocatedQuantity',trim_scale(coalesce(t.allocated,0))::text,'shippedQuantity',trim_scale(coalesce(t.shipped,0))::text,
        'missingQuantity',trim_scale(greatest(l.quantity_milli::numeric/1000-coalesce(t.allocated,0),0))::text,
        'surplusQuantity',trim_scale(greatest(coalesce(t.allocated,0)-l.quantity_milli::numeric/1000,0))::text)
        FROM public.outbound_lines l JOIN public.products p ON p.id=l.product_id
        JOIN public.quantity_units u ON u.id=l.unit_id LEFT JOIN totals t ON t.product_id=l.product_id AND t.unit_id=l.unit_id
        WHERE l.order_id=$1 ORDER BY l.id").bind(id).fetch_all(&mut *db).await?;
    let allocations=sqlx::query_scalar::<_,Value>("SELECT jsonb_build_object('id',a.id::text,'palletCode',p.code,
        'positionCode',q.code,'state',a.state,'missionId',m.id::text,'missionCode',m.code,
        'missionStatus',CASE WHEN m.status='READY' AND m.expires_at<=clock_timestamp() THEN 'ABORTED' ELSE m.status END,
        'currentLocationCode',coalesce(l.code,here.code),'version',a.version,'items',a.items)
        FROM public.outbound_allocations a JOIN public.pallets p ON p.id=a.pallet_id
        JOIN public.receiving_positions q ON q.id=a.position_id LEFT JOIN public.stock_missions m ON m.id=a.mission_id
        LEFT JOIN public.locations l ON l.id=p.location_id LEFT JOIN public.receiving_positions here ON here.id=p.receiving_position_id
        WHERE a.order_id=$1 ORDER BY a.id").bind(id).fetch_all(&mut *db).await?;
    result["lines"] = json!(lines);
    result["allocations"] = json!(allocations);
    result["balance"] = policy::balance(db, id, &json!([])).await?;
    Ok(result)
}

/// Les calculs peuvent être coûteux. Je libère la connexion de lecture avant
/// de demander une proposition. La réservation vérifiera de nouveau le reliquat.
pub(super) async fn suggest(
    Extension(ctx): Extension<Context>,
    headers: HeaderMap,
    Path((id, line)): Path<(String, String)>,
    body: Body<Value>,
) -> Created {
    let actor = operations::operator(&ctx, &headers, MANAGERS).await?;
    if body.map_err(|_| ApiError::Invalid)?.0 != json!({}) {
        return Err(ApiError::Invalid);
    }
    let mut tx = operations::reading(&ctx, &headers, MANAGERS).await?;
    let order = details(&mut tx, positive(&id)?).await?;
    tx.commit().await?;
    if !matches!(order["status"].as_str(), Some("OPEN" | "PARTIALLY_SHIPPED")) {
        return Err(stale());
    }
    let line = order["lines"]
        .as_array()
        .and_then(|a| a.iter().find(|r| r["id"] == line))
        .ok_or(ApiError::Invalid)?;
    let site =
        serde_json::from_value(order["siteId"].clone()).map_err(|_| ApiError::Unavailable)?;
    let product =
        serde_json::from_value(line["productId"].clone()).map_err(|_| ApiError::Unavailable)?;
    let missing = milli(
        line["missingQuantity"]
            .as_str()
            .ok_or(ApiError::Unavailable)?,
    )?;
    let calculation = crate::exit::order_proposals(&ctx, actor, site, product, missing).await?;
    Ok((
        StatusCode::CREATED,
        Json(json!({"line":line,"calculation":calculation})),
    ))
}
