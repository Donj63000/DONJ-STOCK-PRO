//! Je simule un blocage du lot de film qui figure à la fois sur une palette
//! simple et sur une mixte. Les cartons et les autres lots restent distincts.
//! Toutes les écritures sont sur la base de recette isolée du lanceur.
use super::{Session, inventory::request, movement};
use axum::Router;
use serde_json::{Value, json};
use sqlx::PgPool;
use uuid::Uuid;

const LOT: &str = "/batch-quality?lotNumber=essai-film-50";

/// Les deux palettes restent au même endroit. Une version périmée ou la
/// perte de la réponse HTTP ne doit pas produire une seconde décision.
pub(super) async fn check(
    app: &Router,
    owner: &PgPool,
    admin: &Session,
    driver: &Session,
    reader: &Session,
) {
    request(app, reader, "GET", LOT, Value::Null, 403).await;
    request(app, driver, "GET", LOT, Value::Null, 403).await;
    request(
        app,
        admin,
        "GET",
        "/batch-quality?pageSize=101",
        Value::Null,
        400,
    )
    .await;
    request(
        app,
        admin,
        "GET",
        "/batch-quality?siteId=1",
        Value::Null,
        400,
    )
    .await;
    let items = request(app, admin, "GET", LOT, Value::Null, 200).await;
    assert_eq!(items["total"], 1);
    let batch = &items["items"][0];
    assert_eq!(batch["qualityStatus"], "OK");
    assert_eq!(batch["version"], 1);
    let id = batch["id"].as_str().unwrap();
    let base = format!("/batch-quality/{id}");
    let impacts = format!("{base}/pallets");
    let decisions = format!("{base}/decisions");
    let page = request(
        app,
        admin,
        "GET",
        &format!("{impacts}?page=2&pageSize=1"),
        Value::Null,
        200,
    )
    .await;
    assert_eq!(page["total"], 2);
    assert_eq!(page["items"].as_array().unwrap().len(), 1);
    let history = request(
        app,
        admin,
        "GET",
        &format!("{base}/movements"),
        Value::Null,
        200,
    )
    .await;
    assert_eq!(history["total"], 2);
    let key = Uuid::new_v4();
    let mut body =
        json!({"idempotencyKey":key,"expectedVersion":1,"qualityStatus":"QUARANTINE","reason":" "});
    request(app, admin, "POST", &decisions, body.clone(), 400).await;
    body["reason"] = json!("Contrôle à la réception");
    request(app, driver, "POST", &decisions, body.clone(), 403).await;
    let proof = format!("{base}/decision-intents/{key}");
    assert!(
        request(app, admin, "GET", &proof, Value::Null, 200)
            .await
            .is_null()
    );
    let (a, b) = tokio::join!(
        request(app, admin, "POST", &decisions, body.clone(), 201),
        request(app, admin, "POST", &decisions, body.clone(), 201)
    );
    assert_eq!(a, b);
    assert_eq!(a["affectedPalletCountAtDecision"], 2);
    assert_eq!(a["batch"]["version"], 2);
    assert_eq!(
        request(app, admin, "GET", &proof, Value::Null, 200).await,
        a
    );
    let linked = request(app, admin, "GET", &impacts, Value::Null, 200).await;
    assert!(
        linked["items"]
            .as_array()
            .unwrap()
            .iter()
            .all(|row| row["hasNonConformingLine"] == true)
    );
    for (number, position) in [(2, "N1-P02"), (3, "N2-P02")] {
        let url = format!("/pallets/PAL-2026-{number:06}");
        let record = request(app, reader, "GET", &url, Value::Null, 200).await;
        assert!(
            record["items"]
                .as_array()
                .unwrap()
                .iter()
                .any(|i| i["qualityStatus"] == "QUARANTINE" && i["batchId"] == id)
        );
        let input = movement(&format!("DEPOT-RESERVE-A1-01-{position}"));
        let error = request(app, driver, "POST", &format!("{url}/move"), input, 409).await;
        assert_eq!(error["code"], "PALLET_QUALITY_BLOCKED");
        request(
            app,
            driver,
            "POST",
            &format!("{url}/move-suggestions"),
            json!({}),
            409,
        )
        .await;
    }
    body["qualityStatus"] = json!("OK");
    request(app, admin, "POST", &decisions, body.clone(), 409).await;
    body["idempotencyKey"] = json!(Uuid::new_v4());
    request(app, admin, "POST", &decisions, body.clone(), 409).await;
    body["expectedVersion"] = json!(2);
    body["reason"] = json!("Contrôle du lot terminé");
    // Ce défaut indépendant se trouve sur la ligne de cartons de la mixte.
    let damage = "UPDATE public.pallet_lines SET quality_status=$1 WHERE reference='CARTON-40'
                AND pallet_id=(SELECT id FROM public.pallets WHERE code='PAL-2026-000003')";
    sqlx::query(damage)
        .bind("DAMAGED")
        .execute(owner)
        .await
        .unwrap();
    let released = request(app, admin, "POST", &decisions, body, 201).await;
    assert_eq!(released["batch"]["qualityStatus"], "OK");
    let current = request(app, admin, "GET", &impacts, Value::Null, 200).await;
    for row in current["items"].as_array().unwrap() {
        assert_eq!(
            row["hasNonConformingLine"],
            row["palletCode"] == "PAL-2026-000003"
        );
    }
    // Une preuve déjà obtenue reste celle de l'époque, même après libération.
    assert_eq!(
        request(app, admin, "GET", &proof, Value::Null, 200).await,
        a
    );
    assert_eq!(
        sqlx::query_scalar::<_, i64>(
            "SELECT count(*) FROM public.audit_events
        WHERE operation='BATCH_QUALITY_CHANGED' AND subject_id=$1::text::uuid"
        )
        .bind(id)
        .fetch_one(owner)
        .await
        .unwrap(),
        2
    );
    assert_eq!(
        sqlx::query_scalar::<_, i64>("SELECT count(*) FROM public.movements WHERE kind='MOVE'")
            .fetch_one(owner)
            .await
            .unwrap(),
        0
    );
    sqlx::query(damage).bind("OK").execute(owner).await.unwrap();
}
