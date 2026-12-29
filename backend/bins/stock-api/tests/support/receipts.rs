//! Je suis une nouvelle livraison depuis le document vide jusqu'au rack.
//! Les appels passent par les vraies sessions et la base isolée du parcours de stock.
use super::{Session, call};
use axum::Router;
use serde_json::{Value, json};
use sqlx::PgPool;
use uuid::Uuid;

const DOCK: &str = "POS-DEPOT-RESERVE-Q1";
const RACK: &str = "DEPOT-RESERVE-A1-01-N2-P01";

/// Une réponse refusée ne doit jamais être confondue avec un résultat vide.
async fn request(
    app: &Router,
    session: &Session,
    method: &str,
    path: &str,
    input: Value,
    expected: u16,
) -> Value {
    let response = call(app, method, path, Some(session), input).await;
    assert_eq!(response.0, expected, "{method} {path} {}", response.1);
    response.1
}

/// Je vérifie le sol explicite, l'unicité d'un quai, ses limites physiques
/// et son rattachement au site auprès des deux rôles de test.
async fn create_positions(app: &Router, admin: &Session, reader: &Session, site: Uuid, zone: Uuid) {
    let path = "/api/receiving-positions";
    let mut dock = json!({"zoneId":zone,"positionCode":"Q1","label":"Quai principal",
        "isGroundLevel":false,"maxWeightKg":null,"heightMm":null,"reason":"Réception de test"});
    request(app, reader, "POST", path, dock.clone(), 403).await;
    request(app, admin, "POST", path, dock.clone(), 400).await;
    dock["isGroundLevel"] = json!(true);
    let created = request(app, admin, "POST", path, dock.clone(), 201).await;
    assert_eq!(created["code"], DOCK);
    assert_eq!(created["siteId"], site.to_string());
    assert_eq!(created["status"], "AVAILABLE");
    assert_eq!(created["kind"], "RECEIVING_DOCK");
    assert!(created["id"].as_str().unwrap().parse::<i64>().unwrap() > 0);
    request(app, admin, "POST", path, dock.clone(), 409).await;
    let list = format!("{path}?siteId={site}");
    assert_eq!(
        request(app, reader, "GET", &list, Value::Null, 200).await,
        json!([created])
    );
    dock["positionCode"] = json!("Q2");
    dock["isGroundLevel"] = json!(false);
    dock["maxWeightKg"] = json!("230.001");
    dock["heightMm"] = json!(1200);
    let limited = request(app, admin, "POST", path, dock, 201).await;
    assert_eq!(limited["maxWeightKg"], "230.001");
}

/// Deux confirmations de la même intention créent un seul document. Modifier
/// son contenu sous la même clé ou changer de site n'élargit jamais les résultats.
async fn create_document(app: &Router, admin: &Session, reader: &Session, site: Uuid) -> Value {
    const DOC: &str = "/api/receipts";
    let mut input = json!({"siteId":site,"externalReference":"ESSAI-QUAI","sourceSystem":"MANUAL",
        "reason":"Livraison de test","idempotencyKey":Uuid::new_v4()});
    request(app, reader, "POST", DOC, input.clone(), 403).await;
    let (a, b) = tokio::join!(
        request(app, admin, "POST", DOC, input.clone(), 201),
        request(app, admin, "POST", DOC, input.clone(), 201)
    );
    assert_eq!(a, b);
    assert_eq!(a["version"], 1);
    assert_eq!(a["status"], "OPEN");
    assert_eq!(a["pallets"], json!([]));
    input["externalReference"] = json!("AUTRE");
    request(app, admin, "POST", DOC, input, 409).await;
    let list = format!("{DOC}?siteId={site}");
    let page = request(app, reader, "GET", &list, Value::Null, 200).await;
    assert_eq!(page["total"], 1);
    assert_eq!(page["receipts"][0]["id"], a["id"]);
    assert_eq!(
        request(
            app,
            reader,
            "GET",
            &format!("{list}&page=2"),
            Value::Null,
            200
        )
        .await,
        json!({"receipts":[],"total":1})
    );
    request(
        app,
        reader,
        "GET",
        &format!("{list}&page=0"),
        Value::Null,
        400,
    )
    .await;
    let elsewhere = format!("{DOC}?siteId={}", Uuid::new_v4());
    assert_eq!(
        request(app, reader, "GET", &elsewhere, Value::Null, 200).await["total"],
        0
    );
    a
}

/// Le bon fournit lui-même son site et son numéro. Tous les autres champs,
/// notamment la clé d'intention, doivent être identiques sur les deux routes.
fn on_document(input: &Value) -> Value {
    let mut nested = input.clone();
    let fields = nested.as_object_mut().unwrap();
    fields.remove("siteId");
    fields.remove("receiptId");
    nested
}

/// Une réponse refusée doit conserver le même motif et la même preuve d'annulation
/// sur les deux écrans. Le contrôle final en base compte aussi les autres mouvements.
async fn refused_on_both(
    app: &Router,
    admin: &Session,
    path: &str,
    input: &Value,
    expected: u16,
    code: &str,
) {
    let direct = request(app, admin, "POST", "/pallets", input.clone(), expected).await;
    let nested = request(
        app,
        admin,
        "POST",
        &format!("{path}/pallets"),
        on_document(input),
        expected,
    )
    .await;
    assert_eq!(direct["code"], code);
    assert_eq!(direct["creationRejectedKey"], input["idempotencyKey"]);
    assert_eq!(nested, direct);
}

/// Je contrôle les motifs de refus avant d'accepter des mesures inconnues au
/// sol. Le serveur doit encore refuser la place occupée et un document clôturé.
async fn arrive(
    app: &Router,
    admin: &Session,
    reader: &Session,
    mut input: Value,
    path: &str,
) -> String {
    let mut limited = input.clone();
    limited["locationCode"] = json!("POS-DEPOT-RESERVE-Q2");
    refused_on_both(app, admin, path, &limited, 400, "INVALID_INPUT").await;
    // Au sol, une hauteur peut manquer. Une mesure connue doit néanmoins
    // comprendre le support, même quand le quai ne fixe aucun maximum.
    let mut short = input.clone();
    short["heightMm"] = json!(100);
    refused_on_both(app, admin, path, &short, 409, "PALLET_HEIGHT_BELOW_SUPPORT").await;
    let accepted = request(app, admin, "POST", "/pallets", input.clone(), 201).await;
    let code = accepted["pallet"]["code"].as_str().unwrap().to_owned();
    assert_eq!(
        request(app, admin, "POST", "/pallets", input.clone(), 201).await,
        accepted
    );
    let document = request(app, reader, "GET", path, Value::Null, 200).await;
    // La route du document déduit le site et l'identifiant de la réception.
    // Une reprise par cet autre écran doit retrouver l'unique arrivée initiale.
    let nested_path = format!("{path}/pallets");
    let replay = request(app, admin, "POST", &nested_path, on_document(&input), 201).await;
    assert_eq!(replay, document);
    assert_eq!(document["version"], 2);
    assert_eq!(document["waitingCount"], 1);
    assert_eq!(document["pallets"][0]["receiptState"], "WAITING_CHECK");
    assert_eq!(document["pallets"][0]["currentLocationCode"], DOCK);
    assert!(document["pallets"][0]["grossWeightKg"].is_null());
    assert!(document["pallets"][0]["heightMm"].is_null());
    input["idempotencyKey"] = json!(Uuid::new_v4());
    refused_on_both(app, admin, path, &input, 409, "PALLET_VERSION_CONFLICT").await;
    input["expectedReceiptVersion"] = json!(2);
    refused_on_both(app, admin, path, &input, 409, "LOCATION_ALREADY_OCCUPIED").await;
    assert_eq!(
        request(app, reader, "GET", path, Value::Null, 200).await,
        document
    );
    let close = format!("{path}/close");
    let mut reason =
        json!({"expectedVersion":1,"reason":"Livraison terminée","idempotencyKey":Uuid::new_v4()});
    request(app, admin, "POST", &close, reason.clone(), 409).await;
    reason["expectedVersion"] = json!(2);
    request(app, reader, "POST", &close, reason.clone(), 403).await;
    let closed = request(app, admin, "POST", &close, reason.clone(), 201).await;
    assert_eq!(closed["status"], "CLOSED");
    assert_eq!(closed["waitingCount"], 1);
    assert_eq!(
        request(app, admin, "POST", &close, reason, 201).await,
        closed
    );
    input["expectedReceiptVersion"] = json!(3);
    refused_on_both(app, admin, path, &input, 409, "OPERATION_SCOPE_MISMATCH").await;
    code
}

/// La recherche et les deux scans doivent désigner le même quai. Je vérifie aussi
/// qu'un poids ou une hauteur encore inconnus ne se transforment pas en zéro.
async fn dock_read(
    app: &Router,
    reader: &Session,
    site: Uuid,
    zone: Uuid,
    receipt: &Value,
    code: &str,
) {
    let search = format!("/pallets?siteId={site}&zoneId={zone}&q={DOCK}");
    let page = request(app, reader, "GET", &search, Value::Null, 200).await;
    assert_eq!(page["total"], 1);
    let row = &page["items"][0];
    assert_eq!(row["code"], code);
    assert_eq!(row["siteId"], site.to_string());
    assert_eq!(row["zoneId"], zone.to_string());
    assert_eq!(row["locationKind"], "RECEIVING_DOCK");
    assert_eq!(row["currentLocationCode"], DOCK);
    assert_eq!(row["receiptId"], receipt["id"]);
    assert_eq!(row["receiptState"], "WAITING_CHECK");
    assert_eq!(row.get("grossWeightKg"), Some(&Value::Null));
    let measured = format!("{search}&grossWeightMaxKg=250");
    assert_eq!(
        request(app, reader, "GET", &measured, Value::Null, 200).await["total"],
        0
    );

    let path = format!("/pallets/{code}");
    let detail = request(app, reader, "GET", &path, Value::Null, 200).await;
    assert_eq!(detail.get("heightMm"), Some(&Value::Null));
    assert_eq!(detail["currentLocationCode"], DOCK);
    let scan = "/scan/resolve";
    let position = request(
        app,
        reader,
        "POST",
        scan,
        json!({"code":DOCK,"siteId":site}),
        200,
    )
    .await;
    assert_eq!(position["position"]["palletCode"], code);
    assert_eq!(position["position"]["id"], detail["currentLocationId"]);
    let scanned = request(
        app,
        reader,
        "POST",
        scan,
        json!({"code":code,"siteId":site}),
        200,
    )
    .await;
    assert_eq!(scanned["pallet"], detail);
    request(
        app,
        reader,
        "POST",
        scan,
        json!({"code":code,"siteId":Uuid::new_v4()}),
        404,
    )
    .await;
}

/// La clôture ne dispense jamais du contrôle physique. Je vérifie ensuite
/// que le rejeu conserve la preuve d'origine, même après le rangement.
async fn putaway(app: &Router, admin: &Session, reader: &Session, path: &str, code: &str) {
    // L'allée fictive masque toutes les cases, sans faire disparaître le quai
    // de son site ni le faire apparaître sur le site voisin.
    let map = "/storage-locations/rack-map?siteCode=DEPOT&zoneCode=RESERVE&aisle=Z9";
    let counter = |url| request(app, reader, "GET", url, Value::Null, 200);
    assert_eq!(counter(map).await["stats"]["outsideRackPalletCount"], 1);
    assert_eq!(
        counter("/storage-locations/rack-map?siteCode=NORD").await["stats"]["outsideRackPalletCount"],
        0
    );
    let check = format!("{path}/pallets/{code}/check");
    let movement = format!("/pallets/{code}/move");
    let suggestions = format!("/pallets/{code}/move-suggestions");
    let waiting = request(app, admin, "POST", &suggestions, json!({}), 409).await;
    assert_eq!(waiting["code"], "PALLET_STATUS_FORBIDDEN");
    assert!(waiting.get("recommendations").is_none());
    let mut transfer = json!({"expectedVersion":1,"expectedSourceLocationCode":DOCK,
        "toLocationCode":RACK,"idempotencyKey":Uuid::new_v4()});
    request(app, admin, "POST", &movement, transfer.clone(), 409).await;
    let mut input = json!({"expectedPalletVersion":1,"grossWeightKg":"1","heightMm":1000,
        "idempotencyKey":Uuid::new_v4(),"reason":"Mesures du quai"});
    request(app, admin, "POST", &check, input.clone(), 400).await;
    input["grossWeightKg"] = json!("220");
    input["heightMm"] = json!(149);
    let short = request(app, admin, "POST", &check, input.clone(), 409).await;
    assert_eq!(short["code"], "PALLET_HEIGHT_BELOW_SUPPORT");
    // Le premier contrôle ayant échoué, la version initiale est encore valable.
    input["heightMm"] = json!(150);
    request(app, reader, "POST", &check, input.clone(), 403).await;
    let ready = request(app, admin, "POST", &check, input.clone(), 201).await;
    assert_eq!(ready["status"], "CLOSED");
    assert_eq!(ready["version"], 4);
    assert_eq!(ready["pallets"][0]["receiptState"], "READY_FOR_PUTAWAY");
    assert_eq!(ready["pallets"][0]["grossWeightKg"], "220");
    assert_eq!(ready["pallets"][0]["heightMm"], 150);
    let options = request(
        app,
        admin,
        "POST",
        &suggestions,
        json!({"siteId":ready["siteId"],"limit":10}),
        201,
    )
    .await;
    assert!(
        options["recommendations"]
            .as_array()
            .unwrap()
            .iter()
            .any(|item| item["locationCode"] == RACK)
    );
    let mut stale = input.clone();
    stale["idempotencyKey"] = json!(Uuid::new_v4());
    request(app, admin, "POST", &check, stale, 409).await;
    transfer["expectedVersion"] = json!(2);
    transfer["idempotencyKey"] = json!(Uuid::new_v4());
    request(app, admin, "POST", &movement, transfer, 201).await;
    assert_eq!(request(app, admin, "POST", &check, input, 201).await, ready);
    let final_state = request(app, reader, "GET", path, Value::Null, 200).await;
    assert_eq!(counter(map).await["stats"]["outsideRackPalletCount"], 0);
    assert_eq!(final_state["waitingCount"], 0);
    assert_eq!(final_state["palletCount"], 1);
    assert_eq!(final_state["pallets"][0]["receiptState"], "PUTAWAY");
    assert_eq!(final_state["pallets"][0]["currentLocationCode"], RACK);
    let detail = request(
        app,
        reader,
        "GET",
        &format!("/pallets/{code}"),
        Value::Null,
        200,
    )
    .await;
    assert_eq!(detail["locationKind"], "RACK_SLOT");
    assert_eq!(detail["currentLocationCode"], RACK);
    assert_eq!(detail["receiptId"], final_state["id"]);
    assert_eq!(detail["receiptState"], "PUTAWAY");
}

/// Je lis les clés du vrai jeu d'essai et vérifie l'unicité de l'historique final.
pub async fn check_receipts(app: &Router, admin: &Session, reader: &Session, db: &PgPool) {
    let (site, zone, product): (Uuid, Uuid, Uuid) = sqlx::query_as(
        "SELECT r.site_id,r.zone_id,prod.id FROM public.locations l
         JOIN public.racks r ON r.id=l.rack_id CROSS JOIN public.products prod
         WHERE l.code=$1 AND prod.reference='CARTON-40'",
    )
    .bind(RACK)
    .fetch_one(db)
    .await
    .unwrap();
    let catalogue = request(
        app,
        admin,
        "POST",
        "/catalogue/entries",
        json!({"kind":"SUPPORT","label":"Support du quai","widthMm":1200,"depthMm":800,"heightMm":150}),
        201,
    ).await;
    let support = &catalogue["entry"]["id"];
    create_positions(app, admin, reader, site, zone).await;
    let doc = create_document(app, admin, reader, site).await;
    let path = format!("/receipts/{}", doc["id"].as_str().unwrap());
    let input = json!({"siteId":site,"receiptId":doc["id"],"expectedReceiptVersion":1,
        "idempotencyKey":Uuid::new_v4(),"locationCode":DOCK,"palletSupportId":support,
        "storageCategoryId":null,"grossWeightKg":null,"heightMm":null,
        "items":[{"productId":product,"quantity":"30","netWeightKg":"200"}]});
    let code = arrive(app, admin, reader, input, &path).await;
    dock_read(app, reader, site, zone, &doc, &code).await;
    putaway(app, admin, reader, &path, &code).await;
    let docks = request(
        app,
        reader,
        "GET",
        &format!("/receiving-positions?siteId={site}"),
        Value::Null,
        200,
    )
    .await;
    assert_eq!(docks[0]["status"], "AVAILABLE");
    assert!(docks[0]["palletCode"].is_null());
    let proof:(i64,i64,i64)=sqlx::query_as(
        "SELECT (SELECT count(*) FROM public.receipt_actions),
          (SELECT count(*) FROM public.audit_events WHERE operation IN ('RECEIPT_CREATED','RECEIPT_CLOSED','RECEIPT_PALLET_CHECKED')),
          (SELECT count(*) FROM public.movements m JOIN public.pallets p ON p.id=m.pallet_id WHERE p.code=$1)")
        .bind(code).fetch_one(db).await.unwrap();
    assert_eq!(proof, (3, 3, 3));
}
