//! Je rends les lots consultables par le responsable de stock. Une décision
//! s'applique au couple produit et lot de l'entreprise entière. Elle ne modifie
//! ni les positions physiques ni les défauts propres aux lignes de palette.
mod impacts;
use crate::{
    ApiError,
    operations::{self, Body, Confirmation, Created, MANAGERS, Page},
};
use axum::{
    Extension, Json, Router,
    extract::{Path, Query, rejection::QueryRejection},
    http::{HeaderMap, StatusCode},
    routing::{get, post},
};
use platform::Context;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sqlx::PgConnection;
use uuid::Uuid;

const DECISION: &str = "BATCH_QUALITY_CHANGED";
type Read = Result<Json<Value>, ApiError>;
type Filters<T> = Result<Query<T>, QueryRejection>;

pub fn routes() -> Router {
    Router::new()
        .route("/batch-quality", get(list))
        .route("/batch-quality/{id}/pallets", get(impacts::pallets))
        .route("/batch-quality/{id}/movements", get(impacts::movements))
        .route("/batch-quality/{id}/decisions", post(decide))
        .route("/batch-quality/{id}/decision-intents/{key}", get(result))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct List {
    product_id: Option<Uuid>,
    lot_number: Option<String>,
    page: Option<i64>,
    page_size: Option<i64>,
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Decision {
    idempotency_key: Uuid,
    expected_version: i32,
    quality_status: String,
    reason: String,
}

const BATCH: &str = "SELECT jsonb_build_object('id',b.id,'productId',p.id,'productName',p.name,
    'productReference',p.reference,'unitLabel',u.label,'lotNumber',b.lot_number,'dlc',b.dlc,
    'qualityStatus',b.quality_status,'archivedAt',NULL,'version',b.version)
    FROM public.product_batches b JOIN public.products p ON p.reference=b.reference
    JOIN public.quantity_units u ON u.id=p.unit_id";

fn identifier(raw: &str) -> Result<Uuid, ApiError> {
    Uuid::parse_str(raw).map_err(|_| ApiError::Invalid)
}

/// Un produit archivé doit rester traçable et peut encore être bloqué.
async fn batch(db: &mut PgConnection, id: Uuid) -> Result<Value, ApiError> {
    sqlx::query_scalar(&format!("{BATCH} WHERE b.id=$1"))
        .bind(id)
        .fetch_optional(db)
        .await?
        .ok_or(ApiError::Missing("BATCH_NOT_FOUND"))
}

/// Je filtre avant de paginer. Le nom de lot seul ne constitue jamais une
/// identité suffisante pour écrire une décision.
async fn list(
    Extension(ctx): Extension<Context>,
    headers: HeaderMap,
    params: Filters<List>,
) -> Read {
    let query = params.map_err(|_| ApiError::Invalid)?.0;
    let page = Page::new(query.page, query.page_size)?;
    let lot = query
        .lot_number
        .as_deref()
        .map(|s| operations::text(s, 0, 64))
        .transpose()?
        .filter(|s| !s.is_empty())
        .map(str::to_ascii_uppercase);
    let mut tx = operations::reading(&ctx, &headers, MANAGERS).await?;
    let filter = "WHERE ($1::uuid IS NULL OR p.id=$1) AND ($2::text IS NULL OR b.lot_number=$2)";
    let total = sqlx::query_scalar(&format!(
        "SELECT count(*) FROM public.product_batches b
        JOIN public.products p ON p.reference=b.reference {filter}"
    ))
    .bind(query.product_id)
    .bind(&lot)
    .fetch_one(&mut *tx)
    .await?;
    let items = sqlx::query_scalar(&format!(
        "{BATCH} {filter} ORDER BY p.reference,b.lot_number,b.id LIMIT $3 OFFSET $4"
    ))
    .bind(query.product_id)
    .bind(&lot)
    .bind(page.size)
    .bind(page.offset)
    .fetch_all(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok(page.values(items, total))
}

/// L'ordre du verrou produit puis lot est le même qu'en réception. Je ne
/// demande ensuite aucun verrou sur un rack ou une palette. La consultation
/// des impacts indique le nombre exact au moment de la décision.
async fn decide(
    Extension(ctx): Extension<Context>,
    headers: HeaderMap,
    Path(id): Path<String>,
    body: Body<Decision>,
) -> Created {
    let id = identifier(&id)?;
    let mut input = body.map_err(|_| ApiError::Invalid)?.0;
    input.reason = operations::text(&input.reason, 3, 240)?.to_string();
    if input.expected_version <= 0
        || !matches!(
            input.quality_status.as_str(),
            "OK" | "BLOCKED" | "QUARANTINE" | "DAMAGED"
        )
    {
        return Err(ApiError::Invalid);
    }
    let key = input.idempotency_key;
    let mut op = Confirmation::begin(
        &ctx,
        &headers,
        MANAGERS,
        key,
        DECISION,
        json!({"target":id,"data":input}),
    )
    .await?;
    if let Some(result) = op.previous.take() {
        return Ok((StatusCode::CREATED, Json(result)));
    }
    let details = apply(&mut op.tx, id, &input).await?;
    let evidence = Uuid::new_v4();
    let result = json!({"batch":details["after"],"auditLogId":evidence,"idempotencyKey":key,
        "affectedPalletCountAtDecision":details["affectedPalletCountAtDecision"]});
    op.finish_with_id(evidence, id, details, result).await
}

/// Je garde les contrôles de version, de périmètre et la preuve identiques
/// pour la décision d’un responsable et le lot isolé de l’essai persistant.
/// L’appelant conserve la transaction jusqu’à l’écriture de l’audit.
async fn apply(db: &mut PgConnection, id: Uuid, input: &Decision) -> Result<Value, ApiError> {
    let active = sqlx::query_scalar::<_, bool>(
        "SELECT p.archived_at IS NULL FROM public.products p
        JOIN public.product_batches b ON p.reference=b.reference WHERE b.id=$1 FOR SHARE OF p",
    )
    .bind(id)
    .fetch_optional(&mut *db)
    .await?
    .ok_or(ApiError::Missing("BATCH_NOT_FOUND"))?;
    sqlx::query("SELECT id FROM public.product_batches WHERE id=$1 FOR UPDATE")
        .bind(id)
        .fetch_one(&mut *db)
        .await?;
    let before = batch(db, id).await?;
    if before["version"] != input.expected_version {
        return Err(ApiError::Conflict(
            "PALLET_VERSION_CONFLICT",
            "Ce lot a été modifié entre-temps. Actualisez ses impacts avant de décider.",
        ));
    }
    if before["qualityStatus"] == input.quality_status {
        return Err(ApiError::Invalid);
    }
    if !active && input.quality_status == "OK" {
        return Err(ApiError::Conflict(
            "PRODUCT_STATUS_FORBIDDEN",
            "Le produit est archivé. Ce lot ne peut plus être libéré.",
        ));
    }
    sqlx::query(
        "UPDATE public.product_batches SET quality_status=$2,version=version+1 WHERE id=$1",
    )
    .bind(id)
    .bind(&input.quality_status)
    .execute(&mut *db)
    .await?;
    let after = batch(db, id).await?;
    let count = impacts::count(db, id).await?;
    Ok(json!({"before":before,"after":after,"reason":input.reason,
        "affectedPalletCountAtDecision":count,"scope":"ALL_INSTALLATION_SITES","idempotencyKey":input.idempotency_key}))
}

/// La seule décision permise au générateur est la mise en quarantaine
/// du lot neuf attesté sur une seule palette. Le peuplement est atomique.
pub(crate) async fn quarantine_trial(
    db: &mut PgConnection,
    actor: Uuid,
    id: Uuid,
) -> Result<(), ApiError> {
    let input = Decision {
        idempotency_key: Uuid::new_v4(),
        expected_version: 1,
        quality_status: "QUARANTINE".into(),
        reason: "Essai fictif de contrôle qualité à la réception".into(),
    };
    let details = apply(db, id, &input).await?;
    if details["affectedPalletCountAtDecision"] != 1 {
        return Err(ApiError::Invalid);
    }
    sqlx::query("INSERT INTO public.audit_events(actor_id,operation,subject_id,details) VALUES($1,$2,$3,$4)")
        .bind(actor).bind(DECISION).bind(id).bind(details).execute(db).await?;
    Ok(())
}

/// Je rends la décision d'origine, même si le lot a été examiné à nouveau
/// par la suite. Relire la qualité actuelle ne prouverait pas la première action.
async fn result(
    Extension(ctx): Extension<Context>,
    headers: HeaderMap,
    Path((id, key)): Path<(String, String)>,
) -> Read {
    operations::proof(
        &ctx,
        &headers,
        MANAGERS,
        identifier(&key)?,
        DECISION,
        json!(identifier(&id)?),
    )
    .await
}
