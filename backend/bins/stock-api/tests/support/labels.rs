//! Je traverse le routeur réel pour préparer, contrôler, réimprimer et relire
//! les étiquettes. Je vérifie séparément le journal et l'activation après mouvement
//! afin qu'une prévisualisation ou la lecture d'un autre code ne suffise jamais.

use super::{FIRST, FREE, SECOND, Session, call};
use axum::Router;
use base64::{Engine, engine::general_purpose::STANDARD};
use serde_json::{Value, json};
use sqlx::PgPool;
use uuid::Uuid;

const EVIDENCE: &str = "/api/imports/activation-evidence";

/// Je vérifie le contrat HTTP avant de lire les données d'une réponse.
async fn post(app: &Router, session: &Session, path: &str, body: Value, expected: u16) -> Value {
    let (status, result, h) = call(app, "POST", path, Some(session), body).await;
    assert_eq!(status, expected, "{path} {result}");
    assert_eq!(h["cache-control"], "no-store");
    result
}

/// Les deux images sont autonomes, sans dépendance réseau, script ou texte brut.
fn check_image(image: &Value) {
    let encoded = image
        .as_str()
        .unwrap()
        .strip_prefix("data:image/svg+xml;base64,")
        .unwrap();
    let data = String::from_utf8(STANDARD.decode(encoded).unwrap()).unwrap();
    assert!(
        data.starts_with("<svg xmlns=") && data.contains("<path d=\"M") && data.ends_with("</svg>")
    );
    assert!(!data.contains("<script") && !data.contains("PAL-"));
}

/// Une panne laisse la première demande ouverte. Deux préparations et deux
/// confirmations simultanées doivent désigner le même job et une seule preuve.
async fn first_print(app: &Router, a: &Session, reader: &Session, code: &str, db: &PgPool) {
    let path = format!("/api/labels/pallets/{code}/first-print-job");
    let confirm = format!("{path}/confirm");
    assert_eq!(call(app, "POST", &path, None, json!({})).await.0, 401);
    post(app, reader, &path, json!({}), 403).await;
    let wrong = Session {
        cookie: a.cookie.clone(),
        csrf: "incorrect".into(),
    };
    post(app, &wrong, &path, json!({}), 403).await;
    for invalid in [
        json!({"actorId":Uuid::new_v4()}),
        json!({"sizePreset":"CUSTOM","widthMm":59.99,"heightMm":40}),
        json!({"widthMm":90}),
        json!({"template":"RACK"}),
        json!({"printerName":"A\nB"}),
    ] {
        post(app, a, &path, invalid, 400).await;
    }
    post(app, a, &confirm, json!({"verifiedCode":code}), 404).await;
    let (job, other) = tokio::join!(
        post(app, a, &path, json!({}), 201),
        post(app, a, &path, json!({}), 201)
    );
    assert_eq!(job, other);
    assert_eq!(job["job"]["status"], "REQUESTED");
    assert_eq!(job["job"]["targetCode"], code);
    assert_eq!(job["label"]["code"], code);
    check_image(&job["label"]["qrDataUri"]);
    check_image(&job["label"]["barcodeDataUri"]);
    assert_eq!(
        call(app, "GET", EVIDENCE, Some(a), Value::Null).await.1["printedLabel"],
        false
    );
    post(app, a, &confirm, json!({"status":"FAILED"}), 400).await;
    assert_eq!(
        post(
            app,
            a,
            &confirm,
            json!({"status":"FAILED","reason":"Papier épuisé"}),
            200
        )
        .await,
        job
    );
    assert_eq!(
        post(
            app,
            a,
            &confirm,
            json!({"verifiedCode":"PAL-2026-000006"}),
            409
        )
        .await["code"],
        "LABEL_SCAN_MISMATCH"
    );
    assert_eq!(post(app, a, &path, json!({}), 201).await, job);
    let ok = json!({"status":"PRINTED","verifiedCode":code});
    let (done, replay) = tokio::join!(
        post(app, a, &confirm, ok.clone(), 200),
        post(app, a, &confirm, ok, 200)
    );
    assert_eq!(done, replay);
    assert_eq!(done["job"]["status"], "PRINTED");
    assert_eq!(done["job"]["id"], job["job"]["id"]);
    assert_eq!(post(app, a, &path, json!({}), 201).await, done);
    let evidence = call(app, "GET", EVIDENCE, Some(a), Value::Null).await.1;
    assert_eq!(evidence["printedLabel"], true);
    assert_eq!(evidence["verifiedScan"], true);
    assert_eq!(evidence["complete"], false);
    let counts = sqlx::query_as::<_, (i64, i64, i64)>(
        "SELECT
        count(*) FILTER(WHERE operation='LABEL_PRINT_REQUESTED'),
        count(*) FILTER(WHERE operation='LABEL_FIRST_PRINT_ATTEMPT_FAILED'),
        count(*) FILTER(WHERE operation='LABEL_PRINTED')
        FROM public.audit_events WHERE details->>'jobId'=$1",
    )
    .bind(job["job"]["id"].as_str().unwrap())
    .fetch_one(db)
    .await
    .unwrap();
    assert_eq!(counts, (1, 1, 1));
    assert!(
        sqlx::query(
            "UPDATE public.label_print_jobs SET status='REQUESTED',completed_at=NULL,
        completed_by=NULL,verified_code=NULL WHERE status='PRINTED'"
        )
        .execute(db)
        .await
        .is_err()
    );
    assert!(
        sqlx::query("DELETE FROM public.label_print_jobs")
            .execute(db)
            .await
            .is_err()
    );
}

/// Le duplicata garde le même code malgré le changement de position. Je vérifie
/// la présence des deux impressions et du motif dans l'historique du responsable.
async fn reprint(app: &Router, a: &Session, reader: &Session, code: &str) {
    let path = format!("/labels/pallets/{code}/print-jobs");
    assert_eq!(
        call(app, "GET", &path, Some(reader), Value::Null).await.0,
        403
    );
    post(app, reader, &path, json!({}), 403).await;
    assert_eq!(
        post(app, a, &path, json!({}), 400).await["code"],
        "LABEL_REASON_REQUIRED"
    );
    let next=post(app,a,&path,json!({"reason":"Étiquette abîmée","template":"PALLET",
        "printerName":"Quai 1","sizePreset":"CUSTOM","widthMm":35.25,"heightMm":36,"codeFormat":"QR_ONLY"}),201).await;
    assert_eq!(next["label"]["widthMm"], 35.25);
    assert!(next["label"]["barcodeDataUri"].is_null());
    let confirm = format!(
        "/labels/print-jobs/{}/confirm",
        next["job"]["id"].as_str().unwrap()
    );
    post(app, a, &confirm, json!({}), 400).await;
    post(app, a, &confirm, json!({"verifiedCode":code}), 200).await;
    assert_eq!(
        post(app, a, &confirm, json!({"verifiedCode":code}), 409).await["code"],
        "PRINT_JOB_ALREADY_COMPLETED"
    );
    let history = call(app, "GET", &path, Some(a), Value::Null).await.1;
    assert_eq!(history["total"], 2);
    assert_eq!(history["jobs"][0]["job"]["reason"], "Étiquette abîmée");
    assert_eq!(history["jobs"][0]["label"]["code"], code);
    assert_eq!(history["jobs"][1]["label"]["code"], code);
}

/// Une nouvelle préparation remplace la précédente sans supprimer ses paramètres.
/// Un échec ou une annulation sans explication ne clôture pas l'impression.
async fn rack_and_location(app: &Router, a: &Session) {
    for (path, status) in [
        ("/labels/racks/DEPOT-RESERVE-A1-01/print-jobs", "FAILED"),
        (
            "/labels/locations/DEPOT-RESERVE-A1-01-N2-P01/print-jobs",
            "CANCELLED",
        ),
    ] {
        let first = post(app, a, path, json!({}), 201).await;
        let next = post(
            app,
            a,
            path,
            json!({"codeFormat":"BARCODE_ONLY","sizePreset":"COMPACT_60X40"}),
            201,
        )
        .await;
        assert!(next["label"]["qrDataUri"].is_null());
        check_image(&next["label"]["barcodeDataUri"]);
        let confirm = format!(
            "/labels/print-jobs/{}/confirm",
            next["job"]["id"].as_str().unwrap()
        );
        post(app, a, &confirm, json!({"status":status}), 400).await;
        post(
            app,
            a,
            &confirm,
            json!({"status":status,"reason":"Contrôle du poste"}),
            200,
        )
        .await;
        let history = call(app, "GET", path, Some(a), Value::Null).await.1;
        assert_eq!(history["jobs"][0]["job"]["status"], status);
        assert_eq!(history["jobs"][1]["job"]["status"], "CANCELLED");
        assert_eq!(history["jobs"][1]["job"]["id"], first["job"]["id"]);
    }
}

/// Si une seule adresse est absente ou si l'une des trois lectures est incorrecte,
/// la planche entière reste inchangée. Les positions non lues n'ont aucun faux scan.
async fn sheet(app: &Router, a: &Session, db: &PgPool) {
    let path = "/labels/locations/print-jobs/batch";
    let confirm = "/labels/print-jobs/batch-confirm";
    let mut request = json!({"siteCode":"DEPOT","zoneCode":"RESERVE","aisle":"A1",
        "bayFrom":1,"bayTo":2,"levels":[1],"depths":[4,2,1,3],"template":"LOCATION"});
    post(app, a, path, request.clone(), 404).await;
    request["bayTo"] = json!(99);
    post(app, a, path, request.clone(), 400).await;
    request["bayTo"] = json!(1);
    let page = post(app, a, path, request, 201).await;
    assert_eq!(page["total"], 4);
    let jobs = page["jobs"].as_array().unwrap();
    let ids: Vec<_> = jobs.iter().map(|j| j["job"]["id"].clone()).collect();
    let scans: Vec<_> = [0, 2, 3]
        .iter()
        .map(|&i: &usize| json!({"jobId":ids[i],"verifiedCode":jobs[i]["job"]["targetCode"]}))
        .collect();
    let mut body = json!({"jobIds":ids,"verifiedCodes":scans});
    let mut bad = body.clone();
    bad["verifiedCodes"][2]["verifiedCode"] = json!("PAL-2026-000001");
    post(app, a, confirm, bad, 409).await;
    post(app, a, confirm, json!({"jobIds":ids}), 400).await;
    let result = post(app, a, confirm, body.take(), 200).await;
    assert_eq!(
        result["requiredVerificationJobIds"],
        json!([ids[0], ids[2], ids[3]])
    );
    assert_eq!(result["jobs"][1]["job"]["status"], "PRINTED");
    let counts = sqlx::query_as::<_, (i64, i64)>(
        "SELECT count(*),count(verified_code)
        FROM public.label_print_jobs WHERE batch_id IS NOT NULL AND status='PRINTED'",
    )
    .fetch_one(db)
    .await
    .unwrap();
    assert_eq!(counts, (4, 3));
}

/// Je reprends le gagnant de la course quelle que soit son identité. L'activation
/// exige un nouveau déplacement de cette palette après son contrôle d'impression.
pub async fn check_labels(app: &Router, a: &Session, reader: &Session, db: &PgPool) {
    let code=sqlx::query_scalar::<_,String>("SELECT p.code FROM public.pallets p JOIN public.locations l ON l.id=p.location_id WHERE l.code=$1")
        .bind(FREE).fetch_one(db).await.unwrap();
    let target = match code.as_str() {
        FIRST => "DEPOT-RESERVE-A1-01-N1-P01",
        SECOND => "DEPOT-RESERVE-A1-01-N1-P02",
        _ => panic!("Palette inattendue"),
    };
    first_print(app, a, reader, &code, db).await;
    let movement = json!({"expectedVersion":2,"expectedSourceLocationCode":FREE,"toLocationCode":target,"idempotencyKey":Uuid::new_v4()});
    post(app, a, &format!("/pallets/{code}/move"), movement, 201).await;
    assert_eq!(
        call(app, "GET", EVIDENCE, Some(a), Value::Null).await.1["complete"],
        true
    );
    reprint(app, a, reader, &code).await;
    rack_and_location(app, a).await;
    sheet(app, a, db).await;
}
