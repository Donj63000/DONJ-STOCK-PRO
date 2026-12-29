//! Je traverse le vrai routeur sur un stock éphémère distinct. Je vérifie
//! la reprise d'un cariste et la cohérence du journal après interruption.
use axum::Router;
#[path = "support/http.rs"]
mod http;
use http::{Session, call, login};
use platform::{Context, Identity, Service};
use serde_json::{Value, json};
use sqlx::PgPool;
use stock_api::{SCHEMA, bootstrap, trial};
use uuid::Uuid;

/// Les paramètres sont volontairement différents des variables d’une entreprise.
async fn isolated_pool(key: &str, prefix: &str) -> PgPool {
    let url = std::env::var(key).expect("Utiliser le lanceur PostgreSQL temporaire");
    let (auth, tail) = url
        .strip_prefix("postgresql://")
        .unwrap()
        .split_once("@127.0.0.1:")
        .unwrap();
    let (name, password) = auth.split_once(':').unwrap();
    let (port, db) = tail.split_once('/').unwrap();
    assert!(port.parse::<u16>().is_ok_and(|v| v > 0));
    for (value, expected) in [(name, prefix), (db, "donj_test_")] {
        let suffix = value.strip_prefix(expected).unwrap();
        assert!(suffix.len() == 24 && suffix.bytes().all(|c| c.is_ascii_hexdigit()));
    }
    assert!(password.bytes().all(|b| b.is_ascii_hexdigit()));
    let pool = platform::connect(&url).await.unwrap();
    let marker: String = sqlx::query_scalar("SELECT current_setting('cluster_name')")
        .fetch_one(&pool)
        .await
        .unwrap();
    assert!(marker.len() == 48 && marker.bytes().all(|c| c.is_ascii_hexdigit()));
    assert!(std::env::var("DONJ_TEST_CLUSTER_MARKER").is_ok_and(|wanted| wanted == marker));
    pool
}

const PROPOSE: &str = "/api/pallets/exit-proposals";
const CONFIRM: &str = "/api/pallets/exit-calculation/confirm";
const MISSIONS: &str = "/api/pallet-exit-missions";
const TARGET: &str = "PAL-2026-000004";
const FRONT: &str = "PAL-2026-000006";
const P04: &str = "DEPOT-RESERVE-B1-01-N1-P04";
const P03: &str = "DEPOT-RESERVE-B1-01-N1-P03";

fn router(id: Identity, db: &PgPool) -> Router {
    platform::application(
        Context {
            mfa: platform::MfaRequirement::Optional,
            db: db.clone(),
            identity: id,
            schema: SCHEMA,
            origin: "http://127.0.0.1:4173".to_owned(),
        },
        stock_api::routes(),
    )
}

/// L'appel échoue avec le message métier et la route qui a refusé la demande.
async fn route(app: &Router, session: &Session, url: &str, body: Value, expected: u16) -> Value {
    let (status, result, _) = call(
        app,
        if body.is_null() { "GET" } else { "POST" },
        url,
        Some(session),
        body,
    )
    .await;
    assert_eq!(status, expected, "{url} : {result}");
    result
}
fn action(version: i32) -> Value {
    json!({"expectedMissionVersion":version,"idempotencyKey":Uuid::new_v4()})
}
fn scan(version: i32, code: &str, location: &str) -> Value {
    let mut value = action(version);
    value["palletCode"] = json!(code);
    value["verification"] = json!({"mode":"SCAN","palletCode":code,"locationCode":location});
    value
}
fn selection(data: &Value) -> Value {
    let plan = &data["recommendation"];
    json!({"proposalId":plan["proposalId"],"request":data["request"],"planId":plan["id"],
    "selectedPalletCodes":plan["selectedPallets"].as_array().unwrap().iter().map(|p|&p["code"]).collect::<Vec<_>>(),
    "reason":"Contrôle de la sortie complète","idempotencyKey":Uuid::new_v4()})
}

#[tokio::test]
#[ignore = "Utiliser scripts/rust-postgres.mjs"]
async fn exit_restart_and_restack() {
    let owner = isolated_pool("DONJ_TEST_EXIT_DATABASE_URL", "donj_test_").await;
    let db = isolated_pool("DONJ_TEST_EXIT_APP_DATABASE_URL", "donj_app_").await;
    let role: String = sqlx::query_scalar("SELECT current_user::text")
        .fetch_one(&db)
        .await
        .unwrap();
    let id = Identity::new(Service::Stock, &Uuid::new_v4().to_string(), "trial").unwrap();

    SCHEMA.initialize(&owner, id, &role).await.unwrap();
    SCHEMA.verify(&db, id).await.unwrap();
    let secret = Uuid::new_v4().to_string();
    bootstrap(&owner, "responsable", &secret).await.unwrap();
    trial::populate(&owner, id).await.unwrap();
    sqlx::query("INSERT INTO public.accounts(username,display_name,password_hash,roles)
        SELECT n,n,password_hash,ARRAY[r] FROM public.accounts CROSS JOIN
        (VALUES ('conducteur','FORKLIFT_DRIVER'),('lecture','READ_ONLY')) AS u(n,r) WHERE username='responsable'")
        .execute(&owner).await.unwrap();

    let app = router(id, &db);
    let manager = login(&app, "responsable", &secret).await;
    let driver = login(&app, "conducteur", &secret).await;
    let reader = login(&app, "lecture", &secret).await;
    let product: Uuid =
        sqlx::query_scalar("SELECT id FROM public.products WHERE reference='PROFIL-20'")
            .fetch_one(&db)
            .await
            .unwrap();
    let base = json!({"productId":product,"targetQuantity":450});
    // Deux demandes d'un même article doivent rester indépendantes. Les
    // trois palettes représentent exactement 1 050,500 unités disponibles.
    let queries = [1289, 2062]
        .map(|n| format!("/api/pallets/exit-calculation?productId={product}&targetQuantity={n}"));
    let (a, b) = tokio::join!(
        route(&app, &manager, &queries[0], Value::Null, 200),
        route(&app, &driver, &queries[1], Value::Null, 200)
    );
    assert_eq!(a["recommendation"]["missingQuantity"], 238.5);
    assert_eq!(b["recommendation"]["missingQuantity"], 1011.5);
    assert_eq!(a["recommendation"]["blockedByPalletCodes"], json!([]));
    let none = route(
        &app,
        &reader,
        &format!("/api/pallets/exit-calculation?productId={product}&dlcFrom=2025-01-01"),
        Value::Null,
        200,
    )
    .await;
    assert!(none["recommendation"].is_null());
    let calc = route(
        &app,
        &manager,
        &format!("/api/pallets/exit-calculation?productId={product}&targetQuantity=450"),
        Value::Null,
        200,
    )
    .await;
    assert!(calc["recommendation"]["proposalId"].is_null());
    let proposal = route(&app, &manager, PROPOSE, base.clone(), 201).await;
    assert_eq!(
        proposal["recommendation"]["blockedByPalletCodes"],
        json!([FRONT]),
        "{proposal}"
    );
    assert_eq!(
        proposal["recommendation"]["selectedPallets"][0]["code"],
        TARGET
    );
    let intent = selection(&proposal);
    // La preuve archivée demeure immuable. Je simule une ancienne proposition
    // par insertion datée sur la seule base propriétaire de recette.
    let mut expired = intent.clone();
    let old:Uuid=sqlx::query_scalar("INSERT INTO public.exit_proposals(id,actor_id,created_at,expires_at,request,plan,snapshot)
      SELECT gen_random_uuid(),actor_id,now()-interval '31 minutes',now()-interval '1 minute',request,plan,snapshot
      FROM public.exit_proposals WHERE id=$1 RETURNING id")
        .bind(serde_json::from_value::<Uuid>(intent["proposalId"].clone()).unwrap()).fetch_one(&owner).await.unwrap();
    expired["proposalId"] = json!(old);
    route(&app, &manager, MISSIONS, expired, 409).await;
    let mut tampered = intent.clone();
    tampered["request"]["targetQuantity"] = json!(1);
    route(&app, &manager, MISSIONS, tampered, 409).await;
    route(&app, &reader, MISSIONS, intent.clone(), 403).await;
    route(&app, &driver, MISSIONS, intent.clone(), 409).await;
    route(&app, &manager, CONFIRM, intent.clone(), 409).await;
    let before: i64 =
        sqlx::query_scalar("SELECT count(*) FROM public.movements WHERE kind<>'CREATE'")
            .fetch_one(&db)
            .await
            .unwrap();
    assert_eq!(before, 0);
    let created = route(&app, &manager, MISSIONS, intent.clone(), 201).await;
    assert_eq!(created, route(&app, &manager, MISSIONS, intent, 201).await);
    let mission = &created["mission"];
    let path = format!("{MISSIONS}/{}", mission["code"].as_str().unwrap());
    assert_eq!(mission["status"], "READY");
    let busy = route(&app, &manager, PROPOSE, base.clone(), 201).await;
    assert!(busy["recommendation"].is_null());
    assert_eq!(busy["stats"]["exclusions"][0]["count"], 3);
    let list = route(
        &app,
        &driver,
        "/api/pallet-exit-missions?status=OPEN&page=1&pageSize=25",
        Value::Null,
        200,
    )
    .await;
    assert_eq!(list["total"], 1);
    assert_eq!(list["missions"][0]["code"], mission["code"]);
    let active = route(&app, &driver, &format!("{path}/start"), action(1), 201).await;
    assert_eq!(active["mission"]["nextInstruction"]["palletCode"], FRONT);
    let remove = format!("{path}/remove");
    route(&app, &driver, &remove, scan(2, FRONT, P04), 409).await;
    route(&app, &manager, &remove, scan(2, FRONT, P03), 409).await;
    let take = scan(2, FRONT, P03);
    let result = route(&app, &driver, &remove, take.clone(), 201).await;
    assert_eq!(result["mission"]["removedPalletCodes"], json!([FRONT]));
    assert_eq!(result, route(&app, &driver, &remove, take, 201).await);
    // Je recrée le routeur et le contexte. Rien ne repose sur la mémoire
    // du premier serveur. Le retrait reste dû, même après l'échéance initiale.
    drop(app);
    sqlx::query("UPDATE public.stock_missions SET expires_at=now()-interval '1 minute'")
        .execute(&owner)
        .await
        .unwrap();
    let app = router(id, &db);
    let detail = route(&app, &driver, &path, Value::Null, 200).await;
    assert_eq!(detail["nextInstruction"]["palletCode"], TARGET);
    let lock: bool = sqlx::query_scalar(
        "SELECT public.mission_reserved(NULL,NULL,id) FROM public.pallets WHERE code=$1",
    )
    .bind(TARGET)
    .fetch_one(&db)
    .await
    .unwrap();
    assert!(lock);
    let summary = route(
        &app,
        &manager,
        &format!("/api/stock-summary?productId={product}"),
        Value::Null,
        200,
    )
    .await;
    assert_eq!(summary["total"], 1);
    assert_eq!(summary["items"][0]["temporary"], "250.500");
    assert_eq!(summary["items"][0]["reserved"], "800.000");
    let anomaly = json!({"idempotencyKey":Uuid::new_v4(),"title":"Contrôle de la zone",
        "description":"Un obstacle est hors rack.","severity":"MEDIUM","missionCode":mission["code"],
        "locationCode":P03,"palletCode":FRONT});
    route(&app, &driver, "/api/anomalies", anomaly, 201).await;
    let alerts = route(
        &app,
        &manager,
        "/api/stock-summary/alerts",
        Value::Null,
        200,
    )
    .await;
    assert!(alerts.to_string().contains("MISSION_RESTACK"), "{alerts}");
    let shipped = route(
        &app,
        &driver,
        &format!("{path}/ship-target"),
        scan(3, TARGET, P04),
        201,
    )
    .await;
    assert_eq!(shipped["mission"]["status"], "WAITING_RESTACK");
    let mut halt = action(4);
    halt["reason"] = json!("SAFETY_STOP");
    let paused = route(&app, &driver, &format!("{path}/abort"), halt, 201).await;
    assert_eq!(paused["mission"]["status"], "NEEDS_RECOUNT");
    let mut resume = action(5);
    resume["reason"] = json!("Le responsable a recompté les palettes.");
    resume["confirmedOutsidePalletCodes"] = json!([TARGET]);
    route(
        &app,
        &manager,
        &format!("{path}/resume-restack"),
        resume.clone(),
        409,
    )
    .await;
    resume["confirmedOutsidePalletCodes"] = json!([FRONT]);
    route(
        &app,
        &driver,
        &format!("{path}/resume-restack"),
        resume.clone(),
        403,
    )
    .await;
    route(
        &app,
        &manager,
        &format!("{path}/resume-restack"),
        resume,
        201,
    )
    .await;
    let suggestion = format!("{path}/restack-suggestion?palletCode={FRONT}");
    let suggested = route(&app, &manager, &suggestion, Value::Null, 200).await;
    let place = suggested["destination"]["toLocationCode"].as_str().unwrap();
    let mut reject = action(6);
    reject["locationCode"] = json!(place);
    reject["reason"] = json!("DAMAGED_RACK");
    route(
        &app,
        &manager,
        &format!("{path}/reject-location"),
        reject,
        201,
    )
    .await;
    let suggested = route(&app, &manager, &suggestion, Value::Null, 200).await;
    let next = suggested["destination"]["toLocationCode"].as_str().unwrap();
    assert_ne!(place, next);
    let mut restack = scan(7, FRONT, next);
    restack["toLocationCode"] = json!(next);
    let done = route(&app, &manager, &format!("{path}/restack"), restack, 201).await;
    assert_eq!(done["mission"]["status"], "ABORTED");
    assert_eq!(done["mission"]["removedPalletCodes"], json!([]));
    assert_eq!(done["mission"]["restackedPalletCodes"], json!([FRONT]));
    let counts=sqlx::query_as::<_,(i64,i64,i64)>("SELECT count(*) FILTER(WHERE kind='PICK'),
      count(*) FILTER(WHERE kind='SHIP'),count(*) FILTER(WHERE kind='RESTACK') FROM public.movements")
      .fetch_one(&db).await.unwrap();
    assert_eq!(counts, (1, 1, 1));
    let code: String = sqlx::query_scalar(
        "SELECT l.code FROM public.pallets p JOIN public.locations l ON l.id=p.location_id
    WHERE p.code=$1 AND NOT public.mission_reserved(l.rack_id,l.id,p.id)",
    )
    .bind(FRONT)
    .fetch_one(&db)
    .await
    .unwrap();
    assert_eq!(code, next);
    free_exit(&app, &manager, &db, &owner).await;
}

/// Deux palettes du même rack libre sont réservables simultanément.
/// Je vérifie aussi qu'une ancienne preuve ne peut pas ressusciter une
/// palette mixte après un blocage puis une libération du lot accompagnant.
async fn free_reservations(app: &Router, manager: &Session, owner: &PgPool) {
    let cardboard: Uuid =
        sqlx::query_scalar("SELECT id FROM public.products WHERE reference='CARTON-40'")
            .fetch_one(owner)
            .await
            .unwrap();
    let film: Uuid = sqlx::query_scalar("SELECT id FROM public.products WHERE reference='FILM-50'")
        .fetch_one(owner)
        .await
        .unwrap();
    let a = route(
        app,
        manager,
        PROPOSE,
        json!({"productId":cardboard,"targetQuantity":800}),
        201,
    )
    .await;
    let b = route(
        app,
        manager,
        PROPOSE,
        json!({"productId":film,"targetQuantity":48}),
        201,
    )
    .await;
    let (ma, mb) = tokio::join!(
        route(app, manager, MISSIONS, selection(&a), 201),
        route(app, manager, MISSIONS, selection(&b), 201)
    );
    assert_ne!(ma["mission"]["code"], mb["mission"]["code"]);
    sqlx::query("UPDATE public.stock_missions SET expires_at=now()-interval '1 minute' WHERE status='READY'")
    .execute(owner).await.unwrap();
    for m in [ma, mb] {
        let path = format!("{MISSIONS}/{}", m["mission"]["code"].as_str().unwrap());
        assert_eq!(
            route(app, manager, &path, Value::Null, 200).await["status"],
            "ABORTED"
        );
        route(app, manager, &format!("{path}/start"), action(1), 409).await;
    }
    sqlx::query("UPDATE public.product_batches SET dlc='2032-03-15',version=version+1 WHERE lot_number='ESSAI-CARTON-3'")
    .execute(owner).await.unwrap();
    let wanted = json!({"productId":cardboard,"dlcFrom":"2032-03-15","dlcTo":"2032-03-15","targetQuantity":200});
    let dated = route(app, manager, PROPOSE, wanted.clone(), 201).await;
    assert_eq!(dated["stats"]["eligiblePallets"], 1);
    assert_eq!(dated["recommendation"]["totalQuantity"], 200);
    sqlx::query("UPDATE public.product_batches SET quality_status='BLOCKED',version=version+1 WHERE reference='FILM-50'")
    .execute(owner).await.unwrap();
    let rejected = route(app, manager, PROPOSE, wanted, 201).await;
    assert_eq!(rejected["stats"]["eligiblePallets"], 0);
    route(app, manager, CONFIRM, selection(&dated), 409).await;
    sqlx::query("UPDATE public.product_batches SET quality_status='OK',version=version+1 WHERE reference='FILM-50'")
    .execute(owner).await.unwrap();
    route(app, manager, CONFIRM, selection(&dated), 409).await;
}

/// Une sortie sans obstacle ne crée pas de mission ni de mouvement en double.
async fn free_exit(app: &Router, manager: &Session, db: &PgPool, owner: &PgPool) {
    free_reservations(app, manager, owner).await;
    let product: Uuid =
        sqlx::query_scalar("SELECT id FROM public.products WHERE reference='CARTON-40'")
            .fetch_one(db)
            .await
            .unwrap();
    let proposal = route(
        app,
        manager,
        PROPOSE,
        json!({"productId":product,"targetQuantity":200,"lotNumber":"ESSAI-CARTON-3"}),
        201,
    )
    .await;
    assert_eq!(
        proposal["recommendation"]["selectedPallets"][0]["accompanyingItems"]
            .as_array()
            .unwrap()
            .len(),
        1
    );
    let request = selection(&proposal);
    let done = route(app, manager, CONFIRM, request.clone(), 201).await;
    assert_eq!(done, route(app, manager, CONFIRM, request, 201).await);
    assert_eq!(done["palletCount"], 1);
}
