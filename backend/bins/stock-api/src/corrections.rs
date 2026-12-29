//! Les corrections documentaires et les changements de qualité ne déplacent
//! aucune palette. Je vérifie la version et le site sous verrou puis j'inscris
//! le mouvement, la preuve et l'audit dans la transaction du même responsable.

mod edit;
mod reclass;
use crate::{
    ApiError, handling,
    operations::{self, Confirmation, Created, MANAGERS},
    read,
};
use axum::{
    Extension, Json, Router,
    extract::Path,
    http::HeaderMap,
    routing::{get, post},
};
use platform::Context;
use serde_json::{Value, json};
use sqlx::{PgConnection, Row};
use stock_domain::Quantity;
use uuid::Uuid;

const EDIT: &str = "PALLET_CORRECTED";
const RECLASS: &str = "PALLET_CONTENT_RECLASSIFIED";

/// Je sépare la lecture des lignes et celle des preuves pour ne jamais
/// présenter une ancienne confirmation comme l'état actuel de la palette.
/// L'accès technique de correction ne donne aucun droit de reclassement.
pub(crate) fn integration_routes() -> Router {
    Router::new().route("/pallets/{code}/corrections", post(edit::correct))
}

pub fn routes() -> Router {
    integration_routes()
        .route("/pallets/{code}/correction-intents/{key}", get(edit_proof))
        .route("/pallets/{code}/reclassifications", post(reclass::change))
        .route(
            "/pallets/{code}/reclassification-lines",
            get(reclass::lines),
        )
        .route(
            "/pallets/{code}/reclassification-intents/{key}",
            get(reclass_proof),
        )
}

/// La clé, l'auteur, le code et la nature de l'opération doivent coïncider.
async fn edit_proof(
    Extension(ctx): Extension<Context>,
    headers: HeaderMap,
    Path((code, key)): Path<(String, Uuid)>,
) -> Result<Json<Value>, ApiError> {
    operations::proof(
        &ctx,
        &headers,
        MANAGERS,
        key,
        EDIT,
        json!(handling::pallet_code(&code)?),
    )
    .await
}

/// Je restitue également les identifiants source et cible après une fusion.
async fn reclass_proof(
    Extension(ctx): Extension<Context>,
    headers: HeaderMap,
    Path((code, key)): Path<(String, Uuid)>,
) -> Result<Json<Value>, ApiError> {
    operations::proof(
        &ctx,
        &headers,
        MANAGERS,
        key,
        RECLASS,
        json!(handling::pallet_code(&code)?),
    )
    .await
}

/// Les trois décimales représentent des millièmes de l'unité commerciale
/// choisie. Elles ne servent jamais à deviner la masse de la marchandise.
fn quantity(value: &str) -> Result<i64, ApiError> {
    let whole = value.split('.').next().unwrap_or_default();
    if value.trim() != value || whole.len() > 9 || (whole.len() > 1 && whole.starts_with('0')) {
        return Err(ApiError::Invalid);
    }
    let amount = value
        .parse::<Quantity>()
        .map_err(|_| ApiError::Invalid)?
        .as_milli();
    if !(1..=999_999_999_999).contains(&amount) {
        return Err(ApiError::Invalid);
    }
    Ok(amount as i64)
}

/// Cette liste est celle des états locaux des lignes. Le blocage global
/// d'un lot dépend de la procédure qualité dédiée.
fn valid_quality(status: &str) -> bool {
    matches!(status, "OK" | "BLOCKED" | "QUARANTINE" | "DAMAGED")
}

/// Une version périmée ou une ancienne ligne appellent la même relecture.
fn stale() -> ApiError {
    ApiError::Conflict(
        "PALLET_VERSION_CONFLICT",
        "Cette palette a changé. Rechargez sa fiche et contrôlez les lignes avant de confirmer.",
    )
}

struct Locked {
    id: Uuid,
    code: String,
    location: Option<Uuid>,
    dock: Option<i64>,
    physical: i64,
    rack: Option<i64>,
    before: Value,
}

impl Locked {
    /// Je verrouille d'abord la palette puis sa travée. Une expédition, une
    /// réservation ou une mission en cours gardent leur propre procédure.
    async fn acquire(
        db: &mut PgConnection,
        code: String,
        version: i32,
        site: Option<Uuid>,
        zone: Option<Uuid>,
        products: &[Uuid],
    ) -> Result<Self, ApiError> {
        let site = operations::scope(db, site, zone).await?;
        let ids = handling::lock_stock(db, std::slice::from_ref(&code)).await?;
        let id = ids[0];
        let row=sqlx::query("SELECT p.physical_id,p.location_id,p.receiving_position_id,p.version,l.rack_id,
            coalesce(r.site_id,q.site_id) AS site,coalesce(r.zone_id,q.zone_id) AS zone,
            public.mission_reserved(l.rack_id,l.id,p.id) AS mission,
            p.status IN ('IN_STOCK','QUARANTINE','BLOCKED','DAMAGED') AND p.current_transfer_id IS NULL
            AND ((l.id IS NOT NULL AND l.archived_at IS NULL AND r.archived_at IS NULL AND p.receipt_state IN ('NONE','PUTAWAY'))
             OR (q.kind='RECEIVING_DOCK' AND p.receipt_state IN ('WAITING_CHECK','READY_FOR_PUTAWAY'))) AS editable
            FROM public.pallets p LEFT JOIN public.locations l ON l.id=p.location_id
            LEFT JOIN public.racks r ON r.id=l.rack_id LEFT JOIN public.receiving_positions q ON q.id=p.receiving_position_id
            WHERE p.id=$1").bind(id).fetch_one(&mut *db).await?;
        if row.try_get::<i32, _>("version")? != version {
            return Err(stale());
        }
        if row.try_get::<Option<bool>, _>("editable")? != Some(true) {
            return Err(ApiError::Conflict(
                "PALLET_STATUS_FORBIDDEN",
                "La palette doit être en stock ou en réception, sans réservation ni transfert en cours.",
            ));
        }
        if row.try_get::<Option<Uuid>, _>("site")? != Some(site)
            || (zone.is_some() && row.try_get::<Option<Uuid>, _>("zone")? != zone)
        {
            return Err(ApiError::Conflict(
                "OPERATION_SCOPE_MISMATCH",
                "Vérifiez le site et la zone de cette palette.",
            ));
        }
        if row.try_get::<bool, _>("mission")? {
            return Err(ApiError::Conflict(
                "MISSION_RESERVED",
                "Une mission utilise cette palette ou sa travée. Terminez-la avant de corriger.",
            ));
        }
        let dock: Option<i64> = row.try_get("receiving_position_id")?;
        if let Some(position) = dock {
            sqlx::query("SELECT id FROM public.receiving_positions WHERE id=$1 FOR UPDATE")
                .bind(position)
                .fetch_one(&mut *db)
                .await?;
        }
        // L'ordre stable des produits et des lots évite deux prises de verrou
        // inversées sur des palettes mixtes du même arrivage.
        sqlx::query(
            "SELECT id FROM public.products WHERE id=ANY($2) OR reference IN
            (SELECT reference FROM public.pallet_lines WHERE pallet_id=$1 AND retired_at IS NULL)
            ORDER BY id FOR UPDATE",
        )
        .bind(id)
        .bind(products)
        .execute(&mut *db)
        .await?;
        sqlx::query(
            "SELECT id FROM public.product_batches WHERE id IN
            (SELECT batch_id FROM public.pallet_lines WHERE pallet_id=$1 AND retired_at IS NULL)
            ORDER BY id FOR UPDATE",
        )
        .bind(id)
        .execute(&mut *db)
        .await?;
        let before = read::snapshot(db, &code).await?;
        Ok(Self {
            id,
            code,
            location: row.try_get("location_id")?,
            dock,
            physical: row.try_get("physical_id")?,
            rack: row.try_get("rack_id")?,
            before,
        })
    }

    /// Une modification vide ne consomme ni version ni mouvement. Je conserve
    /// aussi les numéros des anciens lots pour retrouver leur historique
    /// même après une rectification complète de la composition.
    async fn finish(
        self,
        mut op: Confirmation,
        key: Uuid,
        reason: &str,
        mut response: Value,
    ) -> Created {
        let after = read::snapshot(&mut op.tx, &self.code).await?;
        let fields: Vec<_> = [
            "sscc",
            "status",
            "palletSupportId",
            "heightMm",
            "grossWeightKg",
            "storageCategoryId",
            "palletCharacteristics",
            "items",
        ]
        .into_iter()
        .filter(|name| self.before[*name] != after[*name])
        .collect();
        if fields.is_empty() {
            return Err(ApiError::Conflict(
                "PALLET_UNCHANGED",
                "Aucune donnée de la palette n’a changé.",
            ));
        }
        let batches: Vec<_> = self.before["items"]
            .as_array()
            .ok_or(ApiError::Unavailable)?
            .iter()
            .filter_map(|line| line["batchId"].as_str())
            .collect();
        let movement = Uuid::new_v4();
        let audit = Uuid::new_v4();
        response["movementId"] = json!(movement);
        response["auditLogId"] = json!(audit);
        let mut details = json!({"movementId":movement,"reason":reason,"changedFields":fields,"before":self.before,
            "previousBatchIds":batches,"sourceLineId":response["sourceLineId"],"destinationLineId":response["destinationLineId"]});
        sqlx::query("INSERT INTO public.movements(id,pallet_id,actor_id,from_id,to_id,from_position_id,to_position_id,
                kind,intention,request,result,happened_at)
            VALUES($1,$2,$3,$4,$4,$5,$5,'CORRECTION',$6,$7,$8,clock_timestamp())")
            .bind(movement).bind(self.id).bind(op.actor).bind(self.location).bind(self.dock).bind(key)
            .bind(&details).bind(json!({"movementId":movement,"auditLogId":audit,"version":after["version"],
                "status":after["status"],"items":after["items"]})).execute(&mut *op.tx).await?;
        // La fiche finale cite le mouvement qui vient réellement d'être écrit.
        details["after"] = read::snapshot(&mut op.tx, &self.code).await?;
        if response["lines"].is_null() {
            response["pallet"] = details["after"].clone();
        }
        op.finish_with_id(audit, self.id, details, response).await
    }
}
