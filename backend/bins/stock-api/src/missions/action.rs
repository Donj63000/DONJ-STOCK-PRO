//! Chaque geste vérifie les droits, la version de mission et les lectures.
//! En cas de coupure, la même intention authentifiée rend la preuve existante.
use super::*;

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub(super) struct Step {
    expected_mission_version: i32,
    idempotency_key: Uuid,
    pallet_code: Option<String>,
    to_location_code: Option<String>,
    location_code: Option<String>,
    verification: Option<Verification>,
    destination_verification: Option<Verification>,
    reason: Option<String>,
    confirmed_outside_pallet_codes: Option<Vec<String>>,
}

impl Step {
    /// Un champ accepté pour un mouvement ne doit jamais être interprété pour
    /// une autre étape. Une lecture manquante n'est pas une saisie de secours.
    fn check(&self, event: &str) -> Result<(), ApiError> {
        let motion = matches!(
            event,
            "MISSION_REMOVED" | "MISSION_TARGET" | "MISSION_RESTACKED"
        );
        if self.expected_mission_version < 1
            || self.pallet_code.is_some() != motion
            || self.verification.is_some() != motion
            || self.to_location_code.is_some() != (event == "MISSION_RESTACKED")
            || self.location_code.is_some() != (event == "MISSION_REJECTED")
            || (self.destination_verification.is_some() && event != "MISSION_TARGET")
            || self.confirmed_outside_pallet_codes.is_some() != (event == "MISSION_RESUMED")
            || self.reason.is_some()
                != matches!(
                    event,
                    "MISSION_ABORTED" | "MISSION_REJECTED" | "MISSION_RESUMED"
                )
        {
            return Err(ApiError::Invalid);
        }
        Ok(())
    }
}

pub(super) async fn confirm(
    Extension(ctx): Extension<Context>,
    headers: HeaderMap,
    Path(code): Path<String>,
    Extension(event): Extension<&'static str>,
    body: Body<Step>,
) -> Created {
    let step = body.map_err(|_| ApiError::Invalid)?.0;
    step.check(event)?;
    let roles = if event == "MISSION_RESUMED" {
        MANAGERS
    } else {
        DRIVERS
    };
    let request = json!({"mission":code,"step":step});
    let mut op = Confirmation::begin(
        &ctx,
        &headers,
        roles,
        step.idempotency_key,
        event,
        request.clone(),
    )
    .await?;
    if let Some(result) = op.previous {
        return Ok((StatusCode::CREATED, Json(result)));
    }
    let db = &mut *op.tx;
    let id = resolve(db, &code).await?;
    // Une commande et son allocation doivent toujours précéder la mission
    // dans l'ordre des verrous, y compris si un autre poste annule la commande.
    let order = sqlx::query_as::<_, (i64, i64, i64)>(
        "SELECT order_id,allocation_id,position_id FROM public.stock_missions
    WHERE id=$1 AND order_id IS NOT NULL",
    )
    .bind(id)
    .fetch_optional(&mut *db)
    .await?;
    if let Some((order, allocation, _)) = order {
        sqlx::query("SELECT id FROM public.outbound_orders WHERE id=$1 FOR UPDATE")
            .bind(order)
            .fetch_optional(&mut *db)
            .await?
            .ok_or_else(stale)?;
        sqlx::query("SELECT id FROM public.outbound_allocations WHERE id=$1 AND order_id=$2 AND mission_id=$3 FOR UPDATE")
      .bind(allocation).bind(order).bind(id).fetch_optional(&mut *db).await?.ok_or_else(stale)?;
    }
    let (subject, site, owner) = sqlx::query_as::<_, (Uuid, Uuid, Option<Uuid>)>(
        "SELECT public_id,site_id,operator_id
    FROM public.stock_missions WHERE id=$1 AND version=$2 AND status NOT IN ('CLOSED','ABORTED')
        AND (status<>'READY' OR expires_at>clock_timestamp()) FOR UPDATE",
    )
    .bind(id)
    .bind(step.expected_mission_version)
    .fetch_optional(&mut *db)
    .await?
    .ok_or_else(stale)?;
    if owner.is_some_and(|o| o != op.actor) && event != "MISSION_RESUMED" {
        if event != "MISSION_ABORTED" {
            return Err(ApiError::Conflict(
                "MISSION_ASSIGNED",
                "Cette mission est déjà confiée à un autre cariste.",
            ));
        }
        operations::authorize(db, op.actor, MANAGERS).await?;
    }
    let mission = read::details(db, id).await?;
    acting(db, id).await?;
    let job = Job {
        id,
        actor: op.actor,
        site,
        order,
    };
    let state = job.advance(db, event, &step, &mission).await?;
    // Je fige l'auteur du premier geste. Seul un contrôle de reprise peut le remplacer.
    let applied = sqlx::query(
        "UPDATE public.stock_missions SET status=$2,version=version+1,updated_at=clock_timestamp(),
       operator_id=CASE WHEN $3 THEN $4 ELSE operator_id END,
       stop_reason=CASE WHEN $5 THEN $6 ELSE stop_reason END,
       stopped_at=CASE WHEN $5 THEN clock_timestamp() ELSE stopped_at END,
       rejected=CASE WHEN $7::text IS NULL THEN rejected ELSE array_append(rejected,$7) END
        WHERE id=$1 AND (status<>'READY' OR expires_at>clock_timestamp())",
    )
    .bind(id)
    .bind(state)
    .bind(matches!(event, "MISSION_STARTED" | "MISSION_RESUMED"))
    .bind(op.actor)
    .bind(event == "MISSION_ABORTED")
    .bind(&step.reason)
    .bind(&step.location_code)
    .execute(&mut *db)
    .await?;
    if applied.rows_affected() != 1 {
        return Err(stale());
    }
    let data = read::details(db, id).await?;
    op.finish(
        subject,
        json!({"operation":request,"state":state}),
        json!({"mission":data,"message":"Étape enregistrée."}),
    )
    .await
}

struct Job {
    id: i64,
    actor: Uuid,
    site: Uuid,
    order: Option<(i64, i64, i64)>,
}

impl Job {
    async fn advance(
        &self,
        db: &mut PgConnection,
        event: &str,
        step: &Step,
        m: &Value,
    ) -> Result<&'static str, ApiError> {
        let next = &m["nextInstruction"];
        let reason = step.reason.as_deref().unwrap_or("");
        let outside = m["removedPalletCodes"].as_array().ok_or_else(stale)?;
        let expected = next["palletCode"].as_str().unwrap_or("");
        match (event, next["action"].as_str().unwrap_or("")) {
            ("MISSION_STARTED", "START") => {
                let codes = m["pallets"]
                    .as_array()
                    .ok_or_else(stale)?
                    .iter()
                    .map(|p| p["code"].as_str().unwrap_or_default().to_owned())
                    .collect::<Vec<_>>();
                let ids = handling::lock_stock(db, &codes).await?;
                handling::releasable(db, &ids).await?;
                let ok:bool=sqlx::query_scalar("SELECT bool_and(p.location_id IS NOT DISTINCT FROM i.initial_location_id
          AND p.status=i.initial_status AND NOT public.mission_reserved(i.rack_id,i.initial_location_id,i.pallet_id))
          FROM public.stock_mission_items i JOIN public.pallets p ON p.id=i.pallet_id WHERE mission_id=$1")
          .bind(self.id).fetch_one(db).await?;
                return if ok { Ok("IN_PROGRESS") } else { Err(stale()) };
            }
            ("MISSION_ABORTED", action) if action != "NEEDS_RECOUNT" => {
                if !matches!(
                    reason,
                    "OPERATOR_CANCELLED"
                        | "PALLET_NOT_FOUND"
                        | "RACK_MISMATCH"
                        | "SAFETY_STOP"
                        | "OTHER"
                ) {
                    return Err(ApiError::Invalid);
                }
                return if outside.is_empty() {
                    Ok("ABORTED")
                } else {
                    Ok("NEEDS_RECOUNT")
                };
            }
            ("MISSION_RESUMED", "NEEDS_RECOUNT") => {
                operations::text(reason, 3, 240)?;
                let mut actual = step
                    .confirmed_outside_pallet_codes
                    .clone()
                    .ok_or(ApiError::Invalid)?;
                let mut needed = outside
                    .iter()
                    .map(|v| v.as_str().unwrap_or_default().to_owned())
                    .collect::<Vec<_>>();
                actual.sort();
                needed.sort();
                if actual != needed || actual.is_empty() {
                    return Err(stale());
                }
                return Ok("WAITING_RESTACK");
            }
            ("MISSION_REJECTED", "RESTACK") => {
                let address = step.location_code.as_deref().ok_or(ApiError::Invalid)?;
                if !matches!(
                    reason,
                    "OCCUPIED"
                        | "DAMAGED_RACK"
                        | "ACCESS_BLOCKED"
                        | "PALLET_TOO_HIGH"
                        | "PALLET_TOO_HEAVY"
                        | "UNSTABLE"
                        | "SAFETY_ORDER"
                        | "OTHER"
                ) {
                    return Err(ApiError::Invalid);
                }
                if restack::suggest(db, self.id, expected).await?.1["toLocationCode"] != address {
                    return Err(stale());
                }
                return Ok("WAITING_RESTACK");
            }
            ("MISSION_REMOVED", "REMOVE_BLOCKER")
            | ("MISSION_TARGET", "SHIP_TARGET" | "PREPARE_TARGET")
            | ("MISSION_RESTACKED", "RESTACK") => {}
            _ => return Err(stale()),
        }
        if step.pallet_code.as_deref() != Some(expected) {
            return Err(stale());
        }
        let scan = step.verification.as_ref().ok_or(ApiError::Invalid)?;
        let (pallet, state) = if event == "MISSION_RESTACKED" {
            (
                restack::place(
                    db,
                    self.id,
                    self.actor,
                    expected,
                    step.to_location_code.as_deref().ok_or(ApiError::Invalid)?,
                    scan,
                )
                .await?,
                "RESTACKED",
            )
        } else {
            self.pick(
                db,
                expected,
                scan,
                step.destination_verification.as_ref(),
                event == "MISSION_REMOVED",
            )
            .await?
        };
        sqlx::query(
            "UPDATE public.stock_mission_items SET state=$3 WHERE mission_id=$1 AND pallet_id=$2",
        )
        .bind(self.id)
        .bind(pallet)
        .bind(state)
        .execute(&mut *db)
        .await?;
        let (pending, removed, prepared) = sqlx::query_as::<_, (bool, bool, bool)>(
            "SELECT bool_or(state='PENDING'),bool_or(state='REMOVED'),bool_or(state='PREPARED')
       FROM public.stock_mission_items WHERE mission_id=$1",
        )
        .bind(self.id)
        .fetch_one(db)
        .await?;
        Ok(if pending && m["stopRequestedAt"].is_null() {
            "IN_PROGRESS"
        } else if removed {
            "WAITING_RESTACK"
        } else if !m["stopRequestedAt"].is_null() && !prepared {
            "ABORTED"
        } else {
            "CLOSED"
        })
    }

    /// Je distingue trois destinations physiques. La palette dégagée reste
    /// hors rack, celle de la commande rejoint le quai réservé et seule une
    /// sortie directe quitte le stock. Les scans sont relus avant le mouvement.
    async fn pick(
        &self,
        db: &mut PgConnection,
        code: &str,
        scan: &Verification,
        dest: Option<&Verification>,
        blocker: bool,
    ) -> Result<(Uuid, &'static str), ApiError> {
        let ids = handling::lock_stock(db, &[code.to_owned()]).await?;
        handling::releasable(db, &ids).await?;
        let origin = handling::origin(db, code, self.site).await?;
        let order = self.order.filter(|_| !blocker);
        if origin.transfer.is_some()
            || origin.status
                != if order.is_some() {
                    "RESERVED"
                } else {
                    "IN_STOCK"
                }
        {
            return Err(stale());
        }
        origin.accessible(db).await?;
        scan.verify(db, self.actor, code, &origin.code).await?;
        let pallet = origin.pallet;
        let (kind, to, state, status) = if let Some((_, _, position)) = order {
            let dock:String=sqlx::query_scalar("SELECT q.code FROM public.receiving_positions q JOIN public.pallets p ON p.id=q.reserved_for_id
           WHERE q.id=$1 AND q.site_id=$2 AND p.id=$3 AND q.kind='SHIPPING_DOCK' AND q.status='AVAILABLE'
           AND (q.height_mm IS NULL OR p.height_mm<=q.height_mm) AND (q.limit_g IS NULL OR p.gross_g<=q.limit_g)
           AND NOT EXISTS(SELECT FROM public.pallets x WHERE x.receiving_position_id=q.id) FOR UPDATE OF q")
           .bind(position).bind(self.site).bind(pallet).fetch_optional(&mut *db).await?.ok_or_else(stale)?;
            dest.ok_or(ApiError::Invalid)?
                .verify(db, self.actor, code, &dock)
                .await?;
            ("PICK", Place::Dock(position), "PREPARED", "PICKING")
        } else if dest.is_some() {
            return Err(ApiError::Invalid);
        } else if blocker {
            ("PICK", Place::None, "REMOVED", "PICKING")
        } else {
            ("SHIP", Place::None, "SHIPPED", "SHIPPED")
        };
        Movement {
            actor: self.actor,
            pallet,
            kind,
            from: Place::Slot(origin.slot),
            to,
            transfer: None,
        }
        .record(
            db,
            json!({"missionId":self.id,"verification":scan,"destinationVerification":dest}),
        )
        .await?;
        sqlx::query("UPDATE public.pallets SET status=$2,location_id=NULL,receiving_position_id=$3,version=version+1 WHERE id=$1")
       .bind(pallet).bind(status).bind(order.map(|v|v.2)).execute(&mut *db).await?;
        if let Some((order, allocation, _)) = order {
            crate::outbound::mark_prepared(db, order, allocation, self.id).await?;
        }
        Ok((pallet, state))
    }
}
