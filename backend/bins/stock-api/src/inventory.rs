//! Je relie chaque comptage à sa session. Seule une décision de responsable
//! vérifiée à nouveau peut modifier le stock, jamais la lecture d'une étiquette.
mod anomalies;
mod correction;
mod count;
mod read;

use crate::{
    ApiError, auth,
    operations::{self, Body, Confirmation, Created, MANAGERS, READERS, STAFF, positive, text},
};
use axum::{
    Extension, Json, Router,
    extract::{Path, Query, rejection::QueryRejection},
    http::{HeaderMap, StatusCode},
    routing::{get, post},
};
use platform::Context;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sqlx::{PgConnection, Row};
use uuid::Uuid;

type Response = Result<Json<Value>, ApiError>;
type Search<T> = Result<Query<T>, QueryRejection>;

/// Je sépare la collecte, la consultation des preuves et la gestion des écarts.
pub fn routes() -> Router {
    Router::new()
        .route("/inventory/sessions", get(read::sessions).post(create))
        .route("/inventory/sessions/{id}", get(read::session))
        .route("/inventory/sessions/{id}/positions", get(read::positions))
        .route(
            "/inventory/sessions/{id}/observations",
            post(count::observe),
        )
        .route("/inventory/sessions/{id}/close", post(close))
        .route("/inventory/intents/{id}", get(proof))
        .route("/inventory/intents/{id}/abandon", post(abandon))
        .route("/anomalies", get(read::anomalies).post(anomalies::report))
        .route("/anomalies/assignees", get(read::assignees))
        .route("/anomalies/{id}", get(read::details))
        .route("/anomalies/{id}/assign", post(anomalies::assign))
        .route("/anomalies/{id}/decide", post(anomalies::decide))
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Start {
    idempotency_key: Uuid,
    site_id: Option<Uuid>,
    zone_id: Option<Uuid>,
    reason: String,
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Close {
    idempotency_key: Uuid,
    expected_version: i32,
    status: String,
    reason: String,
}

/// Une seule instruction photographie toutes les adresses et chaque ligne avec
/// son unité. Un déplacement ultérieur ne réécrit pas le stock attendu.
async fn create(
    Extension(ctx): Extension<Context>,
    headers: HeaderMap,
    body: Body<Start>,
) -> Created {
    let input = body.map_err(|_| ApiError::Invalid)?.0;
    let reason = text(&input.reason, 3, 500)?;
    let mut op = Confirmation::begin(
        &ctx,
        &headers,
        MANAGERS,
        input.idempotency_key,
        "INVENTORY_STARTED",
        json!(input),
    )
    .await?;
    if let Some(result) = op.previous {
        return Ok((StatusCode::CREATED, Json(result)));
    }
    let site = operations::scope(&mut op.tx, input.site_id, input.zone_id).await?;
    // La photographie et le retrait d'une travée sont ordonnés.
    // Les mouvements restent autorisés et feront l'objet du rapprochement.
    sqlx::query("SELECT pg_advisory_xact_lock_shared(17430988,0)")
        .execute(&mut *op.tx)
        .await?;
    let (id, subject) = sqlx::query_as::<_, (i64, Uuid)>(
        "INSERT INTO public.inventory_sessions(site_id,zone_id,started_by,reason)
        VALUES($1,$2,$3,$4) RETURNING id,public_id",
    )
    .bind(site)
    .bind(input.zone_id)
    .bind(op.actor)
    .bind(reason)
    .fetch_one(&mut *op.tx)
    .await?;
    let count=sqlx::query("INSERT INTO public.inventory_positions(session_id,location_id,location_code,expected_id,expected_version,expected_items)
        SELECT $1,l.id,l.code,p.id,p.version,coalesce((SELECT jsonb_agg(jsonb_build_object(
            'id',i.line_no::text,'productId',pr.id,'productReference',pr.reference,'productName',pr.name,
            'lotNumber',i.lot_number,'quantity',round(i.quantity_milli::numeric/1000,3)::text,'unit',i.unit) ORDER BY i.line_no)
            FROM public.pallet_lines i JOIN public.products pr ON pr.reference=i.reference AND pr.unit_id=i.unit_id
            WHERE i.pallet_id=p.id AND i.retired_at IS NULL),'[]'::jsonb)
        FROM public.locations l JOIN public.racks r ON r.id=l.rack_id
        LEFT JOIN public.pallets p ON p.location_id=l.id
        WHERE r.archived_at IS NULL AND l.archived_at IS NULL AND r.site_id=$2 AND ($3::uuid IS NULL OR r.zone_id=$3)
        ORDER BY l.code LIMIT 10001")
        .bind(id).bind(site).bind(input.zone_id).execute(&mut *op.tx).await?.rows_affected();
    if !(1..=10_000).contains(&count) {
        return Err(ApiError::Conflict(
            "INVENTORY_SCOPE",
            "Choisissez une zone contenant entre 1 et 10 000 positions de rack.",
        ));
    }
    let result = read::one_session(&mut op.tx, id).await?;
    op.finish(subject,json!({"sessionId":id,"siteId":site,"zoneId":input.zone_id,"locationCount":count,"reason":reason}),result).await
}

/// Je prends le même verrou pour une observation, une clôture et une décision.
/// Un comptage arrivé après clôture reste refusé même sur une tablette en retard.
async fn lock_session(db: &mut PgConnection, id: i64, version: i32) -> Result<Uuid, ApiError> {
    let (subject, status, current) = sqlx::query_as::<_, (Uuid, String, i32)>(
        "SELECT public_id,status,version FROM public.inventory_sessions WHERE id=$1 FOR UPDATE",
    )
    .bind(id)
    .fetch_optional(db)
    .await?
    .ok_or(ApiError::Missing("INVENTORY_SESSION_NOT_FOUND"))?;
    if status != "OPEN" || current != version {
        return Err(ApiError::Conflict(
            "INVENTORY_SESSION_STALE",
            "Cette session a changé. Rechargez-la avant de compter.",
        ));
    }
    Ok(subject)
}

/// Seule l'annulation motivée autorise un périmètre incomplet. Les scans et
/// anomalies restent disponibles pour le responsable après une clôture.
async fn close(
    Extension(ctx): Extension<Context>,
    headers: HeaderMap,
    Path(id): Path<String>,
    body: Body<Close>,
) -> Created {
    let input = body.map_err(|_| ApiError::Invalid)?.0;
    let id = positive(&id)?;
    let reason = text(&input.reason, 3, 500)?;
    if !matches!(input.status.as_str(), "CLOSED" | "CANCELLED") || input.expected_version < 1 {
        return Err(ApiError::Invalid);
    }
    let mut op = Confirmation::begin(
        &ctx,
        &headers,
        MANAGERS,
        input.idempotency_key,
        "INVENTORY_CLOSED",
        json!([id, input]),
    )
    .await?;
    if let Some(result) = op.previous {
        return Ok((StatusCode::CREATED, Json(result)));
    }
    let subject = lock_session(&mut op.tx, id, input.expected_version).await?;
    let session = read::one_session(&mut op.tx, id).await?;
    if input.status == "CLOSED" && session["observedCount"] != session["locationCount"] {
        return Err(ApiError::Conflict(
            "INVENTORY_INCOMPLETE",
            "Chaque position doit être observée avant la clôture.",
        ));
    }
    sqlx::query("UPDATE public.inventory_sessions SET status=$2,closed_by=$3,closed_at=clock_timestamp(),version=version+1 WHERE id=$1")
        .bind(id).bind(&input.status).bind(op.actor).execute(&mut *op.tx).await?;
    let result = read::one_session(&mut op.tx, id).await?;
    op.finish(subject,json!({"sessionId":id,"reason":reason,"status":input.status,"openAnomalyCount":result["openAnomalyCount"]}),result).await
}

/// Je ne révèle que les preuves d'inventaire du compte connecté. Le verrou
/// empêche une fausse absence pendant la fin d'une écriture concurrente.
async fn proof(
    Extension(ctx): Extension<Context>,
    headers: HeaderMap,
    Path(key): Path<String>,
) -> Response {
    let actor = auth::user(&ctx, &headers, false).await?;
    let key = Uuid::parse_str(&key).map_err(|_| ApiError::Invalid)?;
    let mut tx = ctx.db.begin().await?;
    operations::lock_intent(&mut tx, key).await?;
    let result = sqlx::query_scalar::<_, Value>(
        "SELECT result FROM public.stock_confirmations
        WHERE intention=$1 AND actor_id=$2 AND split_part(action,'_',1) IN ('INVENTORY','ANOMALY')",
    )
    .bind(key)
    .bind(actor.id)
    .fetch_optional(&mut *tx)
    .await?
    .unwrap_or(Value::Null);
    tx.commit().await?;
    Ok(Json(result))
}

/// Le poste n'efface son intention qu'après cet arbitrage. Une requête en
/// retard ne peut plus appliquer une action dont le serveur a confirmé l'abandon.
async fn abandon(
    Extension(ctx): Extension<Context>,
    headers: HeaderMap,
    Path(key): Path<String>,
) -> Created {
    let actor = operations::operator(&ctx, &headers, READERS).await?;
    let key = Uuid::parse_str(&key).map_err(|_| ApiError::Invalid)?;
    let mut tx = ctx.db.begin().await?;
    operations::lock_intent(&mut tx, key).await?;
    operations::authorize(&mut tx, actor, READERS).await?;
    let saved = sqlx::query_as::<_, (Uuid, String, Value)>(
        "SELECT actor_id,action,result FROM public.stock_confirmations WHERE intention=$1",
    )
    .bind(key)
    .fetch_optional(&mut *tx)
    .await?;
    let result = if let Some((owner, action, response)) = saved {
        if owner != actor || !(action.starts_with("INVENTORY_") || action.starts_with("ANOMALY_")) {
            return Err(operations::duplicate());
        }
        if action == "INVENTORY_ABANDONED" {
            json!({"state":"ABANDONED"})
        } else {
            json!({"state":"COMMITTED","response":response})
        }
    } else {
        sqlx::query(
            "INSERT INTO public.stock_confirmations(intention,actor_id,action,request,result)
            VALUES($1,$2,'INVENTORY_ABANDONED','{}',$3)",
        )
        .bind(key)
        .bind(actor)
        .bind(json!({"abandoned":true}))
        .execute(&mut *tx)
        .await?;
        operations::audit(
            &mut tx,
            actor,
            "INVENTORY_ABANDONED",
            key,
            json!({"abandoned":true}),
        )
        .await?;
        json!({"state":"ABANDONED"})
    };
    tx.commit().await?;
    Ok((StatusCode::CREATED, Json(result)))
}
