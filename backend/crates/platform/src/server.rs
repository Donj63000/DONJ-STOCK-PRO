//! Je distingue la disponibilité du processus et la vérification effective de sa base.
//! L’administration reste une commande locale, séparée des appels des opérateurs.
use crate::{Failure, Identity, Schema, connect};
use axum::{
    Extension, Json, Router,
    extract::{DefaultBodyLimit, Request},
    http::{HeaderValue, StatusCode},
    middleware::{self, Next},
    response::{IntoResponse, Response},
    routing::get,
};
use chrono::{SecondsFormat, Utc};
use serde_json::json;
use sqlx::PgPool;
use std::time::Duration;
use uuid::Uuid;

/// Je relis cette exigence à chaque vérification de session. Une politique
/// renforcée au redémarrage s'applique aussi aux connexions déjà présentes.
#[derive(Clone, Copy, Default, PartialEq, Eq, Debug)]
pub enum MfaRequirement {
    #[default]
    Optional,
    Administrators,
    All,
}

/// Cette installation est choisie au démarrage. Aucun champ HTTP ne modifie la connexion SQL.
#[derive(Clone)]
pub struct Context {
    pub db: PgPool,
    pub identity: Identity,
    pub schema: Schema,
    pub origin: String,
    pub mfa: MfaRequirement,
}

/// Le préfixe public et les chemins historiques aboutissent aux mêmes contrôles.
pub fn application(ctx: Context, routes: Router) -> Router {
    let endpoints = routes
        .route("/health", get(alive))
        .route("/health/liveness", get(alive))
        .route("/health/ready", get(ready));
    Router::new()
        .nest("/api", endpoints.clone())
        .merge(endpoints)
        .fallback(|| async {
            (
                StatusCode::NOT_FOUND,
                Json(json!({"code":"NOT_FOUND","message":"Ressource introuvable."})),
            )
        })
        .layer(DefaultBodyLimit::max(256 * 1024))
        .layer(middleware::from_fn(headers))
        .layer(Extension(ctx))
}

/// Je refuse toute origine étrangère dès qu’une page tente de transmettre une commande.
/// Les erreurs ont une référence exploitable sans enregistrer le contenu de la requête.
async fn headers(Extension(ctx): Extension<Context>, req: Request, next: Next) -> Response {
    let id = Uuid::new_v4().to_string();
    let allowed = crate::web::accepts(&ctx.origin, req.headers(), req.method(), req.uri().path());
    let mut response = if allowed {
        next.run(req).await
    } else {
        (
            StatusCode::FORBIDDEN,
            Json(json!({"code":"ORIGIN_DENIED","message":"Origine refusée."})),
        )
            .into_response()
    };
    let h = response.headers_mut();
    h.insert("cache-control", HeaderValue::from_static("no-store"));
    h.insert(
        "x-content-type-options",
        HeaderValue::from_static("nosniff"),
    );
    h.insert(
        "content-security-policy",
        HeaderValue::from_static("default-src 'none'; frame-ancestors 'none'"),
    );
    h.insert(
        "x-request-id",
        HeaderValue::from_str(&id).expect("UUID ASCII"),
    );
    if response.status().is_server_error() {
        eprintln!(
            "Requête {id} en échec, statut {}.",
            response.status().as_u16()
        );
    }
    response
}

/// La sonde de vie doit fonctionner même pendant une indisponibilité SQL.
async fn alive(Extension(ctx): Extension<Context>) -> Json<serde_json::Value> {
    Json(
        json!({"service":ctx.identity.service.name(),"status":"ok","timestamp":Utc::now().to_rfc3339_opts(SecondsFormat::Millis,true)}),
    )
}

/// Je borne le contrôle et garde le détail du schéma hors de la réponse publique.
async fn ready(Extension(ctx): Extension<Context>) -> Response {
    match tokio::time::timeout(Duration::from_secs(2),ctx.schema.verify(&ctx.db,ctx.identity)).await{
        Ok(Ok(()))=>alive(Extension(ctx)).await.into_response(),
        _=>(StatusCode::SERVICE_UNAVAILABLE,Json(json!({"code":"SERVICE_NOT_READY","message":"Le service est temporairement indisponible."}))).into_response()
    }
}

/// Le serveur n'appelle jamais ces commandes. L'option de mise à niveau consigne
/// la confirmation de l'opérateur, qui doit avoir restauré et contrôlé sa copie.
pub async fn administration(schema: Schema) -> Result<(), Failure> {
    let service = schema.service;
    let id = service.identity()?;
    let command = std::env::args().skip(1).collect::<Vec<_>>();
    match command.as_slice() {
        [op, confirmation] if op == "upgrade" && confirmation == "--backup-verified" => {
            let role = service.read("RUNTIME_ROLE")?;
            let pool = connect(&service.read("ADMIN_DATABASE_URL")?).await?;
            let updated = schema.upgrade(&pool, id, &role).await?;
            pool.close().await;
            if updated {
                println!("Mise à niveau validée. Vérifiez le stock et les accès avant la reprise.");
            } else {
                println!("Installation déjà à jour. Aucun changement.");
            }
        }
        [op] if op == "upgrade" => {
            eprintln!(
                "Contrôlez d'abord la restauration sur une copie isolée, puis utilisez upgrade --backup-verified."
            );
            return Err(Failure::Config);
        }
        [op] if op == "init" => {
            let role = service.read("RUNTIME_ROLE")?;
            let pool = connect(&service.read("ADMIN_DATABASE_URL")?).await?;
            schema.initialize(&pool, id, &role).await?;
            pool.close().await;
            println!("Installation vérifiée et initialisée.");
        }
        [op] if op == "verify" => {
            let pool = connect(&service.read("DATABASE_URL")?).await?;
            schema.verify(&pool, id).await?;
            pool.close().await;
            println!("Installation conforme.");
        }
        _ => return Err(Failure::Config),
    }
    Ok(())
}

/// Je laisse terminer les confirmations en cours avant de fermer les connexions SQL.
pub async fn serve(schema: Schema, routes: Router) -> Result<(), Failure> {
    serve_checked(schema, routes, MfaRequirement::Optional, async |_| Ok(())).await
}

/// Le processus vérifie la configuration privée de son installation avant
/// d'accepter un seul client. Les deux services ont des secrets indépendants.
pub async fn serve_checked(
    schema: Schema,
    routes: Router,
    mfa: MfaRequirement,
    check: impl AsyncFnOnce(&Context) -> Result<(), Failure>,
) -> Result<(), Failure> {
    let service = schema.service;
    let address = service.local_addr()?;
    let origin = crate::web::origin(service, address, mfa)?;
    let identity = service.identity()?;
    let db = connect(&service.read("DATABASE_URL")?).await?;
    schema.verify(&db, identity).await?;
    let context = Context {
        db: db.clone(),
        identity,
        schema,
        origin,
        mfa,
    };
    check(&context).await?;
    let router = application(context, routes);
    let listener = tokio::net::TcpListener::bind(address)
        .await
        .map_err(|_| Failure::Bind)?;
    println!(
        "{} {} disponible sur {address}",
        service.name(),
        env!("CARGO_PKG_VERSION")
    );
    // La limite des raccordements utilise l'adresse du pair TCP, jamais
    // une adresse écrite par le client dans ses en-têtes HTTP.
    let result = axum::serve(
        listener,
        router.into_make_service_with_connect_info::<std::net::SocketAddr>(),
    )
    .with_graceful_shutdown(shutdown())
    .await;
    db.close().await;
    result.map_err(|_| Failure::Shutdown)
}

/// L’arrêt Unix demandé par le superviseur suit le même chemin que Ctrl+C sur le poste.
async fn shutdown() {
    #[cfg(unix)]
    {
        if let Ok(mut stop) =
            tokio::signal::unix::signal(tokio::signal::unix::SignalKind::terminate())
        {
            tokio::select! { _=stop.recv()=>{},_=tokio::signal::ctrl_c()=>{} }
            return;
        }
    }
    let _ = tokio::signal::ctrl_c().await;
}
