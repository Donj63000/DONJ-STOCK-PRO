//! Je relie les actions de l'administrateur à la version réellement affichée.
//! Le rapport est une aide à la décision. Les mêmes contrôles sont obligatoires
//! au moment d'enregistrer, avec les palettes présentes à ce moment-là.
use super::{
    ApiError, attest,
    change::{self, Current},
    layout, read,
};
use crate::operations::{self, Body};
use axum::{
    Extension, Json,
    extract::Path,
    http::{HeaderMap, StatusCode},
};
use platform::Context;
use serde::Deserialize;
use serde_json::{Value, json};
use sqlx::{Postgres, Transaction};
use uuid::Uuid;

type Response = Result<Json<Value>, ApiError>;
const MISSING: ApiError = ApiError::Missing("RACK_NOT_FOUND");
const RETIRED: ApiError = ApiError::Conflict(
    "RACK_STATUS_FORBIDDEN",
    "Restaurez le rack avant de le modifier.",
);

/// Le rôle et la grille sont relus dans la transaction avant toute écriture.
async fn start(
    ctx: &Context,
    headers: &HeaderMap,
    code: &str,
    write: bool,
) -> Result<(Uuid, Transaction<'static, Postgres>, Current), ApiError> {
    let actor = operations::operator(ctx, headers, &["ADMIN"]).await?;
    let mut tx = change::transaction(ctx, actor, write).await?;
    let current = change::current(&mut tx, code, write)
        .await?
        .ok_or(MISSING)?;
    Ok((actor, tx, current))
}

/// Le client reçoit les mesures et la révision relues après son écriture.
async fn finish(mut tx: Transaction<'static, Postgres>, code: &str, event: Uuid) -> Response {
    let rack = read::record(&mut tx, code).await?;
    tx.commit().await?;
    Ok(Json(json!({"rack":rack,"auditLogId":event})))
}

/// Je dis combien de cases seraient retirées et pourquoi une opération est
/// refusée, sans faire passer l'aperçu pour une réservation du volume proposé.
pub(super) async fn preview(
    Extension(ctx): Extension<Context>,
    headers: HeaderMap,
    Path(code): Path<String>,
    body: Body<Value>,
) -> operations::Created {
    let (_, mut tx, old) = start(&ctx, &headers, &code, false).await?;
    if old.archived {
        return Err(RETIRED);
    }
    let layout = old.apply_fields(&body.map_err(|_| ApiError::Invalid)?.0)?;
    let mut result = json!({"mode":"update","rackVersion":old.revision,"rackCode":code,"canApply":false,
        "impact":{"locationsCreated":0,"locationsUpdated":0,"locationsArchived":0,"labelsCancelled":0,
        "activePalletsImpacted":old.data["activePalletCount"]},"issues":[],"previewLocations":old.data["locations"]});
    match change::plan(&mut tx, &old, &layout, false, true).await {
        Ok(plan) => {
            let grid = plan.projection;
            result["canApply"] = json!(plan.edited);
            result["impact"] = json!({"locationsCreated":grid.created,"locationsUpdated":if plan.regenerate{grid.rows.len()-grid.created}else{0},
                "locationsArchived":grid.removed.len(),"labelsCancelled":plan.labels,"activePalletsImpacted":old.data["activePalletCount"]});
            result["previewLocations"] = json!(grid.rows);
            if !plan.edited {
                result["issues"] = json!([{"severity":"blocking","code":"RACK_UNCHANGED","message":"Modifiez au moins une valeur avant de simuler."}]);
            } else if !plan.attested {
                result["issues"] = json!([{"severity":"warning","code":"RACK_MEASUREMENTS_UNCONFIRMED",
                    "message":"Le rangement restera bloqué jusqu’à validation des mesures."}]);
            }
        }
        Err(ApiError::Conflict(kind, message)) => {
            result["issues"] = json!([{"severity":"blocking","code":kind,"message":message}])
        }
        Err(error) => return Err(error),
    }
    tx.commit().await?;
    Ok((StatusCode::CREATED, Json(result)))
}

/// Je garde le circuit spécialisé de la première attestation, qui peut
/// compléter une charge manquante sans modifier de mesure particulière.
pub(super) async fn update(
    Extension(ctx): Extension<Context>,
    headers: HeaderMap,
    Path(code): Path<String>,
    body: Body<Value>,
) -> Response {
    let data = body.map_err(|_| ApiError::Invalid)?.0;
    if data.get("measurementAttestation").is_some()
        && let Ok(parsed) = serde_json::from_value::<attest::Confirmation>(data.clone())
    {
        return attest::update(Extension(ctx), headers, Path(code), Ok(Json(parsed))).await;
    }
    let (actor, mut tx, old) = start(&ctx, &headers, &code, true).await?;
    if old.archived {
        return Err(RETIRED);
    }
    let layout = old.apply_fields(&data)?;
    let plan = change::plan(&mut tx, &old, &layout, true, false).await?;
    if !plan.edited {
        return Err(ApiError::Invalid);
    }
    let event = change::apply(&mut tx, actor, &old, &layout, plan).await?;
    finish(tx, &code, event).await
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub(super) struct Decision {
    reason: String,
    expected_version: Option<i64>,
}

impl Decision {
    /// L'ancien client transmet seulement le motif. Le nouveau joint aussi
    /// la révision pour repérer toute modification survenue entre deux postes.
    fn validate(&mut self, old: &Current) -> Result<(), ApiError> {
        if self.expected_version.is_some_and(|v| v != old.revision) {
            return Err(change::VERSION);
        }
        layout::justification(&mut self.reason, 3)
    }
}

/// Aucune suppression physique. Une ancienne adresse garde ses mesures
/// et son éventuelle maintenance, y compris si l'on remet le rack en service.
pub(super) async fn archive(
    Extension(ctx): Extension<Context>,
    headers: HeaderMap,
    Path(code): Path<String>,
    body: Body<Decision>,
) -> Response {
    let (actor, mut tx, old) = start(&ctx, &headers, &code, true).await?;
    let mut input = body.map_err(|_| ApiError::Invalid)?.0;
    input.validate(&old)?;
    if old.archived {
        return Err(RETIRED);
    }
    if old.occupied {
        return Err(change::OCCUPIED);
    }
    change::inventory(&mut tx, old.id).await?;
    let mut addresses=sqlx::query_scalar::<_,String>("UPDATE public.locations SET archived_at=statement_timestamp(),
        archived_by=$2,archive_origin='RACK_ARCHIVE' WHERE rack_id=$1 AND archived_at IS NULL RETURNING code")
        .bind(old.id).bind(actor).fetch_all(&mut *tx).await?;
    addresses.push(code.clone());
    let cancelled = change::cancel(&mut tx, actor, &addresses).await?;
    sqlx::query(
        "UPDATE public.racks SET previous_status=editor_status,archived_at=statement_timestamp(),
        archived_by=$2,archive_reason=$3,available=false,restriction='DISABLED',revision=revision+1,
        updated_at=statement_timestamp() WHERE id=$1",
    )
    .bind(old.id)
    .bind(actor)
    .bind(&input.reason)
    .execute(&mut *tx)
    .await?;
    let event=change::audit(&mut tx,actor,&old,"RACK_ARCHIVED",json!({"rackCode":code,"version":old.revision+1,
        "previousStatus":old.status,"reason":input.reason,"locationsArchived":addresses.len()-1,"labelsCancelled":cancelled})).await?;
    finish(tx, &code, event).await
}

/// Je vérifie de nouveau le volume et les exceptions. Après démontage, une
/// nouvelle confirmation physique doit précéder le premier rangement.
pub(super) async fn restore(
    Extension(ctx): Extension<Context>,
    headers: HeaderMap,
    Path(code): Path<String>,
    body: Body<Decision>,
) -> operations::Created {
    let (actor, mut tx, old) = start(&ctx, &headers, &code, true).await?;
    let mut input = body.map_err(|_| ApiError::Invalid)?.0;
    input.validate(&old)?;
    if !old.archived {
        return Err(ApiError::Conflict(
            "RACK_NOT_ARCHIVED",
            "Ce rack est déjà en service.",
        ));
    }
    let mut fields = old.configuration()?;
    fields["reason"] = json!(input.reason);
    let layout = serde_json::from_value::<layout::Request>(fields)
        .map_err(|_| ApiError::Invalid)?
        .validate()?;
    let plan = change::plan(&mut tx, &old, &layout, true, false).await?;
    let event = change::apply(&mut tx, actor, &old, &layout, plan).await?;
    Ok((StatusCode::CREATED, finish(tx, &code, event).await?))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub(super) struct Resolution {
    expected_version: i64,
    local_status: String,
    reason: String,
}

/// Une décision explicite peut documenter une case d'origine inconnue.
/// Elle ne réactive jamais la case et n'écrase pas une maintenance connue.
pub(super) async fn resolve(
    Extension(ctx): Extension<Context>,
    headers: HeaderMap,
    Path((code, slot)): Path<(String, String)>,
    body: Body<Resolution>,
) -> operations::Created {
    let (actor, mut tx, old) = start(&ctx, &headers, &code, true).await?;
    let mut input = body.map_err(|_| ApiError::Invalid)?.0;
    if input.expected_version != old.revision {
        return Err(change::VERSION);
    }
    if !matches!(
        input.local_status.as_str(),
        "AVAILABLE" | "BLOCKED" | "MAINTENANCE" | "DISABLED"
    ) {
        return Err(ApiError::Invalid);
    }
    layout::justification(&mut input.reason, 3)?;
    let changed = sqlx::query(
        "UPDATE public.locations SET status=$3,archive_origin='ADMIN_RESOLVED'
        WHERE rack_id=$1 AND code=$2 AND archived_at IS NOT NULL AND archive_origin='UNKNOWN'",
    )
    .bind(old.id)
    .bind(&slot)
    .bind(&input.local_status)
    .execute(&mut *tx)
    .await?
    .rows_affected();
    if changed != 1 {
        return Err(ApiError::Conflict(
            "RACK_ARCHIVE_NOT_AMBIGUOUS",
            "Seule une archive sans état antérieur peut être précisée.",
        ));
    }
    sqlx::query(
        "UPDATE public.racks SET revision=revision+1,updated_at=clock_timestamp() WHERE id=$1",
    )
    .bind(old.id)
    .execute(&mut *tx)
    .await?;
    let event=change::audit(&mut tx,actor,&old,"RACK_LOCATION_ARCHIVE_RESOLVED",json!({"rackCode":code,
        "locationCode":slot,"version":old.revision+1,"reason":input.reason,"localStatus":input.local_status})).await?;
    Ok((StatusCode::CREATED, finish(tx, &code, event).await?))
}
