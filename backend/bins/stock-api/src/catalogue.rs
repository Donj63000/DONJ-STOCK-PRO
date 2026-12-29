//! Les responsables de l'entreprise gèrent son catalogue sans effacer l'historique.
//! L'écriture et son audit sont validés ensemble. Les premiers usages en stock
//! verrouillent définitivement les données qui donnent un sens aux quantités.
mod edit;
mod list;
pub(crate) mod opening;
mod records;

use crate::{ApiError, auth};
use axum::{
    Extension, Json, Router,
    extract::rejection::JsonRejection,
    http::{HeaderMap, StatusCode},
    routing::{get, patch, post},
};
use platform::Context;
use serde::Deserialize;
use serde_json::{Value, json};
use sqlx::{PgConnection, Postgres, Transaction};
use uuid::Uuid;

/// Le chemin fixe le type de ressource et l'opération, indépendamment du corps.
pub fn routes() -> Router {
    Router::new()
        .route("/catalogue/entries", get(list::entries).post(create_entry))
        .route(
            "/catalogue/products",
            get(list::products).post(create_product),
        )
        .route("/catalogue/entries/{id}", patch(edit::entry))
        .route("/catalogue/products/{id}", patch(edit::product))
        .route(
            "/catalogue/entries/{id}/archive",
            post(edit::state).layer(Extension(edit::Action::ArchiveEntry)),
        )
        .route(
            "/catalogue/entries/{id}/restore",
            post(edit::state).layer(Extension(edit::Action::RestoreEntry)),
        )
        .route(
            "/catalogue/products/{id}/archive",
            post(edit::state).layer(Extension(edit::Action::ArchiveProduct)),
        )
        .route(
            "/catalogue/products/{id}/restore",
            post(edit::state).layer(Extension(edit::Action::RestoreProduct)),
        )
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Entry {
    kind: String,
    label: String,
    width_mm: Option<i32>,
    depth_mm: Option<i32>,
    height_mm: Option<i32>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Product {
    reference: String,
    name: String,
    unit_id: Uuid,
    family_id: Option<Uuid>,
    format_id: Option<Uuid>,
}

/// Je mesure le texte comme le navigateur et protège les libellés imprimables.
fn text(value: &str, max: usize) -> Result<&str, ApiError> {
    let trimmed = value.trim();
    if trimmed.is_empty()
        || trimmed.encode_utf16().count() > max
        || value.chars().any(char::is_control)
    {
        return Err(ApiError::Invalid);
    }
    Ok(trimmed)
}

/// Une unité exprime une quantité. Seul un support décrit une surface physique.
/// L'empreinte est obligatoire, la hauteur du support à vide reste facultative.
fn validate(entry: &Entry) -> Result<&str, ApiError> {
    match (
        entry.kind.as_str(),
        entry.width_mm,
        entry.depth_mm,
        entry.height_mm,
    ) {
        ("UNIT", None, None, None) => text(&entry.label, 64),
        ("FAMILY" | "FORMAT" | "STORAGE_CATEGORY", None, None, None) => text(&entry.label, 120),
        ("SUPPORT", Some(1..=10_000), Some(1..=10_000), None | Some(1..=10_000)) => {
            text(&entry.label, 100)
        }
        _ => Err(ApiError::Invalid),
    }
}

/// Je réserve la gestion et l'accès aux archives aux deux rôles responsables.
fn can_manage(actor: &auth::Actor) -> bool {
    actor
        .roles
        .iter()
        .any(|role| matches!(role.as_str(), "STOCK_MANAGER" | "ADMIN"))
}

/// Je vérifie la session et le jeton du formulaire avant d'ouvrir la transaction.
async fn manager(ctx: &Context, headers: &HeaderMap) -> Result<Uuid, ApiError> {
    let actor = auth::user(ctx, headers, true).await?;
    if !can_manage(&actor) {
        return Err(ApiError::Forbidden);
    }
    Ok(actor.id)
}

/// Je recontrôle le rôle au moment de tracer l'action. Le refus ou l'échec de
/// l'audit annule aussi la mutation. Le client reçoit l'identifiant de cette trace.
async fn audit(
    mut tx: Transaction<'_, Postgres>,
    actor: Uuid,
    operation: &str,
    subject: Uuid,
    details: Value,
) -> Result<Uuid, ApiError> {
    let event = sqlx::query_scalar(
        "INSERT INTO public.audit_events(actor_id,operation,subject_id,details)
         SELECT id,$2,$3,$4 FROM public.accounts
         WHERE active AND roles && ARRAY['STOCK_MANAGER','ADMIN'] AND id=$1 FOR SHARE RETURNING event_id",
    )
    .bind(actor)
    .bind(operation)
    .bind(subject)
    .bind(details)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or(ApiError::Forbidden)?;
    tx.commit().await?;
    Ok(event)
}

/// La clé PostgreSQL rend les comparaisons identiques lors de la création, de
/// l'édition et du rétablissement d'une archive, même si deux postes confirment.
async fn valid_label<'a>(db: &mut PgConnection, input: &'a Entry) -> Result<&'a str, ApiError> {
    let label = validate(input)?;
    if !sqlx::query_scalar::<_, bool>("SELECT public.catalogue_key($1)<>''")
        .bind(label)
        .fetch_one(db)
        .await?
    {
        return Err(ApiError::Invalid);
    }
    Ok(label)
}

/// Je distingue les contraintes métier de l'indisponibilité de la base sans
/// transmettre d'information interne au navigateur.
fn write_error(error: sqlx::Error) -> ApiError {
    if let sqlx::Error::Database(cause) = &error {
        if cause.is_unique_violation() {
            return ApiError::Conflict("CONFLICT", "Cette référence ou ce libellé existe déjà.");
        }
        if cause.code().as_deref() == Some("23514") || cause.is_foreign_key_violation() {
            return ApiError::Conflict(
                "CONFLICT",
                "Cette modification est incompatible avec le stock enregistré.",
            );
        }
    }
    error.into()
}

/// Les deux référentiels physiques conservent leurs clés contrôlées directement
/// par le stock. Les trois types descriptifs ne reçoivent aucune dimension.
async fn create_entry(
    Extension(ctx): Extension<Context>,
    headers: HeaderMap,
    body: Result<Json<Entry>, JsonRejection>,
) -> Result<(StatusCode, Json<Value>), ApiError> {
    let actor = manager(&ctx, &headers).await?;
    let input = body.map_err(|_| ApiError::Invalid)?.0;
    let mut tx = ctx.db.begin().await?;
    let id = insert_entry(&mut tx, &input).await?;
    let entry = records::entry(&mut tx, id).await?;
    let event = audit(
        tx,
        actor,
        "CATALOGUE_ENTRY_CREATED",
        id,
        json!({"after":entry}),
    )
    .await?;
    Ok((
        StatusCode::CREATED,
        Json(json!({"entry":entry,"auditLogId":event})),
    ))
}

/// Je vérifie les relations dans la transaction avant d'affecter une unité ou
/// une propriété facultative, sans déduire d'identifiants du nom du produit.
async fn create_product(
    Extension(ctx): Extension<Context>,
    headers: HeaderMap,
    body: Result<Json<Product>, JsonRejection>,
) -> Result<(StatusCode, Json<Value>), ApiError> {
    let actor = manager(&ctx, &headers).await?;
    let input = body.map_err(|_| ApiError::Invalid)?.0;
    let mut tx = ctx.db.begin().await?;
    let id = insert_product(&mut tx, input).await?;
    let product = records::product(&mut tx, id).await?;
    let event = audit(tx, actor, "PRODUCT_CREATED", id, json!({"after":product})).await?;
    Ok((
        StatusCode::CREATED,
        Json(json!({"product":product,"auditLogId":event})),
    ))
}

/// Le CSV et le formulaire passent par les mêmes contrôles et les mêmes
/// contraintes. Seul l'appelant sait si l'ensemble du lot peut être validé.
async fn insert_entry(db: &mut PgConnection, input: &Entry) -> Result<Uuid, ApiError> {
    let label = valid_label(db, input).await?;
    let id: Uuid = match input.kind.as_str() {
        "UNIT" => {
            sqlx::query_scalar("INSERT INTO public.quantity_units(label) VALUES($1) RETURNING id")
                .bind(label)
                .fetch_one(&mut *db)
                .await
        }
        "SUPPORT" => {
            sqlx::query_scalar(
                "INSERT INTO public.pallet_supports(label,width_mm,depth_mm,height_mm)
            VALUES($1,$2,$3,$4) RETURNING id",
            )
            .bind(label)
            .bind(input.width_mm)
            .bind(input.depth_mm)
            .bind(input.height_mm)
            .fetch_one(&mut *db)
            .await
        }
        _ => {
            sqlx::query_scalar(
                "INSERT INTO public.catalogue_entries(kind,label) VALUES($1,$2) RETURNING id",
            )
            .bind(&input.kind)
            .bind(label)
            .fetch_one(&mut *db)
            .await
        }
    }
    .map_err(write_error)?;
    Ok(id)
}

/// Les unités et les propriétés actives sont également vérifiées à l'import.
async fn insert_product(db: &mut PgConnection, input: Product) -> Result<Uuid, ApiError> {
    let input = records::validate_product(db, input, None).await?;
    let id: Uuid = sqlx::query_scalar(
        "INSERT INTO public.products(reference,name,unit_id,family_id,format_id) VALUES($1,$2,$3,$4,$5) RETURNING id"
    ).bind(input.reference).bind(input.name).bind(input.unit_id).bind(input.family_id).bind(input.format_id)
        .fetch_one(db).await.map_err(write_error)?;
    Ok(id)
}

/// Pour une suggestion, je lis seulement le libellé de la catégorie active.
/// Pour une réception ou une configuration, je la protège aussi de l'archivage
/// jusqu'à la fin de la transaction physique, comme pour le support.
pub(crate) async fn storage_category(
    db: &mut PgConnection,
    id: Option<Uuid>,
    lock: bool,
) -> Result<Option<String>, ApiError> {
    let Some(id) = id else { return Ok(None) };
    let sql = if lock {
        "SELECT label FROM public.catalogue_entries WHERE id=$1 AND kind='STORAGE_CATEGORY' AND archived_at IS NULL FOR SHARE"
    } else {
        "SELECT label FROM public.catalogue_entries WHERE id=$1 AND kind='STORAGE_CATEGORY' AND archived_at IS NULL"
    };
    sqlx::query_scalar(sql)
        .bind(id)
        .fetch_optional(db)
        .await?
        .map(Some)
        .ok_or(ApiError::Conflict(
            "STORAGE_CATEGORY_NOT_FOUND",
            "Cette catégorie est inconnue ou archivée. Choisissez une catégorie active.",
        ))
}
