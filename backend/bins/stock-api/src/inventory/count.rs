//! Je note la présence, l'absence ou le contenu compté sans changer une seule
//! quantité de stock. Une absence ou un contenu intégralement vide doit être
//! vérifié une seconde fois après la dernière modification physique.
use super::*;
use std::collections::BTreeMap;
use stock_domain::Quantity;

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub(super) struct Observation {
    idempotency_key: Uuid,
    expected_session_version: i32,
    location_code: String,
    // La valeur explicite null signifie « vide ». Une propriété oubliée
    // n'est pas une preuve d'absence et doit échouer à la désérialisation.
    pallet_code: Value,
    quantities: Option<Vec<Line>>,
    notes: Option<String>,
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub(super) struct Line {
    source_line_id: String,
    quantity: String,
}

/// Chaque numéro est lié à une ligne de la palette. Je n'additionne jamais
/// les pièces et les rouleaux, et je refuse les doublons avant toute écriture.
pub(super) fn amounts(lines: &[Line]) -> Result<BTreeMap<i16, i64>, ApiError> {
    if !(1..=20).contains(&lines.len()) {
        return Err(ApiError::Invalid);
    }
    let mut result = BTreeMap::new();
    for line in lines {
        let number = positive(&line.source_line_id)?;
        if number > 20
            || line.quantity.split('.').next().is_none_or(|s| s.len() > 9)
            || line.quantity.trim() != line.quantity
        {
            return Err(ApiError::Invalid);
        }
        let value = line
            .quantity
            .parse::<Quantity>()
            .map_err(|_| ApiError::Invalid)?
            .as_milli();
        if value > 999_999_999_999 || result.insert(number as i16, value as i64).is_some() {
            return Err(ApiError::Invalid);
        }
    }
    Ok(result)
}

/// Je compare toujours les lignes actives de la palette identifiée. Une ancienne
/// photo de comptage ne doit pas corriger une autre référence qui a pris sa place.
pub(super) async fn current_lines(
    db: &mut PgConnection,
    id: Uuid,
) -> Result<BTreeMap<i16, i64>, ApiError> {
    let rows = sqlx::query_as::<_, (i16, i64)>(
        "SELECT line_no,quantity_milli FROM public.pallet_lines
        WHERE pallet_id=$1 AND retired_at IS NULL ORDER BY line_no",
    )
    .bind(id)
    .fetch_all(db)
    .await?;
    Ok(rows.into_iter().collect())
}

/// Je garde le mouvement le plus récent des deux côtés de l'adresse. Un aller
/// et retour vers cette case invalide la preuve, même si elle semble identique.
pub(super) async fn last_movement(
    db: &mut PgConnection,
    id: Uuid,
) -> Result<Option<Uuid>, ApiError> {
    Ok(sqlx::query_scalar(
        "SELECT id FROM public.movements WHERE from_id=$1 OR to_id=$1
        ORDER BY happened_at DESC,id DESC LIMIT 1",
    )
    .bind(id)
    .fetch_optional(db)
    .await?)
}

/// Ce résultat fige la position, la palette et son mouvement sous les verrous
/// de session et de rack. Le responsable vérifiera ces trois repères à nouveau.
struct Seen {
    location: Uuid,
    scanned: Option<Uuid>,
    proof: Option<Uuid>,
    version: Option<i32>,
    place: Option<Uuid>,
    movement: Option<Uuid>,
    result: &'static str,
    recount: bool,
    quantities: Option<Value>,
}

/// Je distingue une adresse vide à l'ouverture d'une adresse occupée depuis.
/// Une palette inconnue est un écart, jamais une autorisation de création.
async fn check(
    db: &mut PgConnection,
    id: i64,
    address: &str,
    code: Option<&str>,
    lines: Option<&[Line]>,
) -> Result<Seen, ApiError> {
    let (location,expected,version,rack)=sqlx::query_as::<_,(Uuid,Option<Uuid>,Option<i32>,i64)>(
        "SELECT x.location_id,x.expected_id,x.expected_version,l.rack_id FROM public.inventory_positions x
         JOIN public.locations l ON l.id=x.location_id WHERE x.session_id=$1 AND x.location_code=$2")
        .bind(id).bind(address).fetch_optional(&mut *db).await?.ok_or(ApiError::Conflict("INVENTORY_SCOPE","Cette position ne fait pas partie du comptage."))?;
    sqlx::query("SELECT id FROM public.racks WHERE id=$1 FOR SHARE")
        .bind(rack)
        .execute(&mut *db)
        .await?;
    let actual =
        sqlx::query_scalar::<_, Uuid>("SELECT id FROM public.pallets WHERE location_id=$1")
            .bind(location)
            .fetch_optional(&mut *db)
            .await?;
    let row = sqlx::query_as::<_, (Uuid, i32, Option<Uuid>, String)>(
        "SELECT id,version,location_id,code FROM public.pallets
        WHERE code=$1 OR id=$2 ORDER BY (code=$1) DESC NULLS LAST LIMIT 1 FOR SHARE",
    )
    .bind(code)
    .bind(expected)
    .fetch_optional(&mut *db)
    .await?;
    let proof = row.as_ref().map(|p| p.0);
    let scanned = row
        .as_ref()
        .filter(|p| Some(p.3.as_str()) == code)
        .map(|p| p.0);
    let observed_version = row.as_ref().map(|p| p.1);
    let place = row.as_ref().and_then(|p| p.2);
    let movement = last_movement(db, location).await?;
    let previous=sqlx::query_as::<_,(bool,Option<Value>)>("SELECT
        scanned_code IS NOT DISTINCT FROM $3 AND observed_version IS NOT DISTINCT FROM $4
        AND observed_location IS NOT DISTINCT FROM $5 AND last_movement IS NOT DISTINCT FROM $6,
        observed_quantities FROM public.inventory_scans WHERE session_id=$1 AND location_id=$2 ORDER BY id DESC LIMIT 1")
        .bind(id).bind(location).bind(code).bind(observed_version).bind(place).bind(movement).fetch_optional(&mut *db).await?;
    let stable = previous.as_ref().is_some_and(|p| p.0);
    let absent = code.is_none() && expected.is_some();
    let changed = version != observed_version
        || actual != expected
        || proof.is_some() && place != Some(location);
    let mut recount = (absent || changed) && !stable;
    let mut result = if code.is_some() && scanned.is_none() {
        "PALLET_UNKNOWN"
    } else if absent {
        "EMPTY_UNEXPECTED"
    } else if scanned != expected || scanned != actual {
        "MISMATCH"
    } else {
        "CONFIRMED"
    };
    let mut quantities = None;
    if let Some(lines) = lines {
        let pallet = scanned
            .filter(|v| Some(*v) == expected && Some(*v) == actual)
            .ok_or_else(recheck)?;
        let observed = amounts(lines)?;
        let current = current_lines(db, pallet).await?;
        if !current.keys().eq(observed.keys()) {
            return Err(recheck());
        }
        if current != observed {
            result = "MISMATCH";
        }
        let values=Value::Array(observed.iter().map(|(line,milli)|json!({
            "sourceLineId":line.to_string(),"quantity":format!("{}.{:03}",milli/1000,milli%1000)
        })).collect());
        if observed.values().all(|n| *n == 0)
            && (!stable || previous.as_ref().and_then(|p| p.1.as_ref()) != Some(&values))
        {
            recount = true;
        }
        quantities = Some(values);
    }
    if recount {
        result = "MISMATCH";
    }
    Ok(Seen {
        location,
        scanned,
        proof,
        version: observed_version,
        place,
        movement,
        result,
        recount,
        quantities,
    })
}

/// J'enregistre le relevé, l'écart et l'audit en une seule fois. Un nouveau
/// passage sur la même case enrichit le dossier ouvert au lieu de le doubler.
pub(super) async fn observe(
    Extension(ctx): Extension<Context>,
    headers: HeaderMap,
    Path(id): Path<String>,
    body: Body<Observation>,
) -> Created {
    let id = positive(&id)?;
    let input = body.map_err(|_| ApiError::Invalid)?.0;
    let address = text(&input.location_code, 1, 150)?;
    let code = match &input.pallet_code {
        Value::String(raw) => Some(text(raw, 1, 120)?),
        Value::Null => None,
        _ => return Err(ApiError::Invalid),
    };
    let note = input
        .notes
        .as_deref()
        .map(|s| text(s, 0, 500))
        .transpose()?
        .filter(|v| !v.is_empty());
    let mut op = Confirmation::begin(
        &ctx,
        &headers,
        STAFF,
        input.idempotency_key,
        "INVENTORY_OBSERVED",
        json!([id, input]),
    )
    .await?;
    if let Some(result) = op.previous {
        return Ok((StatusCode::CREATED, Json(result)));
    }
    let subject = lock_session(&mut op.tx, id, input.expected_session_version).await?;
    let seen = check(&mut op.tx, id, address, code, input.quantities.as_deref()).await?;
    let scan_id=sqlx::query_scalar::<_,i64>("INSERT INTO public.inventory_scans
        (session_id,location_id,actor_id,scanned_code,scanned_id,observed_version,observed_location,last_movement,
         observed_quantities,result,recount,notes) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) RETURNING id")
        .bind(id).bind(seen.location).bind(op.actor).bind(code).bind(seen.scanned).bind(seen.version).bind(seen.place)
        .bind(seen.movement).bind(seen.quantities).bind(seen.result).bind(seen.recount).bind(note).fetch_one(&mut *op.tx).await?;
    let mut anomaly = sqlx::query_scalar::<_, i64>(
        "UPDATE public.stock_anomalies SET latest_scan_id=$3,version=version+1,pallet_id=$4
        WHERE session_id=$1 AND location_id=$2 AND status IN ('OPEN','IN_PROGRESS') RETURNING id",
    )
    .bind(id)
    .bind(seen.location)
    .bind(scan_id)
    .bind(seen.proof)
    .fetch_optional(&mut *op.tx)
    .await?;
    if anomaly.is_none() && seen.result != "CONFIRMED" {
        anomaly = Some(
            sqlx::query_scalar(
                "INSERT INTO public.stock_anomalies
            (pallet_id,location_id,reported_by,title,description,session_id,latest_scan_id)
            VALUES($1,$2,$3,'Écart de comptage',$4,$5,$6) RETURNING id",
            )
            .bind(seen.proof)
            .bind(seen.location)
            .bind(op.actor)
            .bind(note)
            .bind(id)
            .bind(scan_id)
            .fetch_one(&mut *op.tx)
            .await?,
        );
    }
    if let Some(anomaly) = anomaly {
        anomalies::record(
            &mut op.tx,
            anomaly,
            op.actor,
            "OBSERVED",
            note.unwrap_or("Observation de comptage"),
            None,
        )
        .await?;
    }
    let result = read::scan(&mut op.tx, scan_id).await?;
    op.finish(
        subject,
        json!({"sessionId":id,"scanId":scan_id,"locationCode":address,"result":seen.result,
        "needsRecount":seen.recount,"anomalyId":anomaly}),
        result,
    )
    .await
}

/// Je demande une nouvelle lecture physique avant toute correction incertaine.
pub(super) fn recheck() -> ApiError {
    ApiError::Conflict(
        "INVENTORY_RECOUNT_REQUIRED",
        "Le stock ou le comptage a changé. Vérifiez la position et recomptez avant de décider.",
    )
}
