//! Je parcours les points d'entrée réellement consommés par le navigateur, avant
//! le premier déplacement du dépôt d'essai. La fiche, la liste et les deux types
//! d'étiquettes doivent conduire à la même adresse et aux mêmes mesures.
use axum::{
    Router,
    body::{Body, to_bytes},
    http::Request,
};
use serde_json::{Value, json};
use tower::ServiceExt;
use uuid::Uuid;

/// Une lecture de liste utilise seulement les cookies. Un scan POST exige aussi le CSRF.
async fn request(
    app: &Router,
    path: &str,
    cookie: &str,
    scan: Option<(&str, Value)>,
    expected: u16,
) -> Value {
    let request = match scan {
        Some((csrf, body)) => Request::post(path)
            .header("content-type", "application/json")
            .header("x-csrf-token", csrf)
            .header("cookie", cookie)
            .body(Body::from(body.to_string())),
        None => Request::get(path)
            .header("cookie", cookie)
            .body(Body::empty()),
    };
    let response = app.clone().oneshot(request.unwrap()).await.unwrap();
    assert_eq!(response.status().as_u16(), expected, "{path}");
    let data = to_bytes(response.into_body(), 512 * 1024).await.unwrap();
    serde_json::from_slice(&data).unwrap()
}

/// Après la réception mixte du scénario, seul le carton porte le lot CN-10 et la
/// date du 26 juillet. Le film ne doit jamais hériter de ces deux informations.
pub async fn check_mixed_filters(app: &Router, cookie: &str) {
    let path = "/api/pallets?scopeMode=ALL_SITES&isMixed=true";
    let page = request(app, &format!("{path}&lotNumber=cn-10"), cookie, None, 200).await;
    assert_eq!(page["total"], 1);
    let pallet = &page["items"][0];
    let carton = pallet["items"][0]["productId"].as_str().unwrap();
    let film = pallet["items"][1]["productId"].as_str().unwrap();
    let code = pallet["code"].as_str().unwrap();
    let day = "dlcFrom=2030-07-26&dlcTo=2030-07-26";
    for (criteria, total) in [
        (format!("productId={carton}&lotNumber=cn-1&{day}"), 1),
        (format!("productId={film}&lotNumber=CN-10"), 0),
        (format!("productId={film}&{day}"), 0),
        ("q=film-50&lotNumber=CN-10".to_owned(), 0),
        (format!("q={code}&lotNumber=CN-10&{day}"), 1),
    ] {
        let url = format!("{path}&{criteria}");
        let result = request(app, &url, cookie, None, 200).await;
        assert_eq!(result["total"], total, "{criteria}");
        if total == 0 {
            assert_eq!(result["items"], json!([]));
        } else {
            // Le filtre sélectionne la palette, mais la fiche garde tout son contenu.
            assert_eq!(result["items"][0]["items"], pallet["items"]);
        }
    }
}

/// Les six palettes initiales contiennent des unités différentes et une palette mixte.
/// Je m'assure que le décompte ne multiplie pas cette palette par son nombre de lignes.
pub async fn check_read(app: &Router, cookie: &str, csrf: &str) {
    let detail = request(app, "/api/pallets/PAL-2026-000001", cookie, None, 200).await;
    assert_eq!(detail["code"], "PAL-2026-000001");
    assert_eq!(detail["status"], "IN_STOCK");
    assert_eq!(detail["currentLocationCode"], "DEPOT-RESERVE-A1-01-N1-P01");
    assert_eq!(detail["lastMovementType"], "CREATE");
    assert_eq!(detail["version"], 1);
    assert_eq!(detail["heightMm"], 1200);
    assert_eq!(detail["grossWeightKg"], "218.000");
    assert_eq!(detail["netWeightKg"], "200.000");
    assert_eq!(detail["items"][0]["qualityStatus"], "OK");
    assert_eq!(detail["productId"], detail["items"][0]["productId"]);
    assert_eq!(detail["palletCharacteristics"], json!([]));
    for key in ["createdAt", "updatedAt", "lastMovementAt"] {
        assert!(detail[key].as_str().unwrap().ends_with('Z'));
    }

    let page = request(app, "/pallets?pageSize=2", cookie, None, 200).await;
    let next = request(app, "/pallets?pageSize=2&page=2", cookie, None, 200).await;
    // Dans le jeu à un seul site, le parcours indexé de la liste complète
    // doit être strictement identique à la sélection filtrée du site.
    let quick = request(
        app,
        "/pallets?scopeMode=ALL_SITES&pageSize=2&page=2",
        cookie,
        None,
        200,
    )
    .await;
    assert_eq!(quick, next);
    let empty = request(
        app,
        "/pallets?scopeMode=ALL_SITES&pageSize=2&page=4",
        cookie,
        None,
        200,
    )
    .await;
    assert_eq!(empty["total"], 6);
    assert_eq!(empty["items"], json!([]));
    assert_eq!(page["total"], 6);
    assert_eq!(page["page"], 1);
    assert_eq!(next["page"], 2);
    assert_eq!(page["items"].as_array().unwrap().len(), 2);
    assert!(page["items"][0].get("version").is_none());
    assert_ne!(page["items"][0]["id"], next["items"][0]["id"]);
    let site = detail["siteId"].as_str().unwrap();
    let zone = detail["zoneId"].as_str().unwrap();
    let product = detail["productId"].as_str().unwrap();
    let filters = [
        ("q=carton-40", 2),
        ("aisle=b1&status=IN_STOCK", 3),
        ("grossWeightMinKg=218&grossWeightMaxKg=218", 1),
        ("netWeightMinKg=86&netWeightMaxKg=86&isMixed=true", 1),
        ("heightMinMm=1200&heightMaxMm=1200", 1),
        ("scopeMode=ALL_SITES&pageSize=500", 6),
        ("dlcFrom=2025-01-01", 0),
        ("lotNumber=ABSENT", 0),
    ];
    for (query, expected) in filters {
        let response = request(app, &format!("/pallets?{query}"), cookie, None, 200).await;
        assert_eq!(response["total"], expected, "{query}");
        assert!(response["pageSize"].as_i64().unwrap() <= 100);
    }
    let path = format!("/pallets?siteId={site}&zoneId={zone}&productId={product}&isMixed=1");
    let mixed = request(app, &path, cookie, None, 200).await;
    assert_eq!(mixed["total"], 1);
    assert_eq!(mixed["items"][0]["items"].as_array().unwrap().len(), 2);
    let empty = request(app, "/pallets?page=30", cookie, None, 200).await;
    assert_eq!(empty["total"], 6);
    assert_eq!(empty["items"], json!([]));

    for bad in [
        "page=0",
        "page=1&page=2",
        "heightMinMm=200&heightMaxMm=100",
        "isMixed=unknown",
        "grossWeightMinKg=1.0001",
        "dlcTo=2025-02-29",
        "tenantId=A",
    ] {
        let response = request(app, &format!("/pallets?{bad}"), cookie, None, 400).await;
        assert_eq!(response["code"], "INVALID_INPUT", "{bad}");
    }
    let path = format!("/pallets?scopeMode=ALL_SITES&siteId={site}");
    let bad_scope = request(app, &path, cookie, None, 409).await;
    assert_eq!(bad_scope["code"], "OPERATION_SCOPE_MISMATCH");

    let scan = |body| request(app, "/scan/resolve", cookie, Some((csrf, body)), 200);
    let pallet = scan(json!({"code":detail["code"],"siteId":site})).await;
    assert_eq!(pallet["pallet"], detail);
    // Le cariste voit le premier obstacle avant même d'avoir choisi la destination.
    let blocked = scan(json!({"code":"PAL-2026-000004"})).await;
    assert_eq!(blocked["sourceAccess"]["status"], "OBSTRUCTED");
    assert_eq!(
        blocked["sourceAccess"]["blockingPallets"][0]["palletCode"],
        "PAL-2026-000006"
    );
    assert_eq!(
        blocked["sourceAccess"]["blockingPallets"][0]["locationCode"],
        "DEPOT-RESERVE-B1-01-N1-P03"
    );
    let location = scan(json!({"code":detail["currentLocationCode"]})).await;
    assert_eq!(location["kind"], "LOCATION");
    assert_eq!(location["location"]["status"], "OCCUPIED");
    assert_eq!(location["location"]["pallet"]["id"], detail["id"]);
    let rack = scan(json!({"code":"DEPOT-RESERVE-B1-01"})).await;
    assert_eq!(rack["kind"], "RACK");
    assert_eq!(rack["rack"]["occupiedLocations"], 3);
    assert_eq!(rack["rack"]["inaccessiblePalletCount"], 2);
    assert_eq!(rack["rack"]["totalGrossWeightKg"], "894.400");
    assert_eq!(rack["rack"]["totalNetWeightKg"], "840.400");
    let other = json!({"code":detail["currentLocationCode"], "siteId":Uuid::new_v4()});
    let not_found = request(app, "/scan/resolve", cookie, Some((csrf, other)), 404).await;
    assert_eq!(not_found["code"], "LOCATION_NOT_FOUND");
}
