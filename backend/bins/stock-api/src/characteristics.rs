//! Je fournis les caractéristiques libres choisies par l'entreprise et le nombre
//! de palettes qui les portent. L'archivage interdit les nouvelles affectations
//! mais ne fait pas disparaître les anciens liens sur les fiches et les cartes.
mod management;

use crate::{ApiError, auth};
use axum::{
    Extension, Json, Router,
    extract::{Query, rejection::QueryRejection},
    http::{HeaderMap, StatusCode},
    routing::{get, patch, post},
};
use platform::Context;
use serde::Deserialize;
use serde_json::{Value, json};
use sqlx::PgConnection;
use uuid::Uuid;

/// DELETE est un archivage logique. Aucune route ne supprime la caractéristique.
pub fn routes() -> Router {
    Router::new()
        .route(
            "/pallet-characteristics",
            get(list).post(management::create),
        )
        .route(
            "/pallet-characteristics/{id}",
            patch(management::update).delete(management::archive),
        )
        .route(
            "/pallet-characteristics/{id}/restore",
            post(management::restore),
        )
}

/// Je classe les identifiants pour stabiliser le rejeu d'une même réception.
/// Deux sélections identiques sont refusées au lieu de compter deux fois une propriété.
pub(crate) fn normalize_ids(ids: &mut [Uuid]) -> Result<(), ApiError> {
    if ids.len() > 10 || ids.iter().any(Uuid::is_nil) {
        return Err(ApiError::Invalid);
    }
    ids.sort_unstable();
    if ids.windows(2).any(|pair| pair[0] == pair[1]) {
        return Err(ApiError::Invalid);
    }
    Ok(())
}

/// Le verrou partagé empêche de retirer ou renommer une caractéristique pendant
/// la réception. Une sélection partiellement valide ne doit jamais être tronquée.
pub(crate) async fn lock_active(db: &mut PgConnection, ids: &[Uuid]) -> Result<(), ApiError> {
    if ids.is_empty() {
        return Ok(());
    }
    let active=sqlx::query_scalar::<_,Uuid>(
        "SELECT id FROM public.pallet_characteristics WHERE id=ANY($1::uuid[]) AND archived_at IS NULL
         ORDER BY id FOR SHARE"
    ).bind(ids).fetch_all(db).await?;
    if active != ids {
        return Err(ApiError::Access(
            StatusCode::BAD_REQUEST,
            "INVALID_INPUT",
            "Une caractéristique est introuvable ou archivée. Vérifiez la sélection.",
        ));
    }
    Ok(())
}

/// Les choix et l'identité de l'opérateur sont enregistrés avec la palette.
/// Je relis les libellés selon la même convention que les écrans de consultation.
pub(crate) async fn assign(
    db: &mut PgConnection,
    pallet: Uuid,
    actor: Uuid,
    ids: &[Uuid],
) -> Result<Value, ApiError> {
    if ids.is_empty() {
        return Ok(json!([]));
    }
    let inserted=sqlx::query(
        "INSERT INTO public.pallet_characteristic_assignments(pallet_id,characteristic_id,slot_no,created_by)
         SELECT $1,id,n::smallint,$2 FROM unnest($3::uuid[]) WITH ORDINALITY AS chosen(id,n)"
    ).bind(pallet).bind(actor).bind(ids).execute(&mut *db).await?;
    if inserted.rows_affected() != ids.len() as u64 {
        return Err(ApiError::Unavailable);
    }
    Ok(sqlx::query_scalar("SELECT public.pallet_traits($1)")
        .bind(pallet)
        .fetch_one(db)
        .await?)
}

/// La projection commune sépare les valeurs publiques de l'identité et du
/// motif d'archivage réservés à l'audit.
const SUMMARY:&str="SELECT jsonb_build_object(
    'id',c.id,'label',c.label,'archivedAt',c.archived_at,'version',c.version,
    'createdAt',c.created_at,'updatedAt',c.updated_at,
    'palletCount',(SELECT count(*) FROM public.pallet_characteristic_assignments a WHERE a.characteristic_id=c.id AND a.retired_at IS NULL)
    ) FROM public.pallet_characteristics c";

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Filters {
    q: Option<String>,
    include_archived: Option<String>,
}

/// Les rôles de consultation peuvent aussi identifier les choix archivés
/// présents sur le stock. La recherche ne traite jamais % ou _ comme des jokers.
async fn list(
    Extension(ctx): Extension<Context>,
    headers: HeaderMap,
    query: Result<Query<Filters>, QueryRejection>,
) -> Result<Json<Value>, ApiError> {
    auth::user(&ctx, &headers, false).await?;
    let filters = query.map_err(|_| ApiError::Invalid)?.0;
    let archived = match filters.include_archived.as_deref() {
        Some("true" | "1") => true,
        None | Some("false" | "0") => false,
        _ => return Err(ApiError::Invalid),
    };
    let text = filters.q.as_deref().unwrap_or_default();
    if text.chars().any(char::is_control) || text.trim().encode_utf16().count() > 80 {
        return Err(ApiError::Invalid);
    }
    let sql = format!(
        "{SUMMARY} WHERE ($1 OR c.archived_at IS NULL)
        AND ($2::text='' OR strpos(public.catalogue_key(c.label),public.catalogue_key($2))>0)
        ORDER BY c.archived_at NULLS FIRST, lower(c.label COLLATE pg_catalog.pg_unicode_fast),c.id"
    );
    let items = sqlx::query_scalar::<_, Value>(&sql)
        .bind(archived)
        .bind(text.trim())
        .fetch_all(&ctx.db)
        .await?;
    Ok(Json(json!({"total":items.len(),"items":items})))
}

#[cfg(test)]
mod tests {
    use super::*;

    /// La limite du formulaire et les dix positions de la base doivent coïncider.
    #[test]
    fn ten_distinct_properties_are_accepted_in_any_order() {
        let mut ids: Vec<_> = (1..=10).rev().map(Uuid::from_u128).collect();
        assert!(normalize_ids(&mut ids).is_ok());
        assert!(ids.is_sorted());
        ids.push(Uuid::from_u128(11));
        assert!(normalize_ids(&mut ids).is_err());
        assert!(normalize_ids(&mut [ids[0], ids[0]]).is_err());
        assert!(normalize_ids(&mut [Uuid::nil()]).is_err());
        assert!(normalize_ids(&mut []).is_ok());
    }
}
