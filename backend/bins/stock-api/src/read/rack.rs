//! Je résume la travée scannée sans relire le stock. Les totaux et les cases
//! correspondent donc exactement à la même photographie que la carte des racks.
use crate::ApiError;
use serde_json::{Value, json};
use stock_domain::Mass;

/// Une mesure manquante ou corrompue ne peut pas devenir silencieusement zéro.
fn add(total: Mass, raw: &Value) -> Result<Mass, ApiError> {
    let value = raw
        .as_str()
        .ok_or(ApiError::Unavailable)?
        .parse::<Mass>()
        .map_err(|_| ApiError::Unavailable)?;
    total.checked_add(value).map_err(|_| ApiError::Unavailable)
}

/// Les trois chiffres décimaux du contrat correspondent aux grammes réellement cumulés.
fn kilos(mass: Mass) -> String {
    let grams = mass.as_grams();
    format!("{}.{:03}", grams / 1000, grams % 1000)
}

/// Une case vide réservée reste indisponible. Une case bloquée peut contenir du stock.
pub(super) fn contents(
    code: &str,
    locations: Vec<Value>,
    generated_at: String,
) -> Result<Value, ApiError> {
    let first = locations
        .first()
        .ok_or(ApiError::Missing("RACK_NOT_FOUND"))?;
    let aisle = first["aisle"].as_str().ok_or(ApiError::Unavailable)?;
    let bay = first["bay"].as_u64().ok_or(ApiError::Unavailable)?;
    let mut occupied = 0;
    let mut available = 0;
    let mut blocked = 0;
    let mut inaccessible = 0;
    let mut gross = Mass::default();
    let mut net = Some(Mass::default());
    for location in &locations {
        let body = &location["pallet"];
        if matches!(
            location["status"].as_str(),
            Some("BLOCKED" | "MAINTENANCE" | "DISABLED")
        ) {
            blocked += 1;
        }
        if body.is_null() {
            // Je reprends le même état que la carte, même pour une case vide derrière une palette.
            if location["status"] == "AVAILABLE" && location["isAccessible"] == true {
                available += 1;
            }
            continue;
        }
        occupied += 1;
        if location["isAccessible"] == false {
            inaccessible += 1;
        }
        gross = add(gross, &body["grossWeightKg"])?;
        net = match net {
            Some(total) if !body["netWeightKg"].is_null() => {
                Some(add(total, &body["netWeightKg"])?)
            }
            _ => None,
        };
    }
    Ok(json!({
        "rackCode":code, "label":format!("Rack {aisle}-{bay:02}"), "aisle":aisle, "bay":bay,
        "totalLocations":locations.len(), "occupiedLocations":occupied,
        "emptyLocations":locations.len()-occupied, "availableLocations":available,
        "blockedLocations":blocked, "palletCount":occupied,
        "inaccessiblePalletCount":inaccessible, "totalGrossWeightKg":kilos(gross),
        "totalNetWeightKg":net.map(kilos), "locations":locations, "generatedAt":generated_at
    }))
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Une case vide au fond ne doit pas gonfler les disponibilités d'une travée scannée.
    #[test]
    fn only_reachable_empty_slots_are_available() {
        let rows = vec![
            json!({"aisle":"A","bay":1,"status":"AVAILABLE","isAccessible":true}),
            json!({"aisle":"A","bay":1,"status":"AVAILABLE","isAccessible":false}),
            json!({"aisle":"A","bay":1,"status":"RESERVED","isAccessible":false}),
        ];
        let result = contents("S-Z-A-01", rows, String::new()).ok().unwrap();
        assert_eq!(result["emptyLocations"], 3);
        assert_eq!(result["availableLocations"], 1);
    }

    /// La somme brute reste calculable même si une pesée nette manque au dossier.
    #[test]
    fn missing_net_mass_remains_unknown() {
        let rows = vec![
            json!({"aisle":"A","bay":1,"status":"OCCUPIED","pallet":{"grossWeightKg":"0.501","netWeightKg":"0.200"}}),
            json!({"aisle":"A","bay":1,"status":"BLOCKED","pallet":{"grossWeightKg":"1.499","netWeightKg":null}}),
        ];
        let result = contents("S-Z-A-01", rows, String::new()).ok().unwrap();
        assert!(result["totalNetWeightKg"].is_null());
        assert_eq!(result["totalGrossWeightKg"], "2.000");
        assert_eq!(result["blockedLocations"], 1);
        assert_eq!(result["occupiedLocations"], 2);
    }
}
