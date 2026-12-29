//! Je valide le relevé d'une travée déjà créée, y compris les dérogations de
//! chaque case. Le rack reste verrouillé pendant le contrôle et l'écriture de la
//! preuve. Une attestation ne doit jamais lever une maintenance ou une réserve.
use super::{ApiError, auth, layout, read};
use axum::{
    Extension, Json,
    extract::{Path, rejection::JsonRejection},
    http::HeaderMap,
};
use platform::Context;
use serde::Deserialize;
use serde_json::{Value, json};
use stock_domain::{ScanKind, parse_scan};
use uuid::Uuid;

/// Le client confirme un relevé précis. Il ne peut ni fournir le nom de
/// l'administrateur ni reconstruire la grille avec cette opération.
#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub(super) struct Confirmation {
    expected_version: i32,
    reason: String,
    measurement_attestation: layout::Attestation,
    #[serde(default, deserialize_with = "super::location::supplied")]
    max_weight_kg: Option<String>,
}

/// La version du rack change aussi à chaque modification d'une case. Le contrôle
/// sous verrou empêche donc de signer des mesures que l'administrateur n'a pas vues.
pub(super) async fn update(
    Extension(ctx): Extension<Context>,
    headers: HeaderMap,
    Path(code): Path<String>,
    body: Result<Json<Confirmation>, JsonRejection>,
) -> Result<Json<Value>, ApiError> {
    let actor = auth::user(&ctx, &headers, true).await?;
    if actor.role != "ADMIN" {
        return Err(ApiError::Forbidden);
    }
    let mut proof = body.map_err(|_| ApiError::Invalid)?.0;
    if proof.expected_version < 1
        || parse_scan(&code).map_err(|_| ApiError::Invalid)?.kind != ScanKind::Rack
    {
        return Err(ApiError::Invalid);
    }
    layout::justification(&mut proof.reason, 3)?;
    layout::justification(&mut proof.measurement_attestation.source, 3)?;
    let supplied_limit = layout::limit(&mut proof.max_weight_kg)?;
    let mut tx = ctx.db.begin().await?;
    sqlx::query("SET LOCAL statement_timeout='5s'")
        .execute(&mut *tx)
        .await?;
    sqlx::query("SELECT id FROM public.accounts WHERE id=$1 AND active AND role='ADMIN' FOR SHARE")
        .bind(actor.id)
        .fetch_optional(&mut *tx)
        .await?
        .ok_or(ApiError::Forbidden)?;
    let (rack, public, revision, confirmed, ground_only, limit) =
        sqlx::query_as::<_, (i64, Uuid, i64, bool, bool, Option<i64>)>(
            "SELECT id,public_id,revision,attested,ground AND levels=1,limit_g
             FROM public.racks WHERE archived_at IS NULL AND code=$1 FOR UPDATE",
        )
        .bind(&code)
        .fetch_optional(&mut *tx)
        .await?
        .ok_or(ApiError::Missing("RACK_NOT_FOUND"))?;
    if revision != i64::from(proof.expected_version) || confirmed {
        return Err(ApiError::Conflict(
            "RACK_VERSION_CONFLICT",
            "La travée a changé ou ses mesures sont déjà attestées. Relisez sa fiche.",
        ));
    }
    // La première validation peut compléter une charge manquante. Elle ne sert
    // jamais à modifier une limite déjà déclarée pour des palettes en place.
    if limit.is_some() && supplied_limit.is_some() && supplied_limit != limit {
        return Err(ApiError::Conflict(
            "RACK_LIMIT_CHANGED",
            "La validation du relevé ne permet pas de modifier une charge déjà déclarée.",
        ));
    }
    let capacity = limit.or(supplied_limit);
    let valid: bool = sqlx::query_scalar(
        "SELECT r.geometry_defaults IS NOT NULL AND count(l.id)=r.depths*r.levels
          AND bool_and(l.x_mm IS NOT NULL AND (l.limit_g IS NOT NULL OR (r.ground AND l.level_no=1)))
         FROM public.racks r LEFT JOIN public.locations l ON l.rack_id=r.id AND l.archived_at IS NULL
         WHERE r.id=$1 GROUP BY r.id",
    )
    .bind(rack).fetch_one(&mut *tx).await?;
    if !valid || (!ground_only && capacity.is_none()) {
        return Err(ApiError::Conflict(
            "RACK_MEASUREMENTS_INCOMPLETE",
            "Complétez les mesures et la capacité de charge avant de valider la travée.",
        ));
    }
    sqlx::query(
        "UPDATE public.racks SET attested=true,attested_by=$2,attestation_source=$3,
        limit_g=$4,attested_at=statement_timestamp(),updated_at=statement_timestamp(),
        revision=revision+1 WHERE id=$1",
    )
    .bind(rack)
    .bind(actor.id)
    .bind(&proof.measurement_attestation.source)
    .bind(capacity)
    .execute(&mut *tx)
    .await?;
    let record = read::record(&mut tx, &code).await?;
    let event: Uuid = sqlx::query_scalar(
        "INSERT INTO public.audit_events(actor_id,operation,subject_id,details,happened_at)
         VALUES($1,'RACK_UPDATED',$2,$3,clock_timestamp()) RETURNING event_id",
    )
    .bind(actor.id)
    .bind(public)
    .bind(
        json!({"rackCode":code, "version":revision+1, "reason":proof.reason,
        "measurementAttestation":record["measurementAttestation"],
        "maxWeightKg":record["maxWeightKg"],"geometry":record["geometryDefaults"],
        "previousVersion":revision}),
    )
    .fetch_one(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok(Json(json!({"rack":record,"auditLogId":event})))
}
