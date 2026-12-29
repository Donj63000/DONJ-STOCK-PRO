//! Je ne corrige jamais depuis la seule fiche affichée. Les adresses, les lignes,
//! la dernière version de la palette et le mouvement sont relus juste avant
//! écriture. L'historique et la décision sont validés dans la même transaction.
use super::{anomalies::Decision, count::recheck, *};
use stock_domain::{Position, blockers};
use stock_postgres::physical;

/// Je garde une distinction entre un recomptage, la correction d'une quantité
/// et le retrait réel d'une palette dont le contenu a été contrôlé vide.
pub(super) async fn apply(
    db: &mut PgConnection,
    actor: Uuid,
    anomaly: i64,
    scan: i64,
    input: &Decision,
) -> Result<Option<Uuid>, ApiError> {
    let row=sqlx::query("SELECT x.expected_id,x.location_code,i.*,l.rack_id,l.level_no,l.depth_no
        FROM public.inventory_scans i JOIN public.inventory_positions x USING(session_id,location_id)
        JOIN public.locations l ON l.id=i.location_id WHERE i.id=$1")
        .bind(scan).fetch_one(&mut *db).await?;
    if row.try_get::<bool, _>("recount")? {
        return Err(recheck());
    }
    let location: Uuid = row.try_get("location_id")?;
    let rack: i64 = row.try_get("rack_id")?;
    let expected: Option<Uuid> = row.try_get("expected_id")?;
    let scanned: Option<Uuid> = row.try_get("scanned_id")?;
    let code: Option<String> = row.try_get("scanned_code")?;
    let observed: Option<Value> = row.try_get("observed_quantities")?;
    physical::lock_racks(db, rack, rack).await?;
    if count::last_movement(db, location).await?
        != row.try_get::<Option<Uuid>, _>("last_movement")?
    {
        return Err(recheck());
    }
    let current = sqlx::query_as::<_, (Uuid, String, i32, String)>(
        "SELECT id,code,version,status FROM public.pallets WHERE location_id=$1 FOR UPDATE",
    )
    .bind(location)
    .fetch_optional(&mut *db)
    .await?;
    if current.as_ref().map(|p| p.0) != expected
        || current.as_ref().map(|p| p.2) != row.try_get::<Option<i32>, _>("observed_version")?
        || current.as_ref().map(|_| location)
            != row.try_get::<Option<Uuid>, _>("observed_location")?
    {
        return Err(recheck());
    }
    if input.decision == "ACKNOWLEDGE" {
        if row.try_get::<&str, _>("result")? != "CONFIRMED" {
            return Err(recheck());
        }
        return Ok(None);
    }
    let (pallet, pallet_code, version, status) = current.ok_or_else(recheck)?;
    if input.expected_pallet_version != Some(version)
        || !matches!(
            status.as_str(),
            "IN_STOCK" | "DAMAGED" | "QUARANTINE" | "BLOCKED"
        )
    {
        return Err(recheck());
    }
    let before = sqlx::query_scalar::<_, Value>(
        "SELECT coalesce(jsonb_agg(to_jsonb(i) ORDER BY line_no),'[]')
        FROM public.pallet_lines i WHERE pallet_id=$1 AND retired_at IS NULL",
    )
    .bind(pallet)
    .fetch_one(&mut *db)
    .await?;
    let (kind, after) = match input.decision.as_str() {
        "APPLY_QUANTITY" if scanned == expected => {
            change_lines(db, pallet, observed.as_ref().ok_or_else(recheck)?).await?;
            ("CORRECTION", status.as_str())
        }
        "MARK_MISSING"
            if scanned.is_none()
                && code.is_none()
                && row.try_get::<&str, _>("result")? == "EMPTY_UNEXPECTED" =>
        {
            ("MISSING", "MISSING")
        }
        "ARCHIVE_EMPTY" if scanned == expected => {
            let verification = input
                .removal_verification
                .as_ref()
                .ok_or(ApiError::Invalid)?;
            let empty = checked_lines(db, pallet, observed.as_ref().ok_or_else(recheck)?).await?;
            if !verification.empty_removed
                || verification.pallet_code != pallet_code
                || verification.location_code != row.try_get::<&str, _>("location_code")?
                || empty.values().any(|q| *q != 0)
            {
                return Err(ApiError::Conflict(
                    "INVENTORY_EMPTY_VERIFICATION",
                    "Relisez la palette et son adresse après deux comptages à zéro et confirmez son retrait réel.",
                ));
            }
            ("ARCHIVE", "ARCHIVED")
        }
        _ => return Err(recheck()),
    };
    let destination = if kind == "CORRECTION" {
        Some(location)
    } else {
        // Une case au fond ne peut pas être déclarée libérée depuis l'allée
        // tant que l'accès physique reste obstrué par une autre palette.
        let grid = physical::grid(db, rack).await?;
        let target = Position {
            level: row.try_get::<i16, _>("level_no")? as u8,
            depth: row.try_get::<i16, _>("depth_no")? as u8,
        };
        if !blockers(&grid.rack, &grid.slots, target)
            .map_err(|_| recheck())?
            .is_empty()
        {
            return Err(ApiError::Conflict(
                "PALLET_NOT_ACCESSIBLE",
                "Une palette bloque encore le passage. Vérifiez le rack avant de libérer la case.",
            ));
        }
        None
    };
    let movement = Uuid::new_v4();
    sqlx::query("INSERT INTO public.movements(id,pallet_id,actor_id,from_id,to_id,kind,intention,request,result,happened_at)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,clock_timestamp())")
        .bind(movement).bind(pallet).bind(actor).bind(location).bind(destination).bind(kind).bind(input.idempotency_key)
        .bind(json!({"decision":input,"anomalyId":anomaly,"scanId":scan,"before":before,"status":status,"quantities":observed}))
        .bind(json!({"movementId":movement,"status":after,"version":version+1,"locationId":destination}))
        .execute(&mut *db).await?;
    sqlx::query("UPDATE public.pallets SET status=$2,location_id=$3,version=version+1 WHERE id=$1")
        .bind(pallet)
        .bind(after)
        .bind(destination)
        .execute(&mut *db)
        .await?;
    operations::audit(
        db,
        actor,
        "INVENTORY_CORRECTED",
        pallet,
        json!({"movementId":movement,"anomalyId":anomaly,
        "scanId":scan,"kind":kind,"reason":input.reason}),
    )
    .await?;
    Ok(Some(movement))
}

/// L'identité de chacune des lignes est contrôlée, y compris les lignes
/// mesurées à zéro. Un simple décompte du nombre de produits serait insuffisant.
async fn checked_lines(
    db: &mut PgConnection,
    pallet: Uuid,
    values: &Value,
) -> Result<std::collections::BTreeMap<i16, i64>, ApiError> {
    let lines = serde_json::from_value::<Vec<count::Line>>(values.clone())
        .map_err(|_| ApiError::Unavailable)?;
    let observed = count::amounts(&lines)?;
    let current = count::current_lines(db, pallet).await?;
    if !observed.keys().eq(current.keys()) {
        return Err(recheck());
    }
    Ok(observed)
}

/// Je ne convertis aucune quantité commerciale en masse. Une ligne à zéro
/// reste traçable et ne compte plus dans le disponible. Une palette entièrement
/// vide exige la procédure de retrait, jamais une simple correction de lignes.
async fn change_lines(db: &mut PgConnection, pallet: Uuid, values: &Value) -> Result<(), ApiError> {
    let observed = checked_lines(db, pallet, values).await?;
    if observed.values().all(|q| *q == 0) {
        return Err(ApiError::Conflict(
            "INVENTORY_EMPTY_VERIFICATION",
            "Recomptez puis confirmez le retrait de cette palette entièrement vide.",
        ));
    }
    for (line, value) in observed {
        sqlx::query("UPDATE public.pallet_lines SET quantity_milli=CASE WHEN $3::bigint=0 THEN quantity_milli ELSE $3 END,
            retired_at=CASE WHEN $3=0 THEN clock_timestamp() END WHERE pallet_id=$1 AND line_no=$2 AND retired_at IS NULL")
            .bind(pallet).bind(line).bind(value).execute(&mut *db).await?;
    }
    Ok(())
}
