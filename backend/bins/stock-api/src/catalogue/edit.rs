//! Je modifie une seule identité après contrôle du rôle et de la version affichée.
//! Les archives restent consultables et l'audit conserve les valeurs avant et après
//! chaque intervention. Un échec annule toutes les modifications de la transaction.

use super::{ApiError, Entry, Product, audit, manager, records, text, valid_label, write_error};
use axum::{
    Extension, Json,
    extract::{Path, rejection::JsonRejection},
    http::{HeaderMap, StatusCode},
};
use platform::Context;
use serde::Deserialize;
use serde_json::{Value, json};
use sqlx::PgConnection;
use uuid::Uuid;

/// Le navigateur ne choisit jamais la nature d'un référentiel déjà créé.
#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub(super) struct EntryEdit {
    expected_version: i32,
    label: String,
    width_mm: Option<i32>,
    depth_mm: Option<i32>,
    height_mm: Option<i32>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub(super) struct ProductEdit {
    expected_version: i32,
    reference: String,
    name: String,
    unit_id: Uuid,
    family_id: Option<Uuid>,
    format_id: Option<Uuid>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub(super) struct State {
    expected_version: i32,
    reason: String,
}

/// Les routes d'archivage se distinguent par une constante serveur et le motif
/// vient du responsable. Ni le type ni la date ne sont modifiables dans le JSON.
#[derive(Clone, Copy)]
pub(super) enum Action {
    ArchiveEntry,
    RestoreEntry,
    ArchiveProduct,
    RestoreProduct,
}

/// Je relis la ligne après le verrou. Seuls des noms de tables fixes entrent
/// dans le SQL. Un changement de version conserve le brouillon de l'autre poste.
struct Current {
    id: Uuid,
    table: &'static str,
    locked: bool,
    before: Value,
}

impl Current {
    async fn lock(
        db: &mut PgConnection,
        raw: &str,
        product: bool,
        version: i32,
        restore: bool,
    ) -> Result<Self, ApiError> {
        let id = Uuid::parse_str(raw).map_err(|_| ApiError::Invalid)?;
        if id.is_nil() || version < 1 {
            return Err(ApiError::Invalid);
        }
        let (table, marker) = if product {
            ("products", "unit_locked_at IS NOT NULL")
        } else {
            match records::entry(db, id).await?["kind"].as_str() {
                Some("UNIT") => ("quantity_units", "quantity_label_locked_at IS NOT NULL"),
                Some("SUPPORT") => ("pallet_supports", "dimensions_locked_at IS NOT NULL"),
                Some("FAMILY" | "FORMAT" | "STORAGE_CATEGORY") => ("catalogue_entries", "false"),
                _ => return Err(ApiError::Unavailable),
            }
        };
        let locked = sqlx::query_scalar(&format!(
            "SELECT {marker} FROM public.{table} WHERE id=$1 FOR UPDATE"
        ))
        .bind(id)
        .fetch_optional(&mut *db)
        .await?
        .ok_or(ApiError::Missing("NOT_FOUND"))?;
        let before = if product {
            records::product(db, id).await?
        } else {
            records::entry(db, id).await?
        };
        if before["version"] != version {
            return Err(ApiError::Conflict(
                "CONFLICT",
                "Le catalogue a changé. Rechargez la fiche avant de confirmer.",
            ));
        }
        if before["archivedAt"].is_null() == restore {
            return Err(ApiError::Conflict(
                "CONFLICT",
                if restore {
                    "Cette fiche est déjà active."
                } else {
                    "Cette fiche est archivée."
                },
            ));
        }
        Ok(Self {
            id,
            table,
            locked,
            before,
        })
    }

    /// Même une modification de la seule hauteur du support changerait une
    /// mesure historique. Un changement de libellé d'unité changerait le stock.
    fn check_usage(&self, input: &Entry, label: &str) -> Result<(), ApiError> {
        if !self.locked {
            return Ok(());
        }
        if input.kind == "UNIT" && self.before["label"] != label {
            return Err(ApiError::Conflict(
                "CONFLICT",
                "Cette unité a déjà été utilisée. Créez une autre unité.",
            ));
        }
        if input.kind == "SUPPORT"
            && (self.before["widthMm"] != json!(input.width_mm)
                || self.before["depthMm"] != json!(input.depth_mm)
                || self.before["heightMm"] != json!(input.height_mm))
        {
            return Err(ApiError::Conflict(
                "CONFLICT",
                "Ce support a déjà été utilisé. Créez un autre support pour ces dimensions.",
            ));
        }
        Ok(())
    }
}

/// Une mise à jour conserve le type du référentiel, y compris pour un support.
pub(super) async fn entry(
    Extension(ctx): Extension<Context>,
    headers: HeaderMap,
    Path(raw): Path<String>,
    body: Result<Json<EntryEdit>, JsonRejection>,
) -> Result<Json<Value>, ApiError> {
    let actor = manager(&ctx, &headers).await?;
    let patch = body.map_err(|_| ApiError::Invalid)?.0;
    let mut tx = ctx.db.begin().await?;
    let row = Current::lock(&mut tx, &raw, false, patch.expected_version, false).await?;
    let input = Entry {
        kind: row.before["kind"]
            .as_str()
            .ok_or(ApiError::Unavailable)?
            .to_owned(),
        label: patch.label,
        width_mm: patch.width_mm,
        depth_mm: patch.depth_mm,
        height_mm: patch.height_mm,
    };
    let label = valid_label(&mut tx, &input).await?;
    row.check_usage(&input, label)?;
    let update = if input.kind == "SUPPORT" {
        sqlx::query(
            "UPDATE public.pallet_supports SET label=$2,width_mm=$3,depth_mm=$4,height_mm=$5,
            version=version+1 WHERE id=$1",
        )
        .bind(row.id)
        .bind(label)
        .bind(input.width_mm)
        .bind(input.depth_mm)
        .bind(input.height_mm)
        .execute(&mut *tx)
        .await
    } else {
        sqlx::query(&format!(
            "UPDATE public.{} SET label=$2,version=version+1 WHERE id=$1",
            row.table
        ))
        .bind(row.id)
        .bind(label)
        .execute(&mut *tx)
        .await
    };
    update.map_err(write_error)?;
    let after = records::entry(&mut tx, row.id).await?;
    let event = audit(
        tx,
        actor,
        "CATALOGUE_ENTRY_UPDATED",
        row.id,
        json!({"before":row.before,"after":after}),
    )
    .await?;
    Ok(Json(json!({"entry":after,"auditLogId":event})))
}

/// Je bloque les changements de référence et d'unité après première utilisation,
/// y compris si le stock actuel ne contient plus une seule ligne de ce produit.
pub(super) async fn product(
    Extension(ctx): Extension<Context>,
    headers: HeaderMap,
    Path(raw): Path<String>,
    body: Result<Json<ProductEdit>, JsonRejection>,
) -> Result<Json<Value>, ApiError> {
    let actor = manager(&ctx, &headers).await?;
    let patch = body.map_err(|_| ApiError::Invalid)?.0;
    let mut tx = ctx.db.begin().await?;
    let row = Current::lock(&mut tx, &raw, true, patch.expected_version, false).await?;
    let product = Product {
        reference: patch.reference,
        name: patch.name,
        unit_id: patch.unit_id,
        family_id: patch.family_id,
        format_id: patch.format_id,
    };
    let input = records::validate_product(&mut tx, product, Some(&row.before)).await?;
    sqlx::query(
        "UPDATE public.products SET reference=$2,name=$3,unit_id=$4,family_id=$5,format_id=$6,
        version=version+1 WHERE id=$1",
    )
    .bind(row.id)
    .bind(input.reference)
    .bind(input.name)
    .bind(input.unit_id)
    .bind(input.family_id)
    .bind(input.format_id)
    .execute(&mut *tx)
    .await
    .map_err(write_error)?;
    let after = records::product(&mut tx, row.id).await?;
    let event = audit(
        tx,
        actor,
        "PRODUCT_UPDATED",
        row.id,
        json!({"before":row.before,"after":after}),
    )
    .await?;
    Ok(Json(json!({"product":after,"auditLogId":event})))
}

/// Une restauration est soumise au même contrôle d'unicité qu'une création.
/// Le motif d'archivage reste dans l'audit même après la remise en service.
pub(super) async fn state(
    Extension(ctx): Extension<Context>,
    Extension(action): Extension<Action>,
    headers: HeaderMap,
    Path(raw): Path<String>,
    body: Result<Json<State>, JsonRejection>,
) -> Result<(StatusCode, Json<Value>), ApiError> {
    let actor = manager(&ctx, &headers).await?;
    let patch = body.map_err(|_| ApiError::Invalid)?.0;
    let reason = text(&patch.reason, 240)?;
    let product = matches!(action, Action::ArchiveProduct | Action::RestoreProduct);
    let restore = matches!(action, Action::RestoreEntry | Action::RestoreProduct);
    let mut tx = ctx.db.begin().await?;
    let row = Current::lock(&mut tx, &raw, product, patch.expected_version, restore).await?;
    if !restore && row.before["kind"]=="STORAGE_CATEGORY" && sqlx::query_scalar::<_,bool>(
        "SELECT EXISTS(SELECT FROM public.racks WHERE category_id=$1) OR
        EXISTS(SELECT FROM public.pallets WHERE category_id=$1 AND status NOT IN('SHIPPED','ARCHIVED'))"
    ).bind(row.id).fetch_one(&mut *tx).await?{
        return Err(ApiError::Conflict("STORAGE_CATEGORY_IN_USE","Cette catégorie est utilisée par une palette ou une travée. Vérifiez le stock avant de l’archiver."));
    }
    sqlx::query(&format!(
        "UPDATE public.{} SET archived_at=CASE WHEN $2 THEN NULL ELSE now() END,
        version=version+1 WHERE id=$1",
        row.table
    ))
    .bind(row.id)
    .bind(restore)
    .execute(&mut *tx)
    .await
    .map_err(write_error)?;
    let (key, after) = if product {
        ("product", records::product(&mut tx, row.id).await?)
    } else {
        ("entry", records::entry(&mut tx, row.id).await?)
    };
    let operation = if restore {
        "CATALOGUE_RESTORED"
    } else {
        "CATALOGUE_ARCHIVED"
    };
    let event = audit(
        tx,
        actor,
        operation,
        row.id,
        json!({"before":row.before,"after":after,"reason":reason}),
    )
    .await?;
    Ok((
        StatusCode::CREATED,
        Json(json!({(key):after,"auditLogId":event})),
    ))
}
