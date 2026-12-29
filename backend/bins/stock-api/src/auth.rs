//! Je limite les connexions locales et je sépare l’identité de session du secret de confirmation.
//! Ni le mot de passe ni les jetons bruts ne doivent se retrouver dans la base ou les journaux.
use crate::ApiError;
use argon2::{Argon2, PasswordHash, PasswordHasher, PasswordVerifier, password_hash::SaltString};
use axum::{
    Extension, Json, Router,
    http::{HeaderMap, StatusCode, header},
    response::{IntoResponse, Response},
    routing::{get, post},
};
use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
use platform::{Context, Failure};
use rand::{RngCore, rngs::OsRng};
use serde::Deserialize;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use sqlx::PgPool;
use std::{
    sync::{Arc, Mutex},
    time::{Duration, Instant},
};
use tokio::sync::Semaphore;
use uuid::Uuid;
mod factor;
pub use factor::Factor;
mod shift;
use shift::LoginGate;
pub use shift::LoginPolicy;
pub mod desktop;
pub(crate) mod team;

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Login {
    username: String,
    password: String,
    #[serde(default, deserialize_with = "provided_code")]
    otp_code: Option<String>,
}

/// Une absence de code est permise au premier accès. Une valeur fournie doit
/// être une vraie chaîne de six chiffres, sans convertir un nombre ou null.
fn provided_code<'de, D: serde::Deserializer<'de>>(input: D) -> Result<Option<String>, D::Error> {
    let value = String::deserialize(input)?;
    if value.len() != 6 || !value.bytes().all(|b| b.is_ascii_digit()) {
        return Err(serde::de::Error::custom("Code invalide"));
    }
    Ok(Some(value))
}

/// Je sépare les limites des invitations et des changements de compte de la connexion.
/// La limite de calcul reste active si le navigateur abandonne avant la fin de la vérification.
#[derive(Clone)]
pub(crate) struct Gate {
    window: Arc<Mutex<(Instant, u8)>>,
    capacity: Arc<Semaphore>,
}
impl Gate {
    /// Les mots de passe sont vérifiés hors du fil de traitement réseau, avec
    /// une capacité limitée même si un navigateur abandonne sa requête.
    fn throttle(&self) -> Result<(), ApiError> {
        let mut window = self.window.lock().map_err(|_| ApiError::Unavailable)?;
        if window.0.elapsed() >= Duration::from_secs(60) {
            *window = (Instant::now(), 0);
        }
        if window.1 >= 10 {
            return Err(ApiError::Busy);
        }
        window.1 += 1;
        Ok(())
    }
    fn admit(&self) -> Result<tokio::sync::OwnedSemaphorePermit, ApiError> {
        self.throttle()?;
        self.capacity
            .clone()
            .try_acquire_owned()
            .map_err(|_| ApiError::Busy)
    }

    pub(crate) fn new(capacity: Arc<Semaphore>) -> Self {
        Self {
            window: Arc::new(Mutex::new((Instant::now(), 0))),
            capacity,
        }
    }
}
pub fn routes(policy: LoginPolicy, factor: Factor) -> Router {
    let capacity = Arc::new(Semaphore::new(2));
    Router::new()
        .route("/auth/login", post(login))
        .route("/auth/logout", post(logout))
        .route("/auth/session", get(session))
        .layer(Extension(LoginGate::new(policy, capacity.clone())))
        .merge(team::routes(capacity))
        .layer(Extension(factor))
}

#[derive(Clone)]
pub struct Actor {
    pub id: Uuid,
    pub role: String,
    pub roles: Vec<String>,
    username: String,
    display: String,
    mfa_required: bool,
    mfa_verified: bool,
}
impl Actor {
    /// L’interface récupère ses capacités depuis le serveur et ne transmet jamais le rôle à utiliser.
    fn payload(&self, csrf: &str) -> Json<Value> {
        Json(
            json!({"user":{"id":self.id,"username":self.username,"displayName":self.display,"roles":self.roles,"mfaRequired":self.mfa_required},"csrfToken":csrf}),
        )
    }
}

/// Je génère deux valeurs indépendantes de 256 bits à chaque nouvelle connexion.
fn token() -> String {
    let mut bytes = [0u8; 32];
    OsRng.fill_bytes(&mut bytes);
    URL_SAFE_NO_PAD.encode(bytes)
}
fn digest(value: &str) -> Vec<u8> {
    Sha256::digest(value.as_bytes()).to_vec()
}

/// Un caractère accentué ou un pictogramme compte une seule fois dans le
/// minimum. La limite en octets protège aussi la lecture sur l'entrée standard.
fn valid_bootstrap_secret(password: &str) -> bool {
    password.len() <= 256
        && password.chars().count() >= 14
        && password.trim() == password
        && !password.chars().any(char::is_control)
}

/// La commande d’amorçage ne crée qu’un seul administrateur, même si deux opérateurs la lancent ensemble.
pub async fn bootstrap(pool: &PgPool, username: &str, password: &str) -> Result<Uuid, Failure> {
    if !(3..=64).contains(&username.len())
        || !username
            .bytes()
            .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || b"._-".contains(&c))
        || !valid_bootstrap_secret(password)
    {
        return Err(Failure::Config);
    }
    let password = password.to_owned();
    let hash = tokio::task::spawn_blocking(move || {
        let salt = SaltString::generate(&mut OsRng);
        Argon2::default()
            .hash_password(password.as_bytes(), &salt)
            .map(|p| p.to_string())
            .map_err(|_| Failure::Config)
    })
    .await
    .map_err(|_| Failure::Shutdown)??;
    let mut tx = pool.begin().await?;
    sqlx::query("LOCK TABLE public.accounts IN SHARE ROW EXCLUSIVE MODE")
        .execute(&mut *tx)
        .await?;
    let id = sqlx::query_scalar::<_, Uuid>(
        "INSERT INTO public.accounts(username,display_name,password_hash,roles)
 SELECT $1,$1,$2,ARRAY['ADMIN'] WHERE NOT EXISTS (SELECT FROM public.accounts) RETURNING id",
    )
    .bind(username)
    .bind(hash)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or(Failure::Incompatible)?;
    sqlx::query("INSERT INTO public.audit_events(actor_id,operation,subject_id) VALUES ($1,'ADMIN_BOOTSTRAP',$1)").bind(id).execute(&mut *tx).await?;
    tx.commit().await?;
    Ok(id)
}

/// J’applique le même coût de vérification à un compte inconnu. La réponse ne dit pas quel champ est incorrect.
async fn login(
    Extension(ctx): Extension<Context>,
    Extension(gate): Extension<LoginGate>,
    Extension(factor): Extension<Factor>,
    headers: HeaderMap,
    body: Result<Json<Login>, axum::extract::rejection::JsonRejection>,
) -> Result<Response, ApiError> {
    let input = body.map_err(|_| ApiError::Invalid)?.0;
    if headers.get("x-rackpro-login").and_then(|v| v.to_str().ok()) != Some("1")
        || headers.get_all("x-rackpro-login").iter().count() != 1
        || input.password.len() > 512
        || input.username.len() > 64
    {
        return Err(ApiError::Forbidden);
    }
    // La recherche et les quotas utilisent exactement le même identifiant.
    let username = input.username.trim().to_ascii_lowercase();
    let permit = gate.admit(&username).await?;
    let record=sqlx::query_as::<_,(Uuid,String,String,String,i64,String,Vec<String>)>(
   "SELECT id,username,display_name,role,version,password_hash,roles FROM public.accounts WHERE username=$1 AND active AND NOT technical")
   .bind(username).fetch_optional(&ctx.db).await?;
    let hash = record.as_ref().map(|r| r.5.clone());
    let valid = tokio::task::spawn_blocking(move || {
        let _permit = permit;
        match hash.as_deref().and_then(|h| PasswordHash::new(h).ok()) {
            Some(value) => Argon2::default()
                .verify_password(input.password.as_bytes(), &value)
                .is_ok(),
            None => {
                let _ = Argon2::default()
                    .hash_password(input.password.as_bytes(), &SaltString::generate(&mut OsRng));
                false
            }
        }
    })
    .await
    .map_err(|_| ApiError::Unavailable)?;
    let (id, username, display, role, version, _, roles) =
        record.filter(|_| valid).ok_or(ApiError::Unauthorized)?;
    let csrf = token();
    let secret = token();
    let mut tx = ctx.db.begin().await?;
    sqlx::query("DELETE FROM public.sessions WHERE expires_at<=now()")
        .execute(&mut *tx)
        .await?;
    let (mfa_verified, reset) = factor
        .authenticate(
            &mut tx,
            ctx.identity.id,
            id,
            version,
            input.otp_code.as_deref(),
        )
        .await?;
    let mfa_required = factor::required(ctx.mfa, &role, reset, mfa_verified);
    sqlx::query("INSERT INTO public.sessions(token_hash,csrf_hash,account_id,account_version,expires_at,mfa_verified)
      VALUES ($1,$2,$3,$4,clock_timestamp()+interval '30 minutes',$5)")
        .bind(digest(&secret)).bind(digest(&csrf)).bind(id).bind(version).bind(mfa_verified).execute(&mut *tx).await?;
    sqlx::query(
        "INSERT INTO public.audit_events(actor_id,operation,subject_id) VALUES ($1,'LOGIN',$1)",
    )
    .bind(id)
    .execute(&mut *tx)
    .await?;
    tx.commit().await?;
    let mut response = Actor {
        mfa_required,
        mfa_verified,
        roles,
        id,
        username,
        display,
        role,
    }
    .payload(&csrf)
    .into_response();
    cookies(
        &mut response,
        &secret,
        &csrf,
        1800,
        ctx.origin.starts_with("https://"),
    )?;
    Ok(response)
}

/// Les noms sont dédiés à la nouvelle édition pour ne jamais écraser une session historique.
fn cookies(
    response: &mut Response,
    session: &str,
    csrf: &str,
    age: u16,
    secure: bool,
) -> Result<(), ApiError> {
    // Les deux témoins de session restent confinés à HTTPS, y compris à la déconnexion.
    let transport = if secure { "; Secure" } else { "" };
    for (name, value) in [("donj_stock_session", session), ("donj_stock_csrf", csrf)] {
        let h =
            format!("{name}={value}; Path=/; Max-Age={age}; HttpOnly; SameSite=Strict{transport}");
        response.headers_mut().append(
            header::SET_COOKIE,
            h.parse().map_err(|_| ApiError::Unavailable)?,
        );
    }
    Ok(())
}

/// Je refuse les valeurs ambiguës plutôt que de choisir la première parmi des cookies concurrents.
fn cookie<'a>(headers: &'a HeaderMap, name: &str) -> Result<&'a str, ApiError> {
    let mut tokens = headers
        .get_all(header::COOKIE)
        .iter()
        .filter_map(|s| s.to_str().ok())
        .flat_map(|s| s.split(';'))
        .filter_map(|s| s.trim().split_once('='))
        .filter_map(|(n, v)| (n == name).then_some(v));
    let value = tokens.next().ok_or(ApiError::Unauthorized)?;
    if value.len() != 43 || tokens.next().is_some() {
        return Err(ApiError::Unauthorized);
    }
    Ok(value)
}

/// J'utilise l'acteur technique relu en base par le garde d'intégration.
/// Il ne peut pas ouvrir de session et n'a aucun rôle administrateur.
pub(crate) fn technical_actor(id: Uuid, username: String, display: String) -> Actor {
    let role = "STOCK_MANAGER".to_owned();
    Actor {
        id,
        username,
        display,
        roles: vec![role.clone()],
        role,
        mfa_required: false,
        mfa_verified: false,
    }
}

/// L’expiration ou une modification de version du compte invalide toutes ses anciennes sessions.
pub async fn user(ctx: &Context, headers: &HeaderMap, write: bool) -> Result<Actor, ApiError> {
    // Seules les routes explicitement protégées par une clé peuvent atteindre
    // ce contexte. Un en-tête ou un cookie ne peut jamais le renseigner.
    if let Some(actor) = crate::integrations::actor() {
        return Ok(actor);
    }
    let actor = session_actor(ctx, headers, write).await?;
    if actor.mfa_required {
        return Err(ApiError::Access(
            StatusCode::FORBIDDEN,
            "MFA_ENROLLMENT_REQUIRED",
            "Activez votre second facteur avant d’accéder au stock.",
        ));
    }
    Ok(actor)
}

/// Seuls la consultation et la fermeture de session et le paramétrage du
/// facteur sont autorisés avant l'enrôlement. Les autres routes utilisent user.
async fn session_actor(ctx: &Context, headers: &HeaderMap, write: bool) -> Result<Actor, ApiError> {
    let session = cookie(headers, "donj_stock_session")?;
    let csrf = cookie(headers, "donj_stock_csrf")?;
    if write
        && (headers.get_all("x-csrf-token").iter().count() != 1
            || headers.get("x-csrf-token").and_then(|h| h.to_str().ok()) != Some(csrf))
    {
        return Err(ApiError::Forbidden);
    }
    let (id, username, display, role,roles,reset,mfa_verified) = sqlx::query_as::<_, (Uuid, String, String, String,Vec<String>,bool,bool)>(
        "SELECT a.id,a.username,a.display_name,a.role,a.roles,a.mfa_reset,s.mfa_verified FROM public.sessions s JOIN public.accounts a
    ON a.id=s.account_id AND a.version=s.account_version
    WHERE a.active AND s.token_hash=$1 AND s.csrf_hash=$2 AND s.expires_at>now()
      AND s.mfa_verified=(a.mfa_last_step IS NOT NULL)",
    )
    .bind(digest(session))
    .bind(digest(csrf))
    .fetch_optional(&ctx.db)
    .await?
    .ok_or(ApiError::Unauthorized)?;
    Ok(Actor {
        mfa_required: factor::required(ctx.mfa, &role, reset, mfa_verified),
        mfa_verified,
        roles,
        id,
        username,
        display,
        role,
    })
}

/// Le client peut récupérer sa session après un rechargement sans conserver de jeton dans le stockage web.
async fn session(
    Extension(ctx): Extension<Context>,
    h: HeaderMap,
) -> Result<Json<Value>, ApiError> {
    Ok(session_actor(&ctx, &h, false)
        .await?
        .payload(cookie(&h, "donj_stock_csrf")?))
}

/// Je révoque le jeton en base avant de permettre à un autre opérateur de prendre la main.
async fn logout(Extension(ctx): Extension<Context>, h: HeaderMap) -> Result<Response, ApiError> {
    let actor = session_actor(&ctx, &h, true).await?;
    let mut tx = ctx.db.begin().await?;
    let deleted = sqlx::query("DELETE FROM public.sessions WHERE token_hash=$1 AND account_id=$2")
        .bind(digest(cookie(&h, "donj_stock_session")?))
        .bind(actor.id)
        .execute(&mut *tx)
        .await?;
    if deleted.rows_affected() == 1 {
        sqlx::query("INSERT INTO public.audit_events(actor_id,operation,subject_id) VALUES ($1,'LOGOUT',$1)").bind(actor.id).execute(&mut *tx).await?;
    }
    tx.commit().await?;
    let mut response = StatusCode::NO_CONTENT.into_response();
    cookies(&mut response, "", "", 0, ctx.origin.starts_with("https://"))?;
    Ok(response)
}
