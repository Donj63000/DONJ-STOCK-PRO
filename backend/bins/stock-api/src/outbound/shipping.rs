//! Je distingue la préparation, le chargement et le départ réel. Une
//! confirmation de chargement ne retire pas encore la palette du stock.
use super::*;

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub(super) struct Prepare {
    expected_version: i32,
    idempotency_key: Uuid,
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub(super) struct Load {
    expected_version: i32,
    idempotency_key: Uuid,
    verification: Verification,
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub(super) struct Depart {
    expected_version: i32,
    idempotency_key: Uuid,
    reason: String,
    verifications: Vec<Verification>,
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub(super) struct Cancel {
    expected_version: i32,
    idempotency_key: Uuid,
    reason: String,
}

/// Une mission avortée peut être remplacée. Une mission entamée doit être
/// reprise par son cariste ou son responsable avant toute autre préparation.
pub(super) async fn prepare(
    Extension(ctx): Extension<Context>,
    headers: HeaderMap,
    Path((id, a)): Path<(String, String)>,
    body: Body<Prepare>,
) -> Created {
    let (id, allocation) = (positive(&id)?, positive(&a)?);
    let input = body.map_err(|_| ApiError::Invalid)?.0;
    let mut op = Confirmation::begin(
        &ctx,
        &headers,
        DRIVERS,
        input.idempotency_key,
        "ORDER_PREPARING",
        json!({"order":id,"allocation":allocation,"data":input}),
    )
    .await?;
    if let Some(result) = op.previous {
        return Ok((StatusCode::CREATED, Json(result)));
    }
    let db = &mut *op.tx;
    let doc = lock(db, id, input.expected_version).await?;
    policy::verify(db, id).await?;
    let (product,position,code)=sqlx::query_as::<_,(Uuid,i64,String)>(
        "SELECT a.product_id,a.position_id,p.code FROM public.outbound_allocations a
        JOIN public.pallets p ON p.id=a.pallet_id LEFT JOIN public.stock_missions m ON m.id=a.mission_id
        WHERE a.order_id=$1 AND a.id=$2 AND a.state='ALLOCATED'
            AND (m.id IS NULL OR m.status='ABORTED' OR (m.status='READY' AND m.expires_at<=clock_timestamp())) FOR UPDATE OF a")
        .bind(id).bind(allocation).fetch_optional(&mut *db).await?.ok_or_else(stale)?;
    let (mission, mission_code) =
        crate::missions::prepare_order(db, op.actor, id, allocation, position, &code, product)
            .await?;
    sqlx::query(
        "UPDATE public.outbound_allocations SET mission_id=$2,version=version+1 WHERE id=$1",
    )
    .bind(allocation)
    .bind(mission)
    .execute(db)
    .await?;
    finish(
        op,
        &doc,
        json!({"allocationId":allocation,"missionCode":mission_code}),
        Some(mission_code),
    )
    .await
}

/// Je refais le contrôle physique à chacun des deux scans, avec la qualité
/// réelle des lots et la preuve de remise des obstacles. Une palette réservée
/// à un autre bon ne peut pas être ajoutée au camion par sa seule étiquette.
async fn confirm(
    db: &mut PgConnection,
    doc: &Document,
    actor: Uuid,
    scan: &Verification,
    load: Option<i64>,
    reason: Option<&str>,
) -> Result<Uuid, ApiError> {
    let code = handling::pallet_code(&scan.pallet_code)?;
    let row=sqlx::query("SELECT p.id,q.id AS dock,q.code,a.id AS allocation,a.items
        FROM public.outbound_allocations a JOIN public.stock_missions m ON m.id=a.mission_id AND m.allocation_id=a.id
        JOIN public.pallets p ON p.id=a.pallet_id JOIN public.receiving_positions q ON q.id=a.position_id
        WHERE a.order_id=$1 AND p.code=$2 AND m.status='CLOSED' AND m.order_id=a.order_id
        AND q.site_id=$3 AND q.kind='SHIPPING_DOCK' AND q.status='AVAILABLE'
        AND q.reserved_for_id=p.id AND p.receiving_position_id=q.id AND p.current_transfer_id IS NULL
        AND (q.height_mm IS NULL OR p.height_mm<=q.height_mm) AND (q.limit_g IS NULL OR p.gross_g<=q.limit_g)
        AND (($4::bigint IS NULL AND a.state='LOADED' AND p.status='LOADED')
            OR (a.id=$4 AND a.state='PREPARED' AND p.status='PICKING'))
        AND NOT EXISTS(SELECT FROM public.stock_mission_items WHERE mission_id=m.id AND state='REMOVED')
        FOR UPDATE OF a,m,p,q")
        .bind(doc.id).bind(&code).bind(doc.site).bind(load).fetch_optional(&mut *db).await?
        .ok_or(ApiError::Conflict("ORDER_NOT_READY","Vérifiez la palette, son quai, le chargement et la remise de tous les obstacles."))?;
    let pallet: Uuid = row.try_get("id")?;
    let dock: i64 = row.try_get("dock")?;
    let allocation: i64 = row.try_get("allocation")?;
    if row.try_get::<Value, _>("items")? != handling::contents(db, pallet).await? {
        return Err(stale());
    }
    scan.verify(db, actor, &code, row.try_get("code")?).await?;
    let (kind, state, status, to) = if load.is_some() {
        ("LOAD", "LOADED", "LOADED", Place::Dock(dock))
    } else {
        ("SHIP", "SHIPPED", "SHIPPED", Place::None)
    };
    let movement = Movement {
        actor,
        pallet,
        kind,
        from: Place::Dock(dock),
        to,
        transfer: None,
    }
    .record(
        db,
        json!({"orderId":doc.id,"allocationId":allocation,"verification":scan,"reason":reason}),
    )
    .await?;
    sqlx::query("UPDATE public.outbound_allocations SET state=$2,version=version+1 WHERE id=$1")
        .bind(allocation)
        .bind(state)
        .execute(&mut *db)
        .await?;
    sqlx::query("UPDATE public.pallets SET status=$2,receiving_position_id=$3,version=version+1 WHERE id=$1")
        .bind(pallet).bind(status).bind(load.map(|_|dock)).execute(&mut *db).await?;
    if load.is_none() {
        free(db, dock, pallet).await?;
    }
    Ok(movement)
}

/// Le quai libéré doit toujours être celui de la palette du bon.
async fn free(db: &mut PgConnection, dock: i64, pallet: Uuid) -> Result<(), ApiError> {
    let row = sqlx::query(
        "UPDATE public.receiving_positions SET reserved_for_id=NULL,version=version+1
        WHERE id=$1 AND reserved_for_id=$2",
    )
    .bind(dock)
    .bind(pallet)
    .execute(db)
    .await?;
    if row.rows_affected() != 1 {
        return Err(stale());
    }
    Ok(())
}

pub(super) async fn load(
    Extension(ctx): Extension<Context>,
    headers: HeaderMap,
    Path((id, a)): Path<(String, String)>,
    body: Body<Load>,
) -> Created {
    let (id, allocation) = (positive(&id)?, positive(&a)?);
    let input = body.map_err(|_| ApiError::Invalid)?.0;
    let mut op = Confirmation::begin(
        &ctx,
        &headers,
        DRIVERS,
        input.idempotency_key,
        "ORDER_LOADED",
        json!({"order":id,"allocation":allocation,"data":input}),
    )
    .await?;
    if let Some(result) = op.previous {
        return Ok((StatusCode::CREATED, Json(result)));
    }
    let db = &mut *op.tx;
    let doc = lock(db, id, input.expected_version).await?;
    policy::verify(db, id).await?;
    let ids = handling::lock_stock(
        db,
        &[handling::pallet_code(&input.verification.pallet_code)?],
    )
    .await?;
    handling::releasable(db, &ids).await?;
    let movement = confirm(
        db,
        &doc,
        op.actor,
        &input.verification,
        Some(allocation),
        None,
    )
    .await?;
    finish(
        op,
        &doc,
        json!({"allocationId":allocation,"movementId":movement}),
        None,
    )
    .await
}

/// Un seul lot bloqué annule le groupe de départ entier. La commande reste
/// partielle tant qu'une ligne manque ou qu'un support actif occupe son quai.
pub(super) async fn depart(
    Extension(ctx): Extension<Context>,
    headers: HeaderMap,
    Path(raw): Path<String>,
    body: Body<Depart>,
) -> Created {
    let id = positive(&raw)?;
    let input = body.map_err(|_| ApiError::Invalid)?.0;
    let mut op = Confirmation::begin(
        &ctx,
        &headers,
        DRIVERS,
        input.idempotency_key,
        "ORDER_DEPARTED",
        json!({"order":id,"data":input}),
    )
    .await?;
    if let Some(result) = op.previous {
        return Ok((StatusCode::CREATED, Json(result)));
    }
    let reason = text(&input.reason, 3, 240)?;
    let db = &mut *op.tx;
    let doc = lock(db, id, input.expected_version).await?;
    policy::verify(db, id).await?;
    if !(1..=40).contains(&input.verifications.len()) {
        return Err(ApiError::Invalid);
    }
    let codes = input
        .verifications
        .iter()
        .map(|s| handling::pallet_code(&s.pallet_code))
        .collect::<Result<Vec<_>, _>>()?;
    let ids = handling::lock_stock(db, &codes).await?;
    handling::releasable(db, &ids).await?;
    let mut movements = Vec::new();
    for scan in &input.verifications {
        movements.push(confirm(db, &doc, op.actor, scan, None, Some(reason)).await?);
    }
    let current = read::details(db, id).await?;
    let done = current["lines"]
        .as_array()
        .ok_or(ApiError::Unavailable)?
        .iter()
        .all(|l| l["missingQuantity"] == "0")
        && current["allocations"]
            .as_array()
            .ok_or(ApiError::Unavailable)?
            .iter()
            .all(|a| matches!(a["state"].as_str(), Some("RELEASED" | "SHIPPED")));
    sqlx::query("UPDATE public.outbound_orders SET status=$2 WHERE id=$1")
        .bind(id)
        .bind(if done { "CLOSED" } else { "PARTIALLY_SHIPPED" })
        .execute(db)
        .await?;
    finish(
        op,
        &doc,
        json!({"reason":reason,"movementIds":movements}),
        None,
    )
    .await
}

/// Je libère les seules réservations encore dans leurs cases. Une charge sur
/// un quai ou une mission en cours exige un traitement physique explicite.
pub(super) async fn cancel(
    Extension(ctx): Extension<Context>,
    headers: HeaderMap,
    Path(raw): Path<String>,
    body: Body<Cancel>,
) -> Created {
    let id = positive(&raw)?;
    let input = body.map_err(|_| ApiError::Invalid)?.0;
    let mut op = Confirmation::begin(
        &ctx,
        &headers,
        MANAGERS,
        input.idempotency_key,
        "ORDER_CANCELLED",
        json!({"order":id,"data":input}),
    )
    .await?;
    if let Some(result) = op.previous {
        return Ok((StatusCode::CREATED, Json(result)));
    }
    let reason = text(&input.reason, 3, 240)?;
    let db = &mut *op.tx;
    let doc = lock(db, id, input.expected_version).await?;
    let rows=sqlx::query("SELECT a.id,a.state,a.position_id,p.id AS pallet,p.location_id,p.status,m.status AS mission,
        (m.status='READY' AND m.expires_at<=clock_timestamp()) expired FROM public.outbound_allocations a
        JOIN public.pallets p ON p.id=a.pallet_id LEFT JOIN public.stock_missions m ON m.id=a.mission_id
        WHERE a.order_id=$1 AND a.state NOT IN('SHIPPED','RELEASED') ORDER BY p.id FOR UPDATE OF a,p")
        .bind(id).fetch_all(&mut *db).await?;
    let mut movements = Vec::new();
    for row in rows {
        if row.try_get::<&str, _>("state")? != "ALLOCATED"
            || row.try_get::<&str, _>("status")? != "RESERVED"
            || (row
                .try_get::<Option<&str>, _>("mission")?
                .is_some_and(|s| s != "ABORTED")
                && !row.try_get::<bool, _>("expired")?)
        {
            return Err(ApiError::Conflict(
                "ORDER_ACTIVE",
                "Terminez les missions et traitez les palettes au quai avant d'annuler le solde.",
            ));
        }
        let pallet: Uuid = row.try_get("pallet")?;
        let location = Place::Slot(row.try_get("location_id")?);
        free(db, row.try_get("position_id")?, pallet).await?;
        sqlx::query(
            "UPDATE public.outbound_allocations SET state='RELEASED',version=version+1 WHERE id=$1",
        )
        .bind(row.try_get::<i64, _>("id")?)
        .execute(&mut *db)
        .await?;
        sqlx::query("UPDATE public.pallets SET status='IN_STOCK',version=version+1 WHERE id=$1")
            .bind(pallet)
            .execute(&mut *db)
            .await?;
        movements.push(
            Movement {
                actor: op.actor,
                pallet,
                kind: "RELEASE",
                from: location,
                to: location,
                transfer: None,
            }
            .record(db, json!({"orderId":id,"reason":reason}))
            .await?,
        );
    }
    sqlx::query("UPDATE public.outbound_orders SET status='CANCELLED' WHERE id=$1")
        .bind(id)
        .execute(db)
        .await?;
    finish(
        op,
        &doc,
        json!({"reason":reason,"movementIds":movements}),
        None,
    )
    .await
}
