//! Je définis l’entreprise et ses adresses sans imposer de secteur d’activité.
//! Les codes de site et de zone sont stables car ils figurent sur les étiquettes.
use crate::{ApiError, auth};
use axum::{
    Extension, Json, Router,
    extract::{Path, rejection::JsonRejection},
    http::{HeaderMap, StatusCode},
    routing::{get, post},
};
use platform::Context;
use serde::Deserialize;
use serde_json::{Value, json};
use sqlx::{PgConnection, Postgres, Transaction};
use uuid::Uuid;

pub fn routes() -> Router {
    Router::new()
        .route("/imports/activation-evidence", get(evidence))
        .route("/installation", get(read).put(rename))
        .route("/installation/sites", post(site))
        .route("/installation/sites/{id}/zones", post(zone))
}

/// Le guide d'ouverture ne peut valider l'essai qu'avec un mouvement postérieur
/// à la relecture d'une étiquette de la même palette. Un scan de consultation ou
/// une simple création de stock de démonstration ne suffisent jamais.
async fn evidence(
    Extension(ctx): Extension<Context>,
    headers: HeaderMap,
) -> Result<Json<Value>, ApiError> {
    if auth::user(&ctx, &headers, false).await?.role != "ADMIN" {
        return Err(ApiError::Forbidden);
    }
    let result = sqlx::query_scalar(
        "WITH prints AS (
           SELECT p.id,j.completed_at AS happened_at,
                  j.verified_code=p.code AND a.details->>'scannedCode'=p.code AS checked
           FROM public.label_print_jobs j JOIN public.pallets p ON p.id=j.pallet_id
           JOIN public.audit_events a ON a.subject_id=p.id AND a.actor_id=j.completed_by
             AND a.operation='LABEL_PRINTED' AND a.details->>'jobId'=j.id::text
           WHERE j.status='PRINTED' AND j.target_code=p.code
       )
       SELECT jsonb_build_object(
          'firstPallet',EXISTS(SELECT FROM public.pallets),
          'printedLabel',EXISTS(SELECT FROM prints),
          'verifiedScan',EXISTS(SELECT FROM prints WHERE checked),
          'confirmedMovement',EXISTS(SELECT FROM public.movements WHERE kind='MOVE'),
          'complete',EXISTS(SELECT FROM prints f JOIN public.movements m ON m.pallet_id=f.id
              WHERE f.checked AND m.kind='MOVE' AND m.happened_at>f.happened_at))",
    )
    .fetch_one(&ctx.db)
    .await?;
    Ok(Json(result))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Settings {
    company_name: String,
    expected_version: i32,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Place {
    code: String,
    name: String,
}

/// Je conserve les accents des libellés, mais jamais un retour à la ligne sur une étiquette.
fn label(value: &str) -> Result<&str, ApiError> {
    let trimmed = value.trim();
    if trimmed.is_empty()
        || trimmed.encode_utf16().count() > 160
        || value.chars().any(char::is_control)
    {
        return Err(ApiError::Invalid);
    }
    Ok(trimmed)
}

/// Je lis l'arbre en une seule requête, y compris les sites sans zone et une installation vide.
async fn snapshot(db: &mut PgConnection) -> Result<Json<Value>, ApiError> {
    let data=sqlx::query_scalar(
      "SELECT jsonb_build_object('instanceId',i.installation_id,
          'companyName',c.company_name,'version',c.version,'outboundPolicyEnabled',true,
          'sites',coalesce((SELECT jsonb_agg(jsonb_build_object('id',s.id,'code',s.code,'name',s.name,
             'zones',coalesce((SELECT jsonb_agg(jsonb_build_object('id',z.id,'code',z.code,'name',z.name)
                 ORDER BY z.code) FROM public.zones z WHERE z.site_id=s.id),'[]'::jsonb))
             ORDER BY s.code) FROM public.sites s),'[]'::jsonb))
       FROM public.donj_identity i CROSS JOIN public.company_settings c")
       .fetch_one(db).await?;
    Ok(Json(data))
}

async fn read(
    Extension(ctx): Extension<Context>,
    headers: HeaderMap,
) -> Result<Json<Value>, ApiError> {
    auth::user(&ctx, &headers, false).await?;
    snapshot(&mut *ctx.db.acquire().await?).await
}

/// Je contrôle l'accès avant d'acquérir la connexion d'écriture. La vérification finale
/// dans la requête d'audit empêche de valider après la désactivation du compte.
async fn administrator(ctx: &Context, headers: &HeaderMap) -> Result<Uuid, ApiError> {
    let actor = auth::user(ctx, headers, true).await?;
    if actor.role != "ADMIN" {
        return Err(ApiError::Forbidden);
    }
    Ok(actor.id)
}

/// L'administrateur reçoit la configuration exacte de sa transaction. Sans trace
/// nominative ou en cas d'erreur, je ne publie aucune partie de la modification.
async fn finish(
    mut tx: Transaction<'_, Postgres>,
    actor: Uuid,
    operation: &str,
    subject: Uuid,
    details: Value,
) -> Result<Json<Value>, ApiError> {
    let result = sqlx::query(
        "INSERT INTO public.audit_events(actor_id,operation,subject_id,details)
        SELECT id,$2,$3,$4 FROM public.accounts WHERE active AND role='ADMIN' AND id=$1",
    )
    .bind(actor)
    .bind(operation)
    .bind(subject)
    .bind(details)
    .execute(&mut *tx)
    .await?;
    if result.rows_affected() != 1 {
        return Err(ApiError::Forbidden);
    }
    let view = snapshot(&mut tx).await?;
    tx.commit().await?;
    Ok(view)
}

/// La ligne existe dès l'installation, même pour la version zéro. Deux onglets
/// ne peuvent donc pas attribuer simultanément le premier nom à l'entreprise.
async fn rename(
    Extension(ctx): Extension<Context>,
    headers: HeaderMap,
    body: Result<Json<Settings>, JsonRejection>,
) -> Result<Json<Value>, ApiError> {
    let actor = administrator(&ctx, &headers).await?;
    let input = body.map_err(|_| ApiError::Invalid)?.0;
    let name = label(&input.company_name)?;
    if input.expected_version < 0 {
        return Err(ApiError::Invalid);
    }
    let mut tx = ctx.db.begin().await?;
    let previous=sqlx::query_scalar::<_,Option<String>>(
        "SELECT company_name FROM public.company_settings WHERE singleton AND version=$1 FOR UPDATE")
        .bind(input.expected_version).fetch_optional(&mut *tx).await?
        .ok_or(ApiError::Conflict("INSTALLATION_CHANGED","La configuration a changé. Rechargez la page."))?;
    sqlx::query(
        "UPDATE public.company_settings SET company_name=$1,version=version+1 WHERE singleton",
    )
    .bind(name)
    .execute(&mut *tx)
    .await?;
    finish(
        tx,
        actor,
        "INSTALLATION_UPDATED",
        ctx.identity.id,
        json!({"previous":previous,"companyName":name}),
    )
    .await
}

/// Une zone appartient toujours au site choisi. Deux bâtiments peuvent utiliser
/// le même code de zone, mais un doublon dans un même bâtiment est refusé.
async fn create(
    ctx: &Context,
    headers: &HeaderMap,
    site: Option<Uuid>,
    body: Result<Json<Place>, JsonRejection>,
) -> Result<(StatusCode, Json<Value>), ApiError> {
    let actor = administrator(ctx, headers).await?;
    let input = body.map_err(|_| ApiError::Invalid)?.0;
    let code = label(&input.code)?.to_ascii_uppercase();
    let name = label(&input.name)?;
    if code.len() > 20 || !code.bytes().all(|c| c.is_ascii_alphanumeric()) {
        return Err(ApiError::Invalid);
    }
    let mut tx = ctx.db.begin().await?;
    let (operation, inserted) = match site {
        Some(id) => (
            "ZONE_CREATED",
            sqlx::query_scalar::<_, Uuid>(
                "INSERT INTO public.zones(site_id,code,name) VALUES($1,$2,$3) RETURNING id",
            )
            .bind(id)
            .bind(&code)
            .bind(name)
            .fetch_one(&mut *tx)
            .await,
        ),
        None => (
            "SITE_CREATED",
            sqlx::query_scalar::<_, Uuid>(
                "INSERT INTO public.sites(code,name) VALUES($1,$2) RETURNING id",
            )
            .bind(&code)
            .bind(name)
            .fetch_one(&mut *tx)
            .await,
        ),
    };
    let id = match inserted {
        Err(sqlx::Error::Database(e)) if e.is_unique_violation() => {
            return Err(ApiError::Conflict(
                "DUPLICATE_CODE",
                "Ce code existe déjà dans ce périmètre.",
            ));
        }
        Err(sqlx::Error::Database(e)) if e.is_foreign_key_violation() => {
            return Err(ApiError::Missing("SITE_NOT_FOUND"));
        }
        result => result?,
    };
    let data = finish(
        tx,
        actor,
        operation,
        id,
        json!({"siteId":site,"code":code,"name":name}),
    )
    .await?;
    Ok((StatusCode::CREATED, data))
}

async fn site(
    Extension(ctx): Extension<Context>,
    headers: HeaderMap,
    body: Result<Json<Place>, JsonRejection>,
) -> Result<(StatusCode, Json<Value>), ApiError> {
    create(&ctx, &headers, None, body).await
}

async fn zone(
    Extension(ctx): Extension<Context>,
    Path(id): Path<String>,
    headers: HeaderMap,
    body: Result<Json<Place>, JsonRejection>,
) -> Result<(StatusCode, Json<Value>), ApiError> {
    create(
        &ctx,
        &headers,
        Some(id.parse().map_err(|_| ApiError::Invalid)?),
        body,
    )
    .await
}
