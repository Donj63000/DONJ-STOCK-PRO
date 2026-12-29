//! Un bon de transfert suit des palettes physiques entières. Une réservation
//! conserve la case. Seul un départ vérifié la libère. Ni un manquant ni un
//! litige ne fait disparaître le stock de l'entreprise.
mod arrival;
mod departure;
mod read;
use crate::{
    ApiError,
    handling::{self, DRIVERS, Movement, Place, Verification},
    operations::{Body, Confirmation, Created, MANAGERS, positive, text},
};
use axum::{
    Extension, Json, Router,
    extract::Path,
    http::{HeaderMap, StatusCode},
    routing::{get, post},
};
use platform::Context;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sqlx::PgConnection;
use uuid::Uuid;

pub(super) fn routes() -> Router {
    Router::new()
        .route("/transfers", get(read::list).post(departure::create))
        .route("/transfers/{id}", get(read::get_one))
        .route(
            "/transfers/{id}/dispatch",
            post(change).layer(Extension(Action::Dispatch)),
        )
        .route(
            "/transfers/{id}/receive",
            post(change).layer(Extension(Action::Receive)),
        )
        .route(
            "/transfers/{id}/report-missing",
            post(change).layer(Extension(Action::Missing)),
        )
        .route(
            "/transfers/{id}/check",
            post(change).layer(Extension(Action::Check)),
        )
        .route(
            "/transfers/{id}/cancel",
            post(change).layer(Extension(Action::Cancel)),
        )
        .route(
            "/transfers/{id}/acknowledge-exception",
            post(change).layer(Extension(Action::Acknowledge)),
        )
}

#[derive(Clone, Copy, PartialEq)]
enum Action {
    Dispatch,
    Receive,
    Missing,
    Check,
    Cancel,
    Acknowledge,
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Item {
    pallet_code: String,
    expected_pallet_version: i32,
    verification: Verification,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Update {
    expected_version: i32,
    reason: String,
    idempotency_key: Uuid,
    items: Option<Vec<Item>>,
    pallet_code: Option<String>,
    expected_pallet_version: Option<i32>,
    verification: Option<Verification>,
    condition: Option<String>,
    gross_weight_kg: Option<String>,
    height_mm: Option<i32>,
}

struct Document {
    id: i64,
    source: Uuid,
    destination: Uuid,
    actor: Uuid,
}

fn stale() -> ApiError {
    ApiError::Conflict(
        "TRANSFER_VERSION_CONFLICT",
        "Le transfert ou la palette a changé. Rechargez le bon avant de reprendre.",
    )
}

/// Le chemin, et non le navigateur, détermine les droits et les champs autorisés.
async fn change(
    Extension(ctx): Extension<Context>,
    Extension(action): Extension<Action>,
    headers: HeaderMap,
    Path(raw): Path<String>,
    body: Body<Value>,
) -> Created {
    let id = positive(&raw)?;
    let value = body.map_err(|_| ApiError::Invalid)?.0;
    let input: Update = serde_json::from_value(value.clone()).map_err(|_| ApiError::Invalid)?;
    let (roles, event, extra): (_, _, &[&str]) = match action {
        Action::Dispatch => (DRIVERS, "TRANSFER_DISPATCH", &["items"]),
        Action::Receive => (
            DRIVERS,
            "TRANSFER_RECEIVE",
            &[
                "palletCode",
                "expectedPalletVersion",
                "verification",
                "condition",
                "grossWeightKg",
                "heightMm",
            ],
        ),
        Action::Check => (
            DRIVERS,
            "TRANSFER_CHECKED",
            &[
                "palletCode",
                "expectedPalletVersion",
                "grossWeightKg",
                "heightMm",
            ],
        ),
        Action::Missing => (
            MANAGERS,
            "TRANSFER_REPORTED_MISSING",
            &["palletCode", "expectedPalletVersion"],
        ),
        Action::Cancel => (MANAGERS, "TRANSFER_CANCELLED", &[]),
        Action::Acknowledge => (MANAGERS, "TRANSFER_ACKNOWLEDGED", &[]),
    };
    let mut op = Confirmation::begin(
        &ctx,
        &headers,
        roles,
        input.idempotency_key,
        event,
        json!({"id":id,"data":value}),
    )
    .await?;
    if let Some(result) = op.previous {
        return Ok((StatusCode::CREATED, Json(result)));
    }
    if value.as_object().ok_or(ApiError::Invalid)?.keys().any(|k| {
        !matches!(k.as_str(), "reason" | "idempotencyKey" | "expectedVersion")
            && !extra.contains(&k.as_str())
    }) {
        return Err(ApiError::Invalid);
    }
    text(&input.reason, 3, 240)?;
    let (subject,source,destination,version)=sqlx::query_as::<_,(Uuid,Uuid,Uuid,i32)>(
        "SELECT public_id,source_site_id,destination_site_id,version FROM public.stock_transfers WHERE id=$1 FOR UPDATE")
        .bind(id).fetch_optional(&mut *op.tx).await?.ok_or(ApiError::Missing("TRANSFER_NOT_FOUND"))?;
    if version != input.expected_version {
        return Err(stale());
    }
    let doc = Document {
        id,
        source,
        destination,
        actor: op.actor,
    };
    let db = &mut *op.tx;
    let movements = match action {
        Action::Dispatch | Action::Cancel => departure::release(db, &doc, action, &input).await?,
        Action::Acknowledge => {
            let changed=sqlx::query("UPDATE public.stock_transfers SET acknowledged_at=clock_timestamp()
                WHERE id=$1 AND acknowledged_at IS NULL AND status='EXCEPTION'
                  AND EXISTS(SELECT FROM public.stock_transfer_pallets WHERE transfer_id=$1 AND state='DAMAGED')
                  AND NOT EXISTS(SELECT FROM public.stock_transfer_pallets WHERE transfer_id=$1 AND state IN('PLANNED','IN_TRANSIT','MISSING'))")
                .bind(id).execute(&mut *db).await?;
            if changed.rows_affected() != 1 {
                return Err(ApiError::Conflict(
                    "TRANSFER_UNRESOLVED",
                    "Identifiez chaque palette avant de clôturer le litige. Les palettes abîmées resteront bloquées.",
                ));
            }
            Vec::new()
        }
        _ => vec![arrival::record(db, &doc, action, &input).await?],
    };
    // Je recalcule le bon entier après chaque opération partielle. L'acquittement
    // du litige ne change jamais l'état physique d'une palette endommagée.
    sqlx::query("UPDATE public.stock_transfers t SET version=version+1,updated_at=clock_timestamp(),
        status=CASE WHEN missing OR (damaged AND acknowledged_at IS NULL) THEN 'EXCEPTION'
            WHEN cancelled THEN 'CANCELLED' WHEN NOT pending THEN 'RECEIVED'
            WHEN arrived THEN 'PARTIALLY_RECEIVED' WHEN travelling THEN 'IN_TRANSIT' ELSE 'OPEN' END
        FROM (SELECT bool_or(state='MISSING') missing,bool_or(state='DAMAGED') damaged,
            bool_and(state='CANCELLED') cancelled,bool_or(state IN('PLANNED','IN_TRANSIT','MISSING')) pending,
            bool_or(state IN('RECEIVED','DAMAGED')) arrived,bool_or(state='IN_TRANSIT') travelling
            FROM public.stock_transfer_pallets WHERE transfer_id=$1) flags WHERE t.id=$1")
        .bind(id).execute(&mut *db).await?;
    let result = read::details(db, id).await?;
    op.finish(
        subject,
        json!({"transferId":id,"reason":input.reason,"movementIds":movements,
        "status":result["status"],"version":result["version"]}),
        result,
    )
    .await
}
