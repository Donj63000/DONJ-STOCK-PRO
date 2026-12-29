//! Je présente le stock par produit, unité commerciale et site. La synthèse, ses
//! justificatifs et les alertes utilisent les mêmes règles et le même périmètre.
//! Les palettes restent en base et seule une page de résultats arrive au navigateur.
mod preferences;
mod queries;

use crate::{ApiError, auth};
use axum::{
    Extension, Json, Router,
    extract::{Query, rejection::QueryRejection},
    http::HeaderMap,
    routing::get,
};
use platform::Context;
use serde::Deserialize;
use serde_json::Value;
use sqlx::PgConnection;
use uuid::Uuid;

/// Le type de lecture est fixé par la route, jamais par un champ du formulaire.
#[derive(Clone, Copy)]
enum View {
    Groups,
    Lines,
    Alerts,
}

/// Les deux préfixes de l'application accèdent au même contrôle de session.
pub fn routes() -> Router {
    Router::new()
        .route("/stock-summary", get(read).layer(Extension(View::Groups)))
        .route(
            "/stock-summary/lines",
            get(read).layer(Extension(View::Lines)),
        )
        .route(
            "/stock-summary/alerts",
            get(read).layer(Extension(View::Alerts)),
        )
        .route(
            "/stock-summary/preferences",
            get(preferences::read).post(preferences::save),
        )
}

#[derive(Deserialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
enum Scope {
    Site,
    AllSites,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Filter {
    scope_mode: Option<Scope>,
    site_id: Option<Uuid>,
    zone_id: Option<Uuid>,
    product_id: Option<Uuid>,
    page: Option<i32>,
    page_size: Option<i32>,
    metric: Option<String>,
    unit_id: Option<Uuid>,
    group_site_id: Option<String>,
}

/// Chaque chiffre est justifié dans son groupe exact. UNKNOWN désigne seulement
/// les palettes dont le site est inconnu, jamais l'ensemble des sites.
enum Selection {
    Groups,
    Lines {
        metric: &'static str,
        unit: Uuid,
        group_site: Option<Uuid>,
    },
    Alerts,
}

impl Filter {
    /// Je refuse une portée implicite sur tous les dépôts, les identifiants vides
    /// et les filtres propres aux détails s'ils sont envoyés sur une autre route.
    fn selection(&self, view: View) -> Result<Selection, ApiError> {
        if !(1..=100_000).contains(&self.page.unwrap_or(1))
            || !(1..=100).contains(&self.page_size.unwrap_or(20))
            || [self.site_id, self.zone_id, self.product_id, self.unit_id]
                .into_iter()
                .flatten()
                .any(|id| id.is_nil())
        {
            return Err(ApiError::Invalid);
        }
        if matches!(view, View::Lines) {
            let metric = queries::METRICS
                .iter()
                .copied()
                .find(|key| Some(*key) == self.metric.as_deref())
                .ok_or(ApiError::Invalid)?;
            let unit = self.unit_id.ok_or(ApiError::Invalid)?;
            let group_site = match self.group_site_id.as_deref() {
                Some("UNKNOWN") => None,
                Some(id) => Some(Uuid::parse_str(id).map_err(|_| ApiError::Invalid)?),
                None => return Err(ApiError::Invalid),
            };
            if self.product_id.is_none() || group_site.is_some_and(|id| id.is_nil()) {
                return Err(ApiError::Invalid);
            }
            return Ok(Selection::Lines {
                metric,
                unit,
                group_site,
            });
        }
        if self.metric.is_some() || self.unit_id.is_some() || self.group_site_id.is_some() {
            return Err(ApiError::Invalid);
        }
        Ok(if matches!(view, View::Groups) {
            Selection::Groups
        } else {
            Selection::Alerts
        })
    }

    /// Seule la demande explicite ALL_SITES autorise le regroupement global.
    /// Une zone hors du site choisi ne doit pas produire un faux stock nul.
    async fn site(&self, db: &mut PgConnection) -> Result<Option<Uuid>, ApiError> {
        let mismatch = || {
            ApiError::Conflict(
                "OPERATION_SCOPE_MISMATCH",
                "Choisissez un site et une zone compatibles.",
            )
        };
        if matches!(self.scope_mode, Some(Scope::AllSites)) {
            if self.site_id.is_some() || self.zone_id.is_some() {
                return Err(mismatch());
            }
            return Ok(None);
        }
        let sites = sqlx::query_as::<_, (Uuid, bool)>(
            "SELECT s.id, $2::uuid IS NULL OR EXISTS(
               SELECT FROM public.zones z WHERE z.site_id=s.id AND z.id=$2)
             FROM public.sites s WHERE $1::uuid IS NULL OR s.id=$1 LIMIT 2",
        )
        .bind(self.site_id)
        .bind(self.zone_id)
        .fetch_all(db)
        .await?;
        let [(id, valid_zone)] = sites.as_slice() else {
            return Err(ApiError::Conflict(
                "OPERATION_SCOPE_REQUIRED",
                "Choisissez un site pour consulter le stock.",
            ));
        };
        if !valid_zone {
            return Err(mismatch());
        }
        Ok(Some(*id))
    }
}

/// La portée, la fenêtre de dates et le contenu du stock sont lus dans un seul
/// instantané. Une panne ou un délai dépassé n'est jamais présenté comme un zéro.
async fn read(
    Extension(ctx): Extension<Context>,
    Extension(view): Extension<View>,
    headers: HeaderMap,
    query: Result<Query<Filter>, QueryRejection>,
) -> Result<Json<Value>, ApiError> {
    let actor = auth::user(&ctx, &headers, false).await?;
    let filter = query.map_err(|_| ApiError::Invalid)?.0;
    let selection = filter.selection(view)?;
    let mut tx = ctx.db.begin().await?;
    sqlx::query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY")
        .execute(&mut *tx)
        .await?;
    sqlx::query("SET LOCAL statement_timeout='8s'")
        .execute(&mut *tx)
        .await?;
    let site = filter.site(&mut tx).await?;
    let prefs = preferences::load(&mut tx, actor.id).await?;
    let page = queries::page(&mut tx, &filter, site, selection, &prefs).await?;
    tx.commit().await?;
    Ok(Json(page))
}
