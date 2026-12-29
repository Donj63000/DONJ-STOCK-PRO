//! Je rattache les préparations effectuées par le cariste à la commande.
//! Le quai reste réservé tant que le départ n'a pas été vérifié.
mod allocate;
mod create;
mod policy;
mod read;
mod shipping;
use crate::{
    ApiError,
    handling::{self, DRIVERS, Movement, Place, Verification},
    operations::{self, Body, Confirmation, Created, MANAGERS, READERS, STAFF, positive, text},
};
use axum::{
    Extension, Json, Router,
    extract::Path,
    http::{HeaderMap, StatusCode},
    routing::{get, post},
};
use platform::Context;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sqlx::{PgConnection, Row};
use std::collections::{BTreeMap, BTreeSet};
use stock_domain::Quantity;
use uuid::Uuid;

/// Les quantités commerciales n'empruntent jamais le type de la masse.
fn milli(raw: &str) -> Result<i64, ApiError> {
    let value = raw
        .parse::<Quantity>()
        .map_err(|_| ApiError::Invalid)?
        .as_milli();
    if raw.trim() != raw || !(1..=999_999_999_999).contains(&value) {
        return Err(ApiError::Invalid);
    }
    Ok(value as i64)
}

fn amount(value: i64) -> String {
    Quantity::from_milli(value as u64).to_string()
}

fn stale() -> ApiError {
    ApiError::Conflict(
        "ORDER_CHANGED",
        "La commande ou le quai a changé. Rechargez la commande avant de continuer.",
    )
}

/// Je suis dans la transaction de la mission. L'ordre des verrous est celui de
/// la réservation. Si le lien a changé, le prélèvement entier est annulé.
pub(crate) async fn mark_prepared(
    db: &mut PgConnection,
    order: i64,
    allocation: i64,
    mission: i64,
) -> Result<(), ApiError> {
    policy::verify(db, order).await?;
    let affected=sqlx::query("UPDATE public.outbound_allocations a SET state='PREPARED',version=a.version+1
        FROM public.pallets p JOIN public.receiving_positions q ON q.id=p.receiving_position_id
        WHERE a.id=$1 AND a.order_id=$2 AND a.mission_id=$3 AND a.state='ALLOCATED'
            AND a.pallet_id=p.id AND p.status='PICKING' AND q.id=a.position_id AND q.reserved_for_id=p.id")
        .bind(allocation).bind(order).bind(mission).execute(&mut *db).await?;
    if affected.rows_affected() != 1 {
        return Err(ApiError::Conflict(
            "ORDER_CHANGED",
            "La réservation a changé. Rechargez la commande.",
        ));
    }
    sqlx::query("UPDATE public.outbound_orders SET version=version+1 WHERE id=$1")
        .bind(order)
        .execute(db)
        .await?;
    Ok(())
}

/// Je sépare les contrats historiques des réglages et de l'aperçu ajoutés
/// pour rendre les décisions commerciales contrôlables avant réservation.
pub(crate) fn routes() -> Router {
    Router::new()
        .route("/outbound-orders", get(read::list).post(create::create))
        .route(
            "/outbound-orders/policy",
            get(policy::get_policy).post(policy::set_policy),
        )
        .route("/outbound-orders/{id}", get(read::get_one))
        .route(
            "/outbound-orders/{id}/suggestions/{line}",
            post(read::suggest),
        )
        .route("/outbound-orders/{id}/preview", post(allocate::preview))
        .route("/outbound-orders/{id}/allocate", post(allocate::allocate))
        .route("/outbound-orders/{id}/approve", post(allocate::review))
        .route(
            "/outbound-orders/{id}/allocations/{allocation}/prepare",
            post(shipping::prepare),
        )
        .route(
            "/outbound-orders/{id}/allocations/{allocation}/load",
            post(shipping::load),
        )
        .route("/outbound-orders/{id}/depart", post(shipping::depart))
        .route("/outbound-orders/{id}/cancel", post(shipping::cancel))
}

struct Document {
    id: i64,
    subject: Uuid,
    site: Uuid,
}

/// La version de commande couvre aussi les réservations, les préparations
/// et les départs. Une action commencée avant une autre écriture est refusée.
async fn lock(db: &mut PgConnection, id: i64, version: i32) -> Result<Document, ApiError> {
    let (subject,site,current,open)=sqlx::query_as::<_,(Uuid,Uuid,i32,bool)>(
        "SELECT public_id,site_id,version,status IN('OPEN','PARTIALLY_SHIPPED') FROM public.outbound_orders WHERE id=$1 FOR UPDATE")
        .bind(id).fetch_optional(db).await?.ok_or(ApiError::Missing("ORDER_NOT_FOUND"))?;
    if current != version || !open {
        return Err(stale());
    }
    Ok(Document { id, subject, site })
}

/// Je laisse la réponse complète dans la preuve. En cas de coupure, la même
/// demande restitue exactement ce résultat sans changer une deuxième palette.
async fn finish(
    mut op: Confirmation,
    doc: &Document,
    mut details: Value,
    mission: Option<String>,
) -> Created {
    sqlx::query("UPDATE public.outbound_orders SET version=version+1 WHERE id=$1")
        .bind(doc.id)
        .execute(&mut *op.tx)
        .await?;
    let result = read::details(&mut op.tx, doc.id).await?;
    details["orderId"] = json!(doc.id);
    details["version"] = result["version"].clone();
    let result = if let Some(code) = mission {
        json!({"order":result,"missionCode":code})
    } else {
        result
    };
    op.finish(doc.subject, details, result).await
}
