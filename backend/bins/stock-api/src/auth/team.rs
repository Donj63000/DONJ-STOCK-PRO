//! Je gère le cycle des comptes nominatifs sans modifier les traces de stock.
//! La personne qui invite doit confirmer son identité. Le destinataire choisit
//! lui-même son mot de passe, au moyen d'un lien à usage unique.
mod enrollment;
mod links;
use super::{Gate, cookie, digest, user};
use crate::ApiError;
use argon2::{Argon2, PasswordHash, PasswordHasher, PasswordVerifier, password_hash::SaltString};
use axum::{
    Extension, Json, Router,
    extract::{
        Path, Query,
        rejection::{JsonRejection, QueryRejection},
    },
    http::{HeaderMap, StatusCode},
    routing::{get, patch, post},
};
use platform::Context;
use rand::rngs::OsRng;
use serde::Deserialize;
use serde_json::{Value, json};
use sqlx::{PgConnection, Postgres, Transaction};
use std::sync::Arc;
use tokio::sync::Semaphore;
use uuid::Uuid;

type Body<T> = Result<Json<T>, JsonRejection>;
type Tx = Transaction<'static, Postgres>;
type Created = Result<(StatusCode, Json<Value>), ApiError>;

/// Les validations de liens et les opérations administratives ont des quotas séparés.
/// Tous les calculs Argon2 partagent la capacité de calcul du serveur.
pub(super) fn routes(capacity: Arc<Semaphore>) -> Router {
    Router::new()
        .route("/users", get(list))
        .route("/users/invitations", post(links::invite))
        .route("/users/{id}/recovery", post(links::recover))
        .route("/users/{id}/renew-invitation", post(links::renew))
        .route("/users/{id}/revoke-sessions", post(revoke))
        .route("/users/{id}/reset-mfa", post(enrollment::reset))
        .route("/users/{id}", patch(update))
        .layer(Extension(Gate::new(capacity.clone())))
        .merge(
            Router::new()
                .route("/users/me/mfa/begin", post(enrollment::begin))
                .route("/users/me/mfa/confirm", post(enrollment::confirm))
                .layer(Extension(Gate::new(capacity.clone()))),
        )
        .merge(
            Router::new()
                .route("/users/me/password", post(change_password))
                .layer(Extension(Gate::new(capacity.clone()))),
        )
        .merge(
            Router::new()
                .route("/users/accept-access", post(links::accept))
                .layer(Extension(Gate::new(capacity))),
        )
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Page {
    page: Option<i32>,
}

/// Je sélectionne uniquement les champs publics. Les empreintes et liens
/// n'apparaissent jamais dans le résultat affiché à l'administrateur.
const TEAM: &str =
    "SELECT jsonb_build_object('items',coalesce(jsonb_agg(a.payload ORDER BY a.id),'[]'::jsonb),
    'page',$1::integer,'pageSize',50,'total',(SELECT count(*) FROM public.accounts WHERE NOT technical))
    FROM (SELECT id,jsonb_build_object('id',id,'username',username,'displayName',display_name,
        'status',CASE WHEN active THEN 'ACTIVE' ELSE 'DISABLED' END,'roles',roles,'version',version,
        'activationPending',password_hash IS NULL,'mfaEnabled',mfa_last_step IS NOT NULL,
        'activeSessions',(SELECT count(*) FROM public.sessions s
          WHERE s.account_id=u.id AND s.account_version=u.version AND expires_at>now())) payload
      FROM public.accounts u WHERE NOT technical AND ($2::uuid IS NULL OR id=$2)
      ORDER BY id LIMIT 50 OFFSET (($1::integer-1)*50)) a";

async fn list(
    Extension(ctx): Extension<Context>,
    headers: HeaderMap,
    query: Result<Query<Page>, QueryRejection>,
) -> Result<Json<Value>, ApiError> {
    if user(&ctx, &headers, false).await?.role != "ADMIN" {
        return Err(ApiError::Forbidden);
    }
    let page = query.map_err(|_| ApiError::Invalid)?.0.page.unwrap_or(1);
    if !(1..=100_000).contains(&page) {
        return Err(ApiError::Invalid);
    }
    Ok(Json(
        sqlx::query_scalar(TEAM)
            .bind(page)
            .bind(None::<Uuid>)
            .fetch_one(&ctx.db)
            .await?,
    ))
}

/// Le motif apparaît dans l'audit. Je refuse les caractères de contrôle et les textes vides.
fn text(value: &str, min: usize, max: usize) -> Result<&str, ApiError> {
    if value.chars().any(char::is_control)
        || !(min..=max).contains(&value.trim().encode_utf16().count())
    {
        return Err(ApiError::Invalid);
    }
    Ok(value.trim())
}
fn roles(mut values: Vec<String>) -> Result<Vec<String>, ApiError> {
    values.sort();
    if !(1..=5).contains(&values.len())
        || values.windows(2).any(|p| p[0] == p[1])
        || values.iter().any(|v| {
            !matches!(
                v.as_str(),
                "ADMIN" | "STOCK_MANAGER" | "READ_ONLY" | "FORKLIFT_DRIVER" | "OPERATOR"
            )
        })
    {
        return Err(ApiError::Invalid);
    }
    Ok(values)
}

/// Le verrou est commun à toutes les modifications d'accès. Deux administrateurs
/// qui se désactivent en même temps ne peuvent pas supprimer le dernier accès.
async fn serialized(ctx: &Context) -> Result<Tx, ApiError> {
    let mut tx = ctx.db.begin().await?;
    sqlx::query("SELECT pg_advisory_xact_lock(17430984,0)")
        .execute(&mut *tx)
        .await?;
    Ok(tx)
}

/// Je vérifie d'abord le mot de passe sans bloquer une connexion PostgreSQL.
/// Après le calcul, je vérifie de nouveau le compte et la session sous verrou.
pub(crate) async fn authorize(
    ctx: &Context,
    headers: &HeaderMap,
    gate: &Gate,
    password: String,
    admin: bool,
) -> Result<(Tx, Uuid), ApiError> {
    let actor = user(ctx, headers, true).await?;
    reauthenticate(ctx, headers, gate, password, admin, actor).await
}

/// La seule exception au contrôle du second facteur sert à l'enregistrer.
/// Même dans ce cas, je revérifie le mot de passe, le compte et la session.
async fn reauthenticate(
    ctx: &Context,
    headers: &HeaderMap,
    gate: &Gate,
    password: String,
    admin: bool,
    actor: super::Actor,
) -> Result<(Tx, Uuid), ApiError> {
    if admin && actor.role != "ADMIN" {
        return Err(ApiError::Forbidden);
    }
    if password.is_empty() || password.len() > 512 {
        return Err(ApiError::Invalid);
    }
    // Pour un changement personnel le quota a déjà été pris avant le premier hachage.
    let permit = if admin {
        gate.admit()?
    } else {
        gate.capacity
            .clone()
            .try_acquire_owned()
            .map_err(|_| ApiError::Busy)?
    };
    let (version, hash) = sqlx::query_as::<_, (i64, String)>(
        "SELECT version,password_hash FROM public.accounts WHERE id=$1 AND active",
    )
    .bind(actor.id)
    .fetch_optional(&ctx.db)
    .await?
    .ok_or(ApiError::Unauthorized)?;
    let verified = tokio::task::spawn_blocking(move || {
        let _permit = permit;
        PasswordHash::new(&hash).is_ok_and(|hash| {
            Argon2::default()
                .verify_password(password.as_bytes(), &hash)
                .is_ok()
        })
    })
    .await
    .map_err(|_| ApiError::Unavailable)?;
    if !verified {
        return Err(ApiError::Unauthorized);
    }
    let mut tx = serialized(ctx).await?;
    let current=sqlx::query_scalar::<_,Uuid>(
        "SELECT a.id FROM public.accounts a JOIN public.sessions s ON a.id=s.account_id
         WHERE a.id=$1 AND a.version=$2 AND a.active AND (NOT $3 OR a.role='ADMIN')
           AND s.account_version=a.version AND s.token_hash=$4 AND s.expires_at>clock_timestamp() FOR UPDATE OF a")
        .bind(actor.id).bind(version).bind(admin).bind(digest(cookie(headers,"donj_stock_session")?))
        .fetch_optional(&mut *tx).await?;
    if current.is_none() {
        return Err(ApiError::Unauthorized);
    }
    Ok((tx, actor.id))
}

/// Le minimum porte sur les caractères saisis. Je garde aussi la borne supérieure
/// du client web, dont les champs comptent des unités UTF-16.
fn valid_personal_secret(password: &str) -> bool {
    password.chars().count() >= 12
        && password.encode_utf16().count() <= 128
        && !password.trim().is_empty()
        && !password.chars().any(char::is_control)
}

/// Les calculs de nouveaux mots de passe réservent aussi une place même en cas d'abandon HTTP.
async fn hash_password(password: String, gate: &Gate) -> Result<String, ApiError> {
    if !valid_personal_secret(&password) {
        return Err(ApiError::Invalid);
    }
    let permit = gate
        .capacity
        .clone()
        .try_acquire_owned()
        .map_err(|_| ApiError::Busy)?;
    tokio::task::spawn_blocking(move || {
        let _permit = permit;
        Argon2::default()
            .hash_password(password.as_bytes(), &SaltString::generate(&mut OsRng))
            .map(|s| s.to_string())
            .map_err(|_| ApiError::Unavailable)
    })
    .await
    .map_err(|_| ApiError::Unavailable)?
}

/// Changer le rôle ou le mot de passe ferme aussi les autres postes du salarié.
async fn invalidate(db: &mut PgConnection, id: Uuid) -> Result<(), ApiError> {
    // Un lien d'enrôlement en attente ne doit jamais survivre à la révocation.
    sqlx::query(
        "UPDATE public.accounts SET mfa_box=NULL,mfa_pending_until=NULL,mfa_session=NULL
        WHERE id=$1 AND mfa_pending_until IS NOT NULL",
    )
    .bind(id)
    .execute(&mut *db)
    .await?;
    sqlx::query("DELETE FROM public.sessions WHERE account_id=$1")
        .bind(id)
        .execute(&mut *db)
        .await?;
    sqlx::query("DELETE FROM public.access_links WHERE account_id=$1")
        .bind(id)
        .execute(db)
        .await?;
    Ok(())
}
async fn audit(
    mut tx: Tx,
    actor: Uuid,
    target: Uuid,
    operation: &str,
    details: Value,
) -> Result<(), ApiError> {
    sqlx::query("INSERT INTO public.audit_events(actor_id,operation,subject_id,details) VALUES($1,$2,$3,$4)")
        .bind(actor).bind(operation).bind(target).bind(details).execute(&mut *tx).await?;
    tx.commit().await?;
    Ok(())
}
fn stale() -> ApiError {
    ApiError::Conflict(
        "USER_VERSION_CONFLICT",
        "Le compte a changé. Rechargez la liste de l’équipe.",
    )
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Update {
    expected_version: i64,
    roles: Vec<String>,
    status: String,
    password: String,
    reason: String,
}

/// Une désactivation conserve la personne et tout son historique. Un compte en attente
/// ne peut jamais être activé par un simple changement de rôle.
async fn update(
    Extension(ctx): Extension<Context>,
    Extension(gate): Extension<Gate>,
    headers: HeaderMap,
    Path(raw): Path<String>,
    body: Body<Update>,
) -> Result<Json<Value>, ApiError> {
    let id = raw.parse::<Uuid>().map_err(|_| ApiError::Invalid)?;
    let input = body.map_err(|_| ApiError::Invalid)?.0;
    let active = match input.status.as_str() {
        "ACTIVE" => true,
        "DISABLED" => false,
        _ => return Err(ApiError::Invalid),
    };
    let roles = roles(input.roles)?;
    let reason = text(&input.reason, 3, 500)?;
    let (mut tx, actor) = authorize(&ctx, &headers, &gate, input.password, true).await?;
    let (previous,enabled,activated,version)=sqlx::query_as::<_,(Vec<String>,bool,bool,i64)>(
        "SELECT roles,active,password_hash IS NOT NULL,version FROM public.accounts WHERE id=$1 AND NOT technical FOR UPDATE")
        .bind(id).fetch_optional(&mut *tx).await?.ok_or(ApiError::Missing("USER_NOT_FOUND"))?;
    if input.expected_version != version {
        return Err(stale());
    }
    if active && !activated {
        return Err(ApiError::Conflict(
            "USER_ACTIVATION_REQUIRED",
            "Ce compte doit terminer son activation.",
        ));
    }
    if enabled
        && previous.iter().any(|r| r == "ADMIN")
        && (!active || !roles.iter().any(|r| r == "ADMIN"))
    {
        let remains = sqlx::query_scalar::<_, bool>(
            "SELECT EXISTS(SELECT FROM public.accounts WHERE active AND role='ADMIN' AND id<>$1)",
        )
        .bind(id)
        .fetch_one(&mut *tx)
        .await?;
        if !remains {
            return Err(ApiError::Conflict(
                "LAST_ADMIN_REQUIRED",
                "Conservez au moins un administrateur actif.",
            ));
        }
    }
    sqlx::query("UPDATE public.accounts SET roles=$2,active=$3,version=version+1 WHERE id=$1")
        .bind(id)
        .bind(&roles)
        .bind(active)
        .execute(&mut *tx)
        .await?;
    invalidate(&mut tx, id).await?;
    let view = sqlx::query_scalar::<_, Value>(TEAM)
        .bind(1_i32)
        .bind(id)
        .fetch_one(&mut *tx)
        .await?;
    audit(tx,actor,id,"USER_ACCESS_CHANGED",json!({"previous":previous,"wasActive":enabled,"roles":roles,"active":active,"reason":reason})).await?;
    Ok(Json(view["items"][0].clone()))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Revoke {
    password: String,
    reason: String,
}

async fn revoke(
    Extension(ctx): Extension<Context>,
    Extension(gate): Extension<Gate>,
    headers: HeaderMap,
    Path(raw): Path<String>,
    body: Body<Revoke>,
) -> Created {
    let id = raw.parse::<Uuid>().map_err(|_| ApiError::Invalid)?;
    let input = body.map_err(|_| ApiError::Invalid)?.0;
    let reason = text(&input.reason, 3, 500)?;
    let (mut tx, actor) = authorize(&ctx, &headers, &gate, input.password, true).await?;
    let updated =
        sqlx::query("UPDATE public.accounts SET version=version+1 WHERE id=$1 AND NOT technical")
            .bind(id)
            .execute(&mut *tx)
            .await?;
    if updated.rows_affected() != 1 {
        return Err(ApiError::Missing("USER_NOT_FOUND"));
    }
    invalidate(&mut tx, id).await?;
    audit(
        tx,
        actor,
        id,
        "USER_SESSIONS_REVOKED",
        json!({"reason":reason}),
    )
    .await?;
    Ok((StatusCode::CREATED, Json(json!({"revoked":true}))))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Change {
    current_password: String,
    new_password: String,
}

/// Un mot de passe choisi sur un poste doit rendre les autres sessions inutilisables.
async fn change_password(
    Extension(ctx): Extension<Context>,
    Extension(gate): Extension<Gate>,
    headers: HeaderMap,
    body: Body<Change>,
) -> Created {
    let input = body.map_err(|_| ApiError::Invalid)?.0;
    if input.current_password == input.new_password {
        return Err(ApiError::Invalid);
    }
    user(&ctx, &headers, true).await?;
    gate.throttle()?;
    let hash = hash_password(input.new_password, &gate).await?;
    let (mut tx, actor) = authorize(&ctx, &headers, &gate, input.current_password, false).await?;
    sqlx::query("UPDATE public.accounts SET password_hash=$2,version=version+1 WHERE id=$1")
        .bind(actor)
        .bind(hash)
        .execute(&mut *tx)
        .await?;
    invalidate(&mut tx, actor).await?;
    audit(tx, actor, actor, "USER_PASSWORD_CHANGED", json!({})).await?;
    Ok((StatusCode::CREATED, Json(json!({"changed":true}))))
}

/// Je refuse les chaînes trop courtes même si leur encodage occupe plusieurs octets.
#[test]
fn password_minimum_counts_unicode_characters() {
    assert!(!super::valid_bootstrap_secret(&"é".repeat(13)));
    assert!(super::valid_bootstrap_secret(&"é".repeat(14)));
    assert!(!super::valid_bootstrap_secret(&"é".repeat(129)));
    assert!(!super::valid_bootstrap_secret(&"a\nb".repeat(10)));
    assert!(!valid_personal_secret(&"📦".repeat(11)));
    assert!(valid_personal_secret(&"📦".repeat(12)));
    assert!(!valid_personal_secret(&"📦".repeat(65)));
    assert!(!valid_personal_secret(&" ".repeat(20)));
}
