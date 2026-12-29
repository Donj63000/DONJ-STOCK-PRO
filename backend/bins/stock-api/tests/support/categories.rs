//! Je réserve une travée aux produits secs, puis j'essaie une suggestion,
//! un rangement et un déplacement. Les quatre écrans doivent conserver la
//! même identité de catégorie que le contrôle physique du serveur.
use super::{Session, inventory::request};
use axum::Router;
use serde_json::{Value, json};
use sqlx::PgPool;
use uuid::Uuid;

/// Je crée toute la configuration par les routes publiques de l'installation
/// fictive. Ni une famille ni l'absence de catégorie ne vaut autorisation.
pub(super) async fn check(app: &Router, db: &PgPool, admin: &Session, reader: &Session) {
    let label = "Zone sèche";
    let entry = request(
        app,
        admin,
        "POST",
        "/catalogue/entries",
        json!({"kind":"STORAGE_CATEGORY","label":label}),
        201,
    )
    .await;
    let id = entry["entry"]["id"].as_str().unwrap();
    let mut rack = super::racks::request(41, 820000);
    rack["siteCode"] = json!("DEPOT");
    rack["aisle"] = json!("C9");
    rack["storageCategoryId"] = json!(id);
    rack["accessMode"] = json!("FREE");
    rack["levels"] = json!(1);
    rack["depths"] = json!(2);
    let result = request(app, admin, "POST", "/racks", rack, 201).await;
    assert_eq!(result["rack"]["storageCategoryLabel"], label);
    let list = request(
        app,
        reader,
        "GET",
        &format!("/racks?storageCategoryId={id}"),
        Value::Null,
        200,
    )
    .await;
    assert_eq!(list["total"], 1);
    let dest = "DEPOT-RESERVE-C9-41-N1-P01";
    let mut pallet = super::receive::request(db).await;
    pallet["locationCode"] = json!(dest);
    pallet["items"] = json!([{"productId":pallet["items"][0]["productId"],"quantity":"3"}]);
    let refusal = request(app, admin, "POST", "/pallets", pallet.clone(), 409).await;
    assert_eq!(refusal["code"], "RACK_STORAGE_CATEGORY_FORBIDDEN");
    let existing = request(
        app,
        reader,
        "GET",
        "/pallets/PAL-2026-000003",
        Value::Null,
        200,
    )
    .await;
    let movement = json!({"idempotencyKey":Uuid::new_v4(),"expectedVersion":existing["version"],
        "expectedSourceLocationCode":existing["currentLocationCode"],"toLocationCode":dest});
    assert_eq!(
        request(
            app,
            admin,
            "POST",
            "/pallets/PAL-2026-000003/move",
            movement,
            409
        )
        .await["code"],
        "RACK_STORAGE_CATEGORY_FORBIDDEN"
    );
    let mut suggestion = json!({"siteId":pallet["siteId"],"zoneId":pallet["zoneId"],"palletSupportId":pallet["palletSupportId"],
        "grossWeightKg":pallet["grossWeightKg"],"heightMm":1200,"items":pallet["items"],"limit":10});
    for allowed in [false, true] {
        if allowed {
            suggestion["storageCategoryId"] = json!(id);
        }
        let proposed = request(
            app,
            reader,
            "POST",
            "/pallets/putaway-suggestions",
            suggestion.clone(),
            201,
        )
        .await;
        assert_eq!(
            proposed["recommendations"]
                .as_array()
                .unwrap()
                .iter()
                .any(|r| r["locationCode"] == dest),
            allowed,
            "{proposed}"
        );
    }
    pallet["storageCategoryId"] = json!(id);
    let accepted = request(app, admin, "POST", "/pallets", pallet, 201).await;
    assert_eq!(accepted["pallet"]["storageCategoryLabel"], label);
    let stock = request(
        app,
        reader,
        "GET",
        &format!("/pallets?scopeMode=ALL_SITES&storageCategoryId={id}"),
        Value::Null,
        200,
    )
    .await;
    assert_eq!(stock["total"], 1);
    let map = request(
        app,
        reader,
        "GET",
        "/storage-locations/rack-map?siteCode=DEPOT&zoneCode=RESERVE&aisle=C9",
        Value::Null,
        200,
    )
    .await;
    let location = map["locations"]
        .as_array()
        .unwrap()
        .iter()
        .find(|row| row["code"] == dest)
        .unwrap();
    assert_eq!(location["storageCategoryLabel"], label);
    assert_eq!(location["pallet"]["storageCategoryId"], id);
    let body = json!({"expectedVersion":1,"reason":"Fin d'utilisation"});
    let refused = request(
        app,
        admin,
        "POST",
        &format!("/catalogue/entries/{id}/archive"),
        body,
        409,
    )
    .await;
    assert_eq!(refused["code"], "STORAGE_CATEGORY_IN_USE");
}
