//! Je rends les données métier à leur entreprise sous forme de fichier privé.
//! Les rôles, la propriété du fichier et sa durée de disponibilité sont
//! contrôlés par le serveur à chaque étape, même pour une ancienne adresse.
pub(crate) mod archive;
mod package;
mod selection;
use crate::{
    ApiError, auth,
    operations::{self, Body, Created, MANAGERS},
};
use axum::{
    Extension, Json, Router,
    extract::Path,
    http::{HeaderMap, StatusCode, header},
    response::{IntoResponse, Response},
    routing::get,
};
use platform::Context;
use serde::Deserialize;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use sqlx::{PgConnection, Row};
use uuid::Uuid;

pub fn routes() -> Router {
    Router::new()
        .route("/exports", get(list).post(create))
        .route("/exports/{id}/download", get(download))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Request {
    idempotency_key: Uuid,
}

/// La liste ne contient jamais les octets du stock. Le serveur fixe les
/// dates pour éviter de dépendre de l'heure du poste dans l'entrepôt.
const JOB:&str="SELECT jsonb_build_object('id',id,'format','RACKPRO_BUSINESS_JSON_V2',
    'status',CASE WHEN expires_at<=clock_timestamp() OR payload IS NULL THEN 'EXPIRED' ELSE 'READY' END,
    'createdAt',created_at,'expiresAt',expires_at,'byteLength',byte_length,'sha256',sha256,'rowCounts',row_counts)
    FROM public.business_export_jobs WHERE actor_id=$1";

async fn list(
    Extension(ctx): Extension<Context>,
    headers: HeaderMap,
) -> Result<Json<Vec<Value>>, ApiError> {
    let actor = auth::user(&ctx, &headers, false).await?.id;
    let mut tx = ctx.db.begin().await?;
    operations::authorize(&mut tx, actor, MANAGERS).await?;
    let rows = sqlx::query_scalar(&format!("{JOB} ORDER BY created_at DESC,id LIMIT 20"))
        .bind(actor)
        .fetch_all(&mut *tx)
        .await?;
    tx.commit().await?;
    Ok(Json(rows))
}

async fn job(db: &mut PgConnection, actor: Uuid, id: Uuid) -> Result<Option<Value>, ApiError> {
    Ok(sqlx::query_scalar(&format!("{JOB} AND id=$2"))
        .bind(actor)
        .bind(id)
        .fetch_optional(db)
        .await?)
}

/// Si une autre transaction a pris une des cinq places pendant la lecture,
/// je recommence avec une vue neuve. Le même identifiant redonne le résultat
/// initial, y compris si le navigateur n'a jamais reçu la première réponse.
async fn create(
    Extension(ctx): Extension<Context>,
    headers: HeaderMap,
    body: Body<Request>,
) -> Created {
    let actor = operations::operator(&ctx, &headers, MANAGERS).await?;
    let id = body.map_err(|_| ApiError::Invalid)?.0.idempotency_key;
    if id.get_version_num() != 4 || id.get_variant() != uuid::Variant::RFC4122 {
        return Err(ApiError::Invalid);
    }
    for _ in 0..3 {
        if let Some(result) = attempt(&ctx, actor, id).await? {
            return Ok((StatusCode::CREATED, Json(result)));
        }
    }
    Err(ApiError::Conflict(
        "EXPORT_BUSY",
        "Une autre demande vient de terminer. Réessayez la même demande.",
    ))
}

/// Je limite la reprise aux collisions de place ou d'identifiant. Une panne
/// de base ne doit jamais provoquer une relance non contrôlée.
fn retry(error: &sqlx::Error) -> bool {
    matches!(
        error.as_database_error().and_then(|e| e.code()).as_deref(),
        Some("40001" | "23505")
    )
}

async fn attempt(ctx: &Context, actor: Uuid, id: Uuid) -> Result<Option<Value>, ApiError> {
    let mut tx = ctx.db.begin().await?;
    sqlx::query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ")
        .execute(&mut *tx)
        .await?;
    sqlx::query("SET LOCAL statement_timeout='10s'")
        .execute(&mut *tx)
        .await?;
    operations::authorize(&mut tx, actor, MANAGERS).await?;
    if let Some(data) = job(&mut tx, actor, id).await? {
        return Ok(Some(data));
    }
    let taken: bool =
        sqlx::query_scalar("SELECT EXISTS(SELECT FROM public.business_export_jobs WHERE id=$1)")
            .bind(id)
            .fetch_one(&mut *tx)
            .await?;
    if taken {
        return Err(operations::duplicate());
    }
    // La preuve reste consultable après péremption. On libère uniquement
    // les octets devenus inutilisables, sans effacer le journal métier.
    match sqlx::query("UPDATE public.business_export_jobs SET payload=NULL WHERE payload IS NOT NULL AND expires_at<=clock_timestamp()")
        .execute(&mut *tx).await{
        Err(e) if retry(&e)=>return Ok(None),
        result=>{result?;}
    }
    let slot=sqlx::query_scalar::<_,i16>("SELECT n::smallint FROM generate_series(1,5) n
         WHERE NOT EXISTS(SELECT FROM public.business_export_jobs WHERE actor_id=$1 AND payload IS NOT NULL AND slot=n)
         ORDER BY n LIMIT 1").bind(actor).fetch_optional(&mut *tx).await?
         .ok_or(ApiError::Conflict("EXPORT_LIMIT_REACHED","Cinq fichiers sont encore disponibles. Téléchargez un fichier existant ou attendez la prochaine expiration."))?;
    let data = package::snapshot(&mut tx, ctx.identity.id).await?;
    let hash = format!("{:x}", Sha256::digest(data.payload.as_bytes()));
    let size = data.payload.len() as i32;
    let stored=sqlx::query("INSERT INTO public.business_export_jobs(id,actor_id,slot,payload,byte_length,sha256,row_counts)
        VALUES($1,$2,$3,$4,$5,$6,$7)").bind(id).bind(actor).bind(slot).bind(data.payload.as_bytes())
        .bind(size).bind(&hash).bind(&data.counts).execute(&mut *tx).await;
    if let Err(e) = stored {
        if retry(&e) {
            return Ok(None);
        }
        return Err(e.into());
    }
    operations::audit(
        &mut tx,
        actor,
        "BUSINESS_EXPORT_CREATED",
        id,
        json!({
        "sha256":hash,"byteLength":size,"rowCounts":data.counts}),
    )
    .await?;
    let result = job(&mut tx, actor, id)
        .await?
        .ok_or(ApiError::Unavailable)?;
    tx.commit().await?;
    Ok(Some(result))
}

/// Les octets sont ceux qui ont produit l'empreinte, sans nouvelle conversion
/// JSON. Je confirme l'audit avant de transmettre le premier octet.
async fn download(
    Extension(ctx): Extension<Context>,
    headers: HeaderMap,
    Path(id): Path<String>,
) -> Result<Response, ApiError> {
    let actor = auth::user(&ctx, &headers, false).await?.id;
    let id = Uuid::parse_str(&id).map_err(|_| ApiError::Invalid)?;
    let mut tx = ctx.db.begin().await?;
    operations::authorize(&mut tx, actor, MANAGERS).await?;
    // Je rapproche l'empreinte du fichier de la preuve immuable. Remplacer
    // ensemble les octets et leur empreinte ne peut pas masquer une altération.
    let row=sqlx::query("SELECT CASE WHEN expires_at>clock_timestamp() THEN payload END content,sha256,
        EXISTS(SELECT FROM public.audit_events a WHERE a.actor_id=j.actor_id AND a.subject_id=j.id
          AND a.operation='BUSINESS_EXPORT_CREATED' AND a.details->>'sha256'=j.sha256
          AND a.details->>'byteLength'=j.byte_length::text AND a.details->'rowCounts'=j.row_counts) AS verified
        FROM public.business_export_jobs j WHERE actor_id=$1 AND id=$2")
        .bind(actor).bind(id).fetch_optional(&mut *tx).await?.ok_or(ApiError::Missing("EXPORT_NOT_FOUND"))?;
    let content = row
        .try_get::<Option<Vec<u8>>, _>("content")?
        .ok_or(ApiError::Access(
            StatusCode::GONE,
            "EXPORT_EXPIRED",
            "Ce fichier a expiré. Préparez une nouvelle demande.",
        ))?;
    let hash = row.try_get::<&str, _>("sha256")?;
    if !row.try_get::<bool, _>("verified")? || format!("{:x}", Sha256::digest(&content)) != hash {
        return Err(ApiError::Access(
            StatusCode::CONFLICT,
            "EXPORT_INTEGRITY_FAILED",
            "Le fichier ne correspond plus à la preuve de création. Prévenez votre administrateur.",
        ));
    }
    operations::audit(
        &mut tx,
        actor,
        "BUSINESS_EXPORT_DOWNLOADED",
        id,
        json!({"sha256":hash}),
    )
    .await?;
    tx.commit().await?;
    Ok((
        [
            (header::CONTENT_TYPE, "application/json; charset=utf-8"),
            (header::CACHE_CONTROL, "no-store"),
            (
                header::CONTENT_DISPOSITION,
                "attachment; filename=\"rackpro-business-v2.json\"",
            ),
            (header::X_CONTENT_TYPE_OPTIONS, "nosniff"),
        ],
        content,
    )
        .into_response())
}
