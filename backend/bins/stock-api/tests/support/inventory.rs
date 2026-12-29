//! Je traverse le même routeur que le client. Le test vérifie les preuves dans
//! PostgreSQL, y compris le rejeu, la perte d'une réponse et deux responsables
//! qui tentent de décider sur la même version.
use super::{Session, call};
use axum::Router;
use serde_json::{Value, json};
use sqlx::PgPool;
use uuid::Uuid;

/// Un code inattendu doit citer le geste en cause et la réponse métier, sans cookies.
pub(super) async fn request(
    app: &Router,
    session: &Session,
    method: &str,
    url: &str,
    body: Value,
    expected: u16,
) -> Value {
    let (status, result, _) = call(app, method, url, Some(session), body).await;
    assert_eq!(status, expected, "{method} {url} : {result}");
    result
}

/// Je démarre dans la zone de démonstration isolée, indépendante des autres sites.
/// Le lecteur consulte les positions mais ne peut pas commencer une session.
pub(super) async fn check(
    app: &Router,
    db: &PgPool,
    admin: &Session,
    staff: &Session,
    reader: &Session,
) {
    let (site, zone) = sqlx::query_as::<_, (Uuid, Uuid)>(
        "SELECT s.id,z.id FROM public.sites s
        JOIN public.zones z ON z.site_id=s.id WHERE s.code='DEPOT' AND z.code='RESERVE'",
    )
    .fetch_one(db)
    .await
    .unwrap();
    let sessions = "/inventory/sessions";
    let key = Uuid::new_v4();
    let start =
        json!({"siteId":site,"zoneId":zone,"reason":"Comptage du matin","idempotencyKey":key});
    request(app, reader, "POST", sessions, start.clone(), 403).await;
    request(app, staff, "POST", sessions, start.clone(), 403).await;
    let session = request(app, admin, "POST", sessions, start.clone(), 201).await;
    assert_eq!(
        session,
        request(app, admin, "POST", sessions, start.clone(), 201).await
    );
    let intent = format!("/inventory/intents/{key}");
    assert_eq!(
        session,
        request(app, admin, "GET", &intent, Value::Null, 200).await
    );
    assert_eq!(
        request(app, reader, "GET", &intent, Value::Null, 200).await,
        Value::Null
    );
    // Un rejeu vers une autre action ne peut réutiliser cette preuve d'inventaire.
    let mut creation = super::receive::request(db).await;
    creation["idempotencyKey"] = json!(key);
    let mut movement = super::movement("DEPOT-RESERVE-A1-01-N1-P01");
    movement["idempotencyKey"] = json!(key);
    for (route, body) in [
        ("/pallets", creation),
        ("/pallets/PAL-2026-000001/move", movement),
    ] {
        assert_eq!(
            request(app, admin, "POST", route, body, 409).await["code"],
            "IDEMPOTENCY_KEY_CONFLICT"
        );
    }
    let cancelled = request(
        app,
        admin,
        "POST",
        &format!("{intent}/abandon"),
        json!({}),
        201,
    )
    .await;
    assert_eq!(cancelled["state"], "COMMITTED");
    assert_eq!(cancelled["response"], session);
    let mut stale = start;
    stale["reason"] = json!("Autre équipe");
    request(app, admin, "POST", sessions, stale.clone(), 409).await;
    let unused = Uuid::new_v4();
    stale["idempotencyKey"] = json!(unused);
    let abandonment = request(
        app,
        admin,
        "POST",
        &format!("/inventory/intents/{unused}/abandon"),
        json!({}),
        201,
    )
    .await;
    assert_eq!(abandonment["state"], "ABANDONED");
    request(app, admin, "POST", sessions, stale, 409).await;
    let list = request(
        app,
        reader,
        "GET",
        &format!("{sessions}?siteId={site}&page=1"),
        Value::Null,
        200,
    )
    .await;
    assert_eq!(list["total"], 1);
    let id = session["id"].as_str().unwrap();
    let base = format!("{sessions}/{id}");
    let closing = json!({"expectedVersion":1,"status":"CLOSED","reason":"Comptage de fin de journée","idempotencyKey":Uuid::new_v4()});
    request(
        app,
        admin,
        "POST",
        &format!("{base}/close"),
        closing.clone(),
        409,
    )
    .await;
    let positions = request(
        app,
        reader,
        "GET",
        &format!("{base}/positions"),
        Value::Null,
        200,
    )
    .await;
    assert_eq!(
        session["locationCount"],
        positions.as_array().unwrap().len()
    );
    let position = positions
        .as_array()
        .unwrap()
        .iter()
        .find(|row| row["expectedPalletCode"] == "PAL-2026-000001")
        .unwrap();
    let address = position["locationCode"].as_str().unwrap();
    let exact = request(
        app,
        staff,
        "GET",
        &format!("{base}/positions?page=50&locationCode={address}"),
        Value::Null,
        200,
    )
    .await;
    assert_eq!(exact[0], *position);
    assert_eq!(exact.as_array().unwrap().len(), 1);
    let entry = format!("{base}/observations");
    let missing_field =
        json!({"idempotencyKey":Uuid::new_v4(),"locationCode":address,"expectedSessionVersion":1});
    request(app, staff, "POST", &entry, missing_field, 400).await;
    let mut input = json!({"expectedSessionVersion":1,"locationCode":address,"palletCode":"PAL-2026-000001",
        "quantities":[{"sourceLineId":position["expectedItems"][0]["id"],"quantity":"700.125"}],
        "notes":"Compté manuellement","idempotencyKey":Uuid::new_v4()});
    request(app, reader, "POST", &entry, input.clone(), 403).await;
    let result = request(app, staff, "POST", &entry, input.clone(), 201).await;
    assert_eq!(
        result,
        request(app, staff, "POST", &entry, input.clone(), 201).await
    );
    assert_eq!(result["result"], "MISMATCH");
    assert_eq!(result["needsRecount"], false);
    input["idempotencyKey"] = json!(Uuid::new_v4());
    input["quantities"][0]["quantity"] = json!("7.0125");
    request(app, staff, "POST", &entry, input, 400).await;
    assert_eq!(quantity(db).await, 800_000);
    let state = request(app, admin, "GET", &base, Value::Null, 200).await;
    assert_eq!(state["observedCount"], 1);
    assert_eq!(state["openAnomalyCount"], 1);
    let anomalies = request(
        app,
        staff,
        "GET",
        "/anomalies?status=OPEN",
        Value::Null,
        200,
    )
    .await;
    assert_eq!(anomalies["total"], 1);
    let anomaly = &anomalies["items"][0];
    let detail = format!("/anomalies/{}", anomaly["id"].as_str().unwrap());
    assert_eq!(
        request(app, staff, "GET", &detail, Value::Null, 200).await["observations"][0],
        result
    );
    let decision = json!({"decision":"APPLY_QUANTITY","expectedVersion":1,"expectedPalletVersion":result["palletVersion"],
        "idempotencyKey":Uuid::new_v4(),"reason":"Quantité réelle vérifiée"});
    let url = format!("{detail}/decide");
    request(app, staff, "POST", &url, decision.clone(), 403).await;
    let mut competing = decision.clone();
    competing["idempotencyKey"] = json!(Uuid::new_v4());
    let (a, b) = tokio::join!(
        call(app, "POST", &url, Some(admin), decision.clone()),
        call(app, "POST", &url, Some(admin), competing.clone())
    );
    assert!(
        matches!((a.0, b.0), (201, 409) | (409, 201)),
        "{:?} {:?}",
        a.1,
        b.1
    );
    let won = if a.0 == 201 { decision } else { competing };
    assert_eq!(
        request(app, admin, "POST", &url, won, 201).await["status"],
        "RESOLVED"
    );
    assert_eq!(quantity(db).await, 700_125);
    let trace = request(app, reader, "GET", &detail, Value::Null, 200).await;
    assert_eq!(trace["actions"].as_array().unwrap().len(), 2);
    assert!(trace["actions"][0]["movementId"].is_string());
    let original = request(
        app,
        reader,
        "GET",
        &format!("{base}/positions?locationCode={address}"),
        Value::Null,
        200,
    )
    .await;
    assert_eq!(original[0]["expectedItems"][0]["quantity"], "800.000");
    assert_eq!(original[0]["lastScan"], result);
    let mut cancel = closing;
    cancel["status"] = json!("CANCELLED");
    let closed = request(app, admin, "POST", &format!("{base}/close"), cancel, 201).await;
    assert_eq!(closed["status"], "CANCELLED");
    request(app,staff,"POST",&entry,json!({"expectedSessionVersion":1,"locationCode":address,"palletCode":null,"idempotencyKey":Uuid::new_v4()}),409).await;
    manual(app, admin, staff, reader, address).await;
    super::inventory_decisions::check(app, db, admin, staff, reader, site, zone).await;
    assert!(
        sqlx::query("UPDATE public.inventory_scans SET notes='autre'")
            .execute(db)
            .await
            .is_err()
    );
}

/// Le comptage seul ne doit jamais provoquer cette variation.
async fn quantity(db: &PgPool) -> i64 {
    sqlx::query_scalar(
        "SELECT quantity_milli FROM public.pallet_lines i JOIN public.pallets p ON p.id=i.pallet_id
        WHERE p.code='PAL-2026-000001'",
    )
    .fetch_one(db)
    .await
    .unwrap()
}

/// Un signalement manuel reste attribuable mais ne peut pas créer un manque
/// à lui seul. La clôture motivée conserve la déclaration et son attribution.
async fn manual(app: &Router, admin: &Session, staff: &Session, reader: &Session, address: &str) {
    let body = json!({"title":"Film déchiré","description":"Le support est abîmé sur un côté","severity":"HIGH","locationCode":address,
       "palletCode":"PAL-2026-000001","idempotencyKey":Uuid::new_v4()});
    let report = request(app, staff, "POST", "/anomalies", body, 201).await;
    let base = format!("/anomalies/{}", report["id"].as_str().unwrap());
    request(app, reader, "GET", "/anomalies/assignees", Value::Null, 403).await;
    let users = request(app, admin, "GET", "/anomalies/assignees", Value::Null, 200).await;
    let assignment = json!({"assignedTo":users[0]["id"],"idempotencyKey":Uuid::new_v4(),"expectedVersion":1,"reason":"Vérification physique"});
    assert_eq!(
        request(
            app,
            admin,
            "POST",
            &format!("{base}/assign"),
            assignment,
            201
        )
        .await["status"],
        "IN_PROGRESS"
    );
    let mut decision = json!({"decision":"MARK_MISSING","reason":"Cas manuel","expectedVersion":2,"idempotencyKey":Uuid::new_v4()});
    request(
        app,
        admin,
        "POST",
        &format!("{base}/decide"),
        decision.clone(),
        409,
    )
    .await;
    decision["decision"] = json!("ACKNOWLEDGE");
    request(app, admin, "POST", &format!("{base}/decide"), decision, 201).await;
    assert_eq!(
        request(app, staff, "GET", &base, Value::Null, 200).await["actions"]
            .as_array()
            .unwrap()
            .len(),
        3
    );
}
