//! Je relie un seul poste Electron à son stock local. Le lanceur transmet par
//! un tube privé l'identité, le ticket unique et la politique de sauvegarde.
//! Ce module n'est pas monté sur le serveur web.
mod files;
use super::{Actor, cookies, digest, token};
use crate::ApiError;
use argon2::{Argon2, PasswordHash, PasswordVerifier};
use axum::{
    Extension, Json, Router,
    extract::Request,
    http::{HeaderMap, Method, StatusCode, header},
    middleware::{self, Next},
    response::{IntoResponse, Response},
    routing::post,
};
use platform::{Context, Failure, Service};
use serde::Deserialize;
use serde_json::json;
use std::{
    io::{BufRead, IsTerminal, Read},
    path::PathBuf,
    sync::{
        Arc, Mutex,
        atomic::{AtomicU64, Ordering},
    },
    time::{SystemTime, UNIX_EPOCH},
};
use subtle::ConstantTimeEq;
use tokio::sync::oneshot;
use uuid::Uuid;
use zeroize::Zeroizing;

/// Aucun nom de compte ni chemin d'installation ne vient de la page web.
#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Startup {
    username: String,
    device_code: String,
    password: String,
    ticket: String,
    proof: String,
    database_url: String,
    web_root: PathBuf,
    restrict_at: Option<u64>,
}

struct Desktop {
    ctx: Context,
    account: Uuid,
    version: i64,
    device: String,
    proof: String,
    ticket: Mutex<Option<Vec<u8>>>,
    restrict_at: AtomicU64,
    files: files::Assets,
}

/// Le navigateur n'obtient qu'une session HTTP habituelle. Le ticket de
/// démarrage ne peut pas servir à deux onglets ou à un deuxième poste.
fn consume(ticket: &Mutex<Option<Vec<u8>>>, value: &str) -> Result<(), ApiError> {
    let mut slot = ticket.lock().map_err(|_| ApiError::Unavailable)?;
    if value.len() != 43
        || !slot
            .as_ref()
            .is_some_and(|expected| bool::from(expected.as_slice().ct_eq(&digest(value))))
    {
        return Err(ApiError::Forbidden);
    }
    *slot = None;
    Ok(())
}

/// Je relis le compte au dernier moment. Un retrait de droit ou une activation
/// du second facteur ne doivent jamais être annulés par la session du poste.
async fn login(
    Extension(local): Extension<Arc<Desktop>>,
    headers: HeaderMap,
) -> Result<Response, ApiError> {
    if headers.get_all(header::ORIGIN).iter().count() != 1
        || headers.get(header::ORIGIN).and_then(|v| v.to_str().ok())
            != Some(local.ctx.origin.as_str())
        || headers.get_all("x-stockpro-desktop-token").iter().count() != 1
    {
        return Err(ApiError::Forbidden);
    }
    let supplied = headers
        .get("x-stockpro-desktop-token")
        .and_then(|v| v.to_str().ok())
        .ok_or(ApiError::Forbidden)?;
    consume(&local.ticket, supplied)?;
    let mut tx = local.ctx.db.begin().await?;
    let (username,display,role,roles)=sqlx::query_as::<_,(String,String,String,Vec<String>)>(
        "SELECT username,display_name,role,roles FROM public.accounts
         WHERE id=$1 AND active AND version=$2 AND NOT mfa_reset AND mfa_last_step IS NULL FOR SHARE")
        .bind(local.account).bind(local.version).fetch_optional(&mut *tx).await?.ok_or(ApiError::Forbidden)?;
    let (secret, csrf) = (token(), token());
    // Une session du poste précédent ne survit pas à une nouvelle prise de poste.
    sqlx::query("DELETE FROM public.sessions WHERE account_id=$1 OR expires_at<=now()")
        .bind(local.account)
        .execute(&mut *tx)
        .await?;
    sqlx::query("INSERT INTO public.sessions(token_hash,csrf_hash,account_id,account_version,expires_at,mfa_verified)
        VALUES($1,$2,$3,$4,clock_timestamp()+interval '12 hours',false)")
        .bind(digest(&secret)).bind(digest(&csrf)).bind(local.account).bind(local.version).execute(&mut *tx).await?;
    sqlx::query("INSERT INTO public.audit_events(actor_id,operation,subject_id,details) VALUES($1,'LOGIN',$1,$2)")
        .bind(local.account).bind(json!({"deviceCode":local.device,"mode":"desktop"})).execute(&mut *tx).await?;
    tx.commit().await?;
    let mut response = Actor {
        id: local.account,
        role,
        roles,
        username,
        display,
        mfa_required: false,
        mfa_verified: false,
    }
    .payload(&csrf)
    .into_response();
    cookies(&mut response, &secret, &csrf, 43200, false)?;
    Ok(response)
}

/// Quand la protection externe est trop ancienne, je laisse disponibles les
/// preuves et les remises physiques nécessaires après une mission commencée.
fn allowed_in_incident(path: &str) -> bool {
    if matches!(
        path,
        "/auth/desktop-session" | "/auth/logout" | "/scan/resolve" | "/pallets/exit-proposals"
    ) {
        return true;
    }
    let mut pieces = path.split('/');
    matches!((pieces.next(),pieces.next(),pieces.next(),pieces.next(),pieces.next()),
       (Some(""),Some("pallet-exit-missions"),Some(code),Some("restack"|"resume-restack"|"abort"|"reject-location"),None) if !code.is_empty())
}

/// La disponibilité et l'identité du processus sont deux garanties différentes.
/// Le témoin de démarrage n'est jamais le ticket qui autorise la connexion.
async fn guard(Extension(local): Extension<Arc<Desktop>>, req: Request, next: Next) -> Response {
    let origin = &local.ctx.origin;
    if req
        .headers()
        .get(header::HOST)
        .and_then(|v| v.to_str().ok())
        != origin.strip_prefix("http://")
        || req
            .headers()
            .get_all(header::ORIGIN)
            .iter()
            .any(|v| v.as_bytes() != origin.as_bytes())
    {
        return StatusCode::FORBIDDEN.into_response();
    }
    let path = req.uri().path();
    if req.method() == Method::GET
        && let Some(file) = local.files.get(path)
    {
        return file;
    }
    let path = path.strip_prefix("/api/").map_or(path, |_| &path[4..]);
    if path == "/auth/login" {
        return StatusCode::FORBIDDEN.into_response();
    }
    let now = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(u128::MAX, |value| value.as_millis());
    if !matches!(*req.method(), Method::GET | Method::HEAD)
        && now >= u128::from(local.restrict_at.load(Ordering::Acquire))
        && !(req.method() == Method::POST && allowed_in_incident(path))
    {
        return (StatusCode::CONFLICT,Json(json!({"code":"EXTERNAL_BACKUP_OVERDUE","message":"Copie externe en retard. Faites contrôler la protection du poste avant une nouvelle opération."}))).into_response();
    }
    let ready = path == "/health/ready";
    let mut response = next.run(req).await;
    if ready && response.status().is_success() {
        response.headers_mut().insert(
            "x-donj-instance",
            local
                .ctx
                .identity
                .id
                .to_string()
                .parse()
                .expect("UUID ASCII"),
        );
        response.headers_mut().insert(
            "x-donj-edition",
            local.ctx.identity.mode.parse().expect("édition ASCII"),
        );
        response
            .headers_mut()
            .insert("x-donj-launch", local.proof.parse().expect("témoin ASCII"));
    }
    response
}

/// Le canal de contrôle est hérité du lanceur. Sa fermeture, même accidentelle,
/// demande l'arrêt après la dernière transaction. Aucun port de contrôle n'est ouvert.
fn watch(local: Arc<Desktop>) -> oneshot::Receiver<()> {
    let (stop, rx) = oneshot::channel();
    std::thread::spawn(move || {
        let input = std::io::stdin();
        let mut reader = input.lock();
        loop {
            let mut line = String::new();
            if !matches!(reader.by_ref().take(64).read_line(&mut line), Ok(1..=63)) {
                break;
            }
            let Some(delay) = line.trim().strip_prefix("protect ") else {
                break;
            };
            let Ok(until) = delay.parse::<u64>() else {
                break;
            };
            // Le canal ne sert qu'à prolonger une politique déjà active.
            if local.restrict_at.load(Ordering::Acquire) != u64::MAX && until != u64::MAX {
                local.restrict_at.store(until, Ordering::Release);
            }
        }
        let _ = stop.send(());
    });
    rx
}

/// Je vérifie d'abord le mot de passe technique associé au compte Windows
/// par l'initialisation. Un nom connu seul n'accorde aucun accès.
async fn identify(
    ctx: &Context,
    user: &str,
    password: Zeroizing<String>,
) -> Result<(Uuid, i64), Failure> {
    let (account, version, hash) = sqlx::query_as::<_, (Uuid, i64, String)>(
        "SELECT id,version,password_hash FROM public.accounts WHERE username=$1 AND active
         AND NOT mfa_reset AND mfa_last_step IS NULL",
    )
    .bind(user)
    .fetch_optional(&ctx.db)
    .await?
    .ok_or(Failure::Incompatible)?;
    tokio::task::spawn_blocking(move || {
        let value = PasswordHash::new(&hash).map_err(|_| Failure::Incompatible)?;
        Argon2::default()
            .verify_password(password.as_bytes(), &value)
            .map_err(|_| Failure::Incompatible)
    })
    .await
    .map_err(|_| Failure::Shutdown)??;
    Ok((account, version))
}

/// Je refuse un appel interactif ou un autre moteur. La base reste en boucle
/// locale même si l'environnement du poste contient un profil d'hébergement.
pub async fn serve() -> Result<(), Failure> {
    if std::io::stdin().is_terminal() || std::env::var_os("DONJ_STOCK_MFA_POLICY").is_some() {
        return Err(Failure::Config);
    }
    let mut raw = Zeroizing::new(String::new());
    std::io::stdin()
        .lock()
        .take(16384)
        .read_line(&mut raw)
        .map_err(|_| Failure::Config)?;
    let input: Startup = serde_json::from_str(&raw).map_err(|_| Failure::Config)?;
    drop(raw);
    let valid = |s: &str| {
        s.len() == 43
            && s.bytes()
                .all(|c| c.is_ascii_alphanumeric() || matches!(c, b'-' | b'_'))
    };
    if !valid(&input.ticket)
        || !valid(&input.proof)
        || input.ticket == input.proof
        || !valid(&input.password)
        || !input.username.starts_with("desktop.")
        || !input.device_code.starts_with("STOCKPRO-DESKTOP-")
        || input.device_code.len() > 64
        || !input
            .device_code
            .bytes()
            .all(|c| c.is_ascii_uppercase() || c.is_ascii_digit() || c == b'-')
    {
        return Err(Failure::Config);
    }
    let db_url = Zeroizing::new(input.database_url);
    let address = Service::Stock.local_addr()?;
    let identity = Service::Stock.identity()?;
    let (_, endpoint) = db_url
        .strip_prefix("postgresql://donjdev_rack_app:")
        .and_then(|s| s.split_once("@127.0.0.1:"))
        .filter(|(s, _)| valid(s))
        .ok_or(Failure::Config)?;
    endpoint
        .strip_suffix("/donjdev_rack_pro")
        .and_then(|p| p.parse::<u16>().ok())
        .filter(|p| *p > 0)
        .ok_or(Failure::Config)?;
    let listener = tokio::net::TcpListener::bind(address)
        .await
        .map_err(|_| Failure::Bind)?;
    let files = files::Assets::open(&input.web_root)?;
    let db = platform::connect(&db_url).await?;
    drop(db_url);
    crate::SCHEMA.verify(&db, identity).await?;
    let ctx = Context {
        db: db.clone(),
        identity,
        schema: crate::SCHEMA,
        origin: format!("http://{address}"),
        mfa: platform::MfaRequirement::Optional,
    };
    let (account, version) =
        identify(&ctx, &input.username, Zeroizing::new(input.password)).await?;
    let local = Arc::new(Desktop {
        ctx: ctx.clone(),
        account,
        version,
        device: input.device_code,
        proof: input.proof,
        ticket: Mutex::new(Some(digest(&input.ticket))),
        restrict_at: AtomicU64::new(input.restrict_at.unwrap_or(u64::MAX)),
        files,
    });
    let stop = watch(local.clone());
    let routes = crate::routes().merge(Router::new().route("/auth/desktop-session", post(login)));
    let app = platform::application(ctx, routes)
        .layer(middleware::from_fn(guard))
        .layer(Extension(local));
    let result = axum::serve(listener, app)
        .with_graceful_shutdown(async {
            let _ = stop.await;
        })
        .await;
    db.close().await;
    result.map_err(|_| Failure::Shutdown)
}

#[cfg(test)]
mod tests {
    use super::*;
    /// Un mauvais jeton ne consomme pas celui du poste. Un bon jeton ne fonctionne qu'une fois.
    #[test]
    fn one_time_ticket() {
        let value = token();
        let guard = Mutex::new(Some(digest(&value)));
        assert!(consume(&guard, &token()).is_err());
        assert!(consume(&guard, &value).is_ok());
        assert!(consume(&guard, &value).is_err());
    }
    /// Une restriction laisse les remises en sécurité sans rendre une nouvelle sortie possible.
    #[test]
    fn restriction_preserves_safe_return() {
        for p in [
            "/auth/desktop-session",
            "/scan/resolve",
            "/pallet-exit-missions/M1/restack",
            "/pallet-exit-missions/M1/abort",
        ] {
            assert!(allowed_in_incident(p));
        }
        for p in [
            "/pallets",
            "/pallets/X/move",
            "/pallet-exit-missions/M1/ship-target",
            "/admin/abort",
            "/outbound-orders/1/depart",
        ] {
            assert!(!allowed_in_incident(p));
        }
    }
}
