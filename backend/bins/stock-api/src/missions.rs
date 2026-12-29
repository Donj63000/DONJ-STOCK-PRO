//! Les mouvements du cariste sont des confirmations distinctes. Je conserve
//! la mission et les charges sorties du rack même si le terminal s'éteint.
mod action;
mod create;
mod read;
mod restack;
pub(crate) use create::prepare_order;

use crate::{
    ApiError, exit,
    handling::{self, DRIVERS, Movement, Place, Verification},
    operations::{self, Body, Confirmation, Created, MANAGERS, Page, READERS, STAFF},
};
use axum::{
    Extension, Json, Router,
    extract::{Path, Query},
    http::{HeaderMap, StatusCode},
    routing::{get, post},
};
use platform::Context;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sqlx::{PgConnection, Row};
use uuid::Uuid;

pub(crate) fn routes() -> Router {
    let mut router = Router::new()
        .route(
            "/pallet-exit-missions",
            get(read::list).post(create::direct),
        )
        .route("/pallet-exit-missions/{mission}", get(read::one))
        .route(
            "/pallet-exit-missions/{mission}/restack-suggestion",
            get(restack::preview),
        );
    for (name, event) in [
        ("start", "MISSION_STARTED"),
        ("remove", "MISSION_REMOVED"),
        ("ship-target", "MISSION_TARGET"),
        ("restack", "MISSION_RESTACKED"),
        ("reject-location", "MISSION_REJECTED"),
        ("abort", "MISSION_ABORTED"),
        ("resume-restack", "MISSION_RESUMED"),
    ] {
        router = router.route(
            &format!("/pallet-exit-missions/{{mission}}/{name}"),
            post(action::confirm).layer(Extension(event)),
        );
    }
    router
}

fn stale() -> ApiError {
    ApiError::Conflict(
        "MISSION_CHANGED",
        "La mission ou le stock a changé. Relisez la prochaine étape avant de poursuivre.",
    )
}

async fn resolve(db: &mut PgConnection, code: &str) -> Result<i64, ApiError> {
    operations::text(code, 1, 80)?;
    sqlx::query_scalar("SELECT id FROM public.stock_missions WHERE code=$1 OR public_id::text=$1")
        .bind(code)
        .fetch_optional(db)
        .await?
        .ok_or(ApiError::Missing("MISSION_NOT_FOUND"))
}

/// La session retrouve sa protection normale à la fin de la transaction.
/// La dérogation ne concerne que les écritures de cette mission contrôlée.
async fn acting(db: &mut PgConnection, id: i64) -> Result<(), ApiError> {
    sqlx::query("SELECT set_config('donj.current_mission',$1,true)")
        .bind(id.to_string())
        .execute(db)
        .await?;
    Ok(())
}
