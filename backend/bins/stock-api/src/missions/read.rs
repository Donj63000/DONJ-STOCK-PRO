//! Je reconstruis la consigne à partir des gestes réellement enregistrés.
//! Un autre terminal retrouve la même liste de palettes encore à remettre.
use super::*;

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub(super) struct Filters {
    status: Option<String>,
    page: Option<i64>,
    page_size: Option<i64>,
}

/// Une réservation sans début de travail cesse de bloquer le stock au bout
/// de 30 minutes. Les autres états restent ouverts jusqu'à résolution.
const FILTER:&str="WITH s AS (SELECT id,CASE WHEN status='READY' AND expires_at<=now() THEN 'ABORTED'
 ELSE status END AS current_state FROM public.stock_missions)
 SELECT id FROM s WHERE $1='ALL' OR ($1='OPEN' AND current_state NOT IN ('ABORTED','CLOSED')) OR current_state=$1";

pub(super) async fn list(
    Extension(ctx): Extension<Context>,
    headers: HeaderMap,
    Query(f): Query<Filters>,
) -> Result<Json<Value>, ApiError> {
    let mut tx = operations::reading(&ctx, &headers, READERS).await?;
    let page = Page::new(f.page, f.page_size)?;
    let status = f.status.as_deref().unwrap_or("OPEN");
    if !matches!(
        status,
        "ALL"
            | "OPEN"
            | "READY"
            | "IN_PROGRESS"
            | "WAITING_RESTACK"
            | "NEEDS_RECOUNT"
            | "ABORTED"
            | "CLOSED"
    ) {
        return Err(ApiError::Invalid);
    }
    let total: i64 = sqlx::query_scalar(&format!("SELECT count(*) FROM ({FILTER}) t"))
        .bind(status)
        .fetch_one(&mut *tx)
        .await?;
    let ids =
        sqlx::query_scalar::<_, i64>(&format!("{FILTER} ORDER BY id DESC LIMIT $2 OFFSET $3"))
            .bind(status)
            .bind(page.size)
            .bind(page.offset)
            .fetch_all(&mut *tx)
            .await?;
    let missions = fetch(&mut tx, &ids, false).await?;
    let generated: String = sqlx::query_scalar("SELECT to_jsonb(now())#>>'{}'")
        .fetch_one(&mut *tx)
        .await?;
    tx.commit().await?;
    Ok(Json(
        json!({"page":page.offset/page.size+1,"pageSize":page.size,"total":total,"missions":missions,"generatedAt":generated}),
    ))
}

pub(super) async fn one(
    Extension(ctx): Extension<Context>,
    headers: HeaderMap,
    Path(code): Path<String>,
) -> Result<Json<Value>, ApiError> {
    let mut tx = operations::reading(&ctx, &headers, READERS).await?;
    let id = resolve(&mut tx, &code).await?;
    let data = details(&mut tx, id).await?;
    tx.commit().await?;
    Ok(Json(data))
}

pub(super) async fn details(db: &mut PgConnection, id: i64) -> Result<Value, ApiError> {
    fetch(db, &[id], true).await?.pop().ok_or_else(stale)
}

/// Je charge seulement la page voulue et réserve les détails lourds au
/// terminal qui consulte une mission précise. L'ordre physique va de l'entrée
/// vers le fond. Une remise parcourt les palettes dans le sens inverse.
async fn fetch(db: &mut PgConnection, ids: &[i64], full: bool) -> Result<Vec<Value>, ApiError> {
    let rows=sqlx::query("SELECT jsonb_build_object('id',m.public_id,'code',m.code,'version',m.version,
        'status',CASE WHEN expired THEN 'ABORTED' ELSE m.status END,'stopRequestedAt',CASE WHEN expired THEN m.expires_at ELSE m.stopped_at END,
        'stopReason',CASE WHEN expired THEN 'EXPIRED' ELSE m.stop_reason END,
        'requiresReplanning',expired OR m.status='NEEDS_RECOUNT','reason',m.reason,
        'createdByDisplayName',a.display_name,'operatorDisplayName',op.display_name,
        'createdAt',m.created_at,'updatedAt',m.updated_at,'expiresAt',m.expires_at,
        'purpose',CASE WHEN m.order_id IS NULL THEN 'DIRECT_SHIP' ELSE 'ORDER_PREPARATION' END,
        'outboundOrderId',m.order_id::text,'preparationPositionCode',q.code)
        || CASE WHEN $2 THEN jsonb_build_object('request',m.request,'plan',m.plan,'unavailableLocationCodes',m.rejected)
           ELSE '{}'::jsonb END AS base,
        (SELECT jsonb_agg(jsonb_build_object(
            'id',p.id,'code',p.code,'role',i.role,'currentStatus',p.status,'currentLocationCode',coalesce(l.code,d.code),
            'initialStatus',i.initial_status,'initialLocationId',i.initial_location_id,'initialLocationCode',i.initial_code,
            'initialRackId',r.public_id,'initialRackLabel',i.rack_label,'aisle',split_part(i.rack_label,'-',3),
            'bay',split_part(i.rack_label,'-',4)::int,'level',i.level_no,'depth',i.depth_no,
            'isRemoved',i.state IN ('REMOVED','RESTACKED'),'isShipped',i.state='SHIPPED',
            'isPrepared',i.state='PREPARED','isRestacked',i.state='RESTACKED')
            ORDER BY i.rack_label,i.depth_no,i.level_no DESC,p.code)
          FROM public.stock_mission_items i JOIN public.pallets p ON p.id=i.pallet_id
          JOIN public.racks r ON r.id=i.rack_id LEFT JOIN public.locations l ON l.id=p.location_id
          LEFT JOIN public.receiving_positions d ON d.id=p.receiving_position_id WHERE i.mission_id=m.id) AS pallets
      FROM (SELECT *,status='READY' AND expires_at<=now() AS expired FROM public.stock_missions WHERE id=ANY($1)) m
      JOIN public.accounts a ON a.id=m.created_by LEFT JOIN public.accounts op ON op.id=m.operator_id
      LEFT JOIN public.receiving_positions q ON q.id=m.position_id ORDER BY m.id DESC")
    .bind(ids).bind(full).fetch_all(db).await?;
    rows.into_iter()
        .map(|row| {
            let base: Value = row.try_get("base")?;
            let data: Value = row.try_get("pallets")?;
            describe(base, data.as_array().ok_or_else(stale)?, full)
        })
        .collect()
}

/// Je propose une seule prise à la fois. Une palette au fond ne peut pas
/// être confirmée tant que le passage au premier plan n'est pas libéré.
fn describe(mut base: Value, items: &[Value], full: bool) -> Result<Value, ApiError> {
    let mut pending = None;
    let mut racks = std::collections::BTreeSet::new();
    for field in [
        "target",
        "blocker",
        "removed",
        "shipped",
        "restacked",
        "prepared",
    ] {
        let mut group = Vec::new();
        for p in items {
            let include = match field {
                "target" => p["role"] == "TARGET",
                "blocker" => p["role"] == "BLOCKER",
                "removed" => p["isRemoved"] == true && p["isRestacked"] != true,
                "shipped" => p["isShipped"] == true,
                "restacked" => p["isRestacked"] == true,
                _ => p["isPrepared"] == true,
            };
            if include {
                group.push(&p["code"]);
            }
        }
        base[format!("{field}PalletCodes")] = json!(group);
    }
    for p in items {
        racks.insert(p["initialRackLabel"].as_str().ok_or_else(stale)?);
        if pending.is_none()
            && p["isShipped"] != true
            && p["isPrepared"] != true
            && p["isRemoved"] != true
        {
            pending = Some(p);
        }
    }
    base["rackLabels"] = json!(racks);
    base["totalPalletCount"] = json!(items.len());
    base["blockerCount"] = json!(
        base["blockerPalletCodes"]
            .as_array()
            .ok_or_else(stale)?
            .len()
    );
    let (kind, title, desc, pallet) = match base["status"].as_str() {
        Some("READY") => (
            "START",
            "Démarrer la mission",
            "Vérifiez le plan et l’accès au rack avant tout déplacement.",
            None,
        ),
        Some("NEEDS_RECOUNT") => (
            "NEEDS_RECOUNT",
            "Contrôle terrain requis",
            "Un responsable doit vérifier les palettes hors rack avant de reprendre les remises.",
            None,
        ),
        Some("WAITING_RESTACK") => (
            "RESTACK",
            "Remettre une palette en rack",
            "Demandez une case compatible puis relisez les deux étiquettes.",
            base["removedPalletCodes"].as_array().and_then(|v| v.last()),
        ),
        Some("IN_PROGRESS") => {
            let p = pending.ok_or_else(stale)?;
            let code = Some(&p["code"]);
            if p["role"] == "BLOCKER" {
                (
                    "REMOVE_BLOCKER",
                    "Dégager le passage",
                    "Relisez la palette et sa case avant le retrait temporaire.",
                    code,
                )
            } else if base["purpose"] == "ORDER_PREPARATION" {
                (
                    "PREPARE_TARGET",
                    "Déposer au quai",
                    "Relisez la palette au départ et au quai réservé. La commande reste à expédier.",
                    code,
                )
            } else {
                (
                    "SHIP_TARGET",
                    "Confirmer la sortie définitive",
                    "Relisez la palette et la case de départ. Toute la palette quittera le stock.",
                    code,
                )
            }
        }
        Some("CLOSED") => (
            "CLOSE",
            "Mission terminée",
            "Toutes les étapes ont été confirmées.",
            None,
        ),
        _ => (
            "CLOSE",
            "Mission arrêtée",
            "Vérifiez l’historique avant de préparer une nouvelle sortie.",
            None,
        ),
    };
    let next = json!({"action":kind,"title":title,"description":desc,"palletCode":pallet,
        "availablePalletCodes":pallet.into_iter().collect::<Vec<_>>(),"destination":null});
    base["currentAction"] = json!(kind);
    if full {
        base["pallets"] = json!(items);
        base["nextInstruction"] = next;
    }
    Ok(base)
}
