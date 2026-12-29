//! Je simule un responsable corrigeant une étiquette puis séparant une partie
//! abîmée du lot. Les requêtes utilisent l'application et son compte restreint
//! sur la base de test temporaire, sans écriture SQL de préparation.
use super::{Session, call, inventory::request, racks, receive};
use axum::Router;
use serde_json::{Value, json};
use sqlx::PgPool;
use uuid::Uuid;

#[path = "quantity_unit.rs"]
mod quantity_unit;

/// Je prépare deux palettes du même lot. Une date découverte sur l'une devra
/// apparaître sur l'autre sans modifier son mouvement de réception.
async fn receive_pair(app: &Router, db: &PgPool, a: &Session) -> (Value, String, String) {
    request(app, a, "POST", "/racks", racks::request(83, 1_100_000), 201).await;
    let (site, zone) = sqlx::query_as::<_, (Uuid, Uuid)>(
        "SELECT site_id,zone_id FROM public.racks WHERE code='NORD-RESERVE-C2-83'",
    )
    .fetch_one(db)
    .await
    .unwrap();
    let mut body = receive::request(db).await;
    body["siteId"] = json!(site);
    body["zoneId"] = json!(zone);
    body["locationCode"] = json!("NORD-RESERVE-C2-83-N1-P02");
    body["items"] = json!([{"productId":body["items"][0]["productId"],"quantity":"12","netWeightKg":"24.009","lotNumber":"r07"}]);
    let first = request(app, a, "POST", "/pallets", body.clone(), 201).await;
    body["locationCode"] = json!("NORD-RESERVE-C2-83-N2-P02");
    body["idempotencyKey"] = json!(Uuid::new_v4());
    let second = request(app, a, "POST", "/pallets", body.clone(), 201).await;
    (
        body,
        first["pallet"]["code"].as_str().unwrap().to_owned(),
        second["pallet"]["code"].as_str().unwrap().to_owned(),
    )
}

/// Je vérifie les refus avant la première écriture puis deux envois identiques.
/// Un conflit ultérieur ne doit pas consommer la clé ni fausser le stock.
pub(super) async fn check(app: &Router, db: &PgPool, a: &Session, reader: &Session) {
    let (created, code, second) = receive_pair(app, db, a).await;
    let base = format!("/pallets/{code}");
    let save = format!("{base}/corrections");
    let lines = format!("{base}/reclassification-lines");
    let key = Uuid::new_v4();
    let proof = format!("{base}/correction-intents/{key}");
    let trait_id: Uuid = sqlx::query_scalar(
        "SELECT id FROM public.pallet_characteristics WHERE archived_at IS NULL LIMIT 1",
    )
    .fetch_one(db)
    .await
    .unwrap();
    let original = request(app, a, "GET", &lines, Value::Null, 200).await;
    let mut edit = json!({"idempotencyKey":key,"siteId":created["siteId"],"zoneId":created["zoneId"],"expectedVersion":1,
        "reason":"Étiquette et date vérifiées","sscc":"test-r07","status":"IN_STOCK","storageCategoryId":null,
        "grossWeightKg":"101.234","heightMm":1200,"palletSupportId":created["palletSupportId"],
        "palletCharacteristicIds":[trait_id],"items":created["items"]});
    edit["items"][0]["qualityStatus"] = json!("OK");
    edit["items"][0]["dlc"] = json!("2032-02-29");
    request(app, reader, "GET", &lines, Value::Null, 403).await;
    request(app, reader, "POST", &save, edit.clone(), 403).await;
    assert_eq!(call(app, "POST", &save, None, edit.clone()).await.0, 401);
    for (field, value, status) in [
        ("expectedVersion", json!(2), 409),
        ("reason", json!("  "), 400),
        ("grossWeightKg", json!("24.008"), 400),
        ("heightMm", json!(1801), 409),
        ("grossWeightKg", json!("650.006"), 409),
        ("actorId", json!(Uuid::new_v4()), 400),
        ("zoneId", json!(Uuid::new_v4()), 409),
        ("status", json!("RESERVED"), 400),
    ] {
        let mut bad = edit.clone();
        bad[field] = value;
        request(app, a, "POST", &save, bad, status).await;
    }
    assert!(
        request(app, a, "GET", &proof, Value::Null, 200)
            .await
            .is_null()
    );
    let (saved, replayed) = tokio::join!(
        request(app, a, "POST", &save, edit.clone(), 201),
        request(app, a, "POST", &save, edit.clone(), 201)
    );
    assert_eq!(saved, replayed);
    assert_eq!(saved["pallet"]["version"], 2);
    assert_eq!(saved["pallet"]["lastMovementType"], "CORRECTION");
    assert_eq!(saved["pallet"]["sscc"], "TEST-R07");
    assert_eq!(
        saved["pallet"]["palletCharacteristics"][0]["id"],
        json!(trait_id)
    );
    let other = request(
        app,
        a,
        "GET",
        &format!("/pallets/{second}/reclassification-lines"),
        Value::Null,
        200,
    )
    .await;
    assert_eq!(other["lines"][0]["dlc"], "2032-02-29");
    let mut conflict = edit.clone();
    conflict["reason"] = json!("Motif changé après validation");
    assert_eq!(
        request(app, a, "POST", &save, conflict, 409).await["code"],
        "IDEMPOTENCY_KEY_CONFLICT"
    );
    let mut duplicate = edit.clone();
    duplicate["idempotencyKey"] = json!(Uuid::new_v4());
    assert_eq!(
        request(
            app,
            a,
            "POST",
            &format!("/pallets/{second}/corrections"),
            duplicate,
            409
        )
        .await["code"],
        "SSCC_ALREADY_USED"
    );
    edit["expectedVersion"] = json!(2);
    edit["idempotencyKey"] = json!(Uuid::new_v4());
    assert_eq!(
        request(app, a, "POST", &save, edit.clone(), 409).await["code"],
        "PALLET_UNCHANGED"
    );
    edit["items"][0]["dlc"] = json!("2032-02-28");
    assert_eq!(
        request(app, a, "POST", &save, edit.clone(), 409).await["code"],
        "BATCH_CONFLICT"
    );
    let data = request(app, a, "GET", &lines, Value::Null, 200).await;
    let source = &data["lines"][0]["id"];
    assert_eq!(*source, original["lines"][0]["id"]);
    let batch = &data["lines"][0]["batchId"];
    let reclass = format!("{base}/reclassifications");
    let split_key = Uuid::new_v4();
    let split_proof = format!("{base}/reclassification-intents/{split_key}");
    let mut change = json!({"siteId":created["siteId"],"expectedVersion":2,"idempotencyKey":split_key,
        "sourceLineId":source,"quantity":"2.125","targetQualityStatus":"DAMAGED",
        "targetNetWeightKg":"4.007","reason":"Deux colis abîmés au déchargement"});
    for (field, value) in [
        ("quantity", json!("12.001")),
        ("quantity", json!("0.0001")),
        ("targetNetWeightKg", json!("24.009")),
        ("targetNetWeightKg", Value::Null),
        ("targetQualityStatus", json!("OK")),
        ("sourceLineId", json!("0")),
    ] {
        let mut bad = change.clone();
        bad[field] = value;
        request(app, a, "POST", &reclass, bad, 400).await;
    }
    // Deux responsables partent de la même version. Une seule décision peut
    // être enregistrée, même si les deux demandes arrivent en même temps.
    let mut concurrent = change.clone();
    let other_key = Uuid::new_v4();
    concurrent["idempotencyKey"] = json!(other_key);
    let (first, second) = tokio::join!(
        call(app, "POST", &reclass, Some(a), change.clone()),
        call(app, "POST", &reclass, Some(a), concurrent)
    );
    let (ok, failed, proof_url) = if first.0 == 201 {
        (first, second, split_proof)
    } else {
        (
            second,
            first,
            format!("{base}/reclassification-intents/{other_key}"),
        )
    };
    assert_eq!(ok.0, 201, "{}", ok.1);
    assert_eq!(failed.1["code"], "PALLET_VERSION_CONFLICT");
    let split = ok.1;
    assert_eq!(split["version"], 3);
    assert_eq!(split["lines"][0]["quantity"], "9.875");
    assert_eq!(split["lines"][1]["quantity"], "2.125");
    assert_eq!(split["lines"][0]["netWeightKg"], "20.002");
    assert_eq!(split["lines"][1]["netWeightKg"], "4.007");
    assert_eq!(split["lines"][1]["qualityStatus"], "DAMAGED");
    assert_eq!(split["destinationLineId"], split["lines"][1]["id"]);
    assert_eq!(
        request(app, a, "GET", &proof, Value::Null, 200).await,
        saved
    );
    request(app, reader, "GET", &proof_url, Value::Null, 403).await;
    change["idempotencyKey"] = json!(Uuid::new_v4());
    change["expectedVersion"] = json!(3);
    change["sourceLineId"] = split["destinationLineId"].clone();
    change["targetQualityStatus"] = json!("OK");
    let decisions = format!("/batch-quality/{}/decisions", batch.as_str().unwrap());
    request(app,a,"POST",&decisions,json!({"expectedVersion":2,"qualityStatus":"QUARANTINE","reason":"Contrôle du lot","idempotencyKey":Uuid::new_v4()}),201).await;
    assert_eq!(
        request(app, a, "POST", &reclass, change.clone(), 409).await["code"],
        "BATCH_STATUS_FORBIDDEN"
    );
    request(app,a,"POST",&decisions,json!({"expectedVersion":3,"qualityStatus":"OK","reason":"Contrôle terminé","idempotencyKey":Uuid::new_v4()}),201).await;
    let merged = request(app, a, "POST", &reclass, change.clone(), 201).await;
    assert_eq!(merged["destinationLineId"], *source);
    assert_eq!(merged["lines"], data["lines"]);
    assert_eq!(
        request(app, a, "GET", &proof_url, Value::Null, 200).await,
        split
    );
    assert_eq!(request(app, a, "POST", &reclass, change, 201).await, merged);
    // Le changement de lot doit être visible depuis les deux historiques
    // et l'ancienne caractéristique ne doit plus être comptée sur la palette.
    edit["expectedVersion"] = json!(4);
    edit["items"][0]["lotNumber"] = json!("R07-B");
    edit["palletCharacteristicIds"] = json!([]);
    let replaced = request(app, a, "POST", &save, edit, 201).await;
    assert_eq!(replaced["pallet"]["palletCharacteristics"], json!([]));
    let trace=sqlx::query_as::<_,(i64,i64,i64,i64,i64)>("SELECT
        (SELECT count(*) FROM public.movements WHERE pallet_id=p.id AND kind='CORRECTION' AND from_id=to_id),
        (SELECT count(*) FROM public.audit_events WHERE subject_id=p.id AND operation IN ('PALLET_CORRECTED','PALLET_CONTENT_RECLASSIFIED')
          AND details ? 'before' AND details ? 'after' AND details ? 'reason'),
        (SELECT count(*) FROM public.movement_batches WHERE movement_id::text=$2),
        (SELECT count(*) FROM public.pallet_characteristic_assignments WHERE pallet_id=p.id AND retired_at IS NOT NULL),
        (SELECT count(*) FROM public.pallet_lines WHERE pallet_id=p.id AND retired_at IS NOT NULL)
        FROM public.pallets p WHERE p.code=$1").bind(&code).bind(replaced["movementId"].as_str().unwrap()).fetch_one(db).await.unwrap();
    assert_eq!(trace, (4, 4, 2, 1, 2));
    quantity_unit::check(app, db, a, created).await;
}
