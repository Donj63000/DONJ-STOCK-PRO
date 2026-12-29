//! Je limite les formats, les planches et les contrôles au contrat de l'écran.
//! Le client ne choisit jamais l'auteur, le contenu imprimé ou l'état initial.

use super::{Error, Result};
use serde::Deserialize;
use serde_json::{Map, Value};
use std::collections::{HashMap, HashSet};

/// Le texte d'audit reste lisible et ne peut pas renfermer des commandes d'imprimante.
fn text(value: Option<String>, max: usize) -> Result<Option<String>> {
    let Some(value) = value else { return Ok(None) };
    let value = value.trim();
    if value.encode_utf16().count() > max || value.chars().any(char::is_control) {
        return Err(Error::invalid());
    }
    Ok((!value.is_empty()).then(|| value.to_owned()))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Settings {
    template: Option<String>,
    code_format: Option<String>,
    size_preset: Option<String>,
    width_mm: Option<f64>,
    height_mm: Option<f64>,
    printer_name: Option<String>,
    reason: Option<String>,
}

pub(super) struct Format {
    pub template: String,
    pub format: String,
    pub preset: String,
    pub width: i16,
    pub height: i16,
    pub printer: Option<String>,
    pub reason: Option<String>,
}

/// Les dimensions libres doivent pouvoir être relues sans changer leur valeur.
fn hundredths(raw: Option<f64>, low: f64, high: f64) -> Result<i16> {
    let value = raw.ok_or_else(Error::invalid)?;
    let scaled = (value * 100.).round();
    if !(low..=high).contains(&value) || scaled / 100. != value {
        return Err(Error::invalid());
    }
    Ok(scaled as i16)
}

/// Les formats prédéfinis ne permettent aucune substitution des dimensions.
/// Une étiquette trop petite est refusée avant la création de la demande.
pub(super) fn format(kind: &str, fields: Map<String, Value>) -> Result<Format> {
    let sized = fields.contains_key("widthMm") || fields.contains_key("heightMm");
    let raw: Settings =
        serde_json::from_value(Value::Object(fields)).map_err(|_| Error::invalid())?;
    let template = raw.template.unwrap_or_else(|| "GENERAL".into());
    let format = raw.code_format.unwrap_or_else(|| "QR_AND_BARCODE".into());
    let preset = raw.size_preset.unwrap_or_else(|| "STANDARD_90X50".into());
    if (template != "GENERAL" && template != kind) || (preset != "CUSTOM" && sized) {
        return Err(Error::invalid());
    }
    let (width, height) = match preset.as_str() {
        "STANDARD_90X50" => (9000, 5000),
        "COMPACT_60X40" => (6000, 4000),
        "LARGE_100X60" => (10000, 6000),
        "CUSTOM" => (
            hundredths(raw.width_mm, 30., 150.)?,
            hundredths(raw.height_mm, 20., 210.)?,
        ),
        _ => return Err(Error::invalid()),
    };
    let (min_w, min_h) = match format.as_str() {
        "QR_AND_BARCODE" => (6000, 4000),
        "QR_ONLY" => (3500, 3500),
        "BARCODE_ONLY" => (5000, 2500),
        _ => return Err(Error::invalid()),
    };
    if width < min_w || height < min_h {
        return Err(Error::invalid());
    }
    Ok(Format {
        template,
        format,
        preset,
        width,
        height,
        printer: text(raw.printer_name, 80)?,
        reason: text(raw.reason, 240)?,
    })
}

/// Une plage est développée en adresses complètes. La transaction vérifiera ensuite
/// l'existence de chacune de ces cases avant de publier la planche.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Range {
    site_code: String,
    zone_code: String,
    aisle: String,
    bay_from: u8,
    bay_to: u8,
    levels: Vec<u8>,
    depths: Vec<u8>,
    #[serde(flatten)]
    format: Map<String, Value>,
}

/// Le rangement de la planche suit l'ordre travée, niveau, profondeur de l'interface.
pub(super) fn batch(fields: Map<String, Value>) -> Result<(Format, Vec<String>)> {
    let mut raw: Range =
        serde_json::from_value(Value::Object(fields)).map_err(|_| Error::invalid())?;
    for (segment, limit) in [
        (&mut raw.site_code, 32),
        (&mut raw.zone_code, 32),
        (&mut raw.aisle, 12),
    ] {
        *segment = segment.trim().to_ascii_uppercase();
        if !(1..=limit).contains(&segment.len())
            || !segment.bytes().all(|c| c.is_ascii_alphanumeric())
        {
            return Err(Error::invalid());
        }
    }
    for (list, max) in [(&mut raw.levels, 20), (&mut raw.depths, 30)] {
        list.sort_unstable();
        if list.is_empty()
            || list.iter().any(|i| !(1..=max).contains(i))
            || list.windows(2).any(|p| p[0] == p[1])
        {
            return Err(Error::invalid());
        }
    }
    if raw.bay_from == 0
        || raw.bay_from > raw.bay_to
        || raw.bay_to > 99
        || usize::from(raw.bay_to - raw.bay_from + 1) * raw.levels.len() * raw.depths.len() > 120
    {
        return Err(Error::invalid());
    }
    let mut codes = Vec::new();
    for bay in raw.bay_from..=raw.bay_to {
        for level in &raw.levels {
            for depth in &raw.depths {
                codes.push(format!(
                    "{}-{}-{}-{bay:02}-N{level}-P{depth:02}",
                    raw.site_code, raw.zone_code, raw.aisle
                ));
            }
        }
    }
    Ok((format("LOCATION", raw.format)?, codes))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Check {
    job_id: String,
    verified_code: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Confirmation {
    status: Option<String>,
    reason: Option<String>,
    verified_code: Option<String>,
    job_ids: Option<Vec<String>>,
    verified_codes: Option<Vec<Check>>,
}

pub(super) struct Decision {
    pub status: String,
    pub reason: Option<String>,
    pub ids: Vec<i64>,
    pub scans: HashMap<i64, String>,
    pub single: Option<String>,
}

/// Le numéro de la demande est une chaîne décimale, même au-delà de la précision
/// des nombres JavaScript. Deux représentations du même numéro sont interdites.
pub(super) fn id(raw: &str) -> Result<i64> {
    let id = raw.parse::<i64>().map_err(|_| Error::invalid())?;
    if id <= 0 || id.to_string() != raw {
        return Err(Error::invalid());
    }
    Ok(id)
}

/// Toute panne ou annulation exige une explication. Chaque contrôle de planche
/// désigne une seule demande de cette sélection et ne peut pas la remplacer.
pub(super) fn decision(fields: Map<String, Value>, batch: bool) -> Result<Decision> {
    if (batch && fields.contains_key("verifiedCode"))
        || (!batch && (fields.contains_key("jobIds") || fields.contains_key("verifiedCodes")))
    {
        return Err(Error::invalid());
    }
    let input: Confirmation =
        serde_json::from_value(Value::Object(fields)).map_err(|_| Error::invalid())?;
    let status = input.status.unwrap_or_else(|| "PRINTED".into());
    let reason = text(input.reason, 240)?;
    let single = text(input.verified_code, 240)?;
    match status.as_str() {
        "FAILED" | "CANCELLED" if reason.is_some() => (),
        "PRINTED" if batch || single.is_some() => (),
        _ => return Err(Error::invalid()),
    }
    let mut ids = Vec::new();
    let mut unique = HashSet::new();
    let mut scans = HashMap::new();
    if batch {
        let jobs = input.job_ids.ok_or_else(Error::invalid)?;
        if !(1..=120).contains(&jobs.len()) {
            return Err(Error::invalid());
        }
        for job in jobs {
            let key = id(&job)?;
            if !unique.insert(key) {
                return Err(Error::invalid());
            }
            ids.push(key);
        }
        for item in input.verified_codes.unwrap_or_default() {
            let key = id(&item.job_id)?;
            let scan = text(Some(item.verified_code), 240)?.ok_or_else(Error::invalid)?;
            if !unique.contains(&key) || scans.insert(key, scan).is_some() {
                return Err(Error::invalid());
            }
        }
    }
    Ok(Decision {
        status,
        reason,
        ids,
        scans,
        single,
    })
}
