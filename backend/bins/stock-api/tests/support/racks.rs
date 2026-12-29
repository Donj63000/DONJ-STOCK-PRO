//! Je vérifie la création d'une travée dans la zone neuve de l'installation de recette.
//! Les appels passent par le routeur et le compte PostgreSQL de l'application.
//! Les créations concurrentes doivent conserver une seule grille et une seule trace.

use super::{Session, call};
use axum::Router;
use serde_json::{Value, json};
use sqlx::PgPool;
use uuid::Uuid;

const PREVIEW: &str = "/api/racks/preview";
const CREATE: &str = "/racks";

/// Une largeur impaire et une progression vers les abscisses négatives permettent
/// de déceler les pertes de précision au demi-millimètre près.
pub(super) fn request(bay: u8, x: i32) -> Value {
    json!({
        "siteCode":"nord","zoneCode":"reserve","aisle":"c2","bay":bay,
        "levels":2,"depths":2,"firstLevelOnGround":false,"accessMode":"SINGLE_SIDE_LIFO",
        "status":"AVAILABLE","storageCategoryId":null,"maxWeightKg":"2300.250",
        "locationWidthMm":1301,"locationDepthMm":1000,"locationHeightMm":1800,
        "locationMaxWeightKg":"650.005","xOriginMm":x,"yOriginMm":500,"zOriginMm":1000,
        "xStepMm":-1301,"yStepMm":0,"zStepMm":1800,
        "measurementAttestation":{"source":" Relevé du dépôt fictif "},
        "reason":"Création de la travée de recette"
    })
}

/// Je contrôle le statut HTTP avant de comparer le contrat renvoyé.
async fn post(app: &Router, session: &Session, path: &str, data: &Value, expected: u16) -> Value {
    let (status, result, _) = call(app, "POST", path, Some(session), data.clone()).await;
    assert_eq!(status, expected, "{path} {result}");
    result
}

/// Un aperçu non autorisé ne doit pas révéler l'implantation. Aucun champ
/// supplémentaire ne doit permettre de falsifier la preuve de mesure.
async fn refusals(app: &Router, admin: &Session, reader: &Session, input: &Value) {
    let forged = Session {
        cookie: admin.cookie.clone(),
        csrf: "incorrect".into(),
    };
    for path in [PREVIEW, CREATE] {
        assert_eq!(call(app, "POST", path, None, input.clone()).await.0, 401);
        post(app, reader, path, input, 403).await;
        post(app, &forged, path, input, 403).await;
    }
    for (field, value) in [
        ("actorId", json!(Uuid::new_v4())),
        ("zoneCode", json!("INCONNUE")),
        ("bay", json!(0)),
        ("levels", json!(21)),
        ("depths", json!(31)),
        ("aisle", json!("C-2")),
        ("accessMode", json!("DRIVE_IN")),
        ("status", json!("OCCUPIED")),
        ("firstLevelOnGround", json!("false")),
        ("locationMaxWeightKg", Value::Null),
        ("maxWeightKg", Value::Null),
        ("locationMaxWeightKg", json!("650.0001")),
        ("locationHeightMm", json!(0)),
        ("yOriginMm", json!(10_000_001)),
        ("measurementAttestation", json!({"source":"ok"})),
        (
            "measurementAttestation",
            json!({"source":"Plan","attestedBy":Uuid::new_v4()}),
        ),
    ] {
        let mut bad = input.clone();
        bad[field] = value;
        post(app, admin, CREATE, &bad, 400).await;
    }
    for (field, value, code) in [
        ("xStepMm", json!(-1300), "RACK_GEOMETRY_COLLISION"),
        ("zStepMm", json!(1799), "RACK_GEOMETRY_COLLISION"),
        (
            "storageCategoryId",
            json!(Uuid::new_v4()),
            "STORAGE_CATEGORY_NOT_FOUND",
        ),
    ] {
        let mut bad = input.clone();
        bad[field] = value;
        assert_eq!(post(app, admin, PREVIEW, &bad, 409).await["code"], code);
        assert_eq!(post(app, admin, CREATE, &bad, 409).await["code"], code);
    }
}

/// Une seule confirmation doit gagner pour deux codes identiques, mais aussi
/// pour deux codes distincts désignant le même volume dans la même zone.
async fn race(app: &Router, admin: &Session, left: Value, right: Value, expected: &str) -> Value {
    let (a, b) = tokio::join!(
        call(app, "POST", CREATE, Some(admin), left),
        call(app, "POST", CREATE, Some(admin), right)
    );
    let (winner, loser) = if a.0 == 201 { (a, b) } else { (b, a) };
    assert_eq!(winner.0, 201, "{}", winner.1);
    assert_eq!(loser.0, 409, "{}", loser.1);
    assert_eq!(loser.1["code"], expected);
    winner.1
}

/// Je rapproche les cases du relevé original et la preuve de l'administrateur.
/// L'adresse ne doit pas dépendre du site de démonstration déjà présent.
async fn verify_creation(db: &PgPool, result: &Value) {
    let rack = &result["rack"];
    assert_eq!(rack["rackCode"], "NORD-RESERVE-C2-07");
    assert_eq!(rack["version"], 1);
    assert_eq!(rack["geometryDefaults"]["xStepMm"], -1301);
    assert_eq!(rack["locations"][0]["isGroundLevel"], false);
    assert_eq!(rack["locations"][3]["code"], "NORD-RESERVE-C2-07-N2-P02");
    assert_eq!(rack["locations"][3]["xMm"], -301);
    assert_eq!(rack["locations"][3]["zMm"], 2800);
    assert_eq!(
        rack["measurementAttestation"]["source"],
        "Relevé du dépôt fictif"
    );
    assert_eq!(
        rack["measurementAttestation"]["attestedAt"],
        rack["createdAt"]
    );
    let proof=sqlx::query_as::<_,(Uuid,Uuid,Uuid,Value,i64)>(
        "SELECT r.public_id,a.event_id,a.actor_id,a.details,
           (SELECT count(*) FROM public.locations l WHERE l.rack_id=r.id AND l.limit_g=650005)
         FROM public.racks r JOIN public.audit_events a ON a.subject_id=r.public_id
         JOIN public.accounts u ON u.id=a.actor_id
         WHERE r.code='NORD-RESERVE-C2-07' AND a.operation='RACK_CREATED' AND r.attested
           AND r.attested_by=a.actor_id AND u.username='responsable' AND r.limit_g=2300250
           AND r.x_span=int8range(-1903,3301,'[)') AND r.attestation_source='Relevé du dépôt fictif'"
    ).fetch_one(db).await.unwrap();
    assert_eq!(rack["id"], json!(proof.0));
    assert_eq!(result["auditLogId"], json!(proof.1));
    assert_eq!(rack["measurementAttestation"]["attestedBy"], json!(proof.2));
    assert_eq!(proof.3["geometry"], rack["geometryDefaults"]);
    assert_eq!(
        proof.3["measurementAttestation"],
        rack["measurementAttestation"]
    );
    assert_eq!(proof.4, 4);
}

/// Un brouillon au sol peut se passer des deux capacités. Je vérifie séparément
/// que l'absence de preuve bloque le rangement, même si les cases sont libres.
async fn draft(app: &Router, admin: &Session) {
    let data = json!({
        "siteCode":"NORD","zoneCode":"RESERVE","aisle":"D1","bay":22,
        "levels":1,"depths":1,"firstLevelOnGround":true,"accessMode":"FREE",
        "locationWidthMm":1200,"locationHeightMm":1600,"locationDepthMm":1000,
        "locationMaxWeightKg":null,"maxWeightKg":null
    });
    let preview = post(app, admin, PREVIEW, &data, 201).await;
    assert_eq!(preview["canApply"], true);
    assert_eq!(preview["issues"][0]["code"], "RACK_DEFAULT_COORDINATES");
    assert_eq!(
        preview["issues"][1]["code"],
        "RACK_MEASUREMENTS_UNCONFIRMED"
    );
    let result = post(app, admin, CREATE, &data, 201).await;
    assert!(result["rack"]["measurementAttestation"].is_null());
    let location = &result["rack"]["locations"][0];
    assert_eq!(location["isGroundLevel"], true);
    assert_eq!(location["xMm"], 30800);
    assert_eq!(location["localStatus"], "AVAILABLE");
    assert_eq!(location["status"], "BLOCKED");
    let (status, map, _) = call(
        app,
        "GET",
        "/storage-locations/rack-map?siteCode=NORD&zoneCode=RESERVE&aisle=D1",
        Some(admin),
        Value::Null,
    )
    .await;
    assert_eq!(status, 200);
    assert_eq!(map["locations"][0]["status"], "BLOCKED");
    assert_eq!(map["locations"][0]["isPathClear"], true);
    assert_eq!(map["locations"][0]["isAccessible"], false);
}

/// Le profil de consultation doit pouvoir lire les grilles sans recevoir de droits
/// de création. Une lecture sur un poste partagé ne doit jamais rester en cache.
async fn get(app: &Router, reader: &Session, path: &str, expected: u16) -> Value {
    let (status, result, headers) = call(app, "GET", path, Some(reader), Value::Null).await;
    assert_eq!(status, expected, "{path} {result}");
    assert_eq!(headers["cache-control"], "no-store");
    result
}

/// Je relis la première travée depuis le même écran que l'opérateur. Les filtres
/// portent sur le code complet et les zones homonymes restent indépendantes.
async fn check_read(app: &Router, reader: &Session, created: &Value) {
    let details = "/api/racks/nord-reserve-c2-07";
    for path in ["/racks", details] {
        assert_eq!(call(app, "GET", path, None, Value::Null).await.0, 401);
    }
    let all = get(app, reader, "/racks", 200).await;
    assert_eq!(all["total"], all["racks"].as_array().unwrap().len());
    let north = get(
        app,
        reader,
        "/racks?siteCode=nord&zoneCode=reserve&includeArchived=true",
        200,
    )
    .await;
    assert_eq!(north["total"], 4);
    let filter = get(
        app,
        reader,
        "/api/racks?aisle=c2&status=AVAILABLE&q=c2-07",
        200,
    )
    .await;
    assert_eq!(filter["total"], 1);
    let summary = &filter["racks"][0];
    assert_eq!(summary, &north["racks"][0]);
    assert_eq!(summary["totalLocations"], 4);
    assert_eq!(summary["activePalletCount"], 0);
    assert!(summary.get("locations").is_none());
    assert_eq!(get(app, reader, details, 200).await, created["rack"]);

    // Les trois palettes de la travée profonde ne doivent pas être confondues
    // avec les lignes de produits ni avec les places encore vides de la zone.
    let deep = get(app, reader, "/racks/DEPOT-RESERVE-B1-01", 200).await;
    assert_eq!(deep["totalLocations"], 8);
    assert_eq!(deep["activePalletCount"], 3);
    assert_eq!(deep["locations"][2]["palletCode"], "PAL-2026-000006");
    assert_eq!(deep["locations"][2]["status"], "OCCUPIED");
    let draft = get(app, reader, "/racks/NORD-RESERVE-D1-22", 200).await;
    assert!(draft["measurementAttestation"].is_null());
    assert_eq!(draft["locations"][0]["status"], "BLOCKED");
    assert_eq!(draft["locations"][0]["localStatus"], "AVAILABLE");
    assert_eq!(
        get(app, reader, "/racks/NORD-RESERVE-C2-99", 404).await["code"],
        "RACK_NOT_FOUND"
    );
    for path in [
        "/racks?siteCode=NORD&siteCode=DEPOT",
        "/racks?status=AUTRE",
        "/racks?aisle=C-2",
        "/racks?includeArchived=oui",
        "/racks?tenant=1",
        "/racks/PAL-2026-000001",
        "/racks/NORD-RESERVE-C2-07-N1-P01",
    ] {
        assert_eq!(get(app, reader, path, 400).await["code"], "INVALID_INPUT");
    }
    assert_eq!(
        get(app, reader, "/racks?storageCategoryId=3", 400).await["code"],
        "INVALID_INPUT"
    );
}

/// L'aperçu d'une travée de NORD accepte un volume déjà utilisé dans un autre
/// site. Dans sa propre zone, le simple contact est permis mais pas le chevauchement.
pub async fn check_racks(app: &Router, admin: &Session, reader: &Session, db: &PgPool) {
    let before = get(app, reader, "/racks?siteCode=NORD", 200).await;
    assert_eq!(before, json!({"racks":[],"total":0}));
    let input = request(7, 1000);
    refusals(app, admin, reader, &input).await;
    let preview = post(app, admin, PREVIEW, &input, 201).await;
    assert_eq!(preview["mode"], "create");
    assert_eq!(preview["canApply"], true);
    assert_eq!(preview["issues"], json!([]));
    assert_eq!(preview["impact"]["locationsCreated"], 4);
    assert_eq!(
        preview["previewLocations"][0]["id"],
        "preview-NORD-RESERVE-C2-07-N1-P01"
    );
    let empty:bool=sqlx::query_scalar("SELECT NOT EXISTS(SELECT FROM public.racks WHERE code LIKE 'NORD-%')
         AND NOT EXISTS(SELECT FROM public.audit_events WHERE operation='RACK_CREATED' AND details->>'rackCode' LIKE 'NORD-%')")
         .fetch_one(db).await.unwrap();
    assert!(empty);
    let result = race(
        app,
        admin,
        input.clone(),
        input.clone(),
        "RACK_ALREADY_EXISTS",
    )
    .await;
    verify_creation(db, &result).await;
    let repeated = post(app, admin, PREVIEW, &input, 201).await;
    assert_eq!(repeated["canApply"], false);
    assert_eq!(repeated["issues"][0]["code"], "RACK_ALREADY_EXISTS");

    let overlap = request(8, 3601);
    let conflict = post(app, admin, PREVIEW, &overlap, 201).await;
    assert_eq!(conflict["canApply"], false);
    assert_eq!(conflict["issues"][0]["code"], "RACK_GEOMETRY_COLLISION");
    post(app, admin, CREATE, &overlap, 409).await;
    post(app, admin, CREATE, &request(8, 3602), 201).await;
    race(
        app,
        admin,
        request(9, 7000),
        request(10, 7000),
        "RACK_GEOMETRY_COLLISION",
    )
    .await;
    draft(app, admin).await;
    check_read(app, reader, &result).await;
    let counts=sqlx::query_as::<_,(i64,i64,i64)>("SELECT
        (SELECT count(*) FROM public.racks WHERE code LIKE 'NORD-%'),
        (SELECT count(*) FROM public.locations WHERE code LIKE 'NORD-%'),
        (SELECT count(*) FROM public.audit_events WHERE operation='RACK_CREATED' AND details->>'rackCode' LIKE 'NORD-%')")
        .fetch_one(db).await.unwrap();
    assert_eq!(counts, (4, 13, 4));
    check_location(app, admin, reader).await;
    check_depth_order(app, admin).await;
    check_attestation(app, admin, reader).await;
}

/// Une case peut passer derrière sa voisine sans la toucher. J'essaie les quatre
/// orientations, puis je vérifie qu'un simple contact reste autorisé.
async fn check_depth_order(app: &Router, admin: &Session) {
    for (bay, dx, dy) in [(31, 0, 1), (32, 0, -1), (33, 1, 0), (34, -1, 0)] {
        let origin = i32::from(bay) * 20000;
        let mut rack = request(bay, origin);
        rack["xStepMm"] = json!(dx * 3000);
        rack["yStepMm"] = json!(dy * 3000);
        rack["yOriginMm"] = json!(0);
        rack["locationWidthMm"] = json!(1000);
        rack["depths"] = json!(3);
        let created = post(app, admin, CREATE, &rack, 201).await;
        let code = format!("NORD-RESERVE-C2-{bay}");
        let url = format!("/racks/{code}/locations/{code}-N1-P01");
        let edit = |distance: i32| {
            json!({"expectedVersion":1,"reason":"Vérification de l’entrée",
            "xMm":origin + dx * distance,"yMm":dy * distance})
        };
        let before = &created["rack"];
        let (status, error, _) = call(app, "PATCH", &url, Some(admin), edit(4500)).await;
        assert_eq!(status, 409, "{url} {error}");
        assert_eq!(error["code"], "RACK_DEPTH_ORDER");
        assert_eq!(
            get(app, admin, &format!("/racks/{code}"), 200).await,
            *before
        );
        assert_eq!(
            get(app, admin, &format!("/racks/{code}/audit"), 200).await["entries"]
                .as_array()
                .unwrap()
                .len(),
            1
        );
        let (status, updated, _) = call(app, "PATCH", &url, Some(admin), edit(2000)).await;
        assert_eq!(status, 200, "{updated}");
        assert!(updated["rack"]["measurementAttestation"].is_null());
        assert_eq!(updated["rack"]["locations"][0]["status"], "BLOCKED");
    }
}

/// Je relis une travée modifiée par un collègue. Une ancienne version ou une
/// double confirmation ne peut pas valider deux relevés ni lever la maintenance.
async fn check_attestation(app: &Router, admin: &Session, reader: &Session) {
    let url = "/api/racks/NORD-RESERVE-C2-07";
    let proof = json!({"expectedVersion":2,"reason":"Contrôle de la travée",
        "measurementAttestation":{"source":" Relevé du responsable "}});
    let attest = |session, input| call(app, "PATCH", url, Some(session), input);
    assert_eq!(attest(reader, proof.clone()).await.0, 403);
    let mut invalid = proof.clone();
    invalid["measurementAttestation"]["attestedBy"] = json!(Uuid::new_v4());
    assert_eq!(attest(admin, invalid).await.0, 400);
    let mut stale = proof.clone();
    stale["expectedVersion"] = json!(1);
    assert_eq!(
        attest(admin, stale).await.1["code"],
        "RACK_VERSION_CONFLICT"
    );
    let (a, b) = tokio::join!(attest(admin, proof.clone()), attest(admin, proof));
    let (winner, loser) = if a.0 == 200 { (a, b) } else { (b, a) };
    assert_eq!(winner.0, 200, "{}", winner.1);
    assert_eq!(loser.0, 409);
    let rack = get(app, reader, url, 200).await;
    assert_eq!(rack, winner.1["rack"]);
    assert_eq!(rack["version"], 3);
    assert_eq!(rack["locations"][0]["status"], "MAINTENANCE");
    assert_eq!(rack["locations"][1]["status"], "AVAILABLE");
    assert_eq!(
        rack["measurementAttestation"]["source"],
        "Relevé du responsable"
    );
    assert_eq!(
        rack["measurementAttestation"]["attestedAt"],
        rack["updatedAt"]
    );
    let history = get(app, admin, &format!("{url}/audit"), 200).await;
    let events = history["entries"].as_array().unwrap();
    assert_eq!(events.len(), 3);
    assert_eq!(events[0]["eventType"], "RACK_UPDATED");
    assert_eq!(
        events[0]["actorUserId"],
        rack["measurementAttestation"]["attestedBy"]
    );
    assert_eq!(events[0]["id"], winner.1["auditLogId"]);
}

/// Deux administrateurs voient la même version. Une seule confirmation doit
/// modifier la case, sa représentation sur la carte et son historique.
async fn check_location(app: &Router, admin: &Session, reader: &Session) {
    let path = "/api/racks/NORD-RESERVE-C2-07/locations/NORD-RESERVE-C2-07-N1-P01";
    let history = "/racks/NORD-RESERVE-C2-07/audit";
    let data = json!({"expectedVersion":1,"status":"MAINTENANCE","widthMm":1201,"maxWeightKg":"600.2","reason":"Révision des limites"});
    let change = |who, data| call(app, "PATCH", path, Some(who), data);
    assert_eq!(change(reader, data.clone()).await.0, 403);
    get(app, reader, history, 403).await;
    for (field, bad, status) in [
        ("reason", json!("  "), 400),
        ("status", json!("OCCUPIED"), 400),
        ("widthMm", Value::Null, 400),
        ("maxWeightKg", Value::Null, 400),
        ("heightMm", json!(0), 400),
        ("xMm", json!(-301), 409),
        ("widthMm", json!(1302), 409),
    ] {
        let mut payload = data.clone();
        payload[field] = bad;
        let (actual, reply, _) = change(admin, payload).await;
        assert_eq!(actual, status, "{field} {reply}");
    }
    let occupied = "/racks/DEPOT-RESERVE-A1-01/locations/DEPOT-RESERVE-A1-01-N1-P04";
    let incompatible =
        json!({"expectedVersion":1,"maxWeightKg":"0.001","reason":"Capacité insuffisante"});
    let (status, error, _) = call(app, "PATCH", occupied, Some(admin), incompatible).await;
    assert_eq!(status, 409, "{error}");
    assert_eq!(error["code"], "RACK_LOCATION_INCOMPATIBLE");
    let (left, right) = tokio::join!(change(admin, data.clone()), change(admin, data));
    let (ok, failed) = if left.0 == 200 {
        (left, right)
    } else {
        (right, left)
    };
    assert_eq!(ok.0, 200, "{}", ok.1);
    assert_eq!(failed.0, 409);
    assert_eq!(failed.1["code"], "RACK_LOCATION_VERSION_CONFLICT");
    let slot = &ok.1["rack"]["locations"][0];
    assert_eq!(slot["localStatus"], "MAINTENANCE");
    assert_eq!(slot["maxWeightKg"], "600.2");
    assert_eq!(slot["widthMm"], 1201);
    assert_eq!(slot["version"], 2);
    assert_eq!(slot["geometryOverride"], true);
    assert_eq!(slot["overrideReason"], "Révision des limites");
    let entries = get(app, admin, history, 200).await;
    assert_eq!(entries["entries"].as_array().unwrap().len(), 2);
    assert_eq!(entries["entries"][0]["id"], ok.1["auditLogId"]);
    assert_eq!(
        entries["entries"][0]["details"]["previous"]["widthMm"],
        1301
    );
    assert_eq!(entries["entries"][1]["eventType"], "RACK_CREATED");
    let map = get(
        app,
        reader,
        "/storage-locations/rack-map?siteCode=NORD&zoneCode=RESERVE&aisle=C2",
        200,
    )
    .await;
    let location = map["locations"]
        .as_array()
        .unwrap()
        .iter()
        .find(|row| row["code"] == slot["code"])
        .unwrap();
    assert_eq!(location["status"], slot["status"]);
    assert_eq!(location["widthMm"], slot["widthMm"]);
}
