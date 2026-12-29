//! Après une coupure, je permets au cariste de retrouver son mouvement sans
//! renvoyer une commande. La preuve reste historique, même si la palette a
//! ensuite changé de place. Une absence de preuve ne signifie jamais un refus.
use crate::{ApiError, auth};
use axum::{
    Extension, Json,
    extract::{Path, RawQuery},
    http::HeaderMap,
};
use platform::Context;
use serde_json::Value;
use uuid::Uuid;

/// Une seule lecture relie le résultat immuable à la position actuelle. Le
/// compte vient exclusivement de la session et ses droits sont vérifiés à
/// nouveau en base. Une demande étrangère a la même réponse qu'une clé inconnue.
pub(crate) async fn read(
    Extension(ctx): Extension<Context>,
    headers: HeaderMap,
    Path(raw): Path<String>,
    RawQuery(query): RawQuery,
) -> Result<Json<Value>, ApiError> {
    let operator = auth::user(&ctx, &headers, false).await?;
    if !operator
        .roles
        .iter()
        .any(|role| matches!(role.as_str(), "FORKLIFT_DRIVER" | "STOCK_MANAGER" | "ADMIN"))
    {
        return Err(ApiError::Forbidden);
    }
    let key = raw.parse::<Uuid>().map_err(|_| ApiError::Invalid)?;
    if query.is_some_and(|s| !s.is_empty()) || key.get_version_num() != 4 || raw != key.to_string()
    {
        return Err(ApiError::Invalid);
    }
    let proof = sqlx::query_scalar::<_, Value>(
        "SELECT jsonb_build_object('result',m.result,'currentVersion',p.version,
                'currentLocationCode',coalesce(l.code,q.code))
         FROM public.movements m
         JOIN public.accounts a ON a.id=m.actor_id AND a.active
         JOIN public.pallets p ON p.id=m.pallet_id
         LEFT JOIN public.locations l ON l.id=p.location_id
         LEFT JOIN public.receiving_positions q ON q.id=p.receiving_position_id
         WHERE m.intention=$1 AND m.actor_id=$2 AND m.kind='MOVE'
           AND a.roles && ARRAY['FORKLIFT_DRIVER','STOCK_MANAGER','ADMIN']",
    )
    .bind(key)
    .bind(operator.id)
    .fetch_optional(&ctx.db)
    .await?
    .ok_or(ApiError::Missing("MOVE_PROOF_UNAVAILABLE"))?;
    Ok(Json(proof))
}
