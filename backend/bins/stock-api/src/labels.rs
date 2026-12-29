//! Je relie les demandes de l'écran d'impression au journal PostgreSQL.
//! La préparation fournit un aperçu sans créer de stock. Seule la relecture
//! du bon code permet de confirmer une étiquette de palette ou de rack.

mod confirm;
mod first;
mod input;
mod render;
mod repository;

use crate::{ApiError, auth};
use axum::{
    Extension, Json, Router,
    extract::{Path, rejection::JsonRejection},
    http::{HeaderMap, StatusCode},
    response::{IntoResponse, Response},
    routing::{MethodRouter, get, post},
};
use platform::Context;
use serde_json::{Map, Value, json};
use sqlx::{Postgres, Transaction};
use stock_domain::{ScanKind, parse_scan};
use uuid::Uuid;

type Result<T> = std::result::Result<T, Error>;
type Body = std::result::Result<Json<Map<String, Value>>, JsonRejection>;
type Reply = Result<(StatusCode, Json<Value>)>;

/// Les motifs métier doivent rester utilisables par l'écran sans jamais envoyer
/// au navigateur les requêtes SQL ou les détails internes du compte.
enum Error {
    Standard(ApiError),
    Specific(StatusCode, &'static str, &'static str),
}
impl Error {
    fn invalid() -> Self {
        Self::Standard(ApiError::Invalid)
    }
    fn missing() -> Self {
        Self::Standard(ApiError::Missing("PRINT_JOB_NOT_FOUND"))
    }
    fn conflict(code: &'static str, message: &'static str) -> Self {
        Self::Standard(ApiError::Conflict(code, message))
    }
    fn concurrent() -> Self {
        Self::conflict(
            "LABEL_CONCURRENT_UPDATE",
            "Une autre intervention a modifié la demande. Relisez son état.",
        )
    }
    fn permission() -> Self {
        Self::Specific(
            StatusCode::FORBIDDEN,
            "LABEL_FIRST_PERMISSION_REQUIRED",
            "Seul l'auteur de la réception ou un responsable peut préparer cette étiquette.",
        )
    }
    fn reason() -> Self {
        Self::Specific(
            StatusCode::BAD_REQUEST,
            "LABEL_REASON_REQUIRED",
            "Précisez le motif de cette impression de palette.",
        )
    }
}
impl From<ApiError> for Error {
    fn from(e: ApiError) -> Self {
        Self::Standard(e)
    }
}
impl From<sqlx::Error> for Error {
    /// Un conflit de préparation ne doit pas laisser croire à une impression réussie.
    fn from(e: sqlx::Error) -> Self {
        if let sqlx::Error::Database(ref cause) = e {
            if cause.constraint() == Some("one_label_pending") {
                return Self::conflict(
                    "LABEL_PENDING_JOB_EXISTS",
                    "Une demande existe déjà pour cette étiquette.",
                );
            }
            if matches!(cause.code().as_deref(), Some("40001" | "40P01" | "55P03")) {
                return Self::concurrent();
            }
        }
        Self::Standard(ApiError::Unavailable)
    }
}
impl IntoResponse for Error {
    fn into_response(self) -> Response {
        match self {
            Self::Standard(error) => error.into_response(),
            Self::Specific(status, code, message) => {
                (status, Json(json!({"code":code,"message":message}))).into_response()
            }
        }
    }
}

/// Je distingue les droits de première impression des droits de réimpression.
/// Les chemins sont explicites, sans segment libre pour choisir une table.
pub fn routes() -> Router {
    Router::new()
        .route("/labels/pallets/{code}/print-jobs", target_routes("PALLET"))
        .route("/labels/racks/{rackCode}/print-jobs", target_routes("RACK"))
        .route(
            "/labels/locations/{code}/print-jobs",
            target_routes("LOCATION"),
        )
        .route("/labels/locations/print-jobs/batch", post(batch))
        .route(
            "/labels/pallets/{code}/first-print-job",
            post(prepare_first),
        )
        .route(
            "/labels/pallets/{code}/first-print-job/confirm",
            post(confirm_first),
        )
        .route("/labels/print-jobs/{id}/confirm", post(confirm_one))
        .route("/labels/print-jobs/batch-confirm", post(confirm_batch))
}

/// Je refuse toute tentative de substituer un QR de palette à une adresse ou inversement.
fn canonical(kind: &str, raw: &str) -> Result<String> {
    let parsed = parse_scan(raw).map_err(|_| Error::invalid())?;
    if !matches!(
        (kind, parsed.kind),
        ("PALLET", ScanKind::Pallet)
            | ("RACK", ScanKind::Rack)
            | ("LOCATION", ScanKind::Location(_))
    ) {
        return Err(Error::invalid());
    }
    Ok(parsed.code)
}

struct Session {
    actor: Uuid,
    manager: bool,
    tx: Transaction<'static, Postgres>,
}

/// Je contrôle l'identité et la protection CSRF avant la saisie, puis je relis
/// les rôles sous verrou pour que les droits restent valables jusqu'au commit.
async fn start(ctx: &Context, headers: &HeaderMap, write: bool, first: bool) -> Result<Session> {
    let actor = auth::user(ctx, headers, write).await?;
    let mut tx = ctx.db.begin().await?;
    sqlx::query("SET LOCAL statement_timeout='10s'")
        .execute(&mut *tx)
        .await?;
    let (manager, operator) = sqlx::query_as::<_, (bool, bool)>(
        "SELECT roles && ARRAY['ADMIN','STOCK_MANAGER'],
        'OPERATOR'=ANY(roles) FROM public.accounts WHERE id=$1 AND active FOR SHARE",
    )
    .bind(actor.id)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or(ApiError::Forbidden)?;
    if !(manager || first && operator) {
        return Err(ApiError::Forbidden.into());
    }
    Ok(Session {
        actor: actor.id,
        manager,
        tx,
    })
}

impl Session {
    /// Si le rendu d'une étiquette échoue, aucune préparation partielle ne survit.
    async fn finish(self, status: StatusCode, data: Value) -> Reply {
        self.tx.commit().await?;
        Ok((status, Json(data)))
    }
}

/// Les trois familles ont les mêmes protections, dimensions et limites d'historique.
fn target_routes(kind: &'static str) -> MethodRouter {
    get(move |Extension(ctx):Extension<Context>,Path(code):Path<String>,headers:HeaderMap|async move{
        let mut session=start(&ctx,&headers,false,false).await?;
        let code=canonical(kind,&code)?;
        let jobs=repository::history(&mut session.tx,kind,&code).await?;
        session.finish(StatusCode::OK,repository::collection(jobs)?).await
    }).post(move |Extension(ctx):Extension<Context>,Path(code):Path<String>,headers:HeaderMap,body:Body|async move{
        let mut session=start(&ctx,&headers,true,false).await?;
        let format=input::format(kind,body.map_err(|_|Error::invalid())?.0)?;
        let targets=repository::targets(&mut session.tx,kind,&[canonical(kind,&code)?]).await?;
        let job=repository::prepare(&mut session.tx,session.actor,kind,&targets,&format,false).await?
            .pop().ok_or_else(Error::missing)?;
        session.finish(StatusCode::CREATED,job.response()?).await
    })
}

/// L'intégralité de la plage doit exister avant de rendre le premier aperçu.
async fn batch(Extension(ctx): Extension<Context>, headers: HeaderMap, body: Body) -> Reply {
    let mut session = start(&ctx, &headers, true, false).await?;
    let (format, codes) = input::batch(body.map_err(|_| Error::invalid())?.0)?;
    let targets = repository::targets(&mut session.tx, "LOCATION", &codes).await?;
    let jobs = repository::prepare(
        &mut session.tx,
        session.actor,
        "LOCATION",
        &targets,
        &format,
        true,
    )
    .await?;
    session
        .finish(StatusCode::CREATED, repository::collection(jobs)?)
        .await
}

/// Je rattache la préparation à la réception de l'opérateur connecté.
async fn prepare_first(
    Extension(ctx): Extension<Context>,
    Path(code): Path<String>,
    headers: HeaderMap,
    body: Body,
) -> Reply {
    let mut session = start(&ctx, &headers, true, true).await?;
    let format = input::format("PALLET", body.map_err(|_| Error::invalid())?.0)?;
    let target = first::target(
        &mut session.tx,
        canonical("PALLET", &code)?,
        session.actor,
        session.manager,
    )
    .await?;
    let job = first::prepare(&mut session.tx, session.actor, target, format).await?;
    session.finish(StatusCode::CREATED, job.response()?).await
}

/// Le numéro de première impression est retrouvé sur le serveur et ne peut
/// jamais provenir d'une demande de réimpression sélectionnée par l'opérateur.
async fn confirm_first(
    Extension(ctx): Extension<Context>,
    Path(code): Path<String>,
    headers: HeaderMap,
    body: Body,
) -> Reply {
    let mut session = start(&ctx, &headers, true, true).await?;
    let mut decision = input::decision(body.map_err(|_| Error::invalid())?.0, false)?;
    let target = first::target(
        &mut session.tx,
        canonical("PALLET", &code)?,
        session.actor,
        session.manager,
    )
    .await?;
    let id = first::assigned(&mut session.tx, target.id)
        .await?
        .ok_or_else(Error::missing)?;
    decision.ids.push(id);
    let (mut jobs, _) = confirm::finish(&mut session.tx, session.actor, decision, true).await?;
    session
        .finish(
            StatusCode::OK,
            jobs.pop().ok_or_else(Error::missing)?.response()?,
        )
        .await
}

/// Un responsable peut clôturer une demande unique par son numéro durable.
async fn confirm_one(
    Extension(ctx): Extension<Context>,
    Path(id): Path<String>,
    headers: HeaderMap,
    body: Body,
) -> Reply {
    let mut session = start(&ctx, &headers, true, false).await?;
    let mut decision = input::decision(body.map_err(|_| Error::invalid())?.0, false)?;
    decision.ids.push(input::id(&id)?);
    let (mut jobs, _) = confirm::finish(&mut session.tx, session.actor, decision, false).await?;
    session
        .finish(
            StatusCode::OK,
            jobs.pop().ok_or_else(Error::missing)?.response()?,
        )
        .await
}

/// La réponse nomme les contrôles effectivement exigés pour la planche.
async fn confirm_batch(
    Extension(ctx): Extension<Context>,
    headers: HeaderMap,
    body: Body,
) -> Reply {
    let mut session = start(&ctx, &headers, true, false).await?;
    let decision = input::decision(body.map_err(|_| Error::invalid())?.0, true)?;
    let (jobs, required) = confirm::finish(&mut session.tx, session.actor, decision, false).await?;
    let mut result = repository::collection(jobs)?;
    result["requiredVerificationJobIds"] =
        json!(required.iter().map(i64::to_string).collect::<Vec<_>>());
    session.finish(StatusCode::OK, result).await
}
