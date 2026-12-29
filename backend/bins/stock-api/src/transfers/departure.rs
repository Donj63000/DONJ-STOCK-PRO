//! Je réserve les supports entiers et conserve leur composition dans le bon.
//! Un départ partiel ne libère que les cases dont les deux scans sont validés.
use super::*;

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub(super) struct NewTransfer {
    source_site_id: Uuid,
    destination_site_id: Uuid,
    pallet_codes: Vec<String>,
    source_system: Option<String>,
    external_reference: Option<String>,
    reason: String,
    idempotency_key: Uuid,
}

/// Je réserve le numéro en base. Une référence externe déjà active est refusée
/// même si deux terminaux envoient simultanément deux listes différentes.
pub(super) async fn create(
    Extension(ctx): Extension<Context>,
    headers: HeaderMap,
    body: Body<NewTransfer>,
) -> Created {
    let input = body.map_err(|_| ApiError::Invalid)?.0;
    let mut op = Confirmation::begin(
        &ctx,
        &headers,
        DRIVERS,
        input.idempotency_key,
        "TRANSFER_CREATED",
        json!(input),
    )
    .await?;
    if let Some(result) = op.previous {
        return Ok((StatusCode::CREATED, Json(result)));
    }
    if input.source_site_id == input.destination_site_id
        || !(1..=40).contains(&input.pallet_codes.len())
    {
        return Err(ApiError::Invalid);
    }
    let source = text(input.source_system.as_deref().unwrap_or("MANUAL"), 1, 60)?;
    let external = input
        .external_reference
        .as_deref()
        .filter(|s| !s.is_empty())
        .map(|s| text(s, 1, 120))
        .transpose()?;
    let reason = text(&input.reason, 3, 240)?;
    let db = &mut *op.tx;
    for site in [input.source_site_id, input.destination_site_id] {
        crate::operations::scope(db, Some(site), None).await?;
    }
    let codes = input
        .pallet_codes
        .iter()
        .map(|s| handling::pallet_code(s))
        .collect::<Result<Vec<_>, _>>()?;
    let ids = handling::lock_stock(db, &codes).await?;
    handling::releasable(db, &ids).await?;
    let (id,subject)=sqlx::query_as::<_,(i64,Uuid)>("WITH num AS(SELECT nextval('public.stock_transfers_id_seq') n)
        INSERT INTO public.stock_transfers(id,code,source_site_id,destination_site_id,source_system,external_reference,reason,created_by)
        OVERRIDING SYSTEM VALUE SELECT n,'TRF-'||to_char(now() AT TIME ZONE 'UTC','YYYY')||'-'||lpad(n::text,greatest(6,length(n::text)),'0'),
        $1,$2,$3,$4,$5,$6 FROM num ON CONFLICT (source_site_id,source_system,external_reference)
        WHERE external_reference IS NOT NULL AND status<>'CANCELLED' DO NOTHING RETURNING id,public_id")
        .bind(input.source_site_id).bind(input.destination_site_id).bind(source).bind(external).bind(reason).bind(op.actor)
        .fetch_optional(&mut *db).await?.ok_or(ApiError::Conflict("TRANSFER_ALREADY_EXISTS","Cette référence de transfert existe déjà au départ de ce site."))?;
    let mut movements = Vec::new();
    for code in codes {
        let at = handling::origin(db, &code, input.source_site_id).await?;
        if at.status != "IN_STOCK" || at.transfer.is_some() {
            return Err(ApiError::Conflict(
                "PALLET_STATUS_FORBIDDEN",
                "La palette est indisponible ou déjà engagée.",
            ));
        }
        let items = handling::contents(db, at.pallet).await?;
        sqlx::query("INSERT INTO public.stock_transfer_pallets(transfer_id,pallet_id,source_location_id,content_snapshot) VALUES($1,$2,$3,$4)")
            .bind(id).bind(at.pallet).bind(at.slot).bind(items).execute(&mut *db).await?;
        sqlx::query("UPDATE public.pallets SET status='RESERVED',current_transfer_id=$2,version=version+1 WHERE id=$1")
            .bind(at.pallet).bind(id).execute(&mut *db).await?;
        movements.push(
            Movement {
                actor: op.actor,
                pallet: at.pallet,
                kind: "RESERVE",
                from: Place::Slot(at.slot),
                to: Place::Slot(at.slot),
                transfer: Some(id),
            }
            .record(db, json!({"reason":reason,"transferId":id}))
            .await?,
        );
    }
    let result = read::details(db, id).await?;
    op.finish(
        subject,
        json!({"transferId":id,"reason":reason,"movementIds":movements}),
        result,
    )
    .await
}

/// Je vérifie d'abord toutes les réservations. Pour un départ je respecte ensuite
/// l'ordre des scans, car la première palette peut libérer l'accès à la suivante.
pub(super) async fn release(
    db: &mut PgConnection,
    doc: &Document,
    action: Action,
    input: &Update,
) -> Result<Vec<Uuid>, ApiError> {
    let dispatch = action == Action::Dispatch;
    let items = input.items.as_deref().unwrap_or_default();
    let codes = if dispatch {
        if !(1..=40).contains(&items.len()) {
            return Err(ApiError::Invalid);
        }
        items
            .iter()
            .map(|item| handling::pallet_code(&item.pallet_code))
            .collect::<Result<Vec<_>, _>>()?
    } else {
        sqlx::query_scalar("SELECT p.code FROM public.stock_transfer_pallets i JOIN public.pallets p ON p.id=i.pallet_id
            WHERE i.transfer_id=$1 AND i.state='PLANNED' ORDER BY i.id").bind(doc.id).fetch_all(&mut *db).await?
    };
    if codes.is_empty() {
        return Err(ApiError::Conflict(
            "TRANSFER_NO_REMAINDER",
            "Il ne reste aucune réservation à annuler au départ.",
        ));
    }
    let ids = handling::lock_stock(db, &codes).await?;
    if dispatch {
        handling::releasable(db, &ids).await?;
    }
    let mut movements = Vec::new();
    for (index, code) in codes.iter().enumerate() {
        let (pallet,slot,version,location,snapshot)=sqlx::query_as::<_,(Uuid,Uuid,i32,String,Value)>(
            "SELECT p.id,l.id,p.version,l.code,i.content_snapshot FROM public.stock_transfer_pallets i
            JOIN public.pallets p ON i.pallet_id=p.id AND p.location_id=i.source_location_id
            JOIN public.locations l ON l.id=i.source_location_id
            WHERE i.transfer_id=$1 AND i.state='PLANNED' AND p.code=$2 AND p.status='RESERVED' AND p.current_transfer_id=$1")
            .bind(doc.id).bind(code).fetch_optional(&mut *db).await?.ok_or_else(stale)?;
        if dispatch {
            let item = &items[index];
            if item.expected_pallet_version != version
                || handling::contents(db, pallet).await? != snapshot
            {
                return Err(stale());
            }
            item.verification
                .verify(db, doc.actor, code, &location)
                .await?;
            handling::origin(db, code, doc.source)
                .await?
                .accessible(db)
                .await?;
        }
        sqlx::query(
            "UPDATE public.pallets SET version=version+1,
            status=CASE WHEN $2 THEN 'IN_TRANSIT' ELSE 'IN_STOCK' END,
            location_id=CASE WHEN $2 THEN NULL ELSE location_id END,
            current_transfer_id=CASE WHEN $2 THEN current_transfer_id ELSE NULL END WHERE id=$1",
        )
        .bind(pallet)
        .bind(dispatch)
        .execute(&mut *db)
        .await?;
        sqlx::query("UPDATE public.stock_transfer_pallets SET state=$3,updated_at=clock_timestamp() WHERE transfer_id=$1 AND pallet_id=$2")
            .bind(doc.id).bind(pallet).bind(if dispatch{"IN_TRANSIT"}else{"CANCELLED"}).execute(&mut *db).await?;
        movements.push(
            Movement {
                actor: doc.actor,
                pallet,
                kind: if dispatch {
                    "TRANSFER_DISPATCH"
                } else {
                    "RELEASE"
                },
                from: Place::Slot(slot),
                to: if dispatch {
                    Place::None
                } else {
                    Place::Slot(slot)
                },
                transfer: Some(doc.id),
            }
            .record(
                db,
                json!({"reason":input.reason,"transferId":doc.id,"scan":items.get(index)}),
            )
            .await?,
        );
    }
    Ok(movements)
}
