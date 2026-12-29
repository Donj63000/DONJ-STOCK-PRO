//! Je lis le format de rack partagé par les deux serveurs. Une ligne ne
//! déclare jamais une attestation. Les mesures doivent être confirmées sur
//! place par un administrateur, même quand les colonnes sont toutes remplies.
use super::{
    ApiError, auth,
    change::Current,
    layout::{Layout, Request},
};
use crate::imports::{
    csv::{Cells, records},
    invalid,
};
use axum::{
    Extension,
    http::{HeaderMap, header},
    response::{IntoResponse, Response},
};
use platform::Context;
use serde_json::{Value, json};
use std::collections::BTreeSet;
use stock_domain::{ScanKind, parse_scan};

const COLUMNS: &[&str] = &[
    "rackCode",
    "siteCode",
    "zoneCode",
    "aisle",
    "bay",
    "status",
    "accessMode",
    "storageCategoryId",
    "maxWeightKg",
    "firstLevelOnGround",
    "levels",
    "depths",
    "locationWidthMm",
    "locationDepthMm",
    "locationHeightMm",
    "locationMaxWeightKg",
    "xOriginMm",
    "yOriginMm",
    "zOriginMm",
    "xStepMm",
    "yStepMm",
    "zStepMm",
    "archivedAt",
    "reason",
];

/// Une valeur provenant d'un tableur ne doit pas être interprétée comme une
/// formule. Le signe négatif n'est autorisé que pour de véritables coordonnées.
fn serialize(value: &Value) -> Result<String, ApiError> {
    match value {
        Value::Null => Ok(String::new()),
        Value::String(s)
            if !s.trim_start().starts_with(['=', '+', '-', '@'])
                && !s.chars().any(char::is_control) =>
        {
            Ok(format!("\"{}\"", s.replace('"', "\"\"")))
        }
        Value::Number(_) | Value::Bool(_) => Ok(value.to_string()),
        _ => Err(ApiError::Conflict(
            "RACK_CSV_INVALID",
            "Vérifiez les données du rack avant de les exporter.",
        )),
    }
}

/// Le tableur contient les cotes générales et non les éventuelles exceptions
/// des cases. L'export métier complet conserve aussi ces mesures particulières.
pub(super) async fn export(
    Extension(ctx): Extension<Context>,
    headers: HeaderMap,
) -> Result<Response, ApiError> {
    let actor = auth::user(&ctx, &headers, false).await?;
    if actor.role != "ADMIN" {
        return Err(ApiError::Forbidden);
    }
    let rows=sqlx::query_scalar::<_,Value>(r#"SELECT r.geometry_defaults || jsonb_build_object(
        'rackCode',r.code,'siteCode',s.code,'zoneCode',z.code,'aisle',split_part(r.code,'-',3),
        'bay',split_part(r.code,'-',4)::int,'accessMode',r.mode,'status',r.editor_status,
        'storageCategoryId',r.category_id,'maxWeightKg',trim_scale(r.limit_g::numeric/1000)::text,
        'firstLevelOnGround',r.ground,'reason','Import CSV racks',
        'archivedAt',to_char(r.archived_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'))
        FROM public.racks r JOIN public.sites s ON s.id=r.site_id JOIN public.zones z ON z.id=r.zone_id
        ORDER BY r.code LIMIT 25001"#).fetch_all(&ctx.db).await?;
    if rows.len() > 25_000 {
        return Err(ApiError::Conflict(
            "RACK_CSV_TOO_LARGE",
            "Plus de 25 000 racks. Demandez l’export métier intégral à l’administrateur.",
        ));
    }
    let mut csv = COLUMNS.join(";");
    for row in rows {
        if COLUMNS.iter().any(|key| row.get(key).is_none()) {
            return Err(ApiError::Conflict(
                "RACK_GEOMETRY_CONFIGURATION_REQUIRED",
                "Des cotes générales manquent. Complétez la géométrie avant l’export.",
            ));
        }
        let fields = COLUMNS
            .iter()
            .map(|name| serialize(&row[name]))
            .collect::<Result<Vec<_>, _>>()?;
        csv.push_str("\r\n");
        csv.push_str(&fields.join(";"));
    }
    Ok((
        [
            (header::CONTENT_TYPE, "text/csv; charset=utf-8"),
            (
                header::CONTENT_DISPOSITION,
                "attachment; filename=\"donj-stock-pro-racks.csv\"",
            ),
        ],
        csv,
    )
        .into_response())
}

/// La taille, le nombre de lignes, les guillemets et le séparateur suivent
/// exactement les règles de lecture des autres reprises de stock.
pub(super) fn parse(text: &str) -> Result<Vec<Option<Cells>>, ApiError> {
    let mut rows = records(text)?.into_iter();
    let header = rows.next().ok_or(ApiError::Invalid)?;
    let fields = header.iter().collect::<BTreeSet<_>>();
    if fields.len() != header.len() || header.iter().any(|key| !COLUMNS.contains(&key.as_str())) {
        return Err(invalid(
            "Le fichier de racks contient un en-tête inconnu, vide ou répété.",
        ));
    }
    Ok(rows
        .map(|row| (row.len() == header.len()).then(|| header.iter().cloned().zip(row).collect()))
        .collect())
}

pub(super) fn field<'a>(row: &'a Cells, key: &str) -> &'a str {
    row.get(key).map(String::as_str).unwrap_or_default()
}

/// Si deux représentations de l'adresse sont présentes, elles doivent désigner
/// exactement la même travée. Le code seul est également utilisable.
pub(super) fn address(row: &Cells) -> Result<String, ApiError> {
    let explicit = field(row, "rackCode").to_ascii_uppercase();
    let code = if explicit.is_empty() {
        let bay = field(row, "bay")
            .parse::<u8>()
            .map_err(|_| invalid("Vérifiez le numéro de travée."))?;
        format!(
            "{}-{}-{}-{bay:02}",
            field(row, "siteCode"),
            field(row, "zoneCode"),
            field(row, "aisle")
        )
        .to_ascii_uppercase()
    } else {
        explicit
    };
    let scan = parse_scan(&code)
        .map_err(|_| invalid("Vérifiez le site, la zone, l’allée et le numéro de rack."))?;
    if scan.kind != ScanKind::Rack || scan.code != code {
        return Err(invalid("Indiquez une adresse complète de rack."));
    }
    for (key, value) in ["siteCode", "zoneCode", "aisle", "bay"]
        .into_iter()
        .zip(code.split('-'))
    {
        let raw = field(row, key);
        if raw.is_empty() {
            continue;
        }
        let matches = if key == "bay" {
            raw.parse::<u8>().ok() == value.parse().ok()
        } else {
            raw.eq_ignore_ascii_case(value)
        };
        if !matches {
            return Err(invalid(
                "Le code du rack contredit une colonne de son adresse.",
            ));
        }
    }
    Ok(code)
}

/// Je préserve les pas et affectations omis d'une travée existante. Une
/// ancienne ligne exportée avec une date d'archive n'autorise pas de remise
/// en service silencieuse par simple réimport du fichier.
pub(super) fn layout(
    row: &Cells,
    code: &str,
    old: Option<&Current>,
    reason: &str,
) -> Result<Layout, ApiError> {
    if !field(row, "archivedAt").is_empty() {
        return Err(invalid(
            "Ligne archivée. Retirez-la ou effacez sa date et vérifiez son état pour demander sa restauration.",
        ));
    }
    let mut data = if let Some(current) = old {
        current.configuration()?
    } else {
        json!({"status":"AVAILABLE"})
    };
    for (key, value) in ["siteCode", "zoneCode", "aisle", "bay"]
        .into_iter()
        .zip(code.split('-'))
    {
        data[key] = if key == "bay" {
            json!(value.parse::<u8>().map_err(|_| ApiError::Invalid)?)
        } else {
            json!(value)
        };
    }
    for key in [
        "levels",
        "depths",
        "locationWidthMm",
        "locationDepthMm",
        "locationHeightMm",
        "xOriginMm",
        "yOriginMm",
        "zOriginMm",
        "xStepMm",
        "yStepMm",
        "zStepMm",
    ] {
        let raw = field(row, key);
        if raw.is_empty() && (key.ends_with("StepMm") || key.ends_with("OriginMm")) {
            continue;
        }
        data[key] = json!(raw.parse::<i32>().map_err(|_| invalid(
            "Vérifiez les niveaux, profondeurs, dimensions et coordonnées en millimètres entiers."
        ))?);
    }
    for key in ["maxWeightKg", "locationMaxWeightKg", "storageCategoryId"] {
        if let Some(raw) = row.get(key) {
            data[key] = if raw.is_empty() {
                Value::Null
            } else if key == "storageCategoryId" {
                json!(raw)
            } else {
                json!(raw.replace(',', "."))
            };
        }
    }
    if !field(row, "status").is_empty() {
        data["status"] = json!(field(row, "status"));
    }
    data["accessMode"] = json!(field(row, "accessMode"));
    data["firstLevelOnGround"] = json!(match field(row, "firstLevelOnGround") {
        "true" => true,
        "false" => false,
        _ =>
            return Err(invalid(
                "Indiquez explicitement true ou false pour le premier niveau au sol."
            )),
    });
    data["reason"] = json!(
        row.get("reason")
            .map(String::as_str)
            .filter(|s| !s.is_empty())
            .unwrap_or(reason)
    );
    let input = serde_json::from_value::<Request>(data)
        .map_err(|_| invalid("Vérifiez les nombres, la catégorie et la mécanique du rack."))?;
    input.validate()
}

#[cfg(test)]
mod tests {
    use super::*;
    /// Les codes sont conservés sans perte des zéros initiaux. Je vérifie
    /// les cas qui pourraient choisir la mauvaise allée ou tromper le tableur.
    #[test]
    fn addresses_and_numbers() {
        let row = |raw: &str| parse(raw).ok().unwrap().remove(0).unwrap();
        let data = row("rackCode;bay;zoneCode\nnord-stock-a-03;3;stock");
        assert_eq!(address(&data).ok().as_deref(), Some("NORD-STOCK-A-03"));
        assert!(address(&row("rackCode;aisle\nNORD-STOCK-A-03;B")).is_err());
        assert!(parse("rackCode;bay;bay\nNORD-STOCK-A-03;3;3").is_err());
        assert!(parse("rackCode;inconnu\n???;x").is_err());
        assert!(serialize(&json!(" =2+2")).is_err());
        assert_eq!(serialize(&json!(-1301)).ok().as_deref(), Some("-1301"));
    }
}
