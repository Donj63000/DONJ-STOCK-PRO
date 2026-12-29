//! Je prépare les destinations d'une palette déjà en stock. Le serveur retrouve ses
//! mesures, ses lots et sa position dans la même lecture que les obstacles du rack.
//! Ce conseil ne déplace aucune palette et ne garantit aucune réservation.

use super::{ApiError, Resolved};
use axum::{
    Extension, Json,
    extract::{Path, rejection::JsonRejection},
    http::{HeaderMap, StatusCode},
};
use platform::Context;
use serde::Deserialize;
use serde_json::{Map, Value, json};
use sqlx::{PgConnection, Row, postgres::PgRow};
use stock_application::movement::Refusal;
use stock_domain::{
    DomainError, Mass, Pallet, Position, ScanKind, SlotStatus, blockers, check_loaded_height,
    parse_scan,
};
use stock_postgres::physical::{dimensions, grid};
use uuid::Uuid;

/// Le navigateur peut restreindre les destinations. Il ne peut ni modifier le poids
/// de la palette ni désigner l'emplacement à déduire du calcul de charge.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Request {
    site_id: Option<Uuid>,
    zone_id: Option<Uuid>,
    limit: Option<usize>,
}

/// L'absence de filtre est permise. Une valeur explicitement nulle ou invalide ne doit
/// jamais élargir le périmètre que l'opérateur pensait avoir choisi.
fn request(fields: Map<String, Value>) -> Result<Request, ApiError> {
    if fields.values().any(Value::is_null) {
        return Err(ApiError::Invalid);
    }
    let input: Request =
        serde_json::from_value(Value::Object(fields)).map_err(|_| ApiError::Invalid)?;
    if input.limit == Some(0)
        || input.site_id.is_some_and(|id| id.is_nil())
        || input.zone_id.is_some_and(|id| id.is_nil())
    {
        return Err(ApiError::Invalid);
    }
    Ok(input)
}

/// Je relis la position physique dans le même instantané que les destinations.
/// Une palette en attente peut ne pas avoir de mesures. Je vérifie d'abord son
/// droit au rangement, sans jamais inventer un poids ou une hauteur par défaut.
async fn source(db: &mut PgConnection, code: &str) -> Result<(Uuid, Uuid, Pallet), ApiError> {
    let row = sqlx::query(
        "SELECT p.id,p.physical_id,p.category_id,p.status,p.gross_g,p.width_mm,p.depth_mm,p.height_mm,
            support.height_mm AS support_height,
            public.mission_reserved(l.rack_id,p.location_id,p.id) AS in_mission,
            p.receipt_state,p.dock_kind,q.site_id AS dock_site,q.status AS dock_status,
            l.rack_id,l.level_no,l.depth_no,
            (split_part(r.code,'-',1)=s.code AND split_part(r.code,'-',2)=z.code
             AND l.code=(r.code||'-N'||l.level_no||'-P'||lpad(l.depth_no::text,2,'0'))) AS consistent
         FROM public.pallets p
         JOIN public.pallet_supports support ON support.id=p.support_id
         LEFT JOIN public.receiving_positions q ON q.id=p.receiving_position_id
         LEFT JOIN public.locations l ON l.id=p.location_id
         LEFT JOIN public.racks r ON r.id=l.rack_id
         LEFT JOIN public.sites s ON s.id=r.site_id
         LEFT JOIN public.zones z ON z.id=r.zone_id AND z.site_id=r.site_id
         WHERE p.code=$1",
    )
    .bind(code)
    .fetch_optional(&mut *db)
    .await?
    .ok_or(ApiError::Missing("PALLET_NOT_FOUND"))?;
    if row.try_get::<bool, _>("in_mission")? {
        return Err(ApiError::Conflict(
            "MISSION_RESERVED",
            "Cette palette ou cette travée est réservée. Reprenez la mission en cours.",
        ));
    }
    if row.try_get::<&str, _>("status")? != "IN_STOCK" {
        return Err(ApiError::Conflict(
            "PALLET_STATUS_FORBIDDEN",
            "Vérifiez le statut et l'emplacement de cette palette avant de la déplacer.",
        ));
    }
    let physical = row.try_get::<i64, _>("physical_id")? as u64;
    let site = if let Some(site) = row.try_get::<Option<Uuid>, _>("dock_site")? {
        if row.try_get::<&str, _>("dock_status")? != "AVAILABLE" {
            return Err(Refusal::Physical(DomainError::LocationUnavailable).into());
        }
        if row.try_get::<&str, _>("receipt_state")? != "READY_FOR_PUTAWAY"
            && !(row.try_get::<Option<&str>, _>("dock_kind")? == Some("TRANSFER_DOCK")
                && row.try_get::<Option<i64>, _>("gross_g")?.is_some()
                && row.try_get::<Option<i32>, _>("height_mm")?.is_some())
        {
            return Err(ApiError::Conflict(
                "PALLET_STATUS_FORBIDDEN",
                "Contrôlez les mesures de cette palette sur son bon d’arrivée avant le rangement.",
            ));
        }
        site
    } else {
        rack_origin(db, &row, physical).await?
    };
    // Une ancienne mesure incohérente doit être corrigée avant de choisir une case.
    check_loaded_height(row.try_get("height_mm")?, row.try_get("support_height")?)
        .map_err(Refusal::Physical)?;
    let pallet = Pallet {
        id: Some(physical),
        category_id: row
            .try_get::<Option<Uuid>, _>("category_id")?
            .map(|id| id.as_u128()),
        gross_mass: Mass::from_grams(row.try_get::<i64, _>("gross_g")? as u64),
        dimensions: dimensions(&row)?,
    };
    Ok((row.try_get("id")?, site, pallet))
}

/// Une palette déjà rangée doit pouvoir sortir de sa case. La grille garde aussi les
/// palettes bloquées ou en quarantaine qui peuvent barrer le passage en rack profond.
async fn rack_origin(db: &mut PgConnection, row: &PgRow, physical: u64) -> Result<Uuid, ApiError> {
    let rack_id = row
        .try_get::<Option<i64>, _>("rack_id")?
        .ok_or(ApiError::Conflict(
            "PALLET_STATUS_FORBIDDEN",
            "Vérifiez l'emplacement de cette palette avant de la déplacer.",
        ))?;
    if row.try_get::<Option<bool>, _>("consistent")? != Some(true) {
        return Err(ApiError::Unavailable);
    }
    let start = grid(db, rack_id).await?;
    let position = Position {
        level: row.try_get::<i16, _>("level_no")? as u8,
        depth: row.try_get::<i16, _>("depth_no")? as u8,
    };
    if !start.rack.available
        || !start.slots.iter().any(|slot| {
            slot.position == position
                && slot.status == SlotStatus::Available
                && slot
                    .occupant
                    .is_some_and(|occupant| occupant.id == physical)
        })
    {
        return Err(Refusal::Physical(DomainError::LocationUnavailable).into());
    }
    let front = blockers(&start.rack, &start.slots, position).map_err(Refusal::Physical)?;
    if !front.is_empty() {
        return Err(Refusal::Physical(DomainError::SourceBlocked(front)).into());
    }
    Ok(start.site)
}

/// Une palette mixte peut contenir plusieurs lots du même article. Je garde chaque
/// correspondance intacte et refuse une composition absente ou soumise à un blocage.
async fn contents(db: &mut PgConnection, id: Uuid) -> Result<Vec<Resolved>, ApiError> {
    let lines = sqlx::query_as::<_, (String, Option<String>, Option<i32>, String)>(
        "SELECT reference,lot_number,dlc - DATE '1970-01-01',quality_status
         FROM public.stock_contents WHERE pallet_id=$1 AND retired_at IS NULL ORDER BY line_no",
    )
    .bind(id)
    .fetch_all(db)
    .await?;
    if lines.is_empty() || lines.iter().any(|line| line.3 != "OK") {
        return Err(ApiError::Conflict(
            "PALLET_STATUS_FORBIDDEN",
            "Vérifiez le contenu et la qualité de cette palette avant de la déplacer.",
        ));
    }
    Ok(lines
        .into_iter()
        .map(|(product, lot, day, _)| Resolved { product, lot, day })
        .collect())
}

/// Le site doit être unique ou choisi explicitement. La zone ne filtre que l'arrivée,
/// afin de permettre un changement de zone sans jamais proposer un transfert de site.
pub(super) async fn suggest(
    Extension(ctx): Extension<Context>,
    Path(code): Path<String>,
    headers: HeaderMap,
    body: Result<Json<Map<String, Value>>, JsonRejection>,
) -> Result<(StatusCode, Json<Value>), ApiError> {
    super::authorize(&ctx, &headers).await?;
    let parsed = parse_scan(&code).map_err(|_| ApiError::Invalid)?;
    if parsed.kind != ScanKind::Pallet {
        return Err(ApiError::Invalid);
    }
    let input = request(body.map_err(|_| ApiError::Invalid)?.0)?;
    let mut tx = super::snapshot(&ctx).await?;
    let (id, origin, pallet) = source(&mut tx, &parsed.code).await?;
    let site = match super::scope(&mut tx, input.site_id, None).await {
        Ok(site) => site,
        Err(
            ApiError::Missing("OPERATION_SCOPE_NOT_FOUND")
            | ApiError::Conflict("OPERATION_SCOPE_REQUIRED", _),
        ) => {
            return Ok((
                StatusCode::BAD_REQUEST,
                Json(json!({
                    "code":"OPERATION_SCOPE_REQUIRED",
                    "message":"Choisissez un site actif pour ce déplacement."
                })),
            ));
        }
        Err(other) => return Err(other),
    };
    let matches_zone = match input.zone_id {
        Some(zone) => {
            sqlx::query_scalar::<_, bool>(
                "SELECT EXISTS(SELECT FROM public.zones WHERE site_id=$1 AND id=$2)",
            )
            .bind(site)
            .bind(zone)
            .fetch_one(&mut *tx)
            .await?
        }
        None => true,
    };
    if origin != site || !matches_zone {
        return Ok((
            StatusCode::BAD_REQUEST,
            Json(json!({
                "code":"OPERATION_SCOPE_MISMATCH",
                "message":"Vérifiez le site de la palette et la zone de destination."
            })),
        ));
    }
    let lines = contents(&mut tx, id).await?;
    super::rank(tx, site, input.zone_id, input.limit, pallet, &lines).await
}
