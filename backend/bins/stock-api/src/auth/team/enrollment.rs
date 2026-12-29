//! J'active un authentificateur seulement après une preuve dans la session
//! qui a demandé la clé. Un autre administrateur déjà protégé peut ensuite
//! déclarer la perte du téléphone sans récupérer la clé d'origine.
use super::{Body, Created, Gate, audit, cookie, digest, invalidate, reauthenticate, stale, text};
use crate::{
    ApiError,
    auth::{
        factor::{Factor, matching_step, now},
        session_actor, user,
    },
};
use axum::{
    Extension, Json,
    extract::Path,
    http::{HeaderMap, StatusCode},
};
use data_encoding::BASE32_NOPAD;
use platform::Context;
use rand::{RngCore, rngs::OsRng};
use serde::Deserialize;
use serde_json::json;
use uuid::Uuid;
use zeroize::Zeroizing;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Start {
    password: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub(super) struct Confirm {
    password: String,
    otp_code: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub(super) struct Reset {
    password: String,
    expected_version: i64,
    reason: String,
}

/// Le secret n'est montré qu'à cette étape. Recommencer annule la préparation
/// précédente. Le nom de compte est limité par la base aux caractères d'URL sûrs.
pub(super) async fn begin(
    Extension(ctx): Extension<Context>,
    Extension(gate): Extension<Gate>,
    Extension(factor): Extension<Factor>,
    headers: HeaderMap,
    body: Body<Start>,
) -> Created {
    let password = body.map_err(|_| ApiError::Invalid)?.0.password;
    let actor = session_actor(&ctx, &headers, true).await?;
    let name = actor.username.clone();
    gate.throttle()?;
    let (mut tx, id) = reauthenticate(&ctx, &headers, &gate, password, false, actor).await?;
    let mut secret = Zeroizing::new([0u8; 20]);
    OsRng
        .try_fill_bytes(&mut secret[..])
        .map_err(|_| ApiError::Unavailable)?;
    let sealed = factor.seal(ctx.identity.id, id, &secret[..])?;
    let expires = sqlx::query_scalar::<_,String>(
        "UPDATE public.accounts SET mfa_box=$2,mfa_pending_until=clock_timestamp()+interval '10 minutes',
          mfa_session=$3 WHERE id=$1 AND mfa_last_step IS NULL RETURNING
          to_char(mfa_pending_until AT TIME ZONE 'UTC','YYYY-MM-DD\"T\"HH24:MI:SS.MS\"Z\"')"
    ).bind(id).bind(sealed).bind(digest(cookie(&headers,"donj_stock_session")?))
        .fetch_optional(&mut *tx).await?.ok_or(ApiError::Conflict("MFA_ALREADY_ENABLED","L’authentificateur est déjà activé."))?;
    audit(tx, id, id, "USER_MFA_ENROLLMENT_STARTED", json!({})).await?;
    let encoded = BASE32_NOPAD.encode(&secret[..]);
    let uri = format!(
        "otpauth://totp/DONJ%20STOCK%20PRO%3A{name}?secret={encoded}&issuer=DONJ%20STOCK%20PRO&algorithm=SHA1&digits=6&period=30"
    );
    Ok((
        StatusCode::CREATED,
        Json(json!({"secret":encoded,"provisioningUri":uri,"expiresAt":expires})),
    ))
}

fn invalid_code() -> ApiError {
    ApiError::Access(
        StatusCode::UNAUTHORIZED,
        "MFA_CODE_INVALID",
        "Le code est invalide ou la préparation a expiré.",
    )
}

/// Le mot de passe seul ne peut pas finaliser l'activation. Je consomme le pas
/// de confirmation et ferme toutes les sessions pour imposer un vrai nouvel accès.
pub(super) async fn confirm(
    Extension(ctx): Extension<Context>,
    Extension(gate): Extension<Gate>,
    Extension(factor): Extension<Factor>,
    headers: HeaderMap,
    body: Body<Confirm>,
) -> Created {
    let input = body.map_err(|_| ApiError::Invalid)?.0;
    let actor = session_actor(&ctx, &headers, true).await?;
    gate.throttle()?;
    let (mut tx, id) = reauthenticate(&ctx, &headers, &gate, input.password, false, actor).await?;
    let sealed = sqlx::query_scalar::<_, Vec<u8>>(
        "SELECT mfa_box FROM public.accounts WHERE id=$1 AND mfa_session=$2
         AND mfa_pending_until>clock_timestamp() AND mfa_last_step IS NULL",
    )
    .bind(id)
    .bind(digest(cookie(&headers, "donj_stock_session")?))
    .fetch_optional(&mut *tx)
    .await?
    .ok_or_else(invalid_code)?;
    let secret = factor.open(ctx.identity.id, id, &sealed)?;
    let step = matching_step(&secret, &input.otp_code, None, now()).ok_or_else(invalid_code)?;
    sqlx::query(
        "UPDATE public.accounts SET mfa_pending_until=NULL,mfa_session=NULL,
                mfa_last_step=$2,mfa_reset=false,version=version+1 WHERE id=$1",
    )
    .bind(id)
    .bind(step)
    .execute(&mut *tx)
    .await?;
    invalidate(&mut tx, id).await?;
    audit(tx, id, id, "USER_MFA_ENABLED", json!({})).await?;
    Ok((StatusCode::CREATED, Json(json!({"enabled":true}))))
}

/// Même en mode facultatif, un remplacement impose une nouvelle association
/// et ne rend jamais le stock accessible avec le seul mot de passe du titulaire.
pub(super) async fn reset(
    Extension(ctx): Extension<Context>,
    Extension(gate): Extension<Gate>,
    headers: HeaderMap,
    Path(raw): Path<String>,
    body: Body<Reset>,
) -> Created {
    let id = Uuid::parse_str(&raw).map_err(|_| ApiError::Invalid)?;
    let input = body.map_err(|_| ApiError::Invalid)?.0;
    let reason = text(&input.reason, 3, 500)?;
    let actor = user(&ctx, &headers, true).await?;
    if actor.id == id || actor.role != "ADMIN" || !actor.mfa_verified {
        return Err(ApiError::Access(
            StatusCode::FORBIDDEN,
            "MFA_OTHER_ADMIN_REQUIRED",
            "Un autre administrateur connecté avec son authentificateur doit valider la récupération.",
        ));
    }
    let (mut tx, admin) =
        reauthenticate(&ctx, &headers, &gate, input.password, true, actor).await?;
    let changed = sqlx::query(
        "UPDATE public.accounts SET mfa_box=NULL,mfa_pending_until=NULL,
          mfa_session=NULL,mfa_last_step=NULL,mfa_reset=true,version=version+1
          WHERE id=$1 AND version=$2 AND mfa_last_step IS NOT NULL",
    )
    .bind(id)
    .bind(input.expected_version)
    .execute(&mut *tx)
    .await?;
    if changed.rows_affected() != 1 {
        return Err(stale());
    }
    invalidate(&mut tx, id).await?;
    audit(tx, admin, id, "USER_MFA_RESET", json!({"reason":reason})).await?;
    Ok((StatusCode::CREATED, Json(json!({"reset":true}))))
}
