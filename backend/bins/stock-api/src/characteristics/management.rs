//! Je réserve la gestion des caractéristiques aux responsables du stock et
//! administrateurs. Les mutations et leur audit partagent un seul commit, avec
//! verrou de la valeur existante avant toute vérification de version.

use super::{ApiError, SUMMARY, auth};
use axum::{
    Extension, Json,
    extract::{Path, rejection::JsonRejection},
    http::{HeaderMap, StatusCode},
};
use platform::Context;
use serde::Deserialize;
use serde_json::{Value, json};
use sqlx::{PgConnection, Postgres, Transaction};
use uuid::Uuid;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Create {
    label: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub(super) struct Update {
    label: String,
    expected_version: i32,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub(super) struct Archive {
    expected_version: i32,
    reason: Option<String>,
}

/// Le formulaire de restauration existant n'envoie que le motif. Le verrou et
/// la vérification d'état restent obligatoires pour arbitrer deux confirmations.
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Restore {
    reason: Option<String>,
}

/// L'utilisateur est issu uniquement de la session authentifiée du formulaire.
async fn manager(ctx: &Context, headers: &HeaderMap) -> Result<Uuid, ApiError> {
    let actor = auth::user(ctx, headers, true).await?;
    if !actor
        .roles
        .iter()
        .any(|r| matches!(r.as_str(), "ADMIN" | "STOCK_MANAGER"))
    {
        return Err(ApiError::Forbidden);
    }
    Ok(actor.id)
}

/// Je compacte les espaces visibles sans perdre les accents saisis par l'entreprise.
fn label(raw: &str) -> Result<String, ApiError> {
    let value = raw.split_whitespace().collect::<Vec<_>>().join(" ");
    if raw.chars().any(char::is_control) || !(1..=80).contains(&value.encode_utf16().count()) {
        return Err(ApiError::Invalid);
    }
    Ok(value)
}

/// Le contrat rend le motif facultatif. En son absence, j'inscris l'action
/// effectuée dans l'éditeur sans attribuer d'explication fictive à l'opérateur.
fn reason<'a>(input: Option<&'a str>, fallback: &'static str) -> Result<&'a str, ApiError> {
    let raw = input.unwrap_or_default();
    if raw.chars().any(char::is_control) || raw.trim().encode_utf16().count() > 240 {
        return Err(ApiError::Invalid);
    }
    Ok(if raw.trim().is_empty() {
        fallback
    } else {
        raw.trim()
    })
}

/// La contrainte unique protège les saisies concurrentes, restauration comprise.
fn write_error(error: sqlx::Error) -> ApiError {
    if let sqlx::Error::Database(cause) = &error {
        if cause.is_unique_violation() {
            return ApiError::Conflict(
                "CHARACTERISTIC_DUPLICATE",
                "Une caractéristique active porte déjà ce libellé.",
            );
        }
        if cause.code().as_deref() == Some("23514") {
            return ApiError::Invalid;
        }
    }
    error.into()
}

/// La réponse et les deux états de l'audit reposent sur la même projection.
async fn summary(db: &mut PgConnection, id: Uuid) -> Result<Value, ApiError> {
    sqlx::query_scalar(&format!("{SUMMARY} WHERE c.id=$1"))
        .bind(id)
        .fetch_optional(db)
        .await?
        .ok_or(ApiError::Missing("CHARACTERISTIC_NOT_FOUND"))
}

/// Je relis la fiche après l'attente du verrou. Une caractéristique retirée
/// doit être restaurée avant de pouvoir être renommée ou réutilisée.
async fn lock(
    db: &mut PgConnection,
    raw: &str,
    version: Option<i32>,
) -> Result<(Uuid, Value), ApiError> {
    let id = Uuid::parse_str(raw).map_err(|_| ApiError::Invalid)?;
    if id.is_nil() || version.is_some_and(|v| v < 1) {
        return Err(ApiError::Invalid);
    }
    sqlx::query("SELECT id FROM public.pallet_characteristics WHERE id=$1 FOR UPDATE")
        .bind(id)
        .fetch_optional(&mut *db)
        .await?
        .ok_or(ApiError::Missing("CHARACTERISTIC_NOT_FOUND"))?;
    let before = summary(db, id).await?;
    if let Some(expected) = version {
        if before["version"] != expected {
            return Err(ApiError::Conflict(
                "CHARACTERISTIC_VERSION_CONFLICT",
                "Cette caractéristique a changé. Rechargez la liste.",
            ));
        }
        if !before["archivedAt"].is_null() {
            return Err(ApiError::Conflict(
                "CHARACTERISTIC_ARCHIVED",
                "Cette caractéristique est déjà archivée.",
            ));
        }
    } else if before["archivedAt"].is_null() {
        return Err(ApiError::Invalid);
    }
    Ok((id, before))
}

/// Une mutation qui n'a plus de responsable autorisé est intégralement annulée.
async fn finish(
    mut tx: Transaction<'_, Postgres>,
    actor: Uuid,
    id: Uuid,
    operation: &str,
    before: Value,
    reason: Option<&str>,
) -> Result<Json<Value>, ApiError> {
    let after = summary(&mut tx, id).await?;
    let details = json!({"before":before,"after":after,"reason":reason});
    let event=sqlx::query_scalar::<_,Uuid>(
        "INSERT INTO public.audit_events(actor_id,operation,subject_id,details)
         SELECT id,$2,$3,$4 FROM public.accounts
         WHERE active AND roles && ARRAY['ADMIN','STOCK_MANAGER'] AND id=$1 FOR SHARE RETURNING event_id"
    ).bind(actor).bind(operation).bind(id).bind(details)
        .fetch_optional(&mut *tx).await?.ok_or(ApiError::Forbidden)?;
    tx.commit().await?;
    Ok(Json(json!({"characteristic":after,"auditLogId":event})))
}

/// Je crée une caractéristique libre même sans stock ni unité préexistante.
pub(super) async fn create(
    Extension(ctx): Extension<Context>,
    headers: HeaderMap,
    body: Result<Json<Create>, JsonRejection>,
) -> Result<(StatusCode, Json<Value>), ApiError> {
    let actor = manager(&ctx, &headers).await?;
    let value = label(&body.map_err(|_| ApiError::Invalid)?.0.label)?;
    let mut tx = ctx.db.begin().await?;
    let id = sqlx::query_scalar(
        "INSERT INTO public.pallet_characteristics(label) VALUES($1) RETURNING id",
    )
    .bind(value)
    .fetch_one(&mut *tx)
    .await
    .map_err(write_error)?;
    let result = finish(
        tx,
        actor,
        id,
        "PALLET_CHARACTERISTIC_CREATED",
        Value::Null,
        None,
    )
    .await?;
    Ok((StatusCode::CREATED, result))
}

/// Un renommage conserve les attributions et leurs identifiants stables.
pub(super) async fn update(
    Extension(ctx): Extension<Context>,
    headers: HeaderMap,
    Path(raw): Path<String>,
    body: Result<Json<Update>, JsonRejection>,
) -> Result<Json<Value>, ApiError> {
    let actor = manager(&ctx, &headers).await?;
    let request = body.map_err(|_| ApiError::Invalid)?.0;
    let value = label(&request.label)?;
    let mut tx = ctx.db.begin().await?;
    let (id, before) = lock(&mut tx, &raw, Some(request.expected_version)).await?;
    sqlx::query("UPDATE public.pallet_characteristics SET label=$2,version=version+1,updated_at=now() WHERE id=$1")
        .bind(id).bind(value).execute(&mut *tx).await.map_err(write_error)?;
    finish(tx, actor, id, "PALLET_CHARACTERISTIC_UPDATED", before, None).await
}

/// Je retire la valeur des choix de réception sans effacer les anciens liens.
pub(super) async fn archive(
    Extension(ctx): Extension<Context>,
    headers: HeaderMap,
    Path(raw): Path<String>,
    body: Result<Json<Archive>, JsonRejection>,
) -> Result<Json<Value>, ApiError> {
    let actor = manager(&ctx, &headers).await?;
    let request = body.map_err(|_| ApiError::Invalid)?.0;
    let reason = reason(
        request.reason.as_deref(),
        "Archivage depuis l’éditeur de caractéristiques",
    )?;
    let mut tx = ctx.db.begin().await?;
    let (id, before) = lock(&mut tx, &raw, Some(request.expected_version)).await?;
    sqlx::query(
        "UPDATE public.pallet_characteristics SET archived_at=now(),archived_by=$2,
        archive_reason=$3,version=version+1,updated_at=now() WHERE id=$1",
    )
    .bind(id)
    .bind(actor)
    .bind(reason)
    .execute(&mut *tx)
    .await
    .map_err(write_error)?;
    finish(
        tx,
        actor,
        id,
        "PALLET_CHARACTERISTIC_ARCHIVED",
        before,
        Some(reason),
    )
    .await
}

/// La restauration échoue si une autre valeur active a repris le libellé.
pub(super) async fn restore(
    Extension(ctx): Extension<Context>,
    headers: HeaderMap,
    Path(raw): Path<String>,
    body: Result<Json<Restore>, JsonRejection>,
) -> Result<(StatusCode, Json<Value>), ApiError> {
    let actor = manager(&ctx, &headers).await?;
    let request = body.map_err(|_| ApiError::Invalid)?.0;
    let reason = reason(
        request.reason.as_deref(),
        "Restauration depuis l’éditeur de caractéristiques",
    )?;
    let mut tx = ctx.db.begin().await?;
    let (id, before) = lock(&mut tx, &raw, None).await?;
    sqlx::query(
        "UPDATE public.pallet_characteristics SET archived_at=NULL,archived_by=NULL,
        archive_reason=NULL,version=version+1,updated_at=now() WHERE id=$1",
    )
    .bind(id)
    .execute(&mut *tx)
    .await
    .map_err(write_error)?;
    let result = finish(
        tx,
        actor,
        id,
        "PALLET_CHARACTERISTIC_RESTORED",
        before,
        Some(reason),
    )
    .await?;
    Ok((StatusCode::CREATED, result))
}
