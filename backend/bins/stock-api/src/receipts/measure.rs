//! Je conserve la mesure antérieure et le contrôle effectué au quai. La palette
//! reste physiquement sur place jusqu'au mouvement de rangement confirmé.
use super::Measurements;
use crate::ApiError;
use serde_json::{Value, json};
use sqlx::PgConnection;
use stock_application::movement::Refusal;
use stock_domain::check_loaded_height;
use uuid::Uuid;

/// Le document est verrouillé avant la palette. Je contrôle l'emplacement réel,
/// les limites déclarées et la somme des seuls poids nets connus, sans déduire
/// de masse à partir de la quantité commerciale.
pub(super) async fn record(
    db: &mut PgConnection,
    actor: Uuid,
    id: i64,
    code: &str,
    input: &Measurements,
    weight: i64,
) -> Result<Value, ApiError> {
    let site: Uuid =
        sqlx::query_scalar("SELECT site_id FROM public.receipts WHERE id=$1 FOR UPDATE")
            .bind(id)
            .fetch_optional(&mut *db)
            .await?
            .ok_or(ApiError::Missing("RECEIPT_NOT_FOUND"))?;
    let (pallet,dock,version,support_height,net_ok,limits_ok,before)=sqlx::query_as::<_,(Uuid,i64,i32,Option<i32>,bool,bool,Value)>(
        "SELECT p.id,q.id,p.version,s.height_mm,
           coalesce((SELECT sum(net_g) FROM public.pallet_lines WHERE pallet_id=p.id AND retired_at IS NULL),0)<=$3::bigint,
           (q.limit_g IS NULL OR q.limit_g>=$3) AND (q.height_mm IS NULL OR q.height_mm>=$4),
           jsonb_build_object('grossWeightKg',trim_scale(p.gross_g::numeric/1000)::text,'heightMm',p.height_mm)
         FROM public.pallets p JOIN public.receiving_positions q ON q.id=p.receiving_position_id
         JOIN public.pallet_supports s ON s.id=p.support_id
         WHERE p.code=$1 AND p.receipt_id=$2 AND p.status='IN_STOCK' AND q.site_id=$5 AND q.kind='RECEIVING_DOCK' AND q.status='AVAILABLE'
           AND p.receipt_state IN ('WAITING_CHECK','READY_FOR_PUTAWAY') FOR UPDATE OF p,q")
        .bind(code).bind(id).bind(weight).bind(input.height_mm).bind(site).fetch_optional(&mut *db)
        .await?.ok_or(ApiError::Conflict("PALLET_STATUS_FORBIDDEN","Cette palette ne se trouve pas au quai de cette réception."))?;
    if version != input.expected_pallet_version {
        return Err(ApiError::Conflict(
            "PALLET_VERSION_CONFLICT",
            "Cette palette a changé. Relisez ses mesures.",
        ));
    }
    // Un dépôt au quai sans hauteur renseignée ne dispense pas de contrôler
    // la hauteur totale réelle avant d'autoriser le rangement en rack.
    check_loaded_height(Some(input.height_mm), support_height).map_err(Refusal::Physical)?;
    if !net_ok {
        return Err(ApiError::Invalid);
    }
    if !limits_ok {
        return Err(ApiError::Conflict(
            "DOCK_LIMIT_EXCEEDED",
            "Les mesures dépassent les limites du quai.",
        ));
    }
    let movement = Uuid::new_v4();
    let details = json!({"receiptId":id.to_string(),"movementId":movement,"palletCode":code,
        "reason":input.reason,"before":before,"grossWeightKg":input.gross_weight_kg,"heightMm":input.height_mm});
    // Un contrôle est une correction sur la même position. Il ne crée ni rack
    // fictif ni transfert entre les deux emplacements.
    sqlx::query("INSERT INTO public.movements(id,pallet_id,actor_id,kind,from_position_id,to_position_id,intention,request,result)
                 VALUES($1,$2,$3,'CORRECTION',$4,$4,$5,$6,$7)")
        .bind(movement).bind(pallet).bind(actor).bind(dock).bind(input.idempotency_key)
        .bind(json!({"receiptId":id.to_string(),"code":code,"check":input})).bind(&details).execute(&mut *db).await?;
    sqlx::query("UPDATE public.pallets SET gross_g=$2,height_mm=$3,receipt_state='READY_FOR_PUTAWAY',version=version+1
                 WHERE id=$1")
        .bind(pallet).bind(weight).bind(input.height_mm).execute(&mut *db).await?;
    sqlx::query("UPDATE public.receipts SET version=version+1 WHERE id=$1")
        .bind(id)
        .execute(db)
        .await?;
    Ok(details)
}
