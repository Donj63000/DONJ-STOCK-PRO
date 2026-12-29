//! Je publie chaque changement de document avec sa preuve de rejeu et sa trace.
//! Un même clic répété après une coupure ne doit ni recréer ni refermer le document.
use super::{Close, Created, Document, MANAGERS, Measurements, STAFF, authorize, detail, measure};
use crate::ApiError;
use axum::{Json, http::StatusCode};
use serde::Serialize;
use serde_json::{Value, json};
use sqlx::{PgConnection, PgPool};
use uuid::Uuid;

/// Le type d'action fait partie de la demande conservée. Une clé de création
/// ne peut jamais être réinterprétée comme un contrôle ou une clôture.
#[derive(Serialize)]
pub(super) enum Change {
    Create(Document),
    Close(i64, Close),
    Check(i64, String, Measurements, i64),
}

/// Je relis la preuve seulement après le verrou d'intention et la vérification
/// du rôle. L'identité complète, et non le verrou compact, décide du rejeu.
pub(super) async fn commit(pool: &PgPool, actor: Uuid, change: Change) -> Created {
    let (key, roles) = match &change {
        Change::Create(input) => (input.idempotency_key, STAFF),
        Change::Close(_, input) => (input.idempotency_key, MANAGERS),
        Change::Check(_, _, input, _) => (input.idempotency_key, STAFF),
    };
    if key.get_version_num() != 4 {
        return Err(ApiError::Invalid);
    }
    let request = json!(change);
    let mut tx = pool.begin().await?;
    sqlx::query("SELECT pg_advisory_xact_lock($1)")
        .bind((key.as_u128() >> 64) as i64)
        .execute(&mut *tx)
        .await?;
    authorize(&mut tx, actor, roles).await?;
    let prior = sqlx::query_as::<_, (Uuid, Value, Value)>(
        "SELECT actor_id,request,result FROM public.receipt_actions WHERE intention=$1",
    )
    .bind(key)
    .fetch_optional(&mut *tx)
    .await?;
    if let Some((creator, original, result)) = prior {
        if creator != actor || original != request {
            return Err(conflict());
        }
        tx.commit().await?;
        return Ok((StatusCode::CREATED, Json(result)));
    }
    if sqlx::query_scalar::<_, bool>(
        "SELECT EXISTS(SELECT FROM public.movements WHERE intention=$1)
             OR EXISTS(SELECT FROM public.stock_confirmations WHERE intention=$1)",
    )
    .bind(key)
    .fetch_one(&mut *tx)
    .await?
    {
        return Err(conflict());
    }
    let (id, operation, details) = apply(&mut tx, actor, change).await?;
    let result = detail(&mut tx, id).await?;
    sqlx::query("INSERT INTO public.audit_events(actor_id,operation,subject_id,details)
        SELECT $1,$2,public_id,$3::jsonb||jsonb_build_object('receiptId',id::text,'code',code,'version',version)
        FROM public.receipts WHERE id=$4")
        .bind(actor).bind(operation).bind(details).bind(id).execute(&mut *tx).await?;
    sqlx::query(
        "INSERT INTO public.receipt_actions(intention,actor_id,receipt_id,request,result)
        VALUES($1,$2,$3,$4,$5)",
    )
    .bind(key)
    .bind(actor)
    .bind(id)
    .bind(request)
    .bind(&result)
    .execute(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok((StatusCode::CREATED, Json(result)))
}

/// Une collision ne divulgue pas les détails de l'action initiale.
fn conflict() -> ApiError {
    ApiError::Conflict(
        "IDEMPOTENCY_KEY_CONFLICT",
        "Cette intention correspond déjà à une autre opération.",
    )
}

/// La clôture partage le verrou de la réception avec l'arrivée d'une nouvelle
/// palette. Une mesure demeure possible sur un document fermé.
async fn apply(
    db: &mut PgConnection,
    actor: Uuid,
    change: Change,
) -> Result<(i64, &'static str, Value), ApiError> {
    match change {
        Change::Create(input) => {
            let id=sqlx::query_scalar(
                "INSERT INTO public.receipts(code,site_id,external_reference,source_system,created_by)
                 SELECT 'RCPT-'||to_char(now() AT TIME ZONE 'UTC','YYYY')||'-'||
                    lpad(nextval('public.receipt_code_seq')::text,6,'0'),id,$2,$3,$4
                 FROM public.sites WHERE id=$1 RETURNING id")
                .bind(input.site_id).bind(&input.external_reference).bind(&input.source_system).bind(actor)
                .fetch_optional(db).await?.ok_or(ApiError::Conflict("OPERATION_SCOPE_MISMATCH","Le site de réception est introuvable."))?;
            Ok((id, "RECEIPT_CREATED", json!(input)))
        }
        Change::Close(id, input) => {
            let updated = sqlx::query(
                "UPDATE public.receipts SET status='CLOSED',version=version+1
                WHERE id=$1 AND status='OPEN' AND version=$2",
            )
            .bind(id)
            .bind(input.expected_version)
            .execute(db)
            .await?;
            if updated.rows_affected() != 1 {
                return Err(ApiError::Conflict(
                    "PALLET_VERSION_CONFLICT",
                    "Rechargez la réception avant de la clôturer.",
                ));
            }
            Ok((id, "RECEIPT_CLOSED", json!(input)))
        }
        Change::Check(id, code, input, weight) => {
            let details = measure::record(db, actor, id, &code, &input, weight).await?;
            Ok((id, "RECEIPT_PALLET_CHECKED", details))
        }
    }
}

/// La première palette nouvelle du fichier ouvre le document de reprise.
/// L'aperçu et les lignes déjà reprises ne doivent pas créer de bon vide.
pub(crate) async fn opening_document(
    db: &mut PgConnection,
    actor: Uuid,
    site: Uuid,
    job: Uuid,
    reason: &str,
) -> Result<i64, ApiError> {
    let input = Document {
        site_id: site,
        external_reference: Some(format!("IMPORT-{job}")),
        source_system: Some("OPENING_STOCK".into()),
        reason: reason.into(),
        idempotency_key: job,
    };
    let (id, operation, details) = apply(db, actor, Change::Create(input)).await?;
    sqlx::query("INSERT INTO public.audit_events(actor_id,operation,subject_id,details)
        SELECT $1,$2,public_id,$3::jsonb||jsonb_build_object('receiptId',id::text,'code',code,'importId',$5::uuid)
        FROM public.receipts WHERE id=$4")
        .bind(actor).bind(operation).bind(details).bind(id).bind(job).execute(db).await?;
    Ok(id)
}
