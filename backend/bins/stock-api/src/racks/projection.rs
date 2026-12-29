//! Je superpose les mesures locales à la grille calculée avant de la montrer.
//! Une case qui disparaît reste consultable. Une exception de mesure ne doit
//! jamais être écrasée par une simple modification du nombre de niveaux.
use super::{ApiError, layout::Layout};
use serde::Deserialize;
use serde_json::{Value, json};
use std::collections::{BTreeMap, BTreeSet};
use stock_domain::{Bounds, DimensionsMm, PointMm};

/// Le volume est exprimé en demi-millimètres pour garder les cotes impaires.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Slot {
    x_mm: i32,
    y_mm: i32,
    z_mm: i32,
    width_mm: u32,
    depth_mm: u32,
    height_mm: u32,
    level: u8,
    depth: u8,
}

const OVERLAP: ApiError = ApiError::Conflict(
    "RACK_GEOMETRY_COLLISION",
    "Une mesure locale sort de la travée ou recouvre une autre case. Vérifiez les cotes particulières.",
);
pub(super) const AMBIGUOUS: ApiError = ApiError::Conflict(
    "RACK_ARCHIVE_UNRESOLVED",
    "L’état précédent d’une case est inconnu. Vérifiez cette case dans les archives avant sa remise en service.",
);

/// Les exceptions conservent leurs cotes exactes. Je contrôle que leurs volumes
/// restent dans la nouvelle grille, et que P01 reste bien la première profondeur.
fn check(layout: &Layout, rows: &[Value]) -> Result<(), ApiError> {
    let step = |key: &str| layout.defaults[key].as_i64().ok_or(ApiError::Unavailable);
    let (dx, dy) = (step("xStepMm")?, step("yStepMm")?);
    let mut previous: Option<Slot> = None;
    let mut occupied = vec![];
    for value in rows {
        let slot: Slot = serde_json::from_value(value.clone()).map_err(|_| OVERLAP)?;
        let bounds = Bounds::new(
            PointMm {
                x: slot.x_mm,
                y: slot.y_mm,
                z: slot.z_mm,
            },
            DimensionsMm {
                width: slot.width_mm,
                depth: slot.depth_mm,
                height: slot.height_mm,
            },
        )
        .map_err(|_| OVERLAP)?;
        if layout.bounds.merge(bounds) != layout.bounds
            || occupied.iter().any(|&v| bounds.overlaps(v))
        {
            return Err(OVERLAP);
        }
        if (!layout.input.first_level_on_ground || slot.level > 1) && value["maxWeightKg"].is_null()
        {
            return Err(ApiError::Conflict(
                "RACK_MEASUREMENTS_INCOMPLETE",
                "Complétez la charge limite des cases qui seront en hauteur.",
            ));
        }
        if let Some(first) = previous
            && first.level == slot.level
            && (first.depth + 1 != slot.depth
                || (i64::from(slot.x_mm) - i64::from(first.x_mm)) * dx
                    + (i64::from(slot.y_mm) - i64::from(first.y_mm)) * dy
                    <= 0)
        {
            return Err(ApiError::Conflict(
                "RACK_DEPTH_ORDER",
                "Conservez les profondeurs dans l’ordre de P01 vers le fond.",
            ));
        }
        previous = Some(slot);
        occupied.push(bounds);
    }
    Ok(())
}

pub(super) struct Projection {
    pub rows: Vec<Value>,
    pub removed: Vec<String>,
    pub created: usize,
}

/// Le code exact relie l'ancienne case à la nouvelle et non sa place dans le
/// tableau. Changer la profondeur ne change donc pas l'identité du niveau voisin.
pub(super) fn project(
    layout: &Layout,
    before: &Value,
    attested: bool,
    preview: bool,
) -> Result<Projection, ApiError> {
    let active = before["locations"]
        .as_array()
        .ok_or(ApiError::Unavailable)?;
    let retired = before["archivedLocations"]
        .as_array()
        .ok_or(ApiError::Unavailable)?;
    let mut previous = BTreeMap::new();
    for row in active.iter().chain(retired) {
        previous.insert(row["code"].as_str().ok_or(ApiError::Unavailable)?, row);
    }
    let mut rows = layout.locations(preview)?;
    let mut live = BTreeSet::new();
    let mut created = 0;
    for row in &mut rows {
        let code = row["code"]
            .as_str()
            .ok_or(ApiError::Unavailable)?
            .to_owned();
        if let Some(old) = previous.get(code.as_str()) {
            if old["archiveOrigin"] == "UNKNOWN" {
                return Err(AMBIGUOUS);
            }
            row["id"] = old["id"].clone();
            row["version"] = before["version"].clone();
            row["localStatus"] = old
                .get("previousLocalStatus")
                .unwrap_or(&old["localStatus"])
                .clone();
            if row["localStatus"].is_null() {
                return Err(AMBIGUOUS);
            }
            row["palletCode"] = old["palletCode"].clone();
            if old["geometryOverride"] == true {
                for key in [
                    "widthMm",
                    "depthMm",
                    "heightMm",
                    "maxWeightKg",
                    "xMm",
                    "yMm",
                    "zMm",
                    "geometryOverride",
                    "overrideReason",
                ] {
                    row[key] = old[key].clone();
                }
            }
        } else {
            created += 1;
        }
        row["status"] = match layout.input.status.as_deref().unwrap_or("AVAILABLE") {
            "AVAILABLE" if !attested => json!("BLOCKED"),
            "AVAILABLE" if row["localStatus"] == "AVAILABLE" && !row["palletCode"].is_null() => {
                json!("OCCUPIED")
            }
            "AVAILABLE" => row["localStatus"].clone(),
            status => json!(status),
        };
        live.insert(code);
    }
    if rows.iter().any(|v| v["geometryOverride"] == true) {
        check(layout, &rows)?;
    }
    let removed = active
        .iter()
        .filter_map(|row| row["code"].as_str())
        .filter(|code| !live.contains(*code))
        .map(str::to_owned)
        .collect();
    Ok(Projection {
        rows,
        removed,
        created,
    })
}
