//! Je distingue la disparition du support et une ligne dont le contenu est
//! épuisé. Les cas volontairement refusés ne doivent laisser aucun mouvement.
use super::{Session, inventory::request};
use axum::Router;
use serde_json::{Value, json};
use sqlx::PgPool;
use uuid::Uuid;

const SESSION: &str = "/inventory/sessions";
const ALERTS: &str = "/stock-summary/alerts?scopeMode=ALL_SITES&pageSize=50";

/// Je vérifie depuis la synthèse que la bonne action reste accessible au
/// lecteur. Un comptage ou un signalement ne crée aucune quantité en plus.
async fn alert(
    app: &Router,
    reader: &Session,
    kind: &str,
    target: &str,
    id: &Value,
    present: bool,
) {
    let result = request(app, reader, "GET", ALERTS, Value::Null, 200).await;
    assert_eq!(result["inventoryCoverage"], "AVAILABLE");
    let found = result["items"]
        .as_array()
        .unwrap()
        .iter()
        .find(|row| row["type"] == kind && row[target] == *id);
    assert_eq!(found.is_some(), present, "{kind} {id} {result}");
    if let Some(item) = found {
        assert!(item["quantity"].is_null());
    }
}

/// Je ne conserve que l'identité de la session et des lignes lues, comme le
/// terminal. La preuve attendue pour une palette à zéro doit couvrir chaque ligne.
fn body(position: &Value, quantity: Option<&str>) -> Value {
    let mut observation = json!({"expectedSessionVersion":1,"idempotencyKey":Uuid::new_v4(),
        "locationCode":position["locationCode"],"palletCode":null});
    if let Some(q) = quantity {
        observation["palletCode"] = position["expectedPalletCode"].clone();
        observation["quantities"] = Value::Array(
            position["expectedItems"]
                .as_array()
                .unwrap()
                .iter()
                .map(|i| json!({"sourceLineId":i["id"],"quantity":q}))
                .collect(),
        );
    }
    observation
}

/// Un seul comptage à zéro, un code faux et un ancien relevé sont insuffisants.
/// Le second opérateur doit pouvoir retrouver le dossier après une coupure.
pub(super) async fn check(
    app: &Router,
    db: &PgPool,
    admin: &Session,
    staff: &Session,
    reader: &Session,
    site: Uuid,
    zone: Uuid,
) {
    let start = || json!({"siteId":site,"zoneId":zone,"reason":"Fin de poste","idempotencyKey":Uuid::new_v4()});
    let session = request(app, admin, "POST", SESSION, start(), 201).await;
    let id = session["id"].as_str().unwrap();
    let url = format!("{SESSION}/{id}");
    let entry = format!("{url}/observations");
    alert(
        app,
        reader,
        "INVENTORY_UNCOUNTED",
        "inventorySessionId",
        &session["id"],
        true,
    )
    .await;
    let positions = request(
        app,
        staff,
        "GET",
        &format!("{url}/positions"),
        Value::Null,
        200,
    )
    .await;
    let locate = |n: i32| {
        positions
            .as_array()
            .unwrap()
            .iter()
            .find(|row| row["expectedPalletCode"] == format!("PAL-2026-{n:06}"))
            .unwrap()
    };
    // Une ligne à zéro sur deux laisse la palette à sa place. L'autre produit
    // et la masse brute ne sont ni divisés ni recalculés d'après cette quantité.
    let mixed = locate(3);
    let mut input = body(mixed, Some("0"));
    input["quantities"][1]["quantity"] = json!("7.5");
    let observation = request(app, staff, "POST", &entry, input, 201).await;
    assert_eq!(observation["needsRecount"], false);
    let queue = request(
        app,
        reader,
        "GET",
        "/anomalies?status=OPEN",
        Value::Null,
        200,
    )
    .await;
    let anomaly = &queue["items"][0];
    alert(
        app,
        reader,
        "INVENTORY_DISCREPANCY",
        "anomalyId",
        &anomaly["id"],
        true,
    )
    .await;
    let decision = json!({"expectedVersion":anomaly["version"],"expectedPalletVersion":observation["palletVersion"],
        "idempotencyKey":Uuid::new_v4(),"decision":"APPLY_QUANTITY","reason":"Ligne épuisée"});
    request(
        app,
        admin,
        "POST",
        &format!("/anomalies/{}/decide", anomaly["id"].as_str().unwrap()),
        decision,
        201,
    )
    .await;
    let quantities=sqlx::query_as::<_,(i64,i64,i64)>("SELECT count(*),count(*) FILTER(WHERE retired_at IS NULL),
        sum(quantity_milli) FILTER(WHERE retired_at IS NULL)::bigint FROM public.pallet_lines i
        JOIN public.pallets p ON p.id=i.pallet_id WHERE p.code='PAL-2026-000003' AND p.location_id IS NOT NULL")
        .fetch_one(db).await.unwrap();
    assert_eq!(quantities, (2, 1, 7500));
    alert(
        app,
        reader,
        "INVENTORY_DISCREPANCY",
        "anomalyId",
        &anomaly["id"],
        false,
    )
    .await;

    // Un contrôle parallèle garde sa propre version. Une fois la palette
    // archivée par l'autre session, une ancienne quantité ne peut la rétablir.
    let other = request(app, admin, "POST", SESSION, start(), 201).await;
    let later = format!("{SESSION}/{}/observations", other["id"].as_str().unwrap());
    let outdated = request(
        app,
        staff,
        "POST",
        &later,
        body(locate(1), Some("550")),
        201,
    )
    .await;
    let pending = request(
        app,
        reader,
        "GET",
        "/anomalies?status=OPEN",
        Value::Null,
        200,
    )
    .await;
    let old_id = pending["items"][0]["id"].as_str().unwrap();
    for (number, qty, kind, status) in [
        (1, Some("0"), "ARCHIVE_EMPTY", "ARCHIVED"),
        (2, None, "MARK_MISSING", "MISSING"),
    ] {
        let at = locate(number);
        let first = request(app, staff, "POST", &entry, body(at, qty), 201).await;
        assert_eq!(first["needsRecount"], true);
        let rows = request(
            app,
            reader,
            "GET",
            "/anomalies?status=OPEN",
            Value::Null,
            200,
        )
        .await;
        let item = &rows["items"][0];
        let decision_url = format!("/anomalies/{}/decide", item["id"].as_str().unwrap());
        alert(
            app,
            reader,
            "INVENTORY_RECOUNT",
            "anomalyId",
            &item["id"],
            true,
        )
        .await;
        let mut decision = json!({"expectedVersion":1,"expectedPalletVersion":first["palletVersion"],
            "idempotencyKey":Uuid::new_v4(),"decision":kind,"reason":"Vérification en binôme"});
        if qty.is_some() {
            decision["removalVerification"] = json!({"palletCode":at["expectedPalletCode"],"locationCode":"ERR","emptyRemoved":true});
        }
        request(app, admin, "POST", &decision_url, decision.clone(), 409).await;
        let second = request(app, staff, "POST", &entry, body(at, qty), 201).await;
        assert_eq!(second["needsRecount"], false);
        decision["expectedVersion"] = json!(2);
        if qty.is_some() {
            request(app, admin, "POST", &decision_url, decision.clone(), 409).await;
            decision["removalVerification"]["locationCode"] = at["locationCode"].clone();
        }
        let result = request(app, admin, "POST", &decision_url, decision.clone(), 201).await;
        assert_eq!(
            request(app, admin, "POST", &decision_url, decision, 201).await,
            result
        );
        alert(
            app,
            reader,
            "INVENTORY_RECOUNT",
            "anomalyId",
            &item["id"],
            false,
        )
        .await;
        let state=sqlx::query_as::<_,(String,bool,i64)>("SELECT p.status,p.location_id IS NULL,
            (SELECT count(*) FROM public.movements WHERE pallet_id=p.id AND kind IN ('ARCHIVE','MISSING'))
            FROM public.pallets p WHERE p.code=$1").bind(at["expectedPalletCode"].as_str().unwrap()).fetch_one(db).await.unwrap();
        assert_eq!(state, (status.into(), true, 1));
    }
    let stale = json!({"expectedVersion":1,"expectedPalletVersion":outdated["palletVersion"],"decision":"APPLY_QUANTITY",
        "reason":"Relevé concurrent","idempotencyKey":Uuid::new_v4()});
    request(
        app,
        admin,
        "POST",
        &format!("/anomalies/{old_id}/decide"),
        stale,
        409,
    )
    .await;
    let close = json!({"expectedVersion":1,"status":"CANCELLED","reason":"Fin de la vérification","idempotencyKey":Uuid::new_v4()});
    request(app, admin, "POST", &format!("{url}/close"), close, 201).await;
    alert(
        app,
        reader,
        "INVENTORY_UNCOUNTED",
        "inventorySessionId",
        &session["id"],
        false,
    )
    .await;
}
