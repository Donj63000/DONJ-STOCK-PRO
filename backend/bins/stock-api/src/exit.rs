//! Je sépare la consultation, la proposition datée et la sortie confirmée.
//! Aucune simulation ne touche la position d'une palette. Une validation
//! de sortie directe consigne tous les départs ou annule le groupe entier.
mod combinations;
mod input;
mod presentation;
mod proof;
mod scoring;
mod source;
#[cfg(test)]
mod tests;
use crate::{
    ApiError, auth,
    handling::{self, Movement, Place},
    operations::{self, Body, Confirmation, Created, READERS, STAFF},
};
use axum::{
    Extension, Json, Router,
    extract::RawQuery,
    http::{HeaderMap, StatusCode},
    routing::{get, post},
};
use input::{Input, amount};
use platform::Context;
pub(crate) use proof::{Selection, validate_order, validate_selection};
use serde_json::{Value, json};
use sqlx::PgConnection;
use std::time::{Duration, Instant};
use tokio::sync::Semaphore;
use uuid::Uuid;

pub(crate) fn routes() -> Router {
    read_routes().merge(write_routes())
}

/// Une intégration qui prépare des propositions ne reçoit pas pour autant
/// le droit d'expédier la marchandise.
pub(crate) fn read_routes() -> Router {
    Router::new()
        .route("/pallets/exit-calculation", get(read))
        .route("/pallets/exit-proposals", post(propose))
}

pub(crate) fn write_routes() -> Router {
    Router::new().route("/pallets/exit-calculation/confirm", post(confirm))
}

pub(crate) fn stale() -> ApiError {
    ApiError::Conflict(
        "PALLET_EXIT_STALE",
        "Cette proposition n’est plus valable. Recalculez la sortie avant de confirmer.",
    )
}

async fn read(
    Extension(ctx): Extension<Context>,
    headers: HeaderMap,
    RawQuery(q): RawQuery,
) -> Result<Json<Value>, ApiError> {
    let actor = auth::user(&ctx, &headers, false).await?.id;
    Ok(Json(
        calculate(
            &ctx,
            actor,
            input::query(q.as_deref().unwrap_or_default())?,
            false,
        )
        .await?,
    ))
}
async fn propose(
    Extension(ctx): Extension<Context>,
    headers: HeaderMap,
    body: Body<Input>,
) -> Created {
    let actor = operations::operator(&ctx, &headers, READERS).await?;
    let input = body.map_err(|_| ApiError::Invalid)?.0;
    Ok((
        StatusCode::CREATED,
        Json(calculate(&ctx, actor, input, true).await?),
    ))
}

/// Les calculs concurrents ne doivent ni accaparer tous les processeurs, ni
/// immobiliser les connexions nécessaires aux scans. Je borne aussi l'attente.
static WAITING: Semaphore = Semaphore::const_new(8);
static ACTIVE: Semaphore = Semaphore::const_new(2);
async fn calculate(
    ctx: &Context,
    actor: Uuid,
    input: Input,
    save: bool,
) -> Result<Value, ApiError> {
    let waiting = WAITING.try_acquire().map_err(|_| ApiError::Busy)?;
    let permit = tokio::time::timeout(Duration::from_secs(2), ACTIVE.acquire())
        .await
        .map_err(|_| ApiError::Busy)?
        .map_err(|_| ApiError::Unavailable)?;
    drop(waiting);
    let mut tx = ctx.db.begin().await?;
    sqlx::query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ")
        .execute(&mut *tx)
        .await?;
    sqlx::query("SET LOCAL statement_timeout='5s'")
        .execute(&mut *tx)
        .await?;
    operations::authorize(&mut tx, actor, READERS).await?;
    let site = operations::scope(&mut tx, input.site_id, input.zone_id).await?;
    let c = input.checked(site)?;
    let pool = source::pool(&mut tx, &c, None).await?;
    tx.commit().await?;
    let deadline = Instant::now() + Duration::from_secs(4);
    let (c, stats, mut plans) = tokio::task::spawn_blocking(move || {
        let _permit = permit;
        let (items, rows) = presentation::candidates(&pool, &c)?;
        let choices = combinations::select(&rows, &c, deadline)?;
        let mut plans = Vec::new();
        for (n, s) in choices.iter().enumerate() {
            if Instant::now() >= deadline {
                return Err(ApiError::Busy);
            }
            plans.push(presentation::plan(&c, &pool, &items, s, n));
        }
        Ok::<_, ApiError>((c, pool.stats, plans))
    })
    .await
    .map_err(|_| ApiError::Unavailable)??;
    if save && !plans.is_empty() {
        let mut tx = ctx.db.begin().await?;
        operations::authorize(&mut tx, actor, READERS).await?;
        for (plan, snapshot) in &mut plans {
            proof::save(&mut tx, actor, &c.request, plan, snapshot).await?;
        }
        tx.commit().await?;
    }
    let mut choices = plans.into_iter().map(|(plan, _)| plan);
    Ok(
        json!({"request":c.request,"recommendation":choices.next(),"alternatives":choices.collect::<Vec<_>>(),
   "stats":stats,"strategy":presentation::strategy(&c)}),
    )
}

/// Le reliquat de chaque ligne est calculé par la commande, en millièmes.
fn line_request(site: Uuid, product: Uuid, target: Option<i64>) -> Result<Input, ApiError> {
    let mut params = json!({"siteId":site,"productId":product});
    if let Some(value) = target {
        if value <= 0 {
            return Err(ApiError::Invalid);
        }
        params["targetQuantity"] = amount(value);
    }
    serde_json::from_value(params).map_err(|_| ApiError::Invalid)
}

pub(crate) async fn order_proposals(
    ctx: &Context,
    actor: Uuid,
    site: Uuid,
    product: Uuid,
    target_milli: i64,
) -> Result<Value, ApiError> {
    calculate(
        ctx,
        actor,
        line_request(site, product, Some(target_milli))?,
        true,
    )
    .await
}

/// Je recalcule seulement la palette déjà attribuée. Une préparation ne
/// remplace jamais silencieusement le support que le responsable a réservé.
pub(crate) async fn order_target(
    db: &mut PgConnection,
    site: Uuid,
    product: Uuid,
    code: &str,
) -> Result<(Value, Value), ApiError> {
    let c = line_request(site, product, None)?.checked(site)?;
    let pool = source::pool(db, &c, Some(code)).await?;
    let (items, rows) = presentation::candidates(&pool, &c)?;
    let state = combinations::select(&rows, &c, Instant::now() + Duration::from_secs(1))?
        .into_iter()
        .next()
        .ok_or_else(stale)?;
    Ok((
        c.request.clone(),
        presentation::plan(&c, &pool, &items, &state, 0).0,
    ))
}

async fn confirm(
    Extension(ctx): Extension<Context>,
    headers: HeaderMap,
    body: Body<Selection>,
) -> Created {
    let input = body.map_err(|_| ApiError::Invalid)?.0;
    if input.device_label.is_some() {
        return Err(ApiError::Invalid);
    }
    let mut op = Confirmation::begin(
        &ctx,
        &headers,
        STAFF,
        input.key()?,
        "EXIT_CONFIRMED",
        json!(input),
    )
    .await?;
    if let Some(result) = op.previous {
        return Ok((StatusCode::CREATED, Json(result)));
    }
    let (site, plan) = validate_selection(&mut op.tx, op.actor, &input).await?;
    if plan["blockedByPalletCodes"]
        .as_array()
        .is_none_or(|a| !a.is_empty())
    {
        return Err(ApiError::Conflict(
            "PALLET_EXIT_MISSION_REQUIRED",
            "Des palettes gênent le passage. Ouvrez une mission de sortie pour les remettre en sécurité.",
        ));
    }
    let id = Uuid::new_v4();
    let mut movements = Vec::new();
    for target in plan["selectedPallets"].as_array().ok_or_else(stale)? {
        let code = target["code"].as_str().ok_or_else(stale)?;
        let shelf = handling::origin(&mut op.tx, code, site).await?;
        if shelf.status != "IN_STOCK" || shelf.transfer.is_some() {
            return Err(stale());
        }
        shelf.accessible(&mut op.tx).await?;
        let movement = Movement {
            actor: op.actor,
            pallet: shelf.pallet,
            kind: "SHIP",
            from: Place::Slot(shelf.slot),
            to: Place::None,
            transfer: None,
        }
        .record(
            &mut op.tx,
            json!({"operationId":id,"proposalId":input.proposal_id,"reason":input.reason}),
        )
        .await?;
        sqlx::query("UPDATE public.pallets SET location_id=NULL,status='SHIPPED',version=version+1 WHERE id=$1")
        .bind(shelf.pallet).execute(&mut *op.tx).await?;
        movements.push(
            json!({"movementId":movement,"palletId":shelf.pallet,"palletCode":code,
        "fromLocationId":shelf.slot,"fromLocationCode":shelf.code}),
        );
    }
    let complete: String = sqlx::query_scalar(
        "SELECT to_char(clock_timestamp() AT TIME ZONE 'UTC','YYYY-MM-DD\"T\"HH24:MI:SS.MS\"Z\"')",
    )
    .fetch_one(&mut *op.tx)
    .await?;
    let result = json!({"operationId":id,"planId":plan["id"],"palletCount":movements.len(),
    "palletCodes":input.selected_pallet_codes,"totalQuantity":plan["totalQuantity"],"unitLabel":plan["unitLabel"],
    "targetQuantity":plan["targetQuantity"],"missingQuantity":plan["missingQuantity"],"surplusQuantity":plan["surplusQuantity"],
    "requiresSurplusHandling":plan["surplusQuantity"].as_f64().unwrap_or_default()>0.0,"movements":movements,
    "completedAt":complete,"message":"Sortie des palettes entières enregistrée."});
    op.finish(
        id,
        json!({"proposalId":input.proposal_id,"reason":input.reason,"result":result}),
        result,
    )
    .await
}
