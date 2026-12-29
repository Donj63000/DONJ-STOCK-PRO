//! Je sépare la présence actuelle d'un lot de ses mouvements prouvés. La
//! quantité additionnée porte sur ce lot, le défaut porte sur toute la palette.
use super::*;

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub(super) struct Scope {
    page: Option<i64>,
    page_size: Option<i64>,
}

pub(super) async fn count(db: &mut PgConnection, id: Uuid) -> Result<i64, ApiError> {
    Ok(sqlx::query_scalar(
        "SELECT count(DISTINCT pallet_id) FROM public.pallet_lines
        WHERE batch_id=$1 AND retired_at IS NULL",
    )
    .bind(id)
    .fetch_one(db)
    .await?)
}

/// Le même lot peut se trouver sur plusieurs palettes, y compris au quai.
/// Une ligne retirée par inventaire ne fait plus partie du contenu courant.
pub(super) async fn pallets(
    Extension(ctx): Extension<Context>,
    headers: HeaderMap,
    Path(id): Path<String>,
    params: Filters<Scope>,
) -> Read {
    let id = identifier(&id)?;
    let q = params.map_err(|_| ApiError::Invalid)?.0;
    let page = Page::new(q.page, q.page_size)?;
    let mut tx = operations::reading(&ctx, &headers, MANAGERS).await?;
    batch(&mut tx, id).await?;
    let total = count(&mut tx, id).await?;
    let rows=sqlx::query_scalar("WITH involved AS (
        SELECT pallet_id,sum(quantity_milli) amount FROM public.pallet_lines
        WHERE batch_id=$1 AND retired_at IS NULL GROUP BY pallet_id ORDER BY pallet_id LIMIT $2 OFFSET $3)
        SELECT jsonb_build_object('palletCode',p.code,'status',p.status,
            'currentLocationCode',coalesce(l.code,q.code),
            'quantity',round(i.amount/1000,3)::text,
            'hasNonConformingLine',EXISTS(SELECT FROM public.stock_contents c
                JOIN public.products a ON a.reference=c.reference WHERE c.pallet_id=p.id AND c.retired_at IS NULL
                AND (c.quality_status<>'OK' OR a.archived_at IS NOT NULL OR c.dlc<CURRENT_DATE)))
        FROM involved i JOIN public.pallets p ON p.id=i.pallet_id
        LEFT JOIN public.locations l ON l.id=p.location_id
        LEFT JOIN public.receiving_positions q ON q.id=p.receiving_position_id ORDER BY i.pallet_id")
        .bind(id).bind(page.size).bind(page.offset).fetch_all(&mut *tx).await?;
    tx.commit().await?;
    Ok(page.values(rows, total))
}

/// Le lien historique est écrit dans la transaction du mouvement. Je ne
/// déduis aucun ancien mouvement en regardant le contenu d'aujourd'hui.
pub(super) async fn movements(
    Extension(ctx): Extension<Context>,
    headers: HeaderMap,
    Path(id): Path<String>,
    params: Filters<Scope>,
) -> Read {
    let id = identifier(&id)?;
    let q = params.map_err(|_| ApiError::Invalid)?.0;
    let page = Page::new(q.page, q.page_size)?;
    let mut tx = operations::reading(&ctx, &headers, MANAGERS).await?;
    batch(&mut tx, id).await?;
    let total =
        sqlx::query_scalar("SELECT count(*) FROM public.movement_batches WHERE batch_id=$1")
            .bind(id)
            .fetch_one(&mut *tx)
            .await?;
    let rows=sqlx::query_scalar("SELECT jsonb_build_object('palletCode',p.code,'movementId',m.id,'type',m.kind,
        'reason',coalesce(m.request->>'reason',m.request#>>'{data,reason}'),'occurredAt',m.happened_at)
        FROM public.movement_batches b JOIN public.movements m ON m.id=b.movement_id
        JOIN public.pallets p ON p.id=m.pallet_id WHERE b.batch_id=$1
        ORDER BY m.happened_at DESC,m.id DESC LIMIT $2 OFFSET $3")
        .bind(id).bind(page.size).bind(page.offset).fetch_all(&mut *tx).await?;
    tx.commit().await?;
    Ok(page.values(rows, total))
}
