//! Je propose un aperçu puis une confirmation distincte, réservés à l'auteur
//! administrateur. Les lignes du fichier ne touchent au stock qu'après une
//! seconde validation du catalogue, des emplacements et du contenu de l'aperçu.
pub(crate) mod csv;
mod rows;

use crate::{
    ApiError, auth,
    operations::{self, Body, Created},
};
use axum::{
    Extension, Json, Router,
    extract::{DefaultBodyLimit, Path},
    http::{HeaderMap, StatusCode},
    routing::{get, post},
};
use platform::Context;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use sqlx::{PgConnection, Row};
use std::collections::BTreeMap;
use uuid::Uuid;

const ADMIN: &[&str] = &["ADMIN"];
type Read = Result<Json<Value>, ApiError>;

/// La limite précise porte sur le texte décodé. Les guillemets et retours
/// à la ligne prennent parfois deux octets dans l'enveloppe JSON du fichier.
pub fn routes() -> Router {
    Router::new()
        .route("/imports", get(list))
        .route("/imports/{id}", get(detail))
        .route(
            "/imports/preview",
            post(preview).layer(DefaultBodyLimit::max(512 * 1024)),
        )
        .route("/imports/{id}/commit", post(commit))
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Input {
    kind: String,
    csv: String,
    source_name: String,
    reason: String,
    site_id: Option<Uuid>,
    mapping: Option<BTreeMap<String, String>>,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Commit {
    expected_version: i32,
    file_hash: String,
}

pub(crate) fn invalid(message: &'static str) -> ApiError {
    ApiError::Access(StatusCode::BAD_REQUEST, "IMPORT_INVALID", message)
}
fn stale() -> ApiError {
    ApiError::Conflict(
        "IMPORT_STALE",
        "L’aperçu, le catalogue ou le quai a changé. Relancez l’aperçu et vérifiez le rapport avant de confirmer.",
    )
}

/// L'empreinte inclut les colonnes réellement utilisées. Deux associations
/// différentes d'un même fichier ne représentent pas la même reprise.
fn digest(value: &Value) -> String {
    format!("{:x}", Sha256::digest(value.to_string().as_bytes()))
}
fn totals(report: &Value) -> Value {
    let rows = report.as_array().map(Vec::as_slice).unwrap_or_default();
    let count = |status: &str| rows.iter().filter(|row| row["status"] == status).count();
    json!({"rows":rows.len(),"ready":count("READY"),"errors":count("ERROR"),"applied":count("APPLIED"),"existing":count("EXISTING")})
}

/// Le fichier d'origine et le contexte interne ne sont jamais renvoyés dans
/// la liste. Chaque ligne visible reste exactement celle examinée par l'auteur.
const JOB: &str = r#"SELECT jsonb_build_object(
    'id',id,'instanceId',instance_id,'version',version,'kind',kind,'sourceName',source_name,'fileHash',file_hash,
    'status',status,'expiresAt',expires_at,'createdAt',created_at,'rows',report,
    'canCommit',status='READY' AND expires_at>clock_timestamp()) FROM public.import_jobs
    WHERE actor_id=$1 AND instance_id=$2"#;

async fn read(
    db: &mut PgConnection,
    actor: Uuid,
    instance: Uuid,
    id: Uuid,
) -> Result<Value, ApiError> {
    let mut value = sqlx::query_scalar::<_, Value>(&format!("{JOB} AND id=$3"))
        .bind(actor)
        .bind(instance)
        .bind(id)
        .fetch_optional(db)
        .await?
        .ok_or(ApiError::Missing("IMPORT_NOT_FOUND"))?;
    value["totals"] = totals(&value["rows"]);
    Ok(value)
}
async fn reader(ctx: &Context, headers: &HeaderMap) -> Result<Uuid, ApiError> {
    let actor = auth::user(ctx, headers, false).await?;
    if actor.role != "ADMIN" {
        return Err(ApiError::Forbidden);
    }
    Ok(actor.id)
}

/// J'affiche au plus les cinquante derniers lots de ce compte.
async fn list(Extension(ctx): Extension<Context>, headers: HeaderMap) -> Read {
    let actor = reader(&ctx, &headers).await?;
    let mut values =
        sqlx::query_scalar::<_, Value>(&format!("{JOB} ORDER BY created_at DESC,id LIMIT 50"))
            .bind(actor)
            .bind(ctx.identity.id)
            .fetch_all(&ctx.db)
            .await?;
    for job in &mut values {
        job["totals"] = totals(&job["rows"]);
    }
    Ok(Json(Value::Array(values)))
}
async fn detail(
    Extension(ctx): Extension<Context>,
    headers: HeaderMap,
    Path(id): Path<String>,
) -> Read {
    let actor = reader(&ctx, &headers).await?;
    let mut db = ctx.db.acquire().await?;
    Ok(Json(
        read(
            &mut db,
            actor,
            ctx.identity.id,
            Uuid::parse_str(&id).map_err(|_| ApiError::Invalid)?,
        )
        .await?,
    ))
}

/// Aucune allocation de numéro, même pour un aperçu entièrement valide.
/// Seuls le rapport consultable et son événement sont mémorisés.
async fn preview(
    Extension(ctx): Extension<Context>,
    headers: HeaderMap,
    body: Body<Input>,
) -> Created {
    let actor = operations::operator(&ctx, &headers, ADMIN).await?;
    let mut input = body
        .map_err(|_| invalid("Vérifiez le type de données et la taille du fichier CSV."))?
        .0;
    input.source_name = operations::text(&input.source_name, 1, 80)?.to_string();
    input.reason = operations::text(&input.reason, 1, 240)?.to_string();
    let mut tx = ctx.db.begin().await?;
    sqlx::query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ")
        .execute(&mut *tx)
        .await?;
    operations::authorize(&mut tx, actor, ADMIN).await?;
    let batch = rows::Batch::prepare(&mut tx, actor, &input).await?;
    let status = if batch.ready() { "READY" } else { "INVALID" };
    let payload = json!(input);
    let hash = digest(&payload);
    let job = Uuid::new_v4();
    sqlx::query("INSERT INTO public.import_jobs(id,actor_id,instance_id,kind,source_name,file_hash,context_hash,payload,report,status)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)")
        .bind(job).bind(actor).bind(ctx.identity.id).bind(&input.kind).bind(&input.source_name).bind(&hash)
        .bind(batch.fingerprint()).bind(payload).bind(json!(batch.report)).bind(status).execute(&mut *tx).await?;
    let result = read(&mut tx, actor, ctx.identity.id, job).await?;
    operations::audit(
        &mut tx,
        actor,
        "DATA_IMPORT_PREVIEWED",
        job,
        json!({"kind":input.kind,"sourceName":input.source_name,
        "totals":result["totals"],"fileHash":hash}),
    )
    .await?;
    tx.commit().await?;
    Ok((StatusCode::CREATED, Json(result)))
}

/// Deux postes peuvent soumettre le même lot ou la même référence métier.
/// Je sérialise les confirmations dans cette installation et je renvoie la
/// preuve du premier traitement si la réponse n'a pas atteint le navigateur.
async fn commit(
    Extension(ctx): Extension<Context>,
    headers: HeaderMap,
    Path(id): Path<String>,
    body: Body<Commit>,
) -> Created {
    let actor = operations::operator(&ctx, &headers, ADMIN).await?;
    let id = Uuid::parse_str(&id).map_err(|_| ApiError::Invalid)?;
    let input = body.map_err(|_| ApiError::Invalid)?.0;
    let mut tx = ctx.db.begin().await?;
    sqlx::query("SELECT pg_advisory_xact_lock(17430988,hashtext($1::uuid::text))")
        .bind(ctx.identity.id)
        .execute(&mut *tx)
        .await?;
    operations::authorize(&mut tx, actor, ADMIN).await?;
    let row = sqlx::query(
        "SELECT status,version,file_hash,context_hash,payload,expires_at<=clock_timestamp() expired
        FROM public.import_jobs WHERE id=$1 AND actor_id=$2 AND instance_id=$3 FOR UPDATE",
    )
    .bind(id)
    .bind(actor)
    .bind(ctx.identity.id)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or(ApiError::Missing("IMPORT_NOT_FOUND"))?;
    let status = row.try_get::<&str, _>("status")?;
    let version = row.try_get::<i32, _>("version")?;
    if row.try_get::<&str, _>("file_hash")? != input.file_hash {
        return Err(stale());
    }
    if status == "COMPLETED"
        && (input.expected_version == version || input.expected_version == version - 1)
    {
        return Ok((
            StatusCode::CREATED,
            Json(read(&mut tx, actor, ctx.identity.id, id).await?),
        ));
    }
    if status != "READY"
        || input.expected_version != version
        || row.try_get::<bool, _>("expired")?
    {
        return Err(stale());
    }
    let saved: Input =
        serde_json::from_value(row.try_get("payload")?).map_err(|_| ApiError::Unavailable)?;
    if digest(&json!(saved)) != input.file_hash {
        return Err(stale());
    }
    let batch = rows::Batch::prepare(&mut tx, actor, &saved).await?;
    if !batch.ready() || row.try_get::<&str, _>("context_hash")? != batch.fingerprint() {
        return Err(stale());
    }
    let report = batch.apply(&mut tx, actor, id, &saved).await?;
    let updated=sqlx::query("UPDATE public.import_jobs SET report=$2,status='COMPLETED',version=version+1,committed_at=clock_timestamp()
        WHERE id=$1 AND expires_at>clock_timestamp()").bind(id).bind(&report).execute(&mut *tx).await?;
    if updated.rows_affected() != 1 {
        return Err(stale());
    }
    operations::audit(
        &mut tx,
        actor,
        "DATA_IMPORT_COMPLETED",
        id,
        json!({"kind":saved.kind,"sourceName":saved.source_name,
        "fileHash":input.file_hash,"reason":saved.reason,"totals":totals(&report)}),
    )
    .await?;
    let result = read(&mut tx, actor, ctx.identity.id, id).await?;
    tx.commit().await?;
    Ok((StatusCode::CREATED, Json(result)))
}
