//! Je ne monte les échanges que sur le serveur explicitement configuré.
//! Chaque route externe est choisie par son droit, avant tout appel aux mêmes
//! contrôles de stock qu'au guichet. Une clé ne crée jamais de session web.
mod access;
mod admin;
mod feed;

use crate::{
    ApiError, auth, corrections, exit, map,
    operations::{Body, Created},
    read, receive, suggest,
};
use axum::{
    Extension, Json, Router,
    extract::{Path, Request},
    http::{HeaderMap, Method, StatusCode},
    middleware::{self, Next},
    response::Response,
    routing::{get, post},
};
use platform::{Context, Failure};
use ring::hmac;
use serde_json::{Value, json};
use sqlx::PgConnection;
use std::sync::Arc;
use stock_application::movement::{MoveRequest, move_pallet_with_key};
use uuid::Uuid;

/// Sans activation expresse, aucune route externe n'est disponible. Le secret
/// d'installation ne peut ni être affiché ni figurer dans un message de journal.
#[derive(Clone)]
pub struct Settings(Option<Arc<hmac::Key>>);

impl Settings {
    /// Je refuse une activation ambiguë et un secret court dès le démarrage.
    pub fn parse(enabled: Option<&str>, pepper: Option<&str>) -> Result<Self, Failure> {
        match enabled {
            None | Some("false") => Ok(Self(None)),
            Some("true") => {
                let secret = pepper
                    .filter(|s| {
                        s.trim() == *s
                            && s.chars().count() >= 32
                            && s.len() <= 1024
                            && !s.chars().any(char::is_control)
                    })
                    .ok_or(Failure::Config)?;
                Ok(Self(Some(Arc::new(hmac::Key::new(
                    hmac::HMAC_SHA256,
                    secret.as_bytes(),
                )))))
            }
            _ => Err(Failure::Config),
        }
    }
}

struct Principal {
    actor: auth::Actor,
    client: i64,
    name: String,
    key: i64,
    label: String,
}

// L'identité ne vit que pendant l'appel du gestionnaire autorisé. Elle suit
// la tâche asynchrone, jamais un fil partagé ni une connexion du pool.
tokio::task_local! { static PRINCIPAL: Principal; }

/// Le chemin de session habituel reste obligatoire hors des routes autorisées.
pub(crate) fn actor() -> Option<auth::Actor> {
    PRINCIPAL.try_with(|p| p.actor.clone()).ok()
}

/// Je revérifie la clé au début de la transaction d'écriture. La vérification
/// lie également les mouvements et l'audit à cette clé précise.
pub(crate) async fn bind(db: &mut PgConnection, actor: Uuid) -> Result<(), ApiError> {
    if let Ok(key) = PRINCIPAL.try_with(|p| p.key) {
        let valid: bool = sqlx::query_scalar("SELECT public.bind_integration($1,$2)")
            .bind(actor)
            .bind(key)
            .fetch_one(db)
            .await?;
        if !valid {
            return Err(ApiError::Unauthorized);
        }
    }
    Ok(())
}

/// Le filtre est posé sur les routes existantes uniquement. Même une erreur
/// de méthode ne peut pas ouvrir l'administration ni les chemins internes.
fn protected(router: Router, scope: &'static str) -> Router {
    router.route_layer(middleware::from_fn(
        move |Extension(ctx): Extension<Context>,
              Extension(guard): Extension<access::Guard>,
              req: Request,
              next: Next| async move {
            if req.method() == Method::OPTIONS {
                return Ok::<Response, ApiError>(next.run(req).await);
            }
            let peer = req
                .extensions()
                .get::<axum::extract::ConnectInfo<std::net::SocketAddr>>()
                .ok_or(ApiError::Forbidden)?
                .0
                .ip();
            let principal = guard.authenticate(&ctx, req.headers(), peer, scope).await?;
            Ok(PRINCIPAL.scope(principal, next.run(req)).await)
        },
    ))
}

/// Je n'expose que les opérations prévues, séparées en lecture, écriture,
/// correction et rattrapage. Une suggestion par POST reste une lecture.
pub fn routes(settings: Settings) -> Router {
    let Some(key) = settings.0 else {
        return Router::new();
    };
    let read_only = Router::new()
        .route("/pallets", get(read::list))
        .route("/pallets/{code}", get(read::pallet))
        .route("/scan/resolve", post(read::scan))
        .route("/locations/{code}", get(location))
        .route("/racks/{code}", get(rack))
        .merge(map::integration_routes())
        .merge(suggest::routes())
        .merge(exit::read_routes());
    let write = receive::integration_routes()
        .route("/pallets/{code}/move", post(confirm))
        .merge(exit::write_routes());
    let api = protected(Router::new().route("/ping", get(ping)), "health:read")
        .merge(protected(read_only, "stock:read"))
        .merge(protected(write, "stock:write"))
        .merge(protected(
            corrections::integration_routes(),
            "stock:correct",
        ))
        .merge(protected(
            Router::new().route("/changes", get(feed::changes)),
            "sync:read",
        ))
        .layer(Extension(access::Guard::new(key.clone())));
    Router::new()
        .nest("/integrations/v1", api)
        .nest("/integrations/admin", admin::routes(key))
}

/// Je ne révèle aucun secret à l'outil qui vérifie sa connexion.
async fn ping() -> Result<Json<Value>, ApiError> {
    PRINCIPAL.try_with(|p|Json(json!({"ok":true,"apiVersion":"v1","serverTime":sqlx::types::chrono::Utc::now(),
        "client":{"id":p.client.to_string(),"name":p.name,"keyId":p.key.to_string(),"keyName":p.label}})))
        .map_err(|_|ApiError::Unauthorized)
}

/// Le résolveur de scan garantit la même projection qu'au terminal.
async fn inspect(
    ctx: Context,
    h: HeaderMap,
    code: String,
    kind: &str,
    key: &str,
) -> Result<Json<Value>, ApiError> {
    let Json(mut data) = read::scan(
        Extension(ctx),
        h,
        Ok(Json(read::ScanInput {
            code,
            site_id: None,
        })),
    )
    .await?;
    if data["kind"] != kind {
        return Err(ApiError::Invalid);
    }
    Ok(Json(data[key].take()))
}

/// Le code doit identifier une case et non une palette située dessus.
async fn location(
    Extension(ctx): Extension<Context>,
    headers: HeaderMap,
    Path(code): Path<String>,
) -> Result<Json<Value>, ApiError> {
    inspect(ctx, headers, code, "LOCATION", "location").await
}

/// Je refuse un code valide mais appartenant à une autre catégorie.
async fn rack(
    Extension(ctx): Extension<Context>,
    headers: HeaderMap,
    Path(code): Path<String>,
) -> Result<Json<Value>, ApiError> {
    inspect(ctx, headers, code, "RACK", "rack").await
}

/// Le déplacement réutilise la transaction et les verrous du cariste.
async fn confirm(
    Extension(ctx): Extension<Context>,
    Path(code): Path<String>,
    body: Body<MoveRequest>,
) -> Created {
    let (actor, key) = PRINCIPAL
        .try_with(|p| (p.actor.id, p.key))
        .map_err(|_| ApiError::Unauthorized)?;
    let result = move_pallet_with_key(
        &ctx.db,
        actor,
        &code,
        body.map_err(|_| ApiError::Invalid)?.0,
        Some(key),
    )
    .await?;
    Ok((StatusCode::CREATED, Json(result)))
}
