//! Je fournis une photographie cohérente des racks aux vues 2D et 3D.
//! Les filtres sélectionnent des travées entières. La carte ne fabrique aucune case,
//! ne réserve aucune palette et ne remplace jamais le contrôle d'un déplacement.
mod cursor;
mod queries;
mod sector;
use crate::{ApiError, auth::user};
use axum::{
    Extension, Json, Router,
    extract::{Query, rejection::QueryRejection},
    http::HeaderMap,
    routing::get,
};
use platform::Context;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sqlx::PgPool;
use std::collections::BTreeMap;
use uuid::Uuid;

/// Le préfixe de compatibilité /api est appliqué au même routeur par la plateforme.
/// La carte du logiciel connecté utilise le même instantané que le navigateur.
pub(crate) fn integration_routes() -> Router {
    Router::new().route("/rack-map", get(rack_map))
}

pub fn routes() -> Router {
    Router::new()
        .route("/storage-locations/rack-map", get(rack_map))
        .route("/storage-locations/rack-map/cursor", get(cursor::check))
}

/// Les champs nommés rejettent aussi les paramètres répétés ou étrangers au contrat.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Filters {
    site_code: Option<String>,
    zone_code: Option<String>,
    aisle: Option<String>,
    bay: Option<String>,
    sector: Option<u32>,
}

impl Filters {
    /// Les codes sont ceux des adresses physiques. Une travée seule pourrait désigner
    /// plusieurs bâtiments et ne doit donc jamais déclencher une recherche approximative.
    fn normalize(mut self) -> Result<Self, ApiError> {
        for (field, limit) in [
            (&mut self.site_code, 32),
            (&mut self.zone_code, 32),
            (&mut self.aisle, 12),
        ] {
            if let Some(value) = field {
                let part = value.trim();
                if !(1..=limit).contains(&part.len())
                    || !part.bytes().all(|c| c.is_ascii_alphanumeric())
                {
                    return Err(ApiError::Invalid);
                }
                *value = part.to_ascii_uppercase();
            }
        }
        if let Some(value) = &mut self.bay {
            let bay = value.trim().parse::<u8>().map_err(|_| ApiError::Invalid)?;
            if !(1..=99).contains(&bay)
                || self.site_code.is_none()
                || self.zone_code.is_none()
                || self.aisle.is_none()
            {
                return Err(ApiError::Invalid);
            }
            *value = format!("{bay:02}");
        }
        Ok(self)
    }
}

/// Une palette au quai appartient au stock physique sans occuper de case en rack.
#[derive(Default, Serialize)]
#[serde(rename_all = "camelCase")]
struct Stats {
    total_locations: usize,
    occupied_locations: usize,
    available_locations: usize,
    blocked_locations: usize,
    pallet_count: usize,
    outside_rack_pallet_count: i64,
    by_format: BTreeMap<String, usize>,
}

impl Stats {
    /// Une case réservée reste vide mais indisponible. Une case bloquée peut contenir
    /// une palette. Je compte donc séparément l'occupation et la disponibilité.
    fn observe(&mut self, location: &mut Value) -> Result<(), ApiError> {
        let occupied = !location["pallet"].is_null();
        // J'examine aussi les cases vides du fond. Aucun obstacle devant une
        // position ne lève une réservation, une maintenance ou le blocage du rack.
        // Les capacités et le droit de déplacer restent vérifiés lors du mouvement.
        let clear = location["blockedByPalletCodes"]
            .as_array()
            .ok_or(ApiError::Unavailable)?
            .is_empty();
        let accessible = clear
            && location["rackStatus"] == "AVAILABLE"
            && matches!(location["status"].as_str(), Some("AVAILABLE" | "OCCUPIED"));
        location["isPathClear"] = Value::Bool(clear);
        location["isAccessible"] = Value::Bool(accessible);
        self.total_locations += 1;
        if occupied {
            self.pallet_count += 1;
            self.occupied_locations += 1;
            let format = location["pallet"]["formatId"].as_str().unwrap_or("UNKNOWN");
            *self.by_format.entry(format.to_owned()).or_default() += 1;
        }
        match location["status"].as_str() {
            Some("AVAILABLE") if !occupied => self.available_locations += usize::from(accessible),
            Some("BLOCKED" | "MAINTENANCE" | "DISABLED") => self.blocked_locations += 1,
            Some("RESERVED" | "OCCUPIED") => {}
            _ => return Err(ApiError::Unavailable),
        }
        Ok(())
    }
}

#[derive(Serialize)]
struct Options {
    aisles: Vec<String>,
    #[serde(flatten, skip_serializing_if = "sector::Window::is_single")]
    sector: sector::Window,
}

/// Je sérialise directement les lignes sans reconstruire une seconde carte en mémoire.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct RackMap {
    locations: Vec<Value>,
    stats: Stats,
    options: Options,
    generated_at: String,
    cursor: String,
}

/// Le même instantané sert à vérifier les identités de sites, les gabarits et l'état
/// physique. Une lecture incohérente échoue entièrement pour éviter une fausse case libre.
async fn project(
    pool: &PgPool,
    filters: Filters,
    site_id: Option<Uuid>,
) -> Result<RackMap, ApiError> {
    let mut tx = pool.begin().await?;
    sqlx::query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY")
        .execute(&mut *tx)
        .await?;
    sqlx::query("SET LOCAL statement_timeout = '5s'")
        .execute(&mut *tx)
        .await?;
    let (valid, aisles, ids, codes, sizes, generated_at, outside_rack_pallet_count) =
        sqlx::query_as::<
            _,
            (
                bool,
                Vec<String>,
                Vec<i64>,
                Vec<String>,
                Vec<i32>,
                String,
                i64,
            ),
        >(queries::SCOPE)
        .bind(filters.site_code)
        .bind(filters.zone_code)
        .bind(filters.aisle)
        .bind(filters.bay)
        .bind(site_id)
        .fetch_one(&mut *tx)
        .await?;
    if !valid || sizes.len() != ids.len() {
        return Err(ApiError::Unavailable);
    }
    let sector = sector::select(&sizes, &codes, filters.sector.unwrap_or(1))?;
    let expected = sector.expected;
    // Les positions sont uniques dans chaque rack. Ensemble, la vérification des
    // bornes de chaque ligne et le nombre total prouvent que la grille est complète.
    let rows = sqlx::query_as::<_, (bool, Value)>(queries::LOCATIONS)
        .bind(&ids[sector.range.clone()])
        .bind(expected + 1)
        .fetch_all(&mut *tx)
        .await?;
    // Je lis le repère avant de libérer l'instantané. Sinon un mouvement
    // concurrent pourrait être déclaré visible sur une carte encore ancienne.
    let cursor = cursor::read(&mut tx).await?.cursor;
    tx.commit().await?;
    if rows.len() as i64 != expected {
        return Err(ApiError::Unavailable);
    }
    let mut stats = Stats {
        outside_rack_pallet_count,
        ..Stats::default()
    };
    let mut locations = Vec::with_capacity(rows.len());
    for (valid, mut location) in rows {
        if !valid {
            return Err(ApiError::Unavailable);
        }
        stats.observe(&mut location)?;
        locations.push(location);
    }
    Ok(RackMap {
        locations,
        stats,
        options: Options { aisles, sector },
        generated_at,
        cursor,
    })
}

/// Je contrôle la session avant de détailler un filtre erroné. Une simple lecture ne
/// demande aucun jeton de mutation et ne reçoit aucune identité depuis la requête.
async fn rack_map(
    Extension(ctx): Extension<Context>,
    headers: HeaderMap,
    query: Result<Query<Filters>, QueryRejection>,
) -> Result<Json<RackMap>, ApiError> {
    authorize(&ctx, &headers).await?;
    let filters = query.map_err(|_| ApiError::Invalid)?.0.normalize()?;
    Ok(Json(project(&ctx.db, filters, None).await?))
}

/// Le suivi des changements est soumis aux mêmes droits que la carte complète.
async fn authorize(ctx: &Context, headers: &HeaderMap) -> Result<(), ApiError> {
    let actor = user(ctx, headers, false).await?;
    if !matches!(
        actor.role.as_str(),
        "READ_ONLY" | "OPERATOR" | "FORKLIFT_DRIVER" | "STOCK_MANAGER" | "ADMIN"
    ) {
        return Err(ApiError::Forbidden);
    }
    Ok(())
}

/// Une étiquette de case ou de rack désigne une travée exacte. Je réutilise la même
/// photographie que la carte pour conserver le statut, le contenu et tous les obstacles.
pub(crate) async fn scan_rack(
    pool: &PgPool,
    code: &str,
    site_id: Option<Uuid>,
) -> Result<(Vec<Value>, String), ApiError> {
    let segments = code.split('-').collect::<Vec<_>>();
    let [site, zone, aisle, bay] = segments.as_slice() else {
        return Err(ApiError::Invalid);
    };
    let filters = Filters {
        site_code: Some((*site).to_owned()),
        zone_code: Some((*zone).to_owned()),
        aisle: Some((*aisle).to_owned()),
        bay: Some((*bay).to_owned()),
        sector: None,
    }
    .normalize()?;
    let map = project(pool, filters, site_id).await?;
    Ok((map.locations, map.generated_at))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    /// Une adresse complète peut utiliser une casse ou des espaces différents au clavier.
    #[test]
    fn exact_bay_requires_a_complete_address() {
        let read = |raw: &str| {
            let uri = format!("/?{raw}").parse().unwrap();
            Query::<Filters>::try_from_uri(&uri)
                .ok()
                .and_then(|query| query.0.normalize().ok())
        };
        let valid = read("siteCode=+nord+&zoneCode=z&aisle=a1&bay=7").unwrap();
        assert_eq!(valid.site_code.as_deref(), Some("NORD"));
        assert_eq!(valid.bay.as_deref(), Some("07"));
        for bad in [
            "bay=7",
            "siteCode=A&zoneCode=Z&aisle=B&bay=0",
            "siteCode=A&zoneCode=Z&aisle=B&bay=100",
            "siteCode=A&zoneCode=Z&aisle=B&bay=1.5",
            "zoneCode=X&zoneCode=Y",
            "siteCode=",
            "siteCode=A-B",
            "aisle=1234567890123",
            "tenantId=A",
        ] {
            assert!(read(bad).is_none(), "{bad}");
        }
    }

    /// Une palette inaccessible reste comptée dans le stock même sous blocage.
    #[test]
    fn stock_and_unavailability_are_independent() {
        let mut stats = Stats::default();
        let mut loaded =
            json!({"status":"BLOCKED","pallet":{"formatId":null},"blockedByPalletCodes":["P1"]});
        let mut empty = json!({"status":"RESERVED","pallet":null,"blockedByPalletCodes":["P1"]});
        assert!(stats.observe(&mut loaded).is_ok());
        assert!(stats.observe(&mut empty).is_ok());
        assert_eq!(loaded["isAccessible"], false);
        assert_eq!(empty["isAccessible"], false);
        assert_eq!(empty["isPathClear"], false);
        assert_eq!(stats.occupied_locations, 1);
        assert_eq!(stats.blocked_locations, 1);
        assert_eq!(stats.available_locations, 0);
    }

    /// Une case en maintenance et une profondeur encombrée sont toutes deux
    /// indisponibles. L'opérateur doit pouvoir distinguer ces deux motifs.
    #[test]
    fn a_clear_path_does_not_cancel_a_restriction() {
        let mut stats = Stats::default();
        for state in ["RESERVED", "BLOCKED", "MAINTENANCE", "DISABLED"] {
            for pallet in [Value::Null, json!({"formatId":null})] {
                let mut slot = json!({"status":state,"rackStatus":"AVAILABLE",
                    "pallet":pallet,"blockedByPalletCodes":[]});
                assert!(stats.observe(&mut slot).is_ok());
                assert_eq!(slot["isPathClear"], true);
                assert_eq!(slot["isAccessible"], false);
            }
        }
        let mut slot = json!({"status":"AVAILABLE","rackStatus":"BLOCKED","pallet":null,
            "blockedByPalletCodes":[]});
        assert!(stats.observe(&mut slot).is_ok());
        assert_eq!(slot["isAccessible"], false);
        slot["rackStatus"] = json!("AVAILABLE");
        slot["blockedByPalletCodes"] = json!(["PAL-1"]);
        assert!(stats.observe(&mut slot).is_ok());
        assert_eq!(slot["isPathClear"], false);
        assert_eq!(slot["isAccessible"], false);
        assert_eq!(stats.available_locations, 0);
        slot["blockedByPalletCodes"] = json!([]);
        assert!(stats.observe(&mut slot).is_ok());
        assert_eq!(slot["isAccessible"], true);
        assert_eq!(stats.available_locations, 1);
    }
}
