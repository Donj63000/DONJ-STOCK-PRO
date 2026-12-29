//! Je prépare un plan de stockage dans un tableur. Les erreurs, doublons,
//! conflits et confirmations perdues sont contrôlés au travers du serveur
//! réel, puis je relis les codes et le nombre de preuves dans PostgreSQL.
use super::{Session, call, inventory::request};
use axum::Router;
use serde_json::{Value, json};
use sqlx::PgPool;

const IMPORT: &str = "/racks/import";
const EXPORT: &str = "/racks/export.csv";
const HEADER: &str = "rackCode;accessMode;firstLevelOnGround;levels;depths;locationWidthMm;locationDepthMm;locationHeightMm;locationMaxWeightKg;maxWeightKg;xOriginMm;yOriginMm;zOriginMm;xStepMm;yStepMm;zStepMm;status;reason";

/// Les valeurs négatives sont des mesures. Les points-virgules dans un
/// motif entre guillemets ne changent pas le nombre de colonnes.
fn line(bay: u8, x: i32, status: &str) -> String {
    format!(
        "NORD-RESERVE-C2-{bay};FREE;false;2;3;1301;1000;1800;300,25;1500;{x};500;1000;-1301;0;1800;{status};\"Contrôle du soir ; côté cour\""
    )
}
fn preview(data: &str) -> Value {
    json!({"csv":data,"dryRun":true,"reason":"Plan de stockage C2"})
}
fn commit(data: &str, token: &Value) -> Value {
    json!({"csv":data,"dryRun":false,"reason":"Plan de stockage C2","previewToken":token})
}

/// Une seule capture de plan peut être confirmée par le même responsable.
/// Aucune première ligne d'un fichier invalide ne doit être écrite.
pub(super) async fn check(app: &Router, db: &PgPool, admin: &Session, reader: &Session) {
    let a = line(80, 950000, "MAINTENANCE");
    let b = line(81, 960000, "AVAILABLE");
    let file = format!("\u{feff}{HEADER}\r\n{a}\r\n{b}\r\n");
    request(app, reader, "POST", IMPORT, preview(&file), 403).await;
    request(app, reader, "GET", EXPORT, Value::Null, 403).await;
    let bad = line(82, 950010, "BLOCKED");
    let broken = format!(
        "{HEADER}\n{a}\n{a}\n{bad}\n{b};indésirable\n{}",
        line(83, 970000, "OCCUPIED")
    );
    let invalid = request(app, admin, "POST", IMPORT, preview(&broken), 201).await;
    assert_eq!(invalid["summary"]["invalidRows"], 4, "{invalid}");
    assert!(invalid.get("previewToken").is_none());
    assert_eq!(invalid["canCommit"], false);
    let valid = request(app, admin, "POST", IMPORT, preview(&file), 201).await;
    assert_eq!(valid["summary"]["created"], 2, "{valid}");
    let token = &valid["previewToken"];
    assert_eq!(
        request(app, reader, "GET", "/racks?q=C2-8", Value::Null, 200).await["total"],
        0
    );
    request(app, admin, "POST", IMPORT, commit(&broken, token), 409).await;
    let (a, b) = tokio::join!(
        call(app, "POST", IMPORT, Some(admin), commit(&file, token)),
        call(app, "POST", IMPORT, Some(admin), commit(&file, token))
    );
    assert_eq!((a.0, b.0), (201, 201), "{} {}", a.1, b.1);
    assert_eq!(a.1, b.1);
    assert_eq!(a.1["applied"], true);
    let url = "/racks/NORD-RESERVE-C2-80";
    let created = request(app, admin, "GET", url, Value::Null, 200).await;
    assert_eq!(created["status"], "MAINTENANCE");
    assert_eq!(created["measurementAttestation"], Value::Null);
    assert_eq!(created["totalLocations"], 6);
    assert_eq!(created["locations"][0]["maxWeightKg"], "300.25");
    let same = request(app, admin, "POST", IMPORT, preview(&file), 201).await;
    assert_eq!(same["canCommit"], false, "{same}");
    assert_eq!(same["summary"]["invalidRows"], 0);
    let (status, csv, headers) = call(app, "GET", EXPORT, Some(admin), Value::Null).await;
    assert_eq!(status, 200, "{csv}");
    assert_eq!(headers["content-type"], "text/csv; charset=utf-8");
    let content = csv.as_str().unwrap();
    let row = content
        .lines()
        .find(|line| line.contains("NORD-RESERVE-C2-80"))
        .unwrap();
    assert!(row.contains(";-1301;"));
    let roundtrip = format!("{}\n{row}", content.lines().next().unwrap());
    assert_eq!(
        request(app, admin, "POST", IMPORT, preview(&roundtrip), 201).await["summary"]["invalidRows"],
        0
    );
    let edited = file.replace("MAINTENANCE", "AVAILABLE");
    let inspection = request(app, admin, "POST", IMPORT, preview(&edited), 201).await;
    assert_eq!(inspection["summary"]["updated"], 1);
    request(
        app,
        admin,
        "PATCH",
        url,
        json!({"expectedVersion":1,"status":"BLOCKED","reason":"Travaux imprévus"}),
        200,
    )
    .await;
    assert_eq!(
        request(
            app,
            admin,
            "POST",
            IMPORT,
            commit(&edited, &inspection["previewToken"]),
            409
        )
        .await["code"],
        "RACK_CSV_PREVIEW_STALE"
    );
    request(
        app,
        admin,
        "DELETE",
        "/racks/NORD-RESERVE-C2-81",
        json!({"reason":"Rack temporaire"}),
        200,
    )
    .await;
    let next = request(app, admin, "POST", IMPORT, preview(&edited), 201).await;
    assert_eq!(next["summary"]["restored"], 1);
    let applied = request(
        app,
        admin,
        "POST",
        IMPORT,
        commit(&edited, &next["previewToken"]),
        201,
    )
    .await;
    assert_eq!(applied["applied"], true);
    assert_eq!(sqlx::query_as::<_,(i64,i64,i64)>("SELECT count(*) FILTER(WHERE operation='RACK_CREATED'),
        count(*) FILTER(WHERE operation='RACK_RESTORED'),count(*) FILTER(WHERE operation='RACK_UPDATED')
        FROM public.audit_events WHERE details->>'rackCode' IN ('NORD-RESERVE-C2-80','NORD-RESERVE-C2-81')")
        .fetch_one(db).await.unwrap(),(2,1,2));
}
