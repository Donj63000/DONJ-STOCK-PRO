//! Je simule un trajet avec deux collègues sur des bases fictives.
//! Le quai, l'historique et les quantités sont vérifiés après les reprises.
use super::{Session, call, inventory::request, racks, receive};
use axum::Router;
use serde_json::{Value, json};
use sqlx::PgPool;
use uuid::Uuid;

/// Je prépare deux sites avec la même interface que le responsable.
pub(super) async fn site(db: &PgPool, code: &str) -> (Uuid, Uuid) {
    sqlx::query_as(
        "SELECT s.id,z.id FROM public.sites s JOIN public.zones z ON z.site_id=s.id
        WHERE s.code=$1 AND z.code='RESERVE'",
    )
    .bind(code)
    .fetch_one(db)
    .await
    .unwrap()
}

/// Chaque scénario possède sa travée libre. Les seuls ajouts de stock passent par l'API.
pub(super) async fn rack(app: &Router, admin: &Session, site: &str, bay: u8) {
    let mut payload = racks::request(bay, 1_100_000 + i32::from(bay) * 6_000);
    payload["siteCode"] = json!(site);
    payload["accessMode"] = json!("FREE");
    request(app, admin, "POST", "/racks", payload, 201).await;
}

pub(super) async fn dock(
    app: &Router,
    admin: &Session,
    zone: Uuid,
    name: &str,
    kind: &str,
) -> String {
    let dock = request(
        app,
        admin,
        "POST",
        &format!("/{kind}-positions"),
        json!({"zoneId":zone,
        "positionCode":name,"label":"Quai simulé","isGroundLevel":true,
        "maxWeightKg":null,"heightMm":null,"reason":"Réception de test"}),
        201,
    )
    .await;
    dock["code"].as_str().unwrap().to_owned()
}

pub(super) fn scan(pallet: &str, slot: &str) -> Value {
    json!({"mode":"SCAN","palletCode":pallet,"locationCode":slot})
}

/// J'envoie trois palettes, j'annule celle qui ne part pas, puis je retrouve
/// la deuxième abîmée. Chaque opération est rapprochée du bon.
pub(super) async fn check(
    app: &Router,
    db: &PgPool,
    admin: &Session,
    driver: &Session,
    reader: &Session,
) {
    let (from, _) = site(db, "DEPOT").await;
    let (to, zone) = site(db, "NORD").await;
    rack(app, admin, "DEPOT", 85).await;
    rack(app, admin, "NORD", 85).await;
    let quai = dock(app, admin, zone, "T85", "transfer").await;
    let mut codes = Vec::new();
    for suffix in ["N1-P01", "N1-P02", "N2-P01"] {
        let mut payload = receive::request(db).await;
        payload["locationCode"] = json!(format!("DEPOT-RESERVE-C2-85-{suffix}"));
        let response = request(app, admin, "POST", "/pallets", payload, 201).await;
        codes.push(response["pallet"]["code"].as_str().unwrap().to_owned());
    }
    let create = json!({"sourceSiteId":from,"destinationSiteId":to,"palletCodes":codes,
        "reason":"Réassort du second dépôt","externalReference":"TRAJET-85","idempotencyKey":Uuid::new_v4()});
    request(app, reader, "POST", "/transfers", create.clone(), 403).await;
    for (count, status) in [(0, 400), (2, 409), (41, 400)] {
        let mut bad = create.clone();
        bad["palletCodes"] = json!(vec![&codes[0]; count]);
        request(app, admin, "POST", "/transfers", bad, status).await;
    }
    let doc = request(app, admin, "POST", "/transfers", create.clone(), 201).await;
    assert_eq!(
        doc,
        request(app, admin, "POST", "/api/transfers", create.clone(), 201).await
    );
    let mut duplicate = create;
    duplicate["idempotencyKey"] = json!(Uuid::new_v4());
    request(app, admin, "POST", "/transfers", duplicate, 409).await;
    let path = format!("/transfers/{}", doc["id"].as_str().unwrap());
    assert_eq!(
        request(app, reader, "GET", &path, Value::Null, 200).await,
        doc
    );
    let items = (0..2)
        .map(|i| {
            json!({"palletCode":codes[i],"expectedPalletVersion":2,
        "verification":scan(&codes[i],&format!("DEPOT-RESERVE-C2-85-N1-P0{}",i+1))})
        })
        .collect::<Vec<_>>();
    let dispatch = json!({"items":items,"expectedVersion":1,"idempotencyKey":Uuid::new_v4(),"reason":"Chargement confirmé"});
    let mut wrong = dispatch.clone();
    wrong["items"][1]["verification"]["palletCode"] = json!(codes[0]);
    request(app, driver, "POST", &format!("{path}/dispatch"), wrong, 409).await;
    assert_eq!(
        request(app, reader, "GET", &path, Value::Null, 200).await,
        doc
    );
    let sent = request(
        app,
        driver,
        "POST",
        &format!("{path}/dispatch"),
        dispatch,
        201,
    )
    .await;
    assert_eq!(sent["inTransitCount"], 2);
    let cancel = json!({"expectedVersion":2,"reason":"Une palette reste ici","idempotencyKey":Uuid::new_v4()});
    request(
        app,
        driver,
        "POST",
        &format!("{path}/cancel"),
        cancel.clone(),
        403,
    )
    .await;
    let rest = request(app, admin, "POST", &format!("{path}/cancel"), cancel, 201).await;
    assert_eq!(rest["pallets"][2]["state"], "CANCELLED");
    let payload = json!({"expectedVersion":3,"palletCode":codes[0],"expectedPalletVersion":3,
        "verification":scan(&codes[0],&quai),"grossWeightKg":null,"heightMm":null,
        "condition":"OK","reason":"Arrivée contrôlée","idempotencyKey":Uuid::new_v4()});
    let arrival = format!("{path}/receive");
    let mut bad = payload.clone();
    bad["verification"]["locationCode"] = json!("POS-DEPOT-RESERVE-Q1");
    request(app, driver, "POST", &arrival, bad, 409).await;
    let mut second = payload.clone();
    second["idempotencyKey"] = json!(Uuid::new_v4());
    let (left, right) = tokio::join!(
        call(app, "POST", &arrival, Some(driver), payload.clone()),
        call(app, "POST", &arrival, Some(admin), second.clone())
    );
    let (winner, proof) = match (left.0, right.0) {
        (201, 409) => (
            left.1,
            request(app, driver, "POST", &arrival, payload, 201).await,
        ),
        (409, 201) => (
            right.1,
            request(app, admin, "POST", &arrival, second, 201).await,
        ),
        _ => panic!("Réception en concurrence {:?} {:?}", left.1, right.1),
    };
    assert_eq!(winner, proof);
    assert_eq!(winner["status"], "PARTIALLY_RECEIVED");
    assert_eq!(winner["pallets"][0]["awaitingPutaway"], true);
    let mut putaway = json!({"expectedVersion":4,"expectedSourceLocationCode":quai,
        "toLocationCode":"NORD-RESERVE-C2-85-N1-P01","idempotencyKey":Uuid::new_v4()});
    let move_path = format!("/pallets/{}/move", codes[0]);
    request(app, driver, "POST", &move_path, putaway.clone(), 409).await;
    let measured = json!({"expectedVersion":4,"palletCode":codes[0],"expectedPalletVersion":4,
        "grossWeightKg":"101.234","heightMm":1200,"reason":"Contrôle du quai","idempotencyKey":Uuid::new_v4()});
    request(app, driver, "POST", &format!("{path}/check"), measured, 201).await;
    putaway["expectedVersion"] = json!(5);
    putaway["idempotencyKey"] = json!(Uuid::new_v4());
    request(app, driver, "POST", &move_path, putaway, 201).await;
    let missing = json!({"expectedVersion":5,"palletCode":codes[1],"expectedPalletVersion":3,
        "reason":"Absente au déchargement","idempotencyKey":Uuid::new_v4()});
    let lost = request(
        app,
        admin,
        "POST",
        &format!("{path}/report-missing"),
        missing,
        201,
    )
    .await;
    assert_eq!(lost["status"], "EXCEPTION");
    let close = format!("{path}/acknowledge-exception");
    let mut acknowledge =
        json!({"expectedVersion":6,"idempotencyKey":Uuid::new_v4(),"reason":"Dommage enregistré"});
    request(app, admin, "POST", &close, acknowledge.clone(), 409).await;
    let late = json!({"expectedVersion":6,"palletCode":codes[1],"expectedPalletVersion":4,
        "verification":scan(&codes[1],&quai),"grossWeightKg":"101.234","heightMm":1200,
        "condition":"DAMAGED","reason":"Arrivée tardive","idempotencyKey":Uuid::new_v4()});
    request(app, driver, "POST", &arrival, late, 201).await;
    acknowledge["expectedVersion"] = json!(7);
    let end = request(app, admin, "POST", &close, acknowledge, 201).await;
    assert_eq!(end["status"], "RECEIVED");
    assert_eq!(end["pallets"][1]["status"], "DAMAGED");
    assert_eq!(
        end["pallets"][0]["currentLocationCode"],
        "NORD-RESERVE-C2-85-N1-P01"
    );
    assert_eq!(end["pallets"][0]["awaitingPutaway"], false);
    for id in [from, to] {
        let list = request(
            app,
            reader,
            "GET",
            &format!("/transfers?siteId={id}"),
            Value::Null,
            200,
        )
        .await;
        assert!(
            list["transfers"]
                .as_array()
                .unwrap()
                .iter()
                .any(|r| r["code"] == doc["code"])
        );
    }
    let audit=sqlx::query_as::<_,(i64,i64,i64)>("SELECT count(*) FILTER(WHERE kind='TRANSFER_DISPATCH'),
        count(*) FILTER(WHERE kind='TRANSFER_RECEIVE'),count(*) FILTER(WHERE kind='TRANSFER_MISSING')
        FROM public.movements WHERE transfer_id=$1").bind(doc["id"].as_str().unwrap().parse::<i64>().unwrap())
        .fetch_one(db).await.unwrap();
    assert_eq!(audit, (2, 2, 1));
    let total:i64=sqlx::query_scalar("SELECT sum(l.quantity_milli)::bigint FROM public.pallet_lines l
        JOIN public.pallets p ON p.id=l.pallet_id WHERE p.code=ANY($1) AND l.reference='CARTON-40' AND l.retired_at IS NULL")
        .bind(&codes).fetch_one(db).await.unwrap();
    assert_eq!(total, 456_000);
}
