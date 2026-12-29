//! Je prépare le circuit de réception de l’essai persistant. Le contrôle
//! qualité porte sur un lot distinct. Les six palettes des racks gardent
//! leurs adresses et restent disponibles pour le parcours de démonstration.

use crate::{quality, receipts, receive};
use platform::Failure;
use serde_json::json;
use sqlx::PgConnection;
use uuid::Uuid;

const LOT: &str = "ESSAI-CONTROLE-Q01";
const REASON: &str = "Démonstration fictive de contrôle qualité à la réception";

/// Une relance vérifie les preuves initiales, jamais la position ou la qualité
/// actuelle. Je n’écrase donc ni un déplacement ni une libération décidée depuis.
pub(super) async fn verify(
    db: &mut PgConnection,
    installation: Uuid,
    populated: bool,
) -> Result<(), Failure> {
    let markers = sqlx::query_as::<_, (Uuid, bool)>(
        "SELECT a.subject_id, EXISTS(
            SELECT FROM public.movements m
            JOIN public.audit_events c ON c.subject_id=m.id AND c.operation='CREATE'
            JOIN public.audit_events q ON q.operation='BATCH_QUALITY_CHANGED' AND q.actor_id=a.actor_id
            WHERE m.kind='CREATE' AND m.actor_id=a.actor_id AND m.id::text=a.details->>'movementId'
              AND q.subject_id::text=a.details->>'batchId' AND q.details->'after'->>'lotNumber'=$1
              AND q.details->'after'->>'qualityStatus'='QUARANTINE')
         FROM public.audit_events a WHERE a.operation='TRIAL_PERSISTENT_READY' LIMIT 2"
    ).bind(LOT).fetch_all(db).await?;
    if (populated && markers == [(installation, true)]) || (!populated && markers.is_empty()) {
        Ok(())
    } else {
        Err(Failure::Incompatible)
    }
}

/// Les trois quais sont au sol. Je laisse une réception et une expédition
/// libres pour permettre un autre exercice avant la libération du lot.
async fn docks(db: &mut PgConnection, actor: Uuid, site: Uuid) -> Result<String, Failure> {
    let mut quality_dock = None;
    for (suffix, label, kind, operation) in [
        (
            "R01",
            "Réception",
            "RECEIVING_DOCK",
            "RECEIVING_POSITION_CREATED",
        ),
        (
            "Q01",
            "Réception · contrôle qualité",
            "RECEIVING_DOCK",
            "RECEIVING_POSITION_CREATED",
        ),
        (
            "E01",
            "Expédition",
            "SHIPPING_DOCK",
            "SHIPPING_POSITION_CREATED",
        ),
    ] {
        let (subject,code)=sqlx::query_as::<_,(Uuid,String)>(
            "INSERT INTO public.receiving_positions(site_id,zone_id,code,label,ground,kind)
             SELECT s.id,z.id,'POS-'||s.code||'-'||z.code||'-'||$2,$3,true,$4
             FROM public.zones z JOIN public.sites s ON s.id=z.site_id WHERE s.id=$1 AND z.code='RESERVE'
             RETURNING public_id,code"
        ).bind(site).bind(suffix).bind(label).bind(kind).fetch_one(&mut *db).await?;
        sqlx::query(
            "INSERT INTO public.audit_events(actor_id,operation,subject_id,details)
            VALUES($1,$2,$3,$4)",
        )
        .bind(actor)
        .bind(operation)
        .bind(subject)
        .bind(json!({"siteId":site,"code":code,"kind":kind,"reason":REASON}))
        .execute(&mut *db)
        .await?;
        if suffix == "Q01" {
            quality_dock = Some(code);
        }
    }
    quality_dock.ok_or(Failure::Incompatible)
}

/// La réception métier attribue elle-même le code palette, ouvre la traçabilité
/// du lot et vérifie le quai. Si la quarantaine échoue, tout le dépôt est annulé.
pub(super) async fn enrich(
    db: &mut PgConnection,
    actor: Uuid,
    installation: Uuid,
    site: Uuid,
) -> Result<(), Failure> {
    let dock = docks(db, actor, site).await?;
    let document = receipts::opening_document(db, actor, site, Uuid::new_v4(), REASON)
        .await
        .map_err(|_| Failure::Incompatible)?;
    let (support, product) = sqlx::query_as::<_, (Uuid, Uuid)>(
        "SELECT s.id,p.id FROM public.pallet_supports s CROSS JOIN public.products p
         WHERE p.reference='CARTON-40'",
    )
    .fetch_one(&mut *db)
    .await?;
    let data = json!({"idempotencyKey":Uuid::new_v4(),"siteId":site,
        "receiptId":document.to_string(),"expectedReceiptVersion":1,
        "palletSupportId":support,"locationCode":dock,"grossWeightKg":"43","heightMm":580,
        "items":[{"productId":product,"quantity":"100","netWeightKg":"25","lotNumber":LOT}]});
    let result = receive::opening_stock(db, actor, data, false)
        .await
        .map_err(|_| Failure::Incompatible)?;
    let batch = sqlx::query_scalar::<_, Uuid>(
        "SELECT id FROM public.product_batches WHERE reference='CARTON-40' AND lot_number=$1",
    )
    .bind(LOT)
    .fetch_one(&mut *db)
    .await?;
    quality::quarantine_trial(db, actor, batch)
        .await
        .map_err(|_| Failure::Incompatible)?;
    let details = json!({"movementId":result["movementId"],"palletCode":result["pallet"]["code"],
        "batchId":batch,"receiptId":document.to_string()});
    sqlx::query(
        "INSERT INTO public.audit_events(actor_id,operation,subject_id,details)
        VALUES($1,'TRIAL_PERSISTENT_READY',$2,$3)",
    )
    .bind(actor)
    .bind(installation)
    .bind(details)
    .execute(db)
    .await?;
    Ok(())
}
