//! Je relis les propositions du responsable et déduplique les codes qui
//! figurent sur plusieurs lignes. La totalité de la palette partira ensemble.
use super::*;

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Plan {
    line_id: String,
    proposal_id: Uuid,
    plan_id: Option<String>,
    selected_pallet_codes: Vec<String>,
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Destination {
    pallet_code: String,
    position_code: String,
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub(super) struct Allocation {
    expected_version: i32,
    idempotency_key: Uuid,
    reason: String,
    plans: Vec<Plan>,
    destinations: Vec<Destination>,
    consent: Option<policy::Consent>,
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub(super) struct Review {
    expected_version: i32,
    idempotency_key: Uuid,
    consent: policy::Consent,
    reason: String,
}

/// L'aperçu utilise les lignes réelles des palettes, sans les réserver. La
/// confirmation revalide les propositions et les versions dans sa transaction.
pub(super) async fn preview(
    Extension(ctx): Extension<Context>,
    headers: HeaderMap,
    Path(id): Path<String>,
    body: Body<Preview>,
) -> Created {
    let actor = operations::operator(&ctx, &headers, MANAGERS).await?;
    let input = body.map_err(|_| ApiError::Invalid)?.0;
    let id = positive(&id)?;
    let mut tx = ctx.db.begin().await?;
    operations::authorize(&mut tx, actor, MANAGERS).await?;
    let document = lock(&mut tx, id, input.expected_version).await?;
    let selected = validate(&mut tx, actor, &document, &input.plans).await?;
    let mut extra = Vec::new();
    for code in selected.keys() {
        let origin = handling::origin(&mut tx, code, document.site).await?;
        let items = handling::contents(&mut tx, origin.pallet).await?;
        extra.extend_from_slice(items.as_array().ok_or(ApiError::Unavailable)?);
    }
    let rules = policy::current(&mut tx).await?;
    let rows = policy::balance(&mut tx, id, &json!(extra)).await?;
    tx.rollback().await?;
    Ok((
        StatusCode::CREATED,
        Json(json!({"policy":rules,"balance":rows})),
    ))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub(super) struct Preview {
    expected_version: i32,
    plans: Vec<Plan>,
}

/// Je vérifie chaque ligne par rapport au reliquat courant avant d'accepter
/// un quai. Le produit de la première proposition détermine la mission.
async fn validate(
    db: &mut PgConnection,
    actor: Uuid,
    order: &Document,
    plans: &[Plan],
) -> Result<BTreeMap<String, Uuid>, ApiError> {
    if !(1..=20).contains(&plans.len()) {
        return Err(ApiError::Invalid);
    }
    let mut lines = BTreeSet::new();
    let mut selected = BTreeMap::new();
    let current = read::details(db, order.id).await?;
    for plan in plans {
        if !lines.insert(&plan.line_id) || !(1..=40).contains(&plan.selected_pallet_codes.len()) {
            return Err(ApiError::Invalid);
        }
        let line = current["lines"]
            .as_array()
            .and_then(|a| a.iter().find(|r| r["id"] == plan.line_id))
            .ok_or_else(stale)?;
        let product: Uuid =
            serde_json::from_value(line["productId"].clone()).map_err(|_| ApiError::Unavailable)?;
        for code in &plan.selected_pallet_codes {
            selected
                .entry(handling::pallet_code(code)?)
                .or_insert(product);
        }
    }
    if selected.len() > 40 {
        return Err(ApiError::Invalid);
    }
    let ids = handling::lock_stock(db, &selected.keys().cloned().collect::<Vec<_>>()).await?;
    handling::releasable(db, &ids).await?;
    for plan in plans {
        let line = current["lines"]
            .as_array()
            .and_then(|a| a.iter().find(|r| r["id"] == plan.line_id))
            .ok_or_else(stale)?;
        let product =
            serde_json::from_value(line["productId"].clone()).map_err(|_| ApiError::Unavailable)?;
        let target = milli(
            line["missingQuantity"]
                .as_str()
                .ok_or(ApiError::Unavailable)?,
        )?;
        crate::exit::validate_order(db, actor, order.site, product, target, &json!(plan)).await?;
    }
    Ok(selected)
}

/// Je réserve les quais dans un ordre stable, avec une seule attribution par
/// emplacement. L'intégrité SQL protège aussi deux demandes simultanées.
pub(super) async fn allocate(
    Extension(ctx): Extension<Context>,
    headers: HeaderMap,
    Path(raw): Path<String>,
    body: Body<Allocation>,
) -> Created {
    let id = positive(&raw)?;
    let input = body.map_err(|_| ApiError::Invalid)?.0;
    let mut op = Confirmation::begin(
        &ctx,
        &headers,
        MANAGERS,
        input.idempotency_key,
        "ORDER_ALLOCATED",
        json!({"order":id,"data":input}),
    )
    .await?;
    if let Some(result) = op.previous {
        return Ok((StatusCode::CREATED, Json(result)));
    }
    let reason = text(&input.reason, 3, 240)?;
    let db = &mut *op.tx;
    let doc = lock(db, id, input.expected_version).await?;
    let mut codes = validate(db, op.actor, &doc, &input.plans).await?;
    if input.destinations.len() != codes.len() {
        return Err(ApiError::Invalid);
    }
    let mut docks = BTreeMap::new();
    for target in &input.destinations {
        let code = handling::pallet_code(&target.pallet_code)?;
        let product = codes.remove(&code).ok_or(ApiError::Invalid)?;
        if docks
            .insert(&target.position_code, (code, product))
            .is_some()
        {
            return Err(ApiError::Invalid);
        }
    }
    let mut movements = Vec::new();
    for (address, (code, product)) in docks {
        let at = handling::origin(db, &code, doc.site).await?;
        if at.status != "IN_STOCK" || at.transfer.is_some() {
            return Err(stale());
        }
        let dock=sqlx::query_scalar::<_,i64>("SELECT q.id FROM public.receiving_positions q JOIN public.pallets p ON p.id=$3
            WHERE q.code=$1 AND q.site_id=$2 AND q.kind='SHIPPING_DOCK' AND q.status='AVAILABLE'
                AND q.reserved_for_id IS NULL AND (q.ground OR q.limit_g IS NOT NULL)
                AND (q.limit_g IS NULL OR q.limit_g>=p.gross_g) AND (q.height_mm IS NULL OR q.height_mm>=p.height_mm)
            FOR UPDATE OF q").bind(address).bind(doc.site).bind(at.pallet).fetch_optional(&mut *db).await?
            .ok_or(ApiError::Conflict("SHIPPING_DOCK_UNAVAILABLE","Choisissez un quai d'expédition libre, adapté à la palette et situé sur le site de la commande."))?;
        let reserved = sqlx::query(
            "UPDATE public.receiving_positions SET reserved_for_id=$1,version=version+1 WHERE id=$2
            AND NOT EXISTS(SELECT FROM public.pallets WHERE receiving_position_id=$2)",
        )
        .bind(at.pallet)
        .bind(dock)
        .execute(&mut *db)
        .await?;
        if reserved.rows_affected() != 1 {
            return Err(stale());
        }
        let items = handling::contents(db, at.pallet).await?;
        sqlx::query("INSERT INTO public.outbound_allocations(order_id,pallet_id,position_id,product_id,created_by,items)
            VALUES($1,$2,$3,$4,$5,$6)").bind(id).bind(at.pallet).bind(dock).bind(product).bind(op.actor).bind(items)
            .execute(&mut *db).await?;
        sqlx::query("UPDATE public.pallets SET status='RESERVED',version=version+1 WHERE id=$1")
            .bind(at.pallet)
            .execute(&mut *db)
            .await?;
        movements.push(Movement{actor:op.actor,pallet:at.pallet,kind:"RESERVE",from:Place::Slot(at.slot),
            to:Place::Slot(at.slot),transfer:None}.record(db,json!({"orderId":id,"reason":reason,"positionCode":address,"palletVersion":at.version})).await?);
    }
    // Une ancienne interface ne peut jamais accepter implicitement une
    // politique personnalisée. La version zéro interdit les deux écarts.
    let consent = input.consent.unwrap_or(policy::Consent {
        policy_version: 0,
        surplus_reason: None,
        unrequested_reason: None,
    });
    let approval = policy::approve(db, id, op.actor, &consent).await?;
    finish(
        op,
        &doc,
        json!({"movementIds":movements,"reason":reason,"approval":approval}),
        None,
    )
    .await
}

/// Une nouvelle décision est possible après changement de règlement. Les
/// décisions antérieures restent disponibles dans le journal immuable.
pub(super) async fn review(
    Extension(ctx): Extension<Context>,
    headers: HeaderMap,
    Path(raw): Path<String>,
    body: Body<Review>,
) -> Created {
    let id = positive(&raw)?;
    let input = body.map_err(|_| ApiError::Invalid)?.0;
    let mut op = Confirmation::begin(
        &ctx,
        &headers,
        MANAGERS,
        input.idempotency_key,
        "ORDER_APPROVED",
        json!({"order":id,"data":input}),
    )
    .await?;
    if let Some(result) = op.previous {
        return Ok((StatusCode::CREATED, Json(result)));
    }
    let doc = lock(&mut op.tx, id, input.expected_version).await?;
    let approval = policy::approve(&mut op.tx, id, op.actor, &input.consent).await?;
    finish(
        op,
        &doc,
        json!({"reason":text(&input.reason,3,240)?,"approval":approval}),
        None,
    )
    .await
}
