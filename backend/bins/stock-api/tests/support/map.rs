//! Je contrôle le contrat de lecture de la carte depuis le vrai routeur de recette.
//! Ce contrôle se place juste après la connexion, avant tout déplacement des palettes
//! fictives. Il n'écrit ni données d'exemple supplémentaires ni paramètres de production.
use axum::{
    Router,
    body::{Body, to_bytes},
    http::Request,
};
use serde_json::{Value, json};
use tower::ServiceExt;
use uuid::Uuid;

const PATH: &str = "/storage-locations/rack-map";
const CURSOR: &str = "/storage-locations/rack-map/cursor";

/// Le second poste ne reçoit qu'une heure de vérification et un identifiant
/// opaque. Aucune donnée de palette ou de compte ne voyage sur cette sonde.
pub async fn read_cursor(app: &Router, cookie: &str) -> String {
    let response = get(app, CURSOR, Some(cookie), 200).await;
    assert_eq!(response.as_object().unwrap().len(), 2);
    assert!(response["checkedAt"].as_str().unwrap().ends_with('Z'));
    let token = response["cursor"].as_str().unwrap();
    assert_eq!(token.len(), 64);
    assert!(token.bytes().all(|c| c.is_ascii_hexdigit()));
    token.to_owned()
}

/// Le navigateur présente uniquement ses cookies sur ce GET. Le serveur doit aussi
/// protéger les réponses contre la mise en cache sur un terminal partagé.
async fn get(app: &Router, path: &str, cookie: Option<&str>, expected: u16) -> Value {
    let mut request = Request::get(path);
    if let Some(value) = cookie {
        request = request.header("cookie", value);
    }
    let response = app
        .clone()
        .oneshot(request.body(Body::empty()).unwrap())
        .await
        .unwrap();
    assert_eq!(response.status().as_u16(), expected, "{path}");
    assert_eq!(response.headers()["cache-control"], "no-store");
    let bytes = to_bytes(response.into_body(), 256 * 1024).await.unwrap();
    serde_json::from_slice(&bytes).unwrap()
}

/// Je retrouve les cases par leur adresse complète, jamais par un indice de tableau.
fn location<'a>(map: &'a Value, code: &str) -> &'a Value {
    map["locations"]
        .as_array()
        .unwrap()
        .iter()
        .find(|row| row["code"] == code)
        .expect("Adresse de la palette d'essai absente")
}

/// Les deux travées occupent une même zone. Leurs règles d'accès, leurs coordonnées
/// et leurs contenus permettent de détecter les confusions entre allées ou niveaux.
pub async fn check_projection(app: &Router, cookie: &str) {
    let denied = get(app, PATH, None, 401).await;
    assert_eq!(denied["code"], "AUTH_REQUIRED");
    let full = get(app, PATH, Some(cookie), 200).await;
    assert_eq!(get(app, CURSOR, None, 401).await["code"], "AUTH_REQUIRED");
    get(app, &format!("{CURSOR}?site=autre"), Some(cookie), 400).await;
    assert_eq!(full["cursor"], read_cursor(app, cookie).await);
    assert_eq!(full["locations"].as_array().unwrap().len(), 16);
    assert_eq!(full["stats"]["totalLocations"], 16);
    assert_eq!(full["stats"]["occupiedLocations"], 6);
    assert_eq!(full["stats"]["palletCount"], 6);
    assert_eq!(full["stats"]["availableLocations"], 10);
    assert_eq!(full["stats"]["blockedLocations"], 0);
    assert_eq!(full["stats"]["byFormat"], json!({"UNKNOWN":6}));
    assert_eq!(full["options"]["aisles"], json!(["A1", "B1"]));
    assert!(full["generatedAt"].as_str().unwrap().ends_with('Z'));

    let first = location(&full, "DEPOT-RESERVE-A1-01-N1-P01");
    assert_eq!(first["status"], "OCCUPIED");
    assert_eq!(first["isGroundLevel"], false);
    assert_eq!(first["rackAccessMode"], "FREE");
    assert_eq!(first["isAccessible"], true);
    assert_eq!(first["isPathClear"], true);
    assert_eq!(first["xMm"], 1000);
    assert_eq!(first["yMm"], 500);
    assert_eq!(first["zMm"], 1000);
    // Le navigateur doit connaître la convention pour chaque case, y compris les cases vides.
    assert!(
        full["locations"]
            .as_array()
            .unwrap()
            .iter()
            .all(|slot| slot["zReference"] == "CENTER")
    );
    assert_eq!(first["widthMm"], 1300);
    assert_eq!(first["depthMm"], 1000);
    assert_eq!(first["heightMm"], 1800);
    assert_eq!(first["maxWeightKg"], "800.000");
    let pallet = &first["pallet"];
    assert_eq!(pallet["code"], "PAL-2026-000001");
    assert_eq!(pallet["grossWeightKg"], "218.000");
    assert_eq!(pallet["netWeightKg"], "200.000");
    let line = &pallet["items"][0];
    assert_eq!(line["quantity"], "800.000");
    assert_eq!(line["unitLabel"], "pièce");
    assert_eq!(line["productReference"], "CARTON-40");
    assert_eq!(line["qualityStatus"], "OK");
    assert_eq!(pallet["productId"], line["productId"]);
    for id in [
        &pallet["palletSupportId"],
        &line["productId"],
        &line["unitId"],
    ] {
        assert!(Uuid::parse_str(id.as_str().unwrap()).is_ok());
    }
    let mixed = &location(&full, "DEPOT-RESERVE-A1-01-N2-P02")["pallet"];
    assert_eq!(mixed["isMixed"], true);
    assert_eq!(mixed["items"].as_array().unwrap().len(), 2);
    assert_eq!(mixed["netWeightKg"], "86.000");

    // Le même obstacle gêne les deux niveaux au fond de la travée profonde.
    let url = format!("/api{PATH}?siteCode=depot&zoneCode=reserve&aisle=b1&bay=1");
    let lifo = get(app, &url, Some(cookie), 200).await;
    assert_eq!(lifo["cursor"], full["cursor"]);
    assert_eq!(lifo["stats"]["totalLocations"], 8);
    assert_eq!(lifo["stats"]["occupiedLocations"], 3);
    assert_eq!(lifo["options"], full["options"]);
    for level in [1, 2] {
        let back = location(&lifo, &format!("DEPOT-RESERVE-B1-01-N{level}-P04"));
        assert_eq!(back["rackAccessMode"], "SINGLE_SIDE_LIFO");
        // Le passage du chariot au sol est propre à B1. Les deux cases
        // conservent leur hauteur utile et P03 continue de barrer le fond.
        assert_eq!(back["isGroundLevel"], level == 1);
        assert_eq!(back["heightMm"], 1800);
        assert_eq!(back["zMm"], 900 + (level - 1) * 2000);
        assert_eq!(back["xMm"], 5000);
        assert_eq!(back["isAccessible"], false);
        assert_eq!(back["isPathClear"], false);
        assert_eq!(back["blockedByPalletCodes"], json!(["PAL-2026-000006"]));
    }

    // Un filtre absent du dépôt donne une carte vide. Une requête ambiguë est refusée.
    for filter in ["siteCode=AUTRE", "zoneCode=AUTRE", "aisle=AUTRE"] {
        let empty = get(app, &format!("{PATH}?{filter}"), Some(cookie), 200).await;
        assert_eq!(empty["locations"], json!([]));
        assert_eq!(empty["stats"]["palletCount"], 0);
    }
    for filter in [
        "bay=1",
        "siteCode=A&siteCode=B",
        "zoneCode=X-Y",
        "tenantId=A",
    ] {
        let invalid = get(app, &format!("{PATH}?{filter}"), Some(cookie), 400).await;
        assert_eq!(invalid["code"], "INVALID_INPUT");
    }
}
