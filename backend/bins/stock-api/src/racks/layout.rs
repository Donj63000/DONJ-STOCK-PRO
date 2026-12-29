//! Je transforme le formulaire d'une travée en grille de cases physiques.
//! Le serveur calcule les mêmes adresses et limites pour l'aperçu et la création.
//! Les mesures de charge restent indépendantes du placement visuel du rack.

use super::ApiError;
use serde::Deserialize;
use serde_json::{Value, json};
use stock_domain::{
    AccessMode, Bounds, DimensionsMm, Geometry, Mass, PointMm, Position, ScanKind, parse_scan,
};
use uuid::Uuid;

/// Une confirmation de mesures apporte uniquement la source du relevé.
/// L'identité et la date seront celles de la transaction authentifiée.
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Attestation {
    pub source: String,
}

/// Je ne déduis jamais la présence d'un niveau au sol de son seul numéro.
#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub(super) struct Request {
    pub site_code: String,
    pub zone_code: String,
    pub aisle: String,
    pub bay: u8,
    pub first_level_on_ground: bool,
    pub levels: u8,
    pub depths: u8,
    pub access_mode: String,
    pub status: Option<String>,
    pub storage_category_id: Option<Uuid>,
    pub max_weight_kg: Option<String>,
    pub location_width_mm: u32,
    pub location_depth_mm: u32,
    pub location_height_mm: u32,
    location_max_weight_kg: Option<String>,
    x_origin_mm: Option<i32>,
    y_origin_mm: Option<i32>,
    z_origin_mm: Option<i32>,
    x_step_mm: Option<i32>,
    y_step_mm: Option<i32>,
    z_step_mm: Option<i32>,
    pub measurement_attestation: Option<Attestation>,
    pub reason: Option<String>,
}

/// Les deux capacités sont exprimées en grammes pour les contraintes PostgreSQL.
pub(super) struct Layout {
    pub input: Request,
    pub code: String,
    pub bounds: Bounds,
    pub defaults: Value,
    pub automatic_coordinates: bool,
    pub rack_limit: Option<i64>,
    pub location_limit: Option<i64>,
    geometry: Geometry,
}

/// Le même parseur que la réception refuse les flottants et l'arrondi d'une mesure.
pub(super) fn limit(value: &mut Option<String>) -> Result<Option<i64>, ApiError> {
    let Some(raw) = value else { return Ok(None) };
    let mass: Mass = raw.parse().map_err(|_| ApiError::Invalid)?;
    if !(1..=999_999_999_999).contains(&mass.as_grams()) {
        return Err(ApiError::Invalid);
    }
    *raw = mass.to_string();
    Ok(Some(mass.as_grams() as i64))
}

/// Les libellés de justification sont relus dans l'historique par les responsables.
pub(super) fn justification(value: &mut String, min: usize) -> Result<(), ApiError> {
    if value.chars().any(char::is_control)
        || !(min..=240).contains(&value.trim().encode_utf16().count())
    {
        return Err(ApiError::Invalid);
    }
    *value = value.trim().to_owned();
    Ok(())
}

impl Request {
    /// L'adresse doit pouvoir être relue telle quelle par le scanner. Un code de
    /// segment contenant un séparateur changerait l'identité de la travée.
    fn address(&mut self) -> Result<String, ApiError> {
        for field in [&mut self.site_code, &mut self.zone_code, &mut self.aisle] {
            *field = field.trim().to_ascii_uppercase();
        }
        let code = format!(
            "{}-{}-{}-{:02}",
            self.site_code, self.zone_code, self.aisle, self.bay
        );
        let scan = parse_scan(&code).map_err(|_| ApiError::Invalid)?;
        if scan.kind != ScanKind::Rack || scan.code != code {
            return Err(ApiError::Invalid);
        }
        Ok(code)
    }

    /// Une coordonnée absente reprend le pas proposé par l'éditeur existant.
    /// Je signale ce choix pour ne pas le présenter comme une mesure de terrain.
    fn placement(&self) -> (Geometry, bool) {
        let automatic = [
            self.x_origin_mm,
            self.y_origin_mm,
            self.z_origin_mm,
            self.x_step_mm,
            self.y_step_mm,
            self.z_step_mm,
        ]
        .contains(&None);
        let geometry = Geometry {
            origin: PointMm {
                x: self.x_origin_mm.unwrap_or(i32::from(self.bay) * 1400),
                y: self.y_origin_mm.unwrap_or(0),
                z: self.z_origin_mm.unwrap_or(0),
            },
            step: PointMm {
                x: self.x_step_mm.unwrap_or(0),
                y: self.y_step_mm.unwrap_or(1300),
                z: self.z_step_mm.unwrap_or(1800),
            },
        };
        (geometry, automatic)
    }

    /// Une admission sur lisses exige deux capacités. Le poids total du rack peut
    /// rester à compléter dans un brouillon non attesté, qui interdit les admissions.
    pub fn validate(mut self) -> Result<Layout, ApiError> {
        let code = self.address()?;
        self.access_mode
            .parse::<AccessMode>()
            .map_err(|_| ApiError::Invalid)?;
        if self.storage_category_id.is_some_and(|id| id.is_nil()) {
            return Err(ApiError::Invalid);
        }
        match self.status.as_deref() {
            None | Some("AVAILABLE" | "BLOCKED" | "MAINTENANCE" | "RESERVED" | "DISABLED") => {}
            _ => return Err(ApiError::Invalid),
        }
        if let Some(reason) = &mut self.reason {
            justification(reason, 0)?;
        }
        self.reason = self.reason.filter(|s| !s.is_empty());
        if let Some(proof) = &mut self.measurement_attestation {
            justification(&mut proof.source, 3)?;
        }
        let rack_limit = limit(&mut self.max_weight_kg)?;
        let location_limit = limit(&mut self.location_max_weight_kg)?;
        if (!self.first_level_on_ground || self.levels > 1)
            && (location_limit.is_none()
                || (self.measurement_attestation.is_some() && rack_limit.is_none()))
        {
            return Err(ApiError::Invalid);
        }
        let (geometry, automatic_coordinates) = self.placement();
        let size = DimensionsMm {
            width: self.location_width_mm,
            depth: self.location_depth_mm,
            height: self.location_height_mm,
        };
        // Je distingue les valeurs hors limites d'un pas qui superpose deux cases.
        geometry
            .coordinates(Position {
                level: self.levels,
                depth: self.depths,
            })
            .map_err(|_| ApiError::Invalid)?;
        let bounds = geometry
            .grid_bounds(self.levels, self.depths, size)
            .map_err(|error| match error {
                stock_domain::DomainError::InvalidGeometry => ApiError::Conflict(
                    "RACK_GEOMETRY_COLLISION",
                    "Le pas de la travée superpose plusieurs emplacements.",
                ),
                _ => ApiError::Invalid,
            })?;
        let defaults = json!({
            "levels":self.levels,"depths":self.depths,"locationWidthMm":size.width,"locationDepthMm":size.depth,
            "locationHeightMm":size.height,"locationMaxWeightKg":self.location_max_weight_kg,
            "xOriginMm":geometry.origin.x,"yOriginMm":geometry.origin.y,"zOriginMm":geometry.origin.z,
            "xStepMm":geometry.step.x,"yStepMm":geometry.step.y,"zStepMm":geometry.step.z
        });
        Ok(Layout {
            input: self,
            code,
            bounds,
            defaults,
            automatic_coordinates,
            rack_limit,
            location_limit,
            geometry,
        })
    }
}

impl Layout {
    /// Les identifiants d'aperçu ne peuvent pas être confondus avec ceux de la base.
    /// Les positions réelles sont générées une seule fois puis lues par l'insertion groupée.
    pub fn locations(&self, preview: bool) -> Result<Vec<Value>, ApiError> {
        let r = &self.input;
        let effective = if r.status.as_deref().is_some_and(|s| s != "AVAILABLE") {
            r.status.as_deref().unwrap_or("BLOCKED")
        } else if r.measurement_attestation.is_none() {
            "BLOCKED"
        } else {
            "AVAILABLE"
        };
        let mut rows = Vec::with_capacity(usize::from(r.levels) * usize::from(r.depths));
        for level in 1..=r.levels {
            for depth in 1..=r.depths {
                let center = self
                    .geometry
                    .coordinates(Position { level, depth })
                    .map_err(|_| ApiError::Invalid)?;
                let code = format!("{}-N{level}-P{depth:02}", self.code);
                let id = if preview {
                    format!("preview-{code}")
                } else {
                    Uuid::new_v4().to_string()
                };
                rows.push(json!({
                    "id":id,"version":if preview {0}else{1},"code":code,
                    "localStatus":"AVAILABLE","status":effective,"level":level,"depth":depth,
                    "isGroundLevel":r.first_level_on_ground && level==1,
                    "widthMm":r.location_width_mm,"depthMm":r.location_depth_mm,"heightMm":r.location_height_mm,
                    "maxWeightKg":r.location_max_weight_kg,"xMm":center.x,"yMm":center.y,"zMm":center.z,
                    "zReference":"CENTER","palletCode":null,"geometryOverride":false,"overrideReason":null
                }));
            }
        }
        Ok(rows)
    }
}
