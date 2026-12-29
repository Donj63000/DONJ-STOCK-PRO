//! Je ne marque une remise terminée qu'après le scan d'une destination
//! validée sur la grille réelle. La suggestion seule ne réserve aucune case.
use super::*;
use stock_application::movement::Refusal;
use stock_domain::{Mass, Pallet, Position, check_admission, check_loaded_height};
use stock_postgres::physical::{dimensions, grid};

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub(super) struct Target {
    pallet_code: String,
}

pub(super) async fn preview(
    Extension(ctx): Extension<Context>,
    headers: HeaderMap,
    Path(code): Path<String>,
    Query(q): Query<Target>,
) -> Result<Json<Value>, ApiError> {
    let mut tx = operations::reading(&ctx, &headers, DRIVERS).await?;
    let id = resolve(&mut tx, &code).await?;
    let mission = read::details(&mut tx, id).await?;
    let pallet = handling::pallet_code(&q.pallet_code)?;
    if mission["status"] != "WAITING_RESTACK" || mission["nextInstruction"]["palletCode"] != pallet
    {
        return Err(stale());
    }
    acting(&mut tx, id).await?;
    let (_, destination) = suggest(&mut tx, id, &pallet).await?;
    tx.commit().await?;
    Ok(Json(
        json!({"missionVersion":mission["version"],"palletCode":pallet,"destination":destination}),
    ))
}

/// Le rack d'origine passe en premier. Je parcours ensuite les autres racks
/// du même site. Il n'y a pas de seuil arbitraire sur le nombre de cases.
pub(super) async fn suggest(
    db: &mut PgConnection,
    id: i64,
    code: &str,
) -> Result<(Uuid, Value), ApiError> {
    let row=sqlx::query("SELECT p.*,s.height_mm AS support_height,m.site_id,m.rejected,i.rack_id FROM public.pallets p
    JOIN public.pallet_supports s ON s.id=p.support_id JOIN public.stock_mission_items i ON i.pallet_id=p.id
    JOIN public.stock_missions m ON m.id=i.mission_id WHERE i.mission_id=$1 AND p.code=$2
      AND i.state='REMOVED' AND p.status='PICKING' AND p.location_id IS NULL AND p.receiving_position_id IS NULL")
    .bind(id).bind(code).fetch_optional(&mut *db).await?.ok_or_else(stale)?;
    check_loaded_height(row.try_get("height_mm")?, row.try_get("support_height")?)
        .map_err(Refusal::Physical)?;
    let pallet = Pallet {
        id: Some(row.try_get::<i64, _>("physical_id")? as u64),
        dimensions: dimensions(&row)?,
        gross_mass: Mass::from_grams(row.try_get::<i64, _>("gross_g")? as u64),
        category_id: row
            .try_get::<Option<Uuid>, _>("category_id")?
            .map(|v| v.as_u128()),
    };
    let source: i64 = row.try_get("rack_id")?;
    let site: Uuid = row.try_get("site_id")?;
    let rejected: Vec<String> = row.try_get("rejected")?;
    let racks=sqlx::query_scalar::<_,i64>("SELECT id FROM public.racks r WHERE site_id=$1 AND archived_at IS NULL
      AND available AND attested AND EXISTS(SELECT FROM public.locations l WHERE l.rack_id=r.id AND l.archived_at IS NULL
       AND l.status='AVAILABLE' AND NOT l.code=ANY($3) AND NOT EXISTS(SELECT FROM public.pallets p WHERE p.location_id=l.id))
      ORDER BY id<>$2,code")
    .bind(site).bind(source).bind(&rejected).fetch_all(&mut *db).await?;
    for rack in racks {
        let slots = sqlx::query(
            "SELECT l.id,l.code,l.level_no,l.depth_no,r.code AS rack_label,
       split_part(r.code,'-',3) aisle,split_part(r.code,'-',4)::int bay
       FROM public.locations l JOIN public.racks r ON r.id=l.rack_id WHERE l.rack_id=$1
         AND l.archived_at IS NULL AND l.status='AVAILABLE' AND NOT l.code=ANY($2)
         AND NOT EXISTS(SELECT FROM public.pallets p WHERE p.location_id=l.id)
         AND NOT public.mission_reserved(r.id,l.id,NULL)
       ORDER BY l.depth_no DESC,l.level_no",
        )
        .bind(rack)
        .bind(&rejected)
        .fetch_all(&mut *db)
        .await?;
        if slots.is_empty() {
            continue;
        }
        let snapshot = grid(db, rack).await?;
        for s in slots {
            let pos = Position {
                depth: s.try_get::<i16, _>("depth_no")? as u8,
                level: s.try_get::<i16, _>("level_no")? as u8,
            };
            if check_admission(&snapshot.rack, &snapshot.slots, pos, &pallet).is_ok() {
                return Ok((
                    row.try_get("id")?,
                    json!({"palletCode":code,"toLocationId":s.try_get::<Uuid,_>("id")?,
            "toLocationCode":s.try_get::<String,_>("code")?,"rackLabel":s.try_get::<String,_>("rack_label")?,
            "aisle":s.try_get::<String,_>("aisle")?,"bay":s.try_get::<i32,_>("bay")?,"level":pos.level,"depth":pos.depth,
            "reason":if rack==source{"Rack d’origine compatible"}else{"Autre rack compatible du même site"},"warnings":[]}),
                ));
            }
        }
    }
    Ok((row.try_get("id")?, Value::Null))
}

/// La case et sa charge sont recalculées sous verrou pour que deux caristes
/// ne puissent confirmer la même destination libre au même instant.
pub(super) async fn place(
    db: &mut PgConnection,
    id: i64,
    actor: Uuid,
    code: &str,
    address: &str,
    scan: &Verification,
) -> Result<Uuid, ApiError> {
    handling::lock_stock(db, &[code.to_owned()]).await?;
    sqlx::query("SELECT r.id FROM public.racks r JOIN public.locations l ON l.rack_id=r.id WHERE l.code=$1 FOR UPDATE OF r")
    .bind(address).fetch_optional(&mut *db).await?.ok_or_else(stale)?;
    let (pallet, choice) = suggest(db, id, code).await?;
    if choice["toLocationCode"] != address {
        return Err(ApiError::Conflict(
            "MISSION_DESTINATION_CHANGED",
            "Cette case ne convient plus. Demandez une nouvelle destination.",
        ));
    }
    scan.verify(db, actor, code, address).await?;
    let slot =
        serde_json::from_value::<Uuid>(choice["toLocationId"].clone()).map_err(|_| stale())?;
    Movement {
        actor,
        pallet,
        kind: "RESTACK",
        from: Place::None,
        to: Place::Slot(slot),
        transfer: None,
    }
    .record(db, json!({"missionId":id,"verification":scan}))
    .await?;
    sqlx::query(
        "UPDATE public.pallets SET location_id=$1,status='IN_STOCK',version=version+1 WHERE id=$2",
    )
    .bind(slot)
    .bind(pallet)
    .execute(&mut *db)
    .await?;
    Ok(pallet)
}
