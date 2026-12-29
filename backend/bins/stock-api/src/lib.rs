//! Je raccorde les fonctions du stock à l'interface HTTP de l'entreprise.
#![forbid(unsafe_code)]
mod auth;
mod catalogue;
mod characteristics;
mod corrections;
mod error;
mod exit;
mod external;
mod handling;
mod installation;
mod integrations;
mod missions;
mod outbound;
mod transfers;
pub use integrations::{Settings as IntegrationSettings, routes as integration_routes};
mod exports;
mod imports;
mod inventory;
mod labels;
mod map;
mod move_proof;
mod operations;
mod quality;
mod racks;
mod read;
mod receipts;
mod receive;
mod suggest;
mod summary;
pub mod trial;
pub use auth::desktop;
pub use auth::{Factor, LoginPolicy, bootstrap};
use axum::{
    Extension, Json, Router,
    extract::Path,
    http::{HeaderMap, StatusCode},
    routing::{get, post},
};
use error::ApiError;
pub use exports::archive::{
    administrative_export, administrative_export_parts, reconstruct_export,
};
use platform::Context;
use serde_json::Value;
use stock_application::movement::{MoveRequest, move_pallet};
pub use stock_postgres::SCHEMA;

/// Sans réglage d’entreprise, je conserve la limite de connexion historique.
pub fn routes() -> Router {
    routes_with_login_policy(LoginPolicy::default())
}

/// Les deux préfixes HTTP du serveur réutilisent le même quota de connexion.
pub fn routes_with_login_policy(policy: LoginPolicy) -> Router {
    secured_routes(policy, Factor::default())
}

/// La clé de protection n'est transmise qu'aux routes d'authentification.
pub fn secured_routes(policy: LoginPolicy, factor: Factor) -> Router {
    auth::routes(policy, factor)
        .merge(catalogue::routes())
        .merge(characteristics::routes())
        .merge(exit::routes())
        .merge(transfers::routes())
        .merge(corrections::routes())
        .merge(missions::routes())
        .merge(outbound::routes())
        .merge(external::routes())
        .merge(receipts::routes())
        .merge(racks::routes())
        .merge(installation::routes())
        .merge(inventory::routes())
        .merge(imports::routes())
        .merge(exports::routes())
        .merge(quality::routes())
        .merge(labels::routes())
        .merge(map::routes())
        .merge(receive::routes())
        .merge(suggest::routes())
        .merge(summary::routes())
        .route("/health/db", get(read::diagnostic))
        .route("/health/readiness", get(read::diagnostic))
        .route("/scan/resolve", post(read::scan))
        .route("/pallets", get(read::list))
        .route("/pallets/{code}", get(read::pallet))
        .route("/pallets/move-intents/{key}", get(move_proof::read))
        .route("/pallets/{code}/move", post(confirm))
}

/// Le compte est résolu depuis la session. Le corps reçu ne peut jamais choisir un autre cariste.
async fn confirm(
    Extension(ctx): Extension<Context>,
    Path(code): Path<String>,
    h: HeaderMap,
    body: Result<Json<MoveRequest>, axum::extract::rejection::JsonRejection>,
) -> Result<(StatusCode, Json<Value>), ApiError> {
    let operator = auth::user(&ctx, &h, true).await?;
    let request = body.map_err(|_| ApiError::Invalid)?.0;
    let result = move_pallet(&ctx.db, operator.id, &code, request).await?;
    Ok((StatusCode::CREATED, Json(result)))
}
