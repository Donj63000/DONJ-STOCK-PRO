//! Je rectifie une fiche sur place. L'identité de la palette et son adresse
//! ne sont jamais modifiables ici. Les anciennes lignes restent en base et le
//! responsable doit donner un motif, même pour une simple erreur d'étiquette.
use super::{EDIT, Locked, quantity, valid_quality};
use crate::{
    ApiError, catalogue, characteristics, handling,
    operations::{self, Body, Confirmation, Created, MANAGERS},
    receive,
};
use axum::{
    Extension, Json,
    extract::Path,
    http::{HeaderMap, StatusCode},
};
use platform::Context;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sqlx::PgConnection;
use std::collections::{HashMap, HashSet};
use stock_application::movement::Refusal;
use stock_domain::{DimensionsMm, Mass, Pallet, check_correction, check_loaded_height};
use stock_postgres::physical::grid;
use uuid::Uuid;

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub(super) struct Edit {
    idempotency_key: Uuid,
    expected_version: i32,
    site_id: Option<Uuid>,
    zone_id: Option<Uuid>,
    status: String,
    reason: String,
    sscc: Option<String>,
    gross_weight_kg: String,
    height_mm: i32,
    pallet_support_id: Uuid,
    pallet_characteristic_ids: Vec<Uuid>,
    // Le retrait de la catégorie doit être demandé explicitement par null.
    #[serde(deserialize_with = "Option::deserialize")]
    storage_category_id: Option<Uuid>,
    items: Vec<Item>,
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Item {
    product_id: Uuid,
    quantity: String,
    net_weight_kg: Option<String>,
    lot_number: Option<String>,
    dlc: Option<String>,
    quality_status: String,
}

/// Je sépare la masse connue du nombre d'unités. Deux qualités peuvent
/// partager un lot, jamais deux dates contradictoires pour ce même lot.
fn validate(input: &mut Edit) -> Result<i64, ApiError> {
    input.reason = operations::text(&input.reason, 3, 240)?.to_owned();
    if input.expected_version < 1
        || !(1..=20).contains(&input.items.len())
        || !(1..=10_000).contains(&input.height_mm)
        || input.pallet_support_id.is_nil()
        || !matches!(
            input.status.as_str(),
            "IN_STOCK" | "BLOCKED" | "QUARANTINE" | "DAMAGED"
        )
    {
        return Err(ApiError::Invalid);
    }
    if let Some(code) = &mut input.sscc {
        *code = code.trim().to_ascii_uppercase();
        if !(1..=80).contains(&code.len())
            || !code.as_bytes()[0].is_ascii_alphanumeric()
            || !code
                .bytes()
                .all(|c| c.is_ascii_alphanumeric() || b"._:/-".contains(&c))
        {
            return Err(ApiError::Invalid);
        }
    }
    characteristics::normalize_ids(&mut input.pallet_characteristic_ids)?;
    let gross = operations::grams(&input.gross_weight_kg)?;
    let mut net = 0;
    let mut seen = HashSet::new();
    let mut dates = HashMap::new();
    for item in &mut input.items {
        receive::normalize_lot(&mut item.lot_number, item.dlc.as_deref())?;
        let date_key = if item.lot_number.is_none() {
            item.dlc.clone()
        } else {
            None
        };
        if item.product_id.is_nil()
            || !valid_quality(&item.quality_status)
            || !seen.insert((
                item.product_id,
                item.lot_number.clone(),
                date_key,
                item.quality_status.clone(),
            ))
        {
            return Err(ApiError::Invalid);
        }
        if let (Some(lot), Some(date)) = (&item.lot_number, &item.dlc)
            && dates
                .insert((item.product_id, lot.clone()), date.clone())
                .is_some_and(|prior| prior != *date)
        {
            return Err(ApiError::Invalid);
        }
        quantity(&item.quantity)?;
        net += item
            .net_weight_kg
            .as_deref()
            .map(operations::grams)
            .transpose()?
            .unwrap_or(0);
    }
    if net > gross {
        return Err(ApiError::Invalid);
    }
    for item in &mut input.items {
        if let Some(lot) = &item.lot_number {
            item.dlc = dates.get(&(item.product_id, lot.clone())).cloned();
        }
    }
    Ok(gross)
}

/// Je relis le support et le rack complets. Au quai, une correction de mesures
/// ne remplace jamais le contrôle obligatoire avant la mise en rack.
async fn dimensions(
    db: &mut PgConnection,
    current: &Locked,
    input: &Edit,
    gross: i64,
) -> Result<(i32, i32), ApiError> {
    let (width,depth,support)=sqlx::query_as::<_,(i32,i32,Option<i32>)>(
        "SELECT width_mm,depth_mm,height_mm FROM public.pallet_supports WHERE id=$1 AND archived_at IS NULL FOR UPDATE")
        .bind(input.pallet_support_id).fetch_optional(&mut *db).await?
        .ok_or(ApiError::Missing("PALLET_SUPPORT_NOT_FOUND"))?;
    check_loaded_height(Some(input.height_mm), support).map_err(Refusal::Physical)?;
    if let Some(rack) = current.rack {
        let target = grid(db, rack).await?;
        let position = target
            .slots
            .iter()
            .find(|slot| {
                slot.occupant
                    .is_some_and(|o| o.id == current.physical as u64)
            })
            .map(|slot| slot.position)
            .ok_or(ApiError::Unavailable)?;
        let pallet = Pallet {
            id: Some(current.physical as u64),
            gross_mass: Mass::from_grams(gross as u64),
            category_id: input.storage_category_id.map(|c| c.as_u128()),
            dimensions: DimensionsMm {
                width: width as u32,
                depth: depth as u32,
                height: input.height_mm as u32,
            },
        };
        check_correction(&target.rack, &target.slots, position, &pallet)
            .map_err(Refusal::Physical)?;
    } else {
        let fits: bool = sqlx::query_scalar(
            "SELECT status='AVAILABLE' AND coalesce($2<=limit_g,ground)
            AND (height_mm IS NULL OR $3<=height_mm) FROM public.receiving_positions WHERE id=$1",
        )
        .bind(current.dock)
        .bind(gross)
        .bind(input.height_mm)
        .fetch_one(db)
        .await?;
        if !fits {
            return Err(ApiError::Conflict(
                "LOCATION_UNAVAILABLE",
                "Vérifiez la disponibilité, la hauteur et la charge du quai.",
            ));
        }
    }
    Ok((width, depth))
}

/// La comparaison utilise les valeurs entières et la qualité locale. Modifier
/// un poids brut ne doit ni renuméroter les lignes ni recopier une quarantaine
/// du lot comme si elle avait été décidée sur chacune des lignes.
fn unchanged(before: &Value, items: &[Item]) -> Result<bool, ApiError> {
    let previous = before["items"].as_array().ok_or(ApiError::Unavailable)?;
    if previous.len() != items.len() {
        return Ok(false);
    }
    for (old, new) in previous.iter().zip(items) {
        if old["productId"] != json!(new.product_id)
            || old["batchLotNumber"] != json!(new.lot_number)
            || old["dlc"] != json!(new.dlc)
            || old["lineQualityStatus"] != new.quality_status
            || quantity(old["quantity"].as_str().ok_or(ApiError::Unavailable)?)?
                != quantity(&new.quantity)?
            || old["netWeightKg"]
                .as_str()
                .map(operations::grams)
                .transpose()?
                != new
                    .net_weight_kg
                    .as_deref()
                    .map(operations::grams)
                    .transpose()?
        {
            return Ok(false);
        }
    }
    Ok(true)
}

/// Je valide les lots avant de retirer la première ligne. Un responsable ne
/// peut pas contourner le blocage d'un lot en le remplaçant par une autre
/// référence. Un ajout de date a sa propre trace et reste dans la transaction.
async fn replace_contents(
    db: &mut PgConnection,
    current: &Locked,
    actor: Uuid,
    input: &mut Edit,
    products: &[Uuid],
) -> Result<(), ApiError> {
    if unchanged(&current.before, &input.items)? {
        return Ok(());
    }
    if current.before["items"]
        .as_array()
        .ok_or(ApiError::Unavailable)?
        .iter()
        .any(|old| {
            old["batchQualityStatus"]
                .as_str()
                .is_some_and(|s| s != "OK")
        })
    {
        return Err(ApiError::Conflict(
            "BATCH_STATUS_FORBIDDEN",
            "Un lot reste bloqué. Utilisez le reclassement ou la décision de qualité.",
        ));
    }
    receive::lock_catalogue(db, products).await?;
    let lots: Vec<_> = input
        .items
        .iter()
        .map(|item| item.lot_number.clone())
        .collect();
    let rows = sqlx::query_as::<_, (String, Option<String>, Option<String>)>(
        "SELECT p.reference,b.dlc::text,b.quality_status
         FROM unnest($1::uuid[],$2::text[]) WITH ORDINALITY AS q(product,lot,ord)
         JOIN public.products p ON p.id=q.product
         LEFT JOIN public.product_batches b ON b.reference=p.reference AND b.lot_number=q.lot
         ORDER BY q.ord",
    )
    .bind(products)
    .bind(lots)
    .fetch_all(&mut *db)
    .await?;
    if rows.len() != input.items.len() {
        return Err(ApiError::Missing("PRODUCT_NOT_FOUND"));
    }
    let mut enriched = HashSet::new();
    for (item, (reference, known, quality)) in input.items.iter_mut().zip(rows) {
        if quality.as_deref().is_some_and(|s| s != "OK")
            || (known.is_some() && item.dlc.is_some() && known != item.dlc)
        {
            return Err(ApiError::Conflict(
                "BATCH_CONFLICT",
                "Vérifiez la date et l’état du lot déjà enregistré.",
            ));
        }
        if quality.is_some()
            && known.is_none()
            && let (Some(lot), Some(date)) = (&item.lot_number, &item.dlc)
            && enriched.insert((item.product_id, lot.clone()))
        {
            receive::add_batch_date(db, actor, &reference, lot, date).await?;
        }
        if item.dlc.is_none() {
            item.dlc = known;
        }
    }
    // Une date ajoutée sur le lot est déjà visible sur ses lignes. Je relis
    // cette projection pour ne pas retirer puis recréer une ligne identique.
    let dated;
    let effective = if enriched.is_empty() {
        &current.before
    } else {
        dated = crate::read::snapshot(db, &current.code).await?;
        &dated
    };
    if unchanged(effective, &input.items)? {
        return Ok(());
    }
    sqlx::query("UPDATE public.pallet_lines SET retired_at=clock_timestamp() WHERE pallet_id=$1 AND retired_at IS NULL")
        .bind(current.id).execute(&mut *db).await?;
    let count=sqlx::query("INSERT INTO public.pallet_lines(pallet_id,line_no,reference,unit_id,unit,quantity_milli,net_g,lot_number,dlc,quality_status)
        SELECT $1,ord::smallint,p.reference,p.unit_id,u.label,((item->>'quantity')::numeric*1000)::bigint,
            ((item->>'netWeightKg')::numeric*1000)::bigint,item->>'lotNumber',(item->>'dlc')::date,item->>'qualityStatus'
        FROM jsonb_array_elements($2) WITH ORDINALITY AS lines(item,ord)
        JOIN public.products p ON p.id=(item->>'productId')::uuid JOIN public.quantity_units u ON u.id=p.unit_id")
        .bind(current.id).bind(json!(input.items)).execute(&mut *db).await?.rows_affected();
    if count != input.items.len() as u64 {
        return Err(ApiError::Unavailable);
    }
    Ok(())
}

/// Je garde les affectations existantes tant que la sélection reste la même.
/// Si elle change, les nouvelles sont vérifiées avant de dater les anciennes.
async fn traits(
    db: &mut PgConnection,
    id: Uuid,
    actor: Uuid,
    ids: &[Uuid],
) -> Result<(), ApiError> {
    let old = sqlx::query_scalar::<_, Uuid>(
        "SELECT characteristic_id FROM public.pallet_characteristic_assignments
         WHERE pallet_id=$1 AND retired_at IS NULL ORDER BY characteristic_id",
    )
    .bind(id)
    .fetch_all(&mut *db)
    .await?;
    if old != ids {
        characteristics::lock_active(db, ids).await?;
        sqlx::query(
            "UPDATE public.pallet_characteristic_assignments SET retired_at=clock_timestamp()
            WHERE pallet_id=$1 AND retired_at IS NULL",
        )
        .bind(id)
        .execute(&mut *db)
        .await?;
        characteristics::assign(db, id, actor, ids).await?;
    }
    Ok(())
}

/// La version, les caractéristiques et le contenu évoluent ensemble. Le rejeu
/// restitue la réponse déjà stockée avant de vérifier la version suivante.
pub(super) async fn correct(
    Extension(ctx): Extension<Context>,
    headers: HeaderMap,
    Path(code): Path<String>,
    body: Body<Edit>,
) -> Created {
    let code = handling::pallet_code(&code)?;
    let mut input = body.map_err(|_| ApiError::Invalid)?.0;
    let gross = validate(&mut input)?;
    let mut op = Confirmation::begin(
        &ctx,
        &headers,
        MANAGERS,
        input.idempotency_key,
        EDIT,
        json!({"target":code,"body":input}),
    )
    .await?;
    if let Some(previous) = op.previous.take() {
        return Ok((StatusCode::CREATED, Json(previous)));
    }
    let products: Vec<_> = input.items.iter().map(|item| item.product_id).collect();
    let current = Locked::acquire(
        &mut op.tx,
        code,
        input.expected_version,
        input.site_id,
        input.zone_id,
        &products,
    )
    .await?;
    catalogue::storage_category(&mut op.tx, input.storage_category_id, true).await?;
    let (width, depth) = dimensions(&mut op.tx, &current, &input, gross).await?;
    replace_contents(&mut op.tx, &current, op.actor, &mut input, &products).await?;
    traits(
        &mut op.tx,
        current.id,
        op.actor,
        &input.pallet_characteristic_ids,
    )
    .await?;
    sqlx::query(
        "UPDATE public.pallets SET support_id=$2,width_mm=$3,depth_mm=$4,height_mm=$5,gross_g=$6,
        category_id=$7,sscc=$8,status=$9,version=version+1 WHERE id=$1",
    )
    .bind(current.id)
    .bind(input.pallet_support_id)
    .bind(width)
    .bind(depth)
    .bind(input.height_mm)
    .bind(gross)
    .bind(input.storage_category_id)
    .bind(&input.sscc)
    .bind(&input.status)
    .execute(&mut *op.tx)
    .await
    .map_err(|error| {
        if error.as_database_error().and_then(|db| db.constraint()) == Some("pallets_sscc_key") {
            ApiError::Conflict(
                "SSCC_ALREADY_USED",
                "Ce numéro SSCC appartient déjà à une autre palette.",
            )
        } else {
            ApiError::from(error)
        }
    })?;
    current
        .finish(op, input.idempotency_key, &input.reason, json!({}))
        .await
}
