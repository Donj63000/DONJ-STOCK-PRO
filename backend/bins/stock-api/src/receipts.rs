//! Je rattache les documents et les positions de réception à leur site réel.
//! Les arrivées et les contrôles sont distincts du rangement physique en rack.
mod actions;
pub(crate) use actions::opening_document;
mod measure;
mod read;

pub(crate) use read::{detail, position};

use crate::operations::{
    Body, Created, MANAGERS, STAFF, authorize, grams, operator, positive, text,
};
use crate::{ApiError, auth};
use axum::{
    Extension, Json, Router,
    extract::{Path, Query, rejection::QueryRejection},
    http::{HeaderMap, StatusCode},
    routing::{get, post},
};
use platform::Context;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use uuid::Uuid;

/// La création physique d'une palette reste confiée au flux commun de réception.
pub fn routes() -> Router {
    Router::new()
        .route("/receipts", get(list).post(create))
        .route("/receipts/{id}", get(details))
        .route("/receipts/{id}/close", post(close))
        .route("/receipts/{id}/pallets/{code}/check", post(inspect))
        .route("/receiving-positions", dock(Dock::Receiving))
        .route("/transfer-positions", dock(Dock::Transfer))
        .route("/shipping-positions", dock(Dock::Shipping))
}

/// Le rôle provient de la route, jamais du formulaire. Le code est unique
/// pour tous les quais. Cette séparation empêche une erreur de circuit.
#[derive(Clone, Copy)]
enum Dock {
    Receiving,
    Transfer,
    Shipping,
}
impl Dock {
    fn kind(self) -> &'static str {
        match self {
            Self::Receiving => "RECEIVING_DOCK",
            Self::Transfer => "TRANSFER_DOCK",
            Self::Shipping => "SHIPPING_DOCK",
        }
    }
    fn event(self) -> &'static str {
        match self {
            Self::Receiving => "RECEIVING_POSITION_CREATED",
            Self::Transfer => "TRANSFER_POSITION_CREATED",
            Self::Shipping => "SHIPPING_POSITION_CREATED",
        }
    }
}
fn dock(kind: Dock) -> axum::routing::MethodRouter {
    get(positions).post(create_position).layer(Extension(kind))
}

/// Une recherche exige un site précis, même si l'installation n'en a qu'un.
#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Filter {
    site_id: Uuid,
    page: Option<i32>,
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Document {
    site_id: Uuid,
    external_reference: Option<String>,
    source_system: Option<String>,
    reason: String,
    idempotency_key: Uuid,
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Close {
    expected_version: i32,
    reason: String,
    idempotency_key: Uuid,
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Measurements {
    expected_pallet_version: i32,
    gross_weight_kg: String,
    height_mm: i32,
    reason: String,
    idempotency_key: Uuid,
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Position {
    zone_id: Uuid,
    position_code: String,
    label: String,
    is_ground_level: bool,
    max_weight_kg: Option<String>,
    height_mm: Option<i32>,
    reason: String,
}

/// Le total reste celui du site demandé, y compris au-delà de la dernière page.
async fn list(
    Extension(ctx): Extension<Context>,
    headers: HeaderMap,
    query: Result<Query<Filter>, QueryRejection>,
) -> Result<Json<Value>, ApiError> {
    auth::user(&ctx, &headers, false).await?;
    let filter = query.map_err(|_| ApiError::Invalid)?.0;
    let page = filter.page.unwrap_or(1);
    if !(1..=1_000_000).contains(&page) || filter.site_id.is_nil() {
        return Err(ApiError::Invalid);
    }
    Ok(Json(read::page(&ctx.db, filter.site_id, page).await?))
}

/// La clôture ne cache pas les palettes restant à ranger.
async fn details(
    Extension(ctx): Extension<Context>,
    headers: HeaderMap,
    Path(id): Path<String>,
) -> Result<Json<Value>, ApiError> {
    auth::user(&ctx, &headers, false).await?;
    let id = positive(&id)?;
    Ok(Json(detail(&mut *ctx.db.acquire().await?, id).await?))
}

/// Le sélecteur d'arrivée reste borné à 500 quais du site.
async fn positions(
    Extension(ctx): Extension<Context>,
    Extension(kind): Extension<Dock>,
    headers: HeaderMap,
    query: Result<Query<Filter>, QueryRejection>,
) -> Result<Json<Value>, ApiError> {
    auth::user(&ctx, &headers, false).await?;
    let filter = query.map_err(|_| ApiError::Invalid)?.0;
    if filter.page.is_some() || filter.site_id.is_nil() {
        return Err(ApiError::Invalid);
    }
    Ok(Json(
        read::positions(
            &mut *ctx.db.acquire().await?,
            filter.site_id,
            None,
            kind.kind(),
        )
        .await?,
    ))
}

/// Une référence externe est facultative et le site doit déjà exister.
async fn create(
    Extension(ctx): Extension<Context>,
    headers: HeaderMap,
    body: Body<Document>,
) -> Created {
    let actor = operator(&ctx, &headers, STAFF).await?;
    let mut input = body.map_err(|_| ApiError::Invalid)?.0;
    input.reason = text(&input.reason, 3, 240)?.to_owned();
    input.external_reference = input
        .external_reference
        .as_deref()
        .filter(|v| !v.is_empty())
        .map(|v| text(v, 1, 120).map(str::to_owned))
        .transpose()?;
    input.source_system =
        Some(text(input.source_system.as_deref().unwrap_or("MANUAL"), 1, 60)?.to_owned());
    if input.site_id.is_nil() {
        return Err(ApiError::Invalid);
    }
    actions::commit(&ctx.db, actor, actions::Change::Create(input)).await
}

/// La version attendue empêche de fermer sur une réception qui vient de changer.
async fn close(
    Extension(ctx): Extension<Context>,
    headers: HeaderMap,
    Path(id): Path<String>,
    body: Body<Close>,
) -> Created {
    let actor = operator(&ctx, &headers, MANAGERS).await?;
    let mut input = body.map_err(|_| ApiError::Invalid)?.0;
    input.reason = text(&input.reason, 3, 240)?.to_owned();
    if input.expected_version < 1 {
        return Err(ApiError::Invalid);
    }
    actions::commit(
        &ctx.db,
        actor,
        actions::Change::Close(positive(&id)?, input),
    )
    .await
}

/// Le contrôle exige les deux mesures, même si le quai accepte une arrivée sans mesure.
async fn inspect(
    Extension(ctx): Extension<Context>,
    headers: HeaderMap,
    Path((id, code)): Path<(String, String)>,
    body: Body<Measurements>,
) -> Created {
    let actor = operator(&ctx, &headers, STAFF).await?;
    let mut input = body.map_err(|_| ApiError::Invalid)?.0;
    input.reason = text(&input.reason, 3, 240)?.to_owned();
    let scan = stock_domain::parse_scan(&code).map_err(|_| ApiError::Invalid)?;
    if scan.kind != stock_domain::ScanKind::Pallet
        || scan.code != code
        || input.expected_pallet_version < 1
        || !(1..=100_000).contains(&input.height_mm)
    {
        return Err(ApiError::Invalid);
    }
    let weight = grams(&input.gross_weight_kg)?;
    actions::commit(
        &ctx.db,
        actor,
        actions::Change::Check(positive(&id)?, code, input, weight),
    )
    .await
}

/// Le code complet est dérivé de la zone. La déclaration d'un sol ne peut
/// jamais découler de la seule absence de limite de masse.
async fn create_position(
    Extension(ctx): Extension<Context>,
    Extension(kind): Extension<Dock>,
    headers: HeaderMap,
    body: Body<Position>,
) -> Created {
    let actor = operator(&ctx, &headers, &["ADMIN"]).await?;
    let mut input = body.map_err(|_| ApiError::Invalid)?.0;
    input.reason = text(&input.reason, 3, 240)?.to_owned();
    input.label = text(&input.label, 3, 120)?.to_owned();
    let limit = input.max_weight_kg.as_deref().map(grams).transpose()?;
    if (!input.is_ground_level && limit.is_none())
        || input.height_mm.is_some_and(|v| !(1..=100_000).contains(&v))
        || input.position_code.len() > 12
        || !input
            .position_code
            .starts_with(|c: char| c.is_ascii_uppercase())
        || !input
            .position_code
            .bytes()
            .all(|c| c.is_ascii_uppercase() || c.is_ascii_digit())
    {
        return Err(ApiError::Invalid);
    }
    let mut tx = ctx.db.begin().await?;
    authorize(&mut tx, actor, &["ADMIN"]).await?;
    let inserted=sqlx::query_as::<_,(i64,Uuid,Uuid,String)>(
        "INSERT INTO public.receiving_positions(site_id,zone_id,code,label,ground,limit_g,height_mm,kind)
         SELECT s.id,z.id,'POS-'||s.code||'-'||z.code||'-'||$2,$3,$4,$5,$6,$7
         FROM public.zones z JOIN public.sites s ON s.id=z.site_id WHERE z.id=$1
         RETURNING id,public_id,site_id,code")
        .bind(input.zone_id).bind(&input.position_code).bind(&input.label).bind(input.is_ground_level)
        .bind(limit).bind(input.height_mm).bind(kind.kind()).fetch_optional(&mut *tx).await;
    let (id, subject, site, code) = match inserted {
        Err(sqlx::Error::Database(e)) if e.is_unique_violation() => {
            return Err(ApiError::Conflict(
                "DUPLICATE_CODE",
                "Cette position existe déjà.",
            ));
        }
        result => result?.ok_or(ApiError::Conflict(
            "OPERATION_SCOPE_MISMATCH",
            "Choisissez une zone de quai valide.",
        ))?,
    };
    sqlx::query(
        "INSERT INTO public.audit_events(actor_id,operation,subject_id,details)
        VALUES($1,$4,$2,$3)",
    )
    .bind(actor)
    .bind(subject)
    .bind(json!({"code":code,"positionId":id.to_string(),"input":input}))
    .bind(kind.event())
    .execute(&mut *tx)
    .await?;
    let result = read::positions(&mut tx, site, Some(id), kind.kind()).await?;
    let created = result.get(0).ok_or(ApiError::Unavailable)?.clone();
    tx.commit().await?;
    Ok((StatusCode::CREATED, Json(created)))
}
