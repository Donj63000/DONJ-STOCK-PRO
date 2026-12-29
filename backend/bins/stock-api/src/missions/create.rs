//! Je réserve les supports du plan et ceux qui barrent le passage. Le code
//! d'une palette réservée à une commande ne suffit jamais à autoriser sa sortie.
use super::*;

struct Reservation {
    actor: Uuid,
    site: Uuid,
    order: Option<(i64, i64, i64)>,
    proposal: Option<Uuid>,
    reason: Option<String>,
    request: Value,
    plan: Value,
}

/// Les codes viennent de la preuve serveur. Je les verrouille ensemble dans
/// l'ordre des identifiants avant de relire la proposition et ses obstacles.
fn codes(plan: &Value) -> Result<(Vec<String>, Vec<String>), ApiError> {
    let targets = plan["selectedPallets"]
        .as_array()
        .ok_or_else(stale)?
        .iter()
        .map(|v| v["code"].as_str().map(str::to_owned).ok_or_else(stale))
        .collect::<Result<Vec<_>, _>>()?;
    let mut all = targets.clone();
    all.extend(
        serde_json::from_value::<Vec<String>>(plan["blockedByPalletCodes"].clone())
            .map_err(|_| stale())?,
    );
    Ok((targets, all))
}

pub(super) async fn direct(
    Extension(ctx): Extension<Context>,
    headers: HeaderMap,
    body: Body<exit::Selection>,
) -> Created {
    let input = body.map_err(|_| ApiError::Invalid)?.0;
    if input.idempotency_key.is_none() {
        return Err(ApiError::Invalid);
    }
    let mut op = Confirmation::begin(
        &ctx,
        &headers,
        STAFF,
        input.key()?,
        "MISSION_CREATED",
        json!(input),
    )
    .await?;
    if let Some(result) = op.previous {
        return Ok((StatusCode::CREATED, Json(result)));
    }
    let before:Value=sqlx::query_scalar("SELECT plan FROM public.exit_proposals WHERE id=$1 AND actor_id=$2 AND expires_at>clock_timestamp()")
    .bind(input.proposal_id).bind(op.actor).fetch_optional(&mut *op.tx).await?.ok_or_else(exit::stale)?;
    handling::lock_stock(&mut op.tx, &codes(&before)?.1).await?;
    let (site, plan) = exit::validate_selection(&mut op.tx, op.actor, &input).await?;
    let reservation = Reservation {
        actor: op.actor,
        site,
        order: None,
        proposal: Some(input.proposal_id),
        request: input.request,
        reason: input.reason,
        plan,
    };
    let (id, uid, _) = reservation.save(&mut op.tx).await?;
    let detail = read::details(&mut op.tx, id).await?;
    op.finish(uid,json!({"proposalId":input.proposal_id,"deviceLabel":input.device_label,"reason":reservation.reason}),
    json!({"mission":detail,"message":"Mission réservée. Relisez la première étape avant de démarrer."})).await
}

/// La commande a déjà verrouillé l'affectation. Un ancien départ non démarré
/// peut expirer. Un retrait physique, lui, ne se périme jamais.
pub(crate) async fn prepare_order(
    db: &mut PgConnection,
    actor: Uuid,
    order: i64,
    allocation: i64,
    dock: i64,
    code: &str,
    product: Uuid,
) -> Result<(i64, String), ApiError> {
    sqlx::query("UPDATE public.stock_missions SET status='ABORTED',stop_reason='EXPIRED',stopped_at=clock_timestamp(),
       version=version+1,updated_at=clock_timestamp()
       WHERE allocation_id=$1 AND status='READY' AND expires_at<=clock_timestamp()")
    .bind(allocation).execute(&mut *db).await?;
    let site:Uuid=sqlx::query_scalar("SELECT q.site_id FROM public.receiving_positions q JOIN public.outbound_allocations a
    ON a.position_id=q.id JOIN public.pallets p ON p.id=a.pallet_id
    WHERE a.id=$1 AND a.order_id=$2 AND a.state='ALLOCATED' AND q.id=$3 AND p.code=$4 AND p.status='RESERVED'
      AND q.kind='SHIPPING_DOCK' AND q.status='AVAILABLE' AND q.reserved_for_id=p.id")
    .bind(allocation).bind(order).bind(dock).bind(code).fetch_optional(&mut *db).await?.ok_or_else(stale)?;
    let (_, before) = exit::order_target(db, site, product, code).await?;
    let ids = handling::lock_stock(db, &codes(&before)?.1).await?;
    handling::releasable(db, &ids).await?;
    let (request, plan) = exit::order_target(db, site, product, code).await?;
    if codes(&plan)? != codes(&before)? {
        return Err(stale());
    }
    let reservation = Reservation {
        actor,
        site,
        order: Some((order, allocation, dock)),
        proposal: None,
        request,
        plan,
        reason: None,
    };
    let (id, uid, code) = reservation.save(db).await?;
    operations::audit(
        db,
        actor,
        "MISSION_CREATED",
        uid,
        json!({"orderId":order,"allocationId":allocation,"missionCode":code}),
    )
    .await?;
    Ok((id, code))
}

impl Reservation {
    /// L'insertion ne retient que les cases toujours conformes. Un écart de
    /// comptage annule la transaction entière, y compris les premières réservations.
    async fn save(&self, db: &mut PgConnection) -> Result<(i64, Uuid, String), ApiError> {
        let (targets, all) = codes(&self.plan)?;
        let (order, allocation, dock) = (
            self.order.map(|v| v.0),
            self.order.map(|v| v.1),
            self.order.map(|v| v.2),
        );
        let row=sqlx::query_as::<_,(i64,Uuid,String)>("INSERT INTO public.stock_missions
        (code,created_by,site_id,order_id,allocation_id,position_id,proposal_id,request,plan,reason)
        VALUES('MIS-'||upper(substr(replace(gen_random_uuid()::text,'-',''),1,16)),$1,$2,$3,$4,$5,$6,$7,$8,$9)
        ON CONFLICT DO NOTHING RETURNING id,public_id,code")
        .bind(self.actor).bind(self.site).bind(order).bind(allocation).bind(dock)
        .bind(self.proposal).bind(&self.request).bind(&self.plan).bind(&self.reason)
        .fetch_optional(&mut *db).await?.ok_or_else(stale)?;
        let count=sqlx::query("INSERT INTO public.stock_mission_items
        (mission_id,pallet_id,initial_location_id,initial_code,initial_status,rack_id,rack_label,
          level_no,depth_no,exclusive,role)
        SELECT $1,p.id,l.id,l.code,p.status,r.id,r.code,l.level_no,l.depth_no,r.mode='SINGLE_SIDE_LIFO',
            CASE WHEN p.code=ANY($2) THEN 'TARGET' ELSE 'BLOCKER' END
        FROM public.pallets p JOIN public.locations l ON l.id=p.location_id JOIN public.racks r ON r.id=l.rack_id
        WHERE p.code=ANY($3) AND r.site_id=$4 AND r.available AND r.attested AND r.archived_at IS NULL
          AND l.archived_at IS NULL AND l.status='AVAILABLE' AND p.current_transfer_id IS NULL
          AND p.status=CASE WHEN $5 AND p.code=ANY($2) THEN 'RESERVED' ELSE 'IN_STOCK' END
          AND NOT public.mission_reserved(r.id,l.id,p.id)")
        .bind(row.0).bind(targets).bind(&all).bind(self.site).bind(self.order.is_some()).execute(db).await?;
        if count.rows_affected() != all.len() as u64 {
            return Err(stale());
        }
        Ok(row)
    }
}
