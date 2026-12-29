//! Je garde les alertes propres à la personne connectée. Un réglage d'affichage
//! ne débloque ni ne réserve du stock et ne remplace jamais un contrôle physique.
use crate::{ApiError, auth};
use axum::{
    Extension, Json,
    extract::{RawQuery, rejection::JsonRejection},
    http::{HeaderMap, StatusCode},
};
use platform::Context;
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use sqlx::PgConnection;
use uuid::Uuid;

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct Preferences {
    pub expiry_days: i32,
    pub show_dates: bool,
    pub show_blocked: bool,
    pub show_missions: bool,
}

/// Une première consultation utilise la fenêtre de trente jours du contrat.
/// Je lis aussi ces réglages dans la transaction du calcul des dates et des alertes.
pub(super) async fn load(db: &mut PgConnection, actor: Uuid) -> Result<Preferences, ApiError> {
    let (expiry_days, show_dates, show_blocked, show_missions) =
        sqlx::query_as::<_, (i32, bool, bool, bool)>(
            "SELECT expiry_days,show_dates,show_blocked,show_missions
             FROM public.stock_alert_preferences WHERE user_id=$1",
        )
        .bind(actor)
        .fetch_optional(db)
        .await?
        .unwrap_or((30, true, true, true));
    Ok(Preferences {
        expiry_days,
        show_dates,
        show_blocked,
        show_missions,
    })
}

/// Même un administrateur ne peut choisir l'identité à consulter par paramètre.
pub(super) async fn read(
    Extension(ctx): Extension<Context>,
    headers: HeaderMap,
    RawQuery(query): RawQuery,
) -> Result<Json<Preferences>, ApiError> {
    let actor = auth::user(&ctx, &headers, false).await?;
    if query.is_some_and(|q| !q.is_empty()) {
        return Err(ApiError::Invalid);
    }
    Ok(Json(load(&mut *ctx.db.acquire().await?, actor.id).await?))
}

/// Je verrouille le compte pour que le retrait concurrent des droits ne puisse
/// pas s'intercaler entre l'autorisation, la sauvegarde et l'audit nominatif.
pub(super) async fn save(
    Extension(ctx): Extension<Context>,
    headers: HeaderMap,
    RawQuery(query): RawQuery,
    body: Result<Json<Map<String, Value>>, JsonRejection>,
) -> Result<(StatusCode, Json<Preferences>), ApiError> {
    let actor = auth::user(&ctx, &headers, true).await?;
    if !actor
        .roles
        .iter()
        .any(|role| matches!(role.as_str(), "ADMIN" | "STOCK_MANAGER"))
    {
        return Err(ApiError::Forbidden);
    }
    let value = Value::Object(body.map_err(|_| ApiError::Invalid)?.0);
    let prefs: Preferences =
        serde_json::from_value(value.clone()).map_err(|_| ApiError::Invalid)?;
    if query.is_some_and(|q| !q.is_empty()) || !(0..=365).contains(&prefs.expiry_days) {
        return Err(ApiError::Invalid);
    }
    let mut tx = ctx.db.begin().await?;
    sqlx::query("SET LOCAL statement_timeout='5s'")
        .execute(&mut *tx)
        .await?;
    sqlx::query_scalar::<_, Uuid>(
        "SELECT id FROM public.accounts WHERE active AND id=$1
           AND roles && ARRAY['ADMIN','STOCK_MANAGER'] FOR SHARE",
    )
    .bind(actor.id)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or(ApiError::Forbidden)?;
    sqlx::query(
        "INSERT INTO public.stock_alert_preferences(user_id,expiry_days,show_dates,show_blocked,show_missions)
         VALUES($1,$2,$3,$4,$5) ON CONFLICT (user_id) DO UPDATE SET
           expiry_days=$2,show_dates=$3,show_blocked=$4,show_missions=$5,updated_at=clock_timestamp()",
    )
    .bind(actor.id).bind(prefs.expiry_days).bind(prefs.show_dates).bind(prefs.show_blocked)
    .bind(prefs.show_missions).execute(&mut *tx).await?;
    sqlx::query(
        "INSERT INTO public.audit_events(actor_id,operation,subject_id,details)
         VALUES ($1,'STOCK_ALERT_PREFERENCES_CHANGED',$1,$2)",
    )
    .bind(actor.id)
    .bind(value)
    .execute(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok((StatusCode::CREATED, Json(prefs)))
}
