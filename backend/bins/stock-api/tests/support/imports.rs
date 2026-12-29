//! Je reprends le démarrage d'une entreprise. Les exemples sont fabriqués
//! dans le cluster jetable. Les vérifications portent sur les créations,
//! les refus, le rejeu et les numéros qui ne doivent pas être consommés.
use super::{Session, inventory::request};
use axum::Router;
use serde_json::{Value, json};
use sqlx::PgPool;
use uuid::Uuid;

const PREVIEW: &str = "/imports/preview";
const OPENING: &str = "sourceReference;locationCode;support;productReference;quantity;lotNumber;expirationDate;netWeightKg;grossWeightKg;heightMm;storageCategory\n";

fn file(kind: &str, csv: &str) -> Value {
    json!({"kind":kind,"sourceName":"Entrepôt test","csv":csv,"reason":"Comptage de départ"})
}

/// La confirmation dépend uniquement de l'identité, de la version et du
/// fichier qu'a renvoyés le serveur, y compris si un autre onglet la rejoue.
async fn commit(app: &Router, admin: &Session, job: &Value, status: u16) -> Value {
    let url = format!("/imports/{}/commit", job["id"].as_str().unwrap());
    request(
        app,
        admin,
        "POST",
        &url,
        json!({"expectedVersion":job["version"],"fileHash":job["fileHash"]}),
        status,
    )
    .await
}

/// Je vérifie la chaîne unité, famille, format, support et produit sur les
/// routes utilisateur. Un aperçu concurrent périmé doit être refusé.
pub(super) async fn check(
    app: &Router,
    db: &PgPool,
    owner: &PgPool,
    admin: &Session,
    reader: &Session,
) {
    let mut unit = file("UNIT", "origine;Nom;info\nU100;boîte;Essai");
    unit["mapping"] = json!({"sourceReference":"origine","label":"Nom"});
    request(app, reader, "GET", "/imports", Value::Null, 403).await;
    request(app, reader, "POST", PREVIEW, unit.clone(), 403).await;
    let mut invalid = unit.clone();
    invalid["mapping"]["label"] = json!("origine");
    request(app, admin, "POST", PREVIEW, invalid, 400).await;
    let bad = request(
        app,
        admin,
        "POST",
        PREVIEW,
        file(
            "UNIT",
            "label;sourceReference\ncaisse;C1\ncaisse;C2\nunité;C1\nligne",
        ),
        201,
    )
    .await;
    assert_eq!(bad["status"], "INVALID");
    assert_eq!(bad["totals"]["errors"], 3);
    commit(app, admin, &bad, 409).await;
    assert_eq!(
        sqlx::query_scalar::<_, i64>(
            "SELECT count(*) FROM public.quantity_units WHERE label='caisse'"
        )
        .fetch_one(db)
        .await
        .unwrap(),
        0
    );
    let initial = request(app, admin, "POST", PREVIEW, unit.clone(), 201).await;
    assert_eq!(initial["status"], "READY", "{initial}");
    assert!(initial["rows"][0]["resultCode"].is_null());
    let mut forged = initial.clone();
    forged["fileHash"] = json!("0".repeat(64));
    commit(app, admin, &forged, 409).await;
    commit(app, reader, &initial, 403).await;
    let path = format!("/imports/{}", initial["id"].as_str().unwrap());
    assert_eq!(
        request(app, admin, "GET", &path, Value::Null, 200).await,
        initial
    );
    let parallel = request(app, admin, "POST", PREVIEW, unit.clone(), 201).await;
    let (a, b) = tokio::join!(
        commit(app, admin, &initial, 201),
        commit(app, admin, &initial, 201)
    );
    assert_eq!(a, b);
    assert_eq!(a["totals"]["applied"], 1);
    commit(app, admin, &parallel, 409).await;
    let second = request(app, admin, "POST", PREVIEW, unit.clone(), 201).await;
    assert_eq!(second["totals"]["existing"], 1);
    assert_eq!(second["rows"][0]["alreadyLinked"], true);
    let mut foreign = unit.clone();
    foreign["sourceName"] = json!("Second système");
    let other = request(app, admin, "POST", PREVIEW, foreign, 201).await;
    assert_eq!(other["rows"][0]["alreadyLinked"], false);
    assert_eq!(other["totals"]["existing"], 1);
    assert_eq!(
        commit(app, admin, &other, 201).await["totals"]["applied"],
        0
    );
    assert_eq!(
        sqlx::query_scalar::<_, i64>(
            "SELECT count(*) FROM public.quantity_units WHERE label='boîte'"
        )
        .fetch_one(db)
        .await
        .unwrap(),
        1
    );
    unit["csv"] = json!("origine;Nom;info\nU100;autre;Essai");
    assert_eq!(
        request(app, admin, "POST", PREVIEW, unit, 201).await["status"],
        "INVALID"
    );
    for (kind, csv) in [
        ("FAMILY", "sourceReference;label\nF1;Rechanges"),
        ("FORMAT", "sourceReference;label\nV1;Lot de douze"),
        ("STORAGE_CATEGORY", "sourceReference;label\nC1;Atelier neuf"),
        (
            "SUPPORT",
            "sourceReference;label;widthMm;depthMm;heightMm\nS1;Bois vert;1200;800;140",
        ),
        (
            "PRODUCT",
            "sourceReference;reference;name;unit;family;format\nP1;VIS-B;Vis inox;boîte;Rechanges;Lot de douze",
        ),
    ] {
        let job = request(app, admin, "POST", PREVIEW, file(kind, csv), 201).await;
        assert_eq!(job["status"], "READY", "{job}");
        assert_eq!(commit(app, admin, &job, 201).await["totals"]["applied"], 1);
    }
    let queue = request(app, admin, "GET", "/imports", Value::Null, 200).await;
    // Le second système ajoute un rapport, sans ajouter d'unité.
    assert_eq!(queue.as_array().unwrap().len(), 11);
    opening(app, db, owner, admin).await;
    limits(app, db, admin).await;
}

/// Je simule un catalogue modifié et une tentative d'entrée en rack direct.
/// Une opération confirmée aboutit à un seul document et deux places de quai.
async fn opening(app: &Router, db: &PgPool, owner: &PgPool, admin: &Session) {
    let (site, zone) = sqlx::query_as::<_, (Uuid, Uuid)>(
        "SELECT s.id,z.id FROM public.sites s JOIN public.zones z
        ON z.site_id=s.id WHERE s.code='DEPOT' AND z.code='RESERVE'",
    )
    .fetch_one(db)
    .await
    .unwrap();
    for code in ["Q3", "Q4"] {
        request(app,admin,"POST","/receiving-positions",json!({"zoneId":zone,"positionCode":code,"label":"Quai ouverture",
            "isGroundLevel":true,"maxWeightKg":null,"heightMm":null,"reason":"Position de reprise"}),201).await;
    }
    let first =
        "O1;POS-DEPOT-RESERVE-Q3;Bois vert;VIS-B;21;LOT-1;2030-06-30;20;22,25;980;Atelier neuf";
    let second = "O2;POS-DEPOT-RESERVE-Q4;Bois vert;VIS-B;12;LOT-1;2030-06-30;;;;Atelier neuf";
    let opening = |csv: String| {
        let mut body = file("OPENING_STOCK", &format!("{OPENING}{csv}"));
        body["siteId"] = json!(site);
        body
    };
    let previous = sqlx::query_scalar::<_, i64>("SELECT last_value FROM public.pallet_code_seq")
        .fetch_one(owner)
        .await
        .unwrap();
    for invalid in [
        first.replace("Q3", "Q2"),
        first.replace(";980;", ";139;"),
        first.replace("POS-DEPOT-RESERVE-Q3", "DEPOT-RESERVE-A1-01-N1-P01"),
        format!("{first}\n{}", second.replace("2030-06", "2030-07")),
    ] {
        let mut input = invalid;
        if input.contains("Q2") {
            input = input.replace("22,25", "300");
        }
        let result = request(app, admin, "POST", PREVIEW, opening(input), 201).await;
        assert_eq!(result["status"], "INVALID", "{result}");
    }
    let data = opening(format!("{first}\n{second}"));
    let old = request(app, admin, "POST", PREVIEW, data.clone(), 201).await;
    assert_eq!(old["totals"]["ready"], 2, "{old}");
    let unit_id = old["rows"][0]["values"]["productReference"]
        .as_str()
        .unwrap();
    let (product, unit) = sqlx::query_as::<_, (Uuid, Uuid)>(
        "SELECT id,unit_id FROM public.products WHERE reference=$1",
    )
    .bind(unit_id)
    .fetch_one(db)
    .await
    .unwrap();
    sqlx::query("UPDATE public.products SET version=version+1,name='Vis inox A2' WHERE id=$1 AND unit_id=$2").bind(product).bind(unit).execute(owner).await.unwrap();
    commit(app, admin, &old, 409).await;
    let job = request(app, admin, "POST", PREVIEW, data.clone(), 201).await;
    assert_eq!(
        sqlx::query_scalar::<_, i64>("SELECT last_value FROM public.pallet_code_seq")
            .fetch_one(owner)
            .await
            .unwrap(),
        previous
    );
    let result = commit(app, admin, &job, 201).await;
    assert_eq!(result["totals"]["applied"], 2);
    assert_eq!(commit(app, admin, &job, 201).await, result);
    let repeated = request(app, admin, "POST", PREVIEW, data, 201).await;
    assert_eq!(repeated["totals"]["existing"], 2);
    commit(app, admin, &repeated, 201).await;
    let duplicate = request(
        app,
        admin,
        "POST",
        PREVIEW,
        opening(first.replace("O1", "O3")),
        201,
    )
    .await;
    assert_eq!(duplicate["status"], "INVALID");
    assert!(
        duplicate["rows"][0]["errors"][0]
            .as_str()
            .unwrap()
            .contains("occupée")
    );
    let proof=sqlx::query_as::<_,(i64,i64,i64,i64)>("SELECT count(DISTINCT r.id),count(p.id),sum(gross_g)::bigint,sum(i.quantity_milli)::bigint
        FROM public.receipts r JOIN public.pallets p ON p.receipt_id=r.id JOIN public.pallet_lines i ON i.pallet_id=p.id
        WHERE r.source_system='OPENING_STOCK' AND p.receipt_state='WAITING_CHECK' AND p.category_id IS NOT NULL")
        .fetch_one(db).await.unwrap();
    assert_eq!(proof, (1, 2, 22250, 33000));
}

/// Les limites s'appliquent aux octets UTF-8 et aux lignes utiles. Je vérifie
/// la reprise du rapport même après un autre aperçu et aucun import implicite.
async fn limits(app: &Router, db: &PgPool, admin: &Session) {
    let mut rows = String::from("sourceReference;label");
    for i in 1..=200 {
        rows.push_str(&format!("\nB{i};Unité borne {i}"));
    }
    let full = request(app, admin, "POST", PREVIEW, file("UNIT", &rows), 201).await;
    assert_eq!(full["totals"]["ready"], 200);
    rows.push_str("\nB201;Unité borne 201");
    request(app, admin, "POST", PREVIEW, file("UNIT", &rows), 400).await;
    let mut bytes = String::from("sourceReference;label\nB202;Unité borne 202");
    bytes.push_str(&" ".repeat(250_000 - bytes.len()));
    request(app, admin, "POST", PREVIEW, file("UNIT", &bytes), 201).await;
    bytes.push(' ');
    request(app, admin, "POST", PREVIEW, file("UNIT", &bytes), 400).await;
    let path = format!("/imports/{}", full["id"].as_str().unwrap());
    assert_eq!(
        request(app, admin, "GET", &path, Value::Null, 200).await,
        full
    );
    assert_eq!(
        sqlx::query_scalar::<_, i64>(
            "SELECT count(*) FROM public.quantity_units WHERE label LIKE 'Unité borne %'"
        )
        .fetch_one(db)
        .await
        .unwrap(),
        0
    );
}
