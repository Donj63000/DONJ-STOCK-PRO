//! Je ne conserve que l'empreinte du lien. L'activation et la suppression du lien
//! se font ensemble pour qu'un deuxième envoi ne puisse pas remplacer le mot de passe.
use super::{
    Body, Created, Gate, Tx, audit, authorize, hash_password, invalidate, roles, serialized, stale,
    text,
};
use crate::{
    ApiError,
    auth::{digest, token},
};
use axum::{
    Extension, Json,
    extract::Path,
    http::{HeaderMap, StatusCode},
};
use platform::Context;
use serde::Deserialize;
use serde_json::json;
use uuid::Uuid;

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub(super) struct Invitation {
    username: String,
    display_name: String,
    roles: Vec<String>,
    password: String,
    reason: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub(super) struct Reissue {
    expected_version: i64,
    password: String,
    reason: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub(super) struct Activation {
    token: String,
    new_password: String,
}

/// Seule cette réponse permet de remettre le lien au collègue. Une seconde
/// émission remplace tous les accès provisoires précédents.
async fn issue(mut tx: Tx, actor: Uuid, id: Uuid, operation: &str, reason: &str) -> Created {
    let purpose = if operation == "USER_RECOVERY_ISSUED" {
        "RECOVERY"
    } else {
        "INVITE"
    };
    invalidate(&mut tx, id).await?;
    let raw = token();
    let expires = sqlx::query_scalar::<_, String>(
        "INSERT INTO public.access_links(account_id,token_hash,purpose,expires_at)
         VALUES($1,$2,$3,now()+interval '24 hours')
         RETURNING to_char(expires_at AT TIME ZONE 'UTC','YYYY-MM-DD\"T\"HH24:MI:SS.MS\"Z\"')",
    )
    .bind(id)
    .bind(digest(&raw))
    .bind(purpose)
    .fetch_one(&mut *tx)
    .await?;
    audit(
        tx,
        actor,
        id,
        operation,
        json!({"reason":reason,"expiresAt":expires}),
    )
    .await?;
    Ok((
        StatusCode::CREATED,
        Json(json!({"userId":id,"purpose":purpose,"token":raw,"expiresAt":expires})),
    ))
}

/// Le compte reste désactivé jusqu'à la confirmation de son destinataire.
pub(super) async fn invite(
    Extension(ctx): Extension<Context>,
    Extension(gate): Extension<Gate>,
    headers: HeaderMap,
    body: Body<Invitation>,
) -> Created {
    let input = body.map_err(|_| ApiError::Invalid)?.0;
    let username = text(&input.username, 3, 64)?.to_ascii_lowercase();
    if !username
        .bytes()
        .all(|c| c.is_ascii_alphanumeric() || b"._-".contains(&c))
    {
        return Err(ApiError::Invalid);
    }
    let name = text(&input.display_name, 1, 100)?;
    let reason = text(&input.reason, 3, 500)?;
    let roles = roles(input.roles)?;
    let (mut tx, actor) = authorize(&ctx, &headers, &gate, input.password, true).await?;
    let id = sqlx::query_scalar::<_, Uuid>(
        "INSERT INTO public.accounts(username,display_name,roles,active)
        VALUES($1,$2,$3,false) ON CONFLICT(username) DO NOTHING RETURNING id",
    )
    .bind(username)
    .bind(name)
    .bind(roles)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or(ApiError::Conflict(
        "USERNAME_EXISTS",
        "Cet identifiant est déjà réservé.",
    ))?;
    issue(tx, actor, id, "USER_INVITED", reason).await
}

/// Je distingue une première activation d'une récupération. Un salarié
/// suspendu ne peut pas retrouver un accès par un lien de récupération.
async fn reissue(
    ctx: &Context,
    gate: &Gate,
    headers: &HeaderMap,
    raw: String,
    body: Body<Reissue>,
    recovery: bool,
) -> Created {
    let id = raw.parse::<Uuid>().map_err(|_| ApiError::Invalid)?;
    let input = body.map_err(|_| ApiError::Invalid)?.0;
    let reason = text(&input.reason, 3, 500)?;
    let (mut tx, actor) = authorize(ctx, headers, gate, input.password, true).await?;
    let (version,active,known)=sqlx::query_as::<_,(i64,bool,bool)>(
        "SELECT version,active,password_hash IS NOT NULL FROM public.accounts WHERE id=$1 AND NOT technical FOR UPDATE")
        .bind(id).fetch_optional(&mut *tx).await?.ok_or(ApiError::Missing("USER_NOT_FOUND"))?;
    if version != input.expected_version {
        return Err(stale());
    }
    if recovery && !active {
        return Err(ApiError::Conflict(
            "USER_NOT_ACTIVE",
            "Le compte doit être actif.",
        ));
    }
    if !recovery && (active || known) {
        return Err(ApiError::Conflict(
            "INVITATION_NOT_PENDING",
            "Ce compte n’attend pas d’activation.",
        ));
    }
    let event = if recovery {
        "USER_RECOVERY_ISSUED"
    } else {
        "USER_INVITATION_RENEWED"
    };
    sqlx::query("UPDATE public.accounts SET version=version+1 WHERE id=$1")
        .bind(id)
        .execute(&mut *tx)
        .await?;
    issue(tx, actor, id, event, reason).await
}

pub(super) async fn recover(
    Extension(ctx): Extension<Context>,
    Extension(gate): Extension<Gate>,
    headers: HeaderMap,
    Path(id): Path<String>,
    body: Body<Reissue>,
) -> Created {
    reissue(&ctx, &gate, &headers, id, body, true).await
}
pub(super) async fn renew(
    Extension(ctx): Extension<Context>,
    Extension(gate): Extension<Gate>,
    headers: HeaderMap,
    Path(id): Path<String>,
    body: Body<Reissue>,
) -> Created {
    reissue(&ctx, &gate, &headers, id, body, false).await
}

/// Je vérifie la durée de validité une fois le verrou obtenu. Une attente ne peut
/// jamais prolonger la vie du lien ni laisser deux destinataires le consommer.
pub(super) async fn accept(
    Extension(ctx): Extension<Context>,
    Extension(gate): Extension<Gate>,
    headers: HeaderMap,
    body: Body<Activation>,
) -> Created {
    if headers.get_all("x-rackpro-login").iter().count() != 1
        || headers.get("x-rackpro-login").and_then(|v| v.to_str().ok()) != Some("1")
    {
        return Err(ApiError::Forbidden);
    }
    let input = body.map_err(|_| ApiError::Invalid)?.0;
    if input.token.len() != 43
        || !input
            .token
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"-_".contains(&b))
    {
        return Err(ApiError::Invalid);
    }
    gate.throttle()?;
    let hash = hash_password(input.new_password, &gate).await?;
    let mut tx = serialized(&ctx).await?;
    let (id,purpose)=sqlx::query_as::<_,(Uuid,String)>(
        "DELETE FROM public.access_links WHERE token_hash=$1 AND expires_at>clock_timestamp() RETURNING account_id,purpose")
        .bind(digest(&input.token)).fetch_optional(&mut *tx).await?.ok_or(ApiError::Unauthorized)?;
    let changed = sqlx::query(
        "UPDATE public.accounts SET active=true,password_hash=$2,version=version+1
        WHERE id=$1 AND (($3='INVITE' AND NOT active AND password_hash IS NULL)
        OR ($3='RECOVERY' AND active))",
    )
    .bind(id)
    .bind(hash)
    .bind(&purpose)
    .execute(&mut *tx)
    .await?;
    if changed.rows_affected() != 1 {
        return Err(ApiError::Unauthorized);
    }
    invalidate(&mut tx, id).await?;
    let event = if purpose == "INVITE" {
        "USER_ACTIVATED"
    } else {
        "USER_PASSWORD_RECOVERED"
    };
    audit(tx, id, id, event, json!({})).await?;
    Ok((StatusCode::CREATED, Json(json!({"accepted":true}))))
}
