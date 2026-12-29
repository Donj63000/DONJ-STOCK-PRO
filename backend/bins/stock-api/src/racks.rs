//! Les utilisateurs connectés peuvent consulter les travées. Seul un administrateur
//! peut simuler puis créer une travée dans une zone connue.
//! Un aperçu ne réserve rien. Seule la confirmation crée les cases et l'audit,
//! après une nouvelle vérification des mesures, de l'adresse et du volume occupé.

mod attest;
mod change;
mod csv;
mod import;
mod layout;
mod location;
mod maintain;
mod projection;
mod read;
mod repository;

use crate::{ApiError, auth};
use axum::{
    Extension, Json, Router,
    extract::rejection::JsonRejection,
    http::{HeaderMap, StatusCode},
    routing::{get, post},
};
use layout::{Layout, Request};
use platform::Context;
use serde_json::{Value, json};
use uuid::Uuid;

/// L'éditeur consulte une travée par son adresse complète, jamais par son numéro seul.
pub fn routes() -> Router {
    Router::new()
        .route("/racks/preview", post(preview))
        .route("/racks/export.csv", get(csv::export))
        .route(
            "/racks/import",
            post(import::submit).layer(axum::extract::DefaultBodyLimit::max(512 * 1024)),
        )
        .route("/racks", get(read::list).post(create))
        .route(
            "/racks/{rack_code}",
            get(read::details)
                .patch(maintain::update)
                .delete(maintain::archive),
        )
        .route("/racks/{rack_code}/preview", post(maintain::preview))
        .route("/racks/{rack_code}/restore", post(maintain::restore))
        .route(
            "/racks/{rack_code}/locations/{code}/resolve-archive",
            post(maintain::resolve),
        )
        .route("/racks/{rack_code}/audit", get(location::audit))
        .route(
            "/racks/{rack_code}/locations/{code}",
            axum::routing::patch(location::update),
        )
}

/// L'aperçu et l'enregistrement relèvent des mêmes droits et des mêmes validations.
async fn prepare(
    ctx: &Context,
    headers: &HeaderMap,
    body: Result<Json<Request>, JsonRejection>,
) -> Result<(Uuid, Layout), ApiError> {
    let actor = auth::user(ctx, headers, true).await?;
    if actor.role != "ADMIN" {
        return Err(ApiError::Forbidden);
    }
    let request = body.map_err(|_| ApiError::Invalid)?.0;
    Ok((actor.id, request.validate()?))
}

/// L'aperçu peut montrer une collision avant de demander une confirmation.
/// Le mode lecture seule garantit qu'aucune case ni aucun historique ne sont créés.
async fn preview(
    Extension(ctx): Extension<Context>,
    headers: HeaderMap,
    body: Result<Json<Request>, JsonRejection>,
) -> Result<(StatusCode, Json<Value>), ApiError> {
    let (_, layout) = prepare(&ctx, &headers, body).await?;
    let mut tx = ctx.db.begin().await?;
    sqlx::query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY")
        .execute(&mut *tx)
        .await?;
    sqlx::query("SET LOCAL statement_timeout = '5s'")
        .execute(&mut *tx)
        .await?;
    crate::catalogue::storage_category(&mut tx, layout.input.storage_category_id, false).await?;
    let zone = repository::zone(&mut tx, &layout, false).await?;
    let conflict = repository::conflict(&mut tx, &zone, &layout).await?;
    tx.commit().await?;
    let mut issues = Vec::new();
    if let Some(repository::Conflict(code, message)) = conflict {
        issues.push(json!({"severity":"blocking","code":code,"message":message}));
    }
    if layout.automatic_coordinates {
        issues.push(json!({"severity":"warning","code":"RACK_DEFAULT_COORDINATES",
            "message":"Des coordonnées ont été proposées par l’éditeur. Vérifiez le placement avant de confirmer."}));
    }
    if layout.input.measurement_attestation.is_none() {
        issues.push(json!({"severity":"warning","code":"RACK_MEASUREMENTS_UNCONFIRMED",
            "message":"Cette travée restera bloquée pour le rangement tant que les mesures ne seront pas confirmées."}));
    }
    let rows = layout.locations(true)?;
    Ok((
        StatusCode::CREATED,
        Json(json!({
            "mode":"create","rackVersion":null,"rackCode":layout.code,"canApply":conflict.is_none(),
            "impact":{"locationsCreated":rows.len(),"locationsUpdated":0,"locationsArchived":0,
                "labelsCancelled":0,"activePalletsImpacted":0},
            "issues":issues,"previewLocations":rows
        })),
    ))
}

/// Le verrou couvre la zone jusqu'au commit. La lecture après attente se fait en
/// READ COMMITTED pour voir une création effectuée depuis la dernière simulation.
async fn create(
    Extension(ctx): Extension<Context>,
    headers: HeaderMap,
    body: Result<Json<Request>, JsonRejection>,
) -> Result<(StatusCode, Json<Value>), ApiError> {
    let (actor, layout) = prepare(&ctx, &headers, body).await?;
    let rows = layout.locations(false)?;
    let mut tx = ctx.db.begin().await?;
    sqlx::query("SET TRANSACTION ISOLATION LEVEL READ COMMITTED")
        .execute(&mut *tx)
        .await?;
    sqlx::query("SET LOCAL statement_timeout = '10s'")
        .execute(&mut *tx)
        .await?;
    let category =
        crate::catalogue::storage_category(&mut tx, layout.input.storage_category_id, true).await?;
    let zone = repository::zone(&mut tx, &layout, true).await?;
    if let Some(problem) = repository::conflict(&mut tx, &zone, &layout).await? {
        return Err(problem.into());
    }
    let rack = repository::insert(&mut tx, &zone, &layout, actor).await?;
    repository::locations(&mut tx, &rack, &layout, &rows).await?;
    let r = &layout.input;
    let proof = r
        .measurement_attestation
        .as_ref()
        .map(|record| {
            json!({
                "source":record.source,"attestedAt":rack.timestamp,"attestedBy":actor
            })
        })
        .unwrap_or(Value::Null);
    let audit = repository::audit(&mut tx, actor, &rack, &layout, &proof).await?;
    tx.commit().await?;
    Ok((
        StatusCode::CREATED,
        Json(json!({
            "auditLogId":audit,"rack":{
                "id":rack.id,"version":1,"rackCode":layout.code,"siteCode":r.site_code,"zoneCode":r.zone_code,
                "aisle":r.aisle,"bay":r.bay,"status":r.status.as_deref().unwrap_or("AVAILABLE"),
                "accessMode":r.access_mode,"storageCategoryId":r.storage_category_id,"storageCategoryLabel":category,
                "firstLevelOnGround":r.first_level_on_ground,"maxWeightKg":r.max_weight_kg,
                "levels":r.levels,"depths":r.depths,"totalLocations":rows.len(),"activePalletCount":0,
                "archivedAt":null,"createdAt":rack.timestamp,"updatedAt":rack.timestamp,
                "measurementAttestation":proof,"locations":rows,"archivedLocations":[],
                "geometryDefaults":layout.defaults,"geometryConfigurationRequired":false
            }
        })),
    ))
}
