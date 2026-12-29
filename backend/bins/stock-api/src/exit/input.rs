//! Je normalise les critères avant la requête et avant la confirmation. Cela
//! empêche une modification silencieuse du site, d'une date ou de la quantité.
use crate::{ApiError, operations::text};
use serde::Deserialize;
use serde_json::{Value, json};
use sqlx::types::chrono::NaiveDate;
use std::collections::BTreeSet;
use uuid::Uuid;

#[derive(Clone, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub(super) struct Input {
    pub site_id: Option<Uuid>,
    pub zone_id: Option<Uuid>,
    pub product_id: Uuid,
    pub storage_category_id: Option<Uuid>,
    #[serde(default)]
    pub pallet_characteristic_ids: Vec<Uuid>,
    pub aisle: Option<String>,
    pub lot_number: Option<String>,
    pub target_quantity: Option<serde_json::Number>,
    pub dlc_preference: Option<String>,
    pub optimization_mode: Option<String>,
    pub target_dlc: Option<String>,
    pub dlc_from: Option<String>,
    pub dlc_to: Option<String>,
    pub max_dlc_delta_days: Option<u16>,
    pub max_dlc_delta_years: Option<f64>,
    pub max_alternatives: Option<u8>,
}
#[derive(Clone)]
pub(super) struct Criteria {
    pub raw: Input,
    pub site: Uuid,
    pub request: Value,
    pub target: Option<i64>,
    pub from: Option<NaiveDate>,
    pub until: Option<NaiveDate>,
    pub date: Option<NaiveDate>,
    pub preference: String,
    pub mode: String,
    pub days: i32,
    pub alternatives: usize,
}

/// Le formulaire GET peut répéter les caractéristiques, jamais les autres clés.
pub(super) fn query(raw: &str) -> Result<Input, ApiError> {
    if raw.len() > 4096 {
        return Err(ApiError::Invalid);
    }
    let mut values = json!({});
    let mut traits = Vec::new();
    for (key, value) in form_urlencoded::parse(raw.as_bytes()) {
        if key == "palletCharacteristicIds" {
            traits.push(value.into_owned());
            continue;
        }
        if values.get(key.as_ref()).is_some() {
            return Err(ApiError::Invalid);
        }
        values[key.as_ref()] = match key.as_ref() {
            "targetQuantity" | "maxDlcDeltaYears" | "maxDlcDeltaDays" | "maxAlternatives" => json!(
                value
                    .parse::<serde_json::Number>()
                    .map_err(|_| ApiError::Invalid)?
            ),
            _ => json!(value),
        };
    }
    values["palletCharacteristicIds"] = json!(traits);
    serde_json::from_value(values).map_err(|_| ApiError::Invalid)
}

/// Une quantité ne passe jamais par un arrondi de kilogrammes. Je lis les
/// trois décimales du nombre reçu, y compris les zéros significatifs.
pub(super) fn milli(value: &str) -> Result<i64, ApiError> {
    let (whole, frac) = value.split_once('.').unwrap_or((value, ""));
    if frac.len() > 3
        || !frac.bytes().all(|c| c.is_ascii_digit())
        || !whole.bytes().all(|c| c.is_ascii_digit())
    {
        return Err(ApiError::Invalid);
    }
    let n = format!("{}{:0<3}", whole, frac)
        .parse::<i64>()
        .map_err(|_| ApiError::Invalid)?;
    if !(1..=999_999_999_999).contains(&n) {
        return Err(ApiError::Invalid);
    }
    Ok(n)
}

/// L'API présente des nombres décimaux. La sélection conserve les millièmes.
pub(super) fn amount(n: i64) -> Value {
    if n % 1000 == 0 {
        json!(n / 1000)
    } else {
        json!(n as f64 / 1000.0)
    }
}
fn date(raw: &Option<String>) -> Result<Option<NaiveDate>, ApiError> {
    raw.as_ref()
        .map(|s| {
            if s.len() != 10 || s.starts_with("0000") {
                return Err(ApiError::Invalid);
            }
            NaiveDate::parse_from_str(s, "%Y-%m-%d").map_err(|_| ApiError::Invalid)
        })
        .transpose()
}

impl Input {
    /// La version canonique renvoyée par le serveur sert de preuve au moment de
    /// confirmer. Je préserve les années calendaires pour les années bissextiles.
    pub fn checked(mut self, site: Uuid) -> Result<Criteria, ApiError> {
        let target = self
            .target_quantity
            .as_ref()
            .map(|v| milli(&v.to_string()))
            .transpose()?;
        let (from, until, wanted) = (
            date(&self.dlc_from)?,
            date(&self.dlc_to)?,
            date(&self.target_dlc)?,
        );
        let preference = self.dlc_preference.as_deref().unwrap_or("FEFO").to_owned();
        let mode = self
            .optimization_mode
            .as_deref()
            .unwrap_or("BALANCED")
            .to_owned();
        let years = self.max_dlc_delta_years;
        let days = self
            .max_dlc_delta_days
            .map(i32::from)
            .unwrap_or_else(|| (years.unwrap_or(2.0) * 365.).round() as i32);
        let alternatives = self.max_alternatives.unwrap_or(5) as usize;
        if self.site_id.is_some_and(|s| s != site)
            || from.zip(until).is_some_and(|(a, b)| a > b)
            || !matches!(
                preference.as_str(),
                "FEFO"
                    | "SHORTEST_DLC"
                    | "LONGEST_DLC"
                    | "TARGET_DATE"
                    | "DATE_WINDOW"
                    | "IGNORE_DLC"
            )
            || !matches!(
                mode.as_str(),
                "BALANCED" | "DLC_PRIORITY" | "ACCESS_FIRST" | "FEFO_STRICT"
            )
            || (mode == "FEFO_STRICT"
                && matches!(preference.as_str(), "IGNORE_DLC" | "LONGEST_DLC"))
            || (preference == "TARGET_DATE" && wanted.is_none())
            || (preference == "DATE_WINDOW" && from.is_none() && until.is_none())
            || alternatives > 20
            || days > 3650
            || years.is_some_and(|y| !(0.0..=10.).contains(&y) || self.max_dlc_delta_days.is_some())
            || self.pallet_characteristic_ids.len() > 10
            || self
                .pallet_characteristic_ids
                .iter()
                .collect::<BTreeSet<_>>()
                .len()
                != self.pallet_characteristic_ids.len()
        {
            return Err(ApiError::Invalid);
        }
        let mut request = json!({"siteId":site,"productId":self.product_id,"dlcPreference":preference,
        "optimizationMode":mode,"maxAlternatives":alternatives});
        if let Some(q) = target {
            request["targetQuantity"] = amount(q);
        }
        if let Some(y) = years {
            request["maxDlcDeltaYears"] = json!(y);
        } else {
            request["maxDlcDeltaDays"] = json!(days);
        }
        if let Some(v) = self.zone_id {
            request["zoneId"] = json!(v);
        }
        if let Some(v) = self.storage_category_id {
            request["storageCategoryId"] = json!(v);
        }
        if !self.pallet_characteristic_ids.is_empty() {
            self.pallet_characteristic_ids.sort();
            request["palletCharacteristicIds"] = json!(self.pallet_characteristic_ids);
        }
        if let Some(v) = &mut self.aisle {
            if v.len() > 12 || v.is_empty() || !v.bytes().all(|b| b.is_ascii_alphanumeric()) {
                return Err(ApiError::Invalid);
            }
            v.make_ascii_uppercase();
            request["aisle"] = json!(v);
        }
        if let Some(v) = &mut self.lot_number {
            *v = text(v, 1, 64)?.to_owned();
            request["lotNumber"] = json!(v);
        }
        for (key, val) in [("dlcFrom", from), ("dlcTo", until), ("targetDlc", wanted)] {
            if let Some(d) = val {
                request[key] = json!(d.to_string());
            }
        }
        Ok(Criteria {
            raw: self,
            site,
            request,
            target,
            from,
            until,
            date: wanted,
            preference,
            mode,
            days,
            alternatives,
        })
    }
}
