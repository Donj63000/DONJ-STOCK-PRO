//! Je répartis une quantité entre deux qualités sur la même palette.
//! Une fusion conserve la ligne source dans l'historique. Une séparation
//! conserve exactement le nombre d'unités et les masses réellement pesées.
use super::{Locked, RECLASS, quantity, stale, valid_quality};
use crate::{
    ApiError, handling,
    operations::{self, Body, Confirmation, Created, MANAGERS},
};
use axum::{
    Extension, Json,
    extract::Path,
    http::{HeaderMap, StatusCode},
};
use platform::Context;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sqlx::{PgConnection, Row};
use uuid::Uuid;

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub(super) struct Change {
    idempotency_key: Uuid,
    expected_version: i32,
    site_id: Option<Uuid>,
    zone_id: Option<Uuid>,
    source_line_id: String,
    quantity: String,
    target_quality_status: String,
    target_net_weight_kg: Option<String>,
    reason: String,
}

/// Je distingue la qualité locale et celle appliquée par le lot. Un numéro
/// de ligne retiré ne figure plus dans la liste des choix de l'opérateur.
async fn details(db: &mut PgConnection, code: &str) -> Result<Value, ApiError> {
    sqlx::query_scalar("SELECT jsonb_build_object('palletCode',p.code,'version',p.version,
        'lines',coalesce((SELECT jsonb_agg(jsonb_build_object(
            'id',i.line_id::text,'productId',a.id,'productReference',a.reference,'productName',a.name,
            'batchId',i.batch_id,'lotNumber',i.lot_number,'dlc',i.dlc,'qualityStatus',i.line_quality_status,
            'effectiveQualityStatus',i.quality_status,'quantity',round(i.quantity_milli::numeric/1000,3)::text,
            'unitLabel',i.unit,'netWeightKg',round(i.net_g::numeric/1000,3)::text
        ) ORDER BY i.line_no) FROM public.stock_contents i JOIN public.products a ON a.reference=i.reference
          WHERE i.pallet_id=p.id AND i.retired_at IS NULL),'[]'::jsonb))
        FROM public.pallets p WHERE p.code=$1").bind(code).fetch_optional(db).await?
        .ok_or(ApiError::Missing("PALLET_NOT_FOUND"))
}

/// Les lignes et la version proviennent du même instantané de lecture.
pub(super) async fn lines(
    Extension(ctx): Extension<Context>,
    headers: HeaderMap,
    Path(code): Path<String>,
) -> Result<Json<Value>, ApiError> {
    let code = handling::pallet_code(&code)?;
    let mut tx = operations::reading(&ctx, &headers, MANAGERS).await?;
    let result = details(&mut tx, &code).await?;
    tx.commit().await?;
    Ok(Json(result))
}

/// Les sommes portent séparément sur chaque produit, unité et lot. La masse
/// connue et la présence de lignes non pesées sont contrôlées indépendamment.
async fn totals(db: &mut PgConnection, id: Uuid) -> Result<Value, ApiError> {
    Ok(sqlx::query_scalar(
        "SELECT jsonb_agg(to_jsonb(t) ORDER BY reference,unit_id,batch_id,dlc)
        FROM (SELECT reference,unit_id,batch_id,dlc,sum(quantity_milli) AS qty,
            sum(net_g) AS grams,bool_or(net_g IS NULL) AS unknown
            FROM public.stock_contents WHERE pallet_id=$1 AND retired_at IS NULL
            GROUP BY reference,unit_id,batch_id,dlc) t",
    )
    .bind(id)
    .fetch_one(db)
    .await?)
}

/// Je ne déduis pas une masse au prorata d'une quantité. La totalité garde
/// sa pesée, une portion exige sa propre pesée si la ligne est déjà mesurée.
fn split_mass(
    source: Option<i64>,
    full: bool,
    requested: Option<i64>,
) -> Result<Option<i64>, ApiError> {
    match (source, full, requested) {
        (None, _, None) => Ok(None),
        (Some(weight), true, value) if value.is_none_or(|v| v == weight) => Ok(Some(weight)),
        (Some(weight), false, Some(portion)) if (1..weight).contains(&portion) => Ok(Some(portion)),
        _ => Err(ApiError::Invalid),
    }
}

/// Je cherche une destination de même produit et de même lot. À défaut je
/// prends un numéro de place libre, jamais un identifiant de ligne retirée.
async fn redistribute(
    db: &mut PgConnection,
    id: Uuid,
    source: i64,
    input: &Change,
) -> Result<i64, ApiError> {
    let qty = quantity(&input.quantity)?;
    let requested = input
        .target_net_weight_kg
        .as_deref()
        .map(operations::grams)
        .transpose()?;
    let target = &input.target_quality_status;
    let row = sqlx::query(
        "SELECT s.quantity_milli,s.net_g,s.line_quality_status,
          a.archived_at IS NULL AND coalesce(s.batch_quality_status,'OK')='OK' AS releasable,
          d.line_id AS destination,d.net_g AS target_g,d.quantity_milli AS target_qty
        FROM public.stock_contents s JOIN public.products a ON a.reference=s.reference
        LEFT JOIN public.stock_contents d ON d.pallet_id=s.pallet_id AND d.line_id<>s.line_id
          AND d.retired_at IS NULL AND d.reference=s.reference AND d.unit_id=s.unit_id
          AND d.batch_id IS NOT DISTINCT FROM s.batch_id AND d.dlc IS NOT DISTINCT FROM s.dlc
          AND d.line_quality_status=$3
        WHERE s.pallet_id=$1 AND s.line_id=$2 AND s.retired_at IS NULL",
    )
    .bind(id)
    .bind(source)
    .bind(target)
    .fetch_optional(&mut *db)
    .await?
    .ok_or_else(stale)?;
    let available: i64 = row.try_get("quantity_milli")?;
    if qty > available || row.try_get::<&str, _>("line_quality_status")? == target {
        return Err(ApiError::Invalid);
    }
    if target == "OK" && !row.try_get::<bool, _>("releasable")? {
        return Err(ApiError::Conflict(
            "BATCH_STATUS_FORBIDDEN",
            "Le produit ou le lot reste indisponible. Contrôlez sa qualité avant de libérer la ligne.",
        ));
    }
    let full = qty == available;
    let portion = split_mass(row.try_get("net_g")?, full, requested)?;
    let destination = if let Some(dest) = row.try_get::<Option<i64>, _>("destination")? {
        let mass: Option<i64> = row.try_get("target_g")?;
        if mass.is_some() != portion.is_some()
            || row.try_get::<i64, _>("target_qty")? > 999_999_999_999 - qty
        {
            return Err(ApiError::Invalid);
        }
        sqlx::query("UPDATE public.pallet_lines SET quantity_milli=quantity_milli+$2,net_g=net_g+$3 WHERE line_id=$1")
            .bind(dest).bind(qty).bind(portion).execute(&mut *db).await?;
        dest
    } else if full {
        sqlx::query("UPDATE public.pallet_lines SET quality_status=$2 WHERE line_id=$1")
            .bind(source)
            .bind(target)
            .execute(db)
            .await?;
        return Ok(source);
    } else {
        sqlx::query_scalar::<_,i64>("INSERT INTO public.pallet_lines(pallet_id,line_no,reference,unit_id,unit,
                quantity_milli,net_g,lot_number,dlc,quality_status)
            SELECT s.pallet_id,n::smallint,s.reference,s.unit_id,s.unit,$2,$3,s.lot_number,s.dlc,$4
            FROM public.stock_contents s CROSS JOIN generate_series(1,20) n
            WHERE s.line_id=$1 AND NOT EXISTS(SELECT FROM public.pallet_lines l
                WHERE l.pallet_id=s.pallet_id AND l.line_no=n AND l.retired_at IS NULL)
            ORDER BY n LIMIT 1 RETURNING line_id")
            .bind(source).bind(qty).bind(portion).bind(target).fetch_optional(&mut *db).await?
            .ok_or(ApiError::Conflict("PALLET_LINE_LIMIT","La palette contient déjà vingt lignes. Regroupez son contenu avant de séparer cette ligne."))?
    };
    if full {
        sqlx::query("UPDATE public.pallet_lines SET retired_at=clock_timestamp() WHERE line_id=$1")
            .bind(source)
            .execute(db)
            .await?;
    } else {
        sqlx::query("UPDATE public.pallet_lines SET quantity_milli=quantity_milli-$2,net_g=net_g-$3 WHERE line_id=$1")
            .bind(source).bind(qty).bind(portion).execute(db).await?;
    }
    Ok(destination)
}

/// Je rapproche les totaux avant validation. Une quantité perdue, un lot
/// changé ou une fusion de masses incohérentes annulent toute la décision.
pub(super) async fn change(
    Extension(ctx): Extension<Context>,
    headers: HeaderMap,
    Path(code): Path<String>,
    body: Body<Change>,
) -> Created {
    let code = handling::pallet_code(&code)?;
    let mut input = body.map_err(|_| ApiError::Invalid)?.0;
    input.reason = operations::text(&input.reason, 3, 240)?.to_owned();
    if input.expected_version < 1 || !valid_quality(&input.target_quality_status) {
        return Err(ApiError::Invalid);
    }
    let source = operations::positive(&input.source_line_id)?;
    let mut op = Confirmation::begin(
        &ctx,
        &headers,
        MANAGERS,
        input.idempotency_key,
        RECLASS,
        json!({"target":code,"body":input}),
    )
    .await?;
    if let Some(previous) = op.previous.take() {
        return Ok((StatusCode::CREATED, Json(previous)));
    }
    let current = Locked::acquire(
        &mut op.tx,
        code,
        input.expected_version,
        input.site_id,
        input.zone_id,
        &[],
    )
    .await?;
    let before = totals(&mut op.tx, current.id).await?;
    let destination = redistribute(&mut op.tx, current.id, source, &input).await?;
    if before != totals(&mut op.tx, current.id).await? {
        return Err(ApiError::Unavailable);
    }
    sqlx::query("UPDATE public.pallets SET version=version+1 WHERE id=$1")
        .bind(current.id)
        .execute(&mut *op.tx)
        .await?;
    let mut response = details(&mut op.tx, &current.code).await?;
    response["idempotencyKey"] = json!(input.idempotency_key);
    response["sourceLineId"] = json!(input.source_line_id);
    response["destinationLineId"] = json!(destination.to_string());
    current
        .finish(op, input.idempotency_key, &input.reason, response)
        .await
}

#[cfg(test)]
mod tests {
    use super::*;
    /// Aucune séparation ne crée de grammes ni de pesée artificielle.
    #[test]
    fn exact_measured_portion() {
        assert_eq!(split_mass(Some(202), true, None).ok(), Some(Some(202)));
        assert_eq!(
            split_mass(Some(202), false, Some(201)).ok(),
            Some(Some(201))
        );
        assert!(split_mass(Some(202), false, None).is_err());
        assert!(split_mass(Some(202), false, Some(202)).is_err());
        assert!(split_mass(Some(202), true, Some(1)).is_err());
        assert!(split_mass(None, false, Some(1)).is_err());
        assert_eq!(split_mass(None, false, None).ok(), Some(None));
    }
}
