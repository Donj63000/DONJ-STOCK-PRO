//! L'administrateur confirme son mot de passe à chaque changement d'accès.
//! Je crée une identité par logiciel et j'affiche son secret une seule fois.
//! Une rotation garde les droits, la date d'expiration et les quotas d'origine.
use super::access::generate;
use crate::{
    ApiError, auth,
    operations::{self, Body, Created},
};
use axum::{
    Extension, Json, Router,
    extract::{Path, Query, rejection::QueryRejection},
    http::{HeaderMap, StatusCode},
    routing::{get, post},
};
use platform::Context;
use ring::hmac;
use serde::Deserialize;
use serde_json::{Value, json};
use sqlx::{
    PgConnection, Row,
    types::chrono::{DateTime, Utc},
};
use std::sync::Arc;
use tokio::sync::Semaphore;
use uuid::Uuid;

const PERMISSIONS: &[&str] = &[
    "health:read",
    "stock:read",
    "stock:write",
    "stock:correct",
    "sync:read",
];

/// Le contrôle du mot de passe est limité en fréquence et en mémoire.
pub(super) fn routes(secret: Arc<hmac::Key>) -> Router {
    Router::new()
        .route("/clients", get(list).post(create))
        .route("/keys/{id}/rotate", post(rotate))
        .route("/keys/{id}/revoke", post(revoke))
        .layer(Extension(secret))
        .layer(Extension(auth::Gate::new(Arc::new(Semaphore::new(2)))))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Page {
    page: Option<i32>,
}

/// La projection ne sélectionne ni le secret ni son empreinte. Je conserve
/// la date de révocation afin de rapprocher les anciennes opérations.
async fn list(
    Extension(ctx): Extension<Context>,
    headers: HeaderMap,
    query: Result<Query<Page>, QueryRejection>,
) -> Result<Json<Value>, ApiError> {
    let page = query.map_err(|_| ApiError::Invalid)?.0.page.unwrap_or(1);
    if !(1..=100_000).contains(&page) {
        return Err(ApiError::Invalid);
    }
    let mut tx = operations::reading(&ctx, &headers, &["ADMIN"]).await?;
    let result=sqlx::query_scalar("SELECT jsonb_build_object('total',(SELECT count(*) FROM public.integration_clients),
        'page',$1::integer,'items',coalesce(jsonb_agg(jsonb_build_object(
            'id',c.id::text,'name',c.name,'actorUserId',c.actor_id,'status',c.status,'rateLimitPerMinute',c.minute_limit,
            'dailyQuota',c.daily_quota,'keys',coalesce((SELECT jsonb_agg(jsonb_build_object(
                'id',k.id::text,'name',k.name,'status',CASE WHEN k.revoked_at IS NOT NULL THEN 'REVOKED'
                    WHEN k.expires_at<=statement_timestamp() THEN 'EXPIRED' ELSE 'ACTIVE' END,
                'scopes',k.scopes,'expiresAt',k.expires_at,'revokedAt',k.revoked_at,'createdAt',k.created_at) ORDER BY k.id DESC)
                FROM public.integration_keys k WHERE k.client_id=c.id),'[]'::jsonb)) ORDER BY c.id),'[]'::jsonb))
        FROM (SELECT * FROM public.integration_clients ORDER BY id LIMIT 50 OFFSET (($1::integer-1)*50)) c")
        .bind(page).fetch_one(&mut *tx).await?;
    tx.commit().await?;
    Ok(Json(result))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct NewClient {
    client_name: String,
    key_name: String,
    scopes: Vec<String>,
    rate_limit_per_minute: i32,
    daily_quota: i32,
    expires_in_days: i32,
    password: String,
    reason: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Decision {
    password: String,
    reason: String,
}

/// Le secret n'entre dans aucune demande rejouable et n'est jamais journalisé.
async fn issue(
    db: &mut PgConnection,
    secret: &hmac::Key,
    client: i64,
    label: &str,
    scopes: &[String],
    until: DateTime<Utc>,
) -> Result<(i64, Value), ApiError> {
    let (raw, prefix, digest) = generate(secret);
    let id = sqlx::query_scalar::<_, i64>(
        "INSERT INTO public.integration_keys(client_id,name,key_prefix,key_hash,scopes,expires_at)
        VALUES($1,$2,$3,$4,$5,$6) RETURNING id",
    )
    .bind(client)
    .bind(label)
    .bind(prefix)
    .bind(digest)
    .bind(scopes)
    .bind(until)
    .fetch_one(db)
    .await?;
    Ok((
        id,
        json!({"clientId":client.to_string(),"keyId":id.to_string(),"rawKey":raw}),
    ))
}

/// Le compte technique sans connexion partage les règles du stock. Les routes
/// externes imposent en plus la portée de la clé pour chaque opération.
async fn create(
    Extension(ctx): Extension<Context>,
    Extension(gate): Extension<auth::Gate>,
    Extension(secret): Extension<Arc<hmac::Key>>,
    headers: HeaderMap,
    body: Body<NewClient>,
) -> Created {
    let mut input = body.map_err(|_| ApiError::Invalid)?.0;
    let name = operations::text(&input.client_name, 1, 120)?;
    let label = operations::text(&input.key_name, 1, 120)?;
    let reason = operations::text(&input.reason, 3, 500)?;
    input.scopes.sort_unstable();
    if !(1..=5).contains(&input.scopes.len())
        || input.scopes.windows(2).any(|s| s[0] == s[1])
        || input
            .scopes
            .iter()
            .any(|scope| !PERMISSIONS.contains(&scope.as_str()))
        || !(60..=10_000).contains(&input.rate_limit_per_minute)
        || !(1..=10_000_000).contains(&input.daily_quota)
        || !(1..=365).contains(&input.expires_in_days)
    {
        return Err(ApiError::Invalid);
    }
    let (mut tx, admin) =
        auth::team::authorize(&ctx, &headers, &gate, input.password, true).await?;
    let actor = Uuid::new_v4();
    sqlx::query(
        "INSERT INTO public.accounts(id,username,display_name,roles,technical)
        VALUES($1,$2,$3,ARRAY['STOCK_MANAGER'],true)",
    )
    .bind(actor)
    .bind(format!("api-{}", actor.simple()))
    .bind(name.chars().take(100).collect::<String>())
    .execute(&mut *tx)
    .await?;
    let (client, until) = sqlx::query_as::<_, (i64, DateTime<Utc>)>(
        "INSERT INTO public.integration_clients(name,actor_id,minute_limit,daily_quota)
        VALUES($1,$2,$3,$4) ON CONFLICT DO NOTHING RETURNING id,created_at+make_interval(days=>$5)",
    )
    .bind(name)
    .bind(actor)
    .bind(input.rate_limit_per_minute)
    .bind(input.daily_quota)
    .bind(input.expires_in_days)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or(ApiError::Conflict(
        "INTEGRATION_CLIENT_EXISTS",
        "Ce raccordement existe déjà. Remplacez sa clé si nécessaire.",
    ))?;
    let (key, result) = issue(&mut tx, &secret, client, label, &input.scopes, until).await?;
    operations::audit(&mut tx,admin,"INTEGRATION_API_KEY_CREATED",actor,json!({
        "clientId":client.to_string(),"keyId":key.to_string(),"clientName":name,"keyName":label,"scopes":input.scopes,
        "rateLimitPerMinute":input.rate_limit_per_minute,"dailyQuota":input.daily_quota,"expiresAt":until,"reason":reason})).await?;
    tx.commit().await?;
    Ok((StatusCode::CREATED, Json(result)))
}

/// Je révoque avant de créer le remplaçant dans la même transaction. En cas
/// d'échec, la révocation elle-même disparaît. La révocation seule est idempotente.
async fn change(
    ctx: Context,
    headers: HeaderMap,
    gate: auth::Gate,
    id: String,
    body: Body<Decision>,
    secret: Option<Arc<hmac::Key>>,
) -> Created {
    let id = operations::positive(&id)?;
    let input = body.map_err(|_| ApiError::Invalid)?.0;
    let reason = operations::text(&input.reason, 3, 500)?;
    let (mut tx, admin) =
        auth::team::authorize(&ctx, &headers, &gate, input.password, true).await?;
    let row=sqlx::query("SELECT c.id,c.actor_id,k.name,k.expires_at,k.revoked_at IS NOT NULL revoked,k.scopes,
        c.status='ACTIVE' AND k.expires_at>clock_timestamp() usable
        FROM public.integration_clients c JOIN public.integration_keys k ON k.client_id=c.id WHERE k.id=$1 FOR UPDATE OF c,k")
        .bind(id).fetch_optional(&mut *tx).await?.ok_or(ApiError::Missing("INTEGRATION_KEY_NOT_FOUND"))?;
    let client: i64 = row.try_get("id")?;
    let actor: Uuid = row.try_get("actor_id")?;
    if row.try_get::<bool, _>("revoked")?
        || (secret.is_some() && !row.try_get::<bool, _>("usable")?)
    {
        if secret.is_none() {
            return Ok((StatusCode::CREATED, Json(json!({"revoked":true}))));
        }
        return Err(ApiError::Conflict(
            "INTEGRATION_KEY_INACTIVE",
            "La clé a expiré, a été révoquée ou son raccordement est suspendu.",
        ));
    }
    sqlx::query(
        "UPDATE public.integration_keys SET revoked_at=clock_timestamp(),revoked_by=$2 WHERE id=$1",
    )
    .bind(id)
    .bind(admin)
    .execute(&mut *tx)
    .await?;
    let scopes: Vec<String> = row.try_get("scopes")?;
    let (operation, key, result) = if let Some(secret) = secret {
        let (key, result) = issue(
            &mut tx,
            &secret,
            client,
            row.try_get("name")?,
            &scopes,
            row.try_get("expires_at")?,
        )
        .await?;
        ("INTEGRATION_API_KEY_ROTATED", key, result)
    } else {
        ("INTEGRATION_API_KEY_REVOKED", id, json!({"revoked":true}))
    };
    operations::audit(
        &mut tx,
        admin,
        operation,
        actor,
        json!({"clientId":client.to_string(),"previousKeyId":id.to_string(),
        "keyId":key.to_string(),"reason":reason,"scopes":scopes}),
    )
    .await?;
    tx.commit().await?;
    Ok((StatusCode::CREATED, Json(result)))
}

/// Seule cette route reçoit la matière nécessaire pour émettre une nouvelle clé.
async fn rotate(
    Extension(ctx): Extension<Context>,
    Extension(gate): Extension<auth::Gate>,
    Extension(secret): Extension<Arc<hmac::Key>>,
    headers: HeaderMap,
    Path(id): Path<String>,
    body: Body<Decision>,
) -> Created {
    change(ctx, headers, gate, id, body, Some(secret)).await
}

/// Je rends la clé inutilisable sans supprimer la preuve de ses opérations.
async fn revoke(
    Extension(ctx): Extension<Context>,
    Extension(gate): Extension<auth::Gate>,
    headers: HeaderMap,
    Path(id): Path<String>,
    body: Body<Decision>,
) -> Created {
    change(ctx, headers, gate, id, body, None).await
}
