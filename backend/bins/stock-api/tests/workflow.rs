//! Je traverse le routeur HTTP réel et deux connexions PostgreSQL indépendantes.
//! Ce parcours n’a le droit d’écrire que dans la base temporaire du lanceur de recette.
use axum::Router;
#[path = "support/http.rs"]
mod http;
use http::{Session, call, login};
use platform::{Context, Failure, Identity, Service};
use serde_json::{Value, json};
use sqlx::PgPool;
use stock_api::{SCHEMA, bootstrap, trial};
use uuid::Uuid;
#[path = "support/capacity.rs"]
mod capacity;
#[path = "support/catalogue.rs"]
mod catalogue;
#[path = "support/categories.rs"]
mod categories;
#[path = "support/characteristics.rs"]
mod characteristics;
#[path = "support/company.rs"]
mod company;
#[path = "support/corrections.rs"]
mod corrections;
#[path = "support/exports.rs"]
mod exports;
#[path = "support/external.rs"]
mod external;
#[path = "support/factor.rs"]
mod factor;
#[path = "support/imports.rs"]
mod imports;
#[path = "support/installation.rs"]
mod installation;
#[path = "support/integrations.rs"]
mod integrations;
#[path = "support/inventory.rs"]
mod inventory;
#[path = "support/inventory_decisions.rs"]
mod inventory_decisions;
#[path = "support/labels.rs"]
mod labels;
#[path = "support/lifecycle.rs"]
mod lifecycle;
#[path = "support/map.rs"]
mod map;
#[path = "support/outbound.rs"]
mod outbound;
#[path = "support/quality.rs"]
mod quality;
#[path = "support/rack_csv.rs"]
mod rack_csv;
#[path = "support/rack_editor.rs"]
mod rack_editor;
#[path = "support/racks.rs"]
mod racks;
#[path = "support/read.rs"]
mod read;
#[path = "support/receipts.rs"]
mod receipts;
#[path = "support/receive.rs"]
mod receive;
#[path = "support/shift.rs"]
mod shift;
#[path = "support/suggest.rs"]
mod suggest;
#[path = "support/summary.rs"]
mod summary;
#[path = "support/team.rs"]
mod team;
#[path = "support/transfers.rs"]
mod transfers;

const FIRST: &str = "PAL-2026-000001";
const SECOND: &str = "PAL-2026-000002";
const FREE: &str = "DEPOT-RESERVE-A1-01-N1-P03";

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

/// La demande est figée avant envoi afin que son rejeu soit strictement identique.
fn movement(from: &str) -> Value {
    json!({"expectedVersion":1,"expectedSourceLocationCode":from,"toLocationCode":FREE,"idempotencyKey":Uuid::new_v4()})
}

/// Les deux appels doivent se disputer la destination. Le deuxième ne peut pas écraser le premier.
async fn race(app: &Router, db: &PgPool, a: &Session, b: &Session) {
    let first = movement("DEPOT-RESERVE-A1-01-N1-P01");
    let second = movement("DEPOT-RESERVE-A1-01-N1-P02");
    let url_a = format!("/pallets/{FIRST}/move");
    let url_b = format!("/pallets/{SECOND}/move");
    let (left, right) = tokio::join!(
        call(app, "POST", &url_a, Some(a), first.clone()),
        call(app, "POST", &url_b, Some(b), second.clone())
    );
    let (winner, loser, req, who, other, url) = if left.0 == 201 {
        (left, right, first, a, b, url_a)
    } else {
        (right, left, second, b, a, url_b)
    };
    assert_eq!(winner.0, 201, "{}", winner.1);
    assert_eq!(loser.0, 409, "{}", loser.1);
    assert_eq!(loser.1["code"], "LOCATION_ALREADY_OCCUPIED");
    // Après perte de réponse, seul l'auteur retrouve son succès. Cette
    // consultation ne doit pas créer un second mouvement ou une seconde preuve.
    let path = format!(
        "/api/pallets/move-intents/{}",
        req["idempotencyKey"].as_str().unwrap()
    );
    let proof = call(app, "GET", &path, Some(who), Value::Null).await;
    assert_eq!(proof.0, 200, "{}", proof.1);
    assert_eq!(proof.1["result"], winner.1);
    assert_eq!(proof.1["currentLocationCode"], FREE);
    assert_eq!(proof.1["currentVersion"], 2);
    assert_eq!(proof.2["cache-control"], "no-store");
    assert_eq!(call(app, "GET", &path, None, Value::Null).await.0, 401);
    assert_eq!(
        call(app, "GET", &path, Some(other), Value::Null).await.0,
        404
    );
    assert_eq!(
        call(
            app,
            "GET",
            &format!("{path}?actor=x"),
            Some(who),
            Value::Null
        )
        .await
        .0,
        400
    );
    let replay = call(app, "POST", &url, Some(who), req.clone()).await;
    assert_eq!(replay.1, winner.1);
    assert_eq!(
        call(app, "POST", &url, Some(other), req.clone()).await.1["code"],
        "IDEMPOTENCY_KEY_CONFLICT"
    );
    let mut changed = req.clone();
    changed["reason"] = json!("Autre mouvement");
    assert_eq!(
        call(app, "POST", &url, Some(who), changed).await.1["code"],
        "IDEMPOTENCY_KEY_CONFLICT"
    );
    let mut stale = req;
    stale["idempotencyKey"] = json!(Uuid::new_v4());
    assert_eq!(
        call(app, "POST", &url, Some(who), stale).await.1["code"],
        "PALLET_CONCURRENT_UPDATE"
    );
    let counts=sqlx::query_as::<_,(i64,i64,i64)>("SELECT
       (SELECT count(*) FROM public.movements WHERE kind='MOVE'),
       (SELECT count(*) FROM public.audit_events WHERE operation='MOVE'),
       (SELECT count(*) FROM public.pallets p JOIN public.locations l ON l.id=p.location_id WHERE l.code=$1)")
       .bind(FREE).fetch_one(db).await.unwrap();
    assert_eq!(counts, (1, 1, 1));
}

/// Toutes les actions de ce scénario réutilisent le même état, sans remise à zéro intermédiaire.
#[tokio::test]
#[ignore = "Exige les deux rôles de scripts/rust-postgres.mjs"]
async fn two_operators_one_destination() {
    let owner = isolated_pool("DONJ_TEST_DATABASE_URL", "donj_test_").await;
    let db = isolated_pool("DONJ_TEST_APP_DATABASE_URL", "donj_app_").await;
    let role: String = sqlx::query_scalar("SELECT current_user::text")
        .fetch_one(&db)
        .await
        .unwrap();
    let id = Identity::new(Service::Stock, &Uuid::new_v4().to_string(), "trial").unwrap();
    let company = Identity::new(Service::Stock, &id.id.to_string(), "company").unwrap();
    SCHEMA.initialize(&owner, id, &role).await.unwrap();
    SCHEMA.verify(&db, id).await.unwrap();
    lifecycle::check_lifecycle(id);
    // L'historique des scripts seul ne prouve pas qu'un administrateur a conservé
    // les protections. Je désactive un déclencheur uniquement dans la base jetable.
    sqlx::query("ALTER TABLE public.movements DISABLE TRIGGER movement_append_only")
        .execute(&owner)
        .await
        .unwrap();
    assert_eq!(SCHEMA.verify(&db, id).await, Err(Failure::Incompatible));
    sqlx::query("ALTER TABLE public.movements ENABLE TRIGGER movement_append_only")
        .execute(&owner)
        .await
        .unwrap();
    SCHEMA.verify(&db, id).await.unwrap();
    assert_eq!(
        SCHEMA.initialize(&owner, company, &role).await,
        Err(Failure::Incompatible)
    );
    let before: i64 = sqlx::query_scalar("SELECT count(*) FROM public.pallets")
        .fetch_one(&owner)
        .await
        .unwrap();
    assert_eq!(before, 0);
    let secret = Uuid::new_v4().to_string();
    bootstrap(&owner, "responsable", &secret).await.unwrap();
    assert!(bootstrap(&owner, "autre", &secret).await.is_err());
    assert!(trial::populate(&owner, company).await.is_err());
    assert!(trial::populate_persistent(&owner, company).await.is_err());
    trial::populate(&owner, id).await.unwrap();
    trial::populate(&owner, id).await.unwrap();
    // Une démo éphémère utilisée ne doit pas recevoir un second peuplement.
    assert!(trial::populate_persistent(&owner, id).await.is_err());
    // Seule la base éphémère reçoit ces deux comptes supplémentaires et le même secret de test.
    sqlx::query("INSERT INTO public.accounts(username,display_name,password_hash,roles)
        SELECT n,n,password_hash,ARRAY[r] FROM public.accounts CROSS JOIN
        (VALUES ('conducteur','FORKLIFT_DRIVER'),('lecture','READ_ONLY')) AS u(n,r) WHERE username='responsable'")
        .execute(&owner).await.unwrap();
    let app = platform::application(
        Context {
            mfa: platform::MfaRequirement::Optional,
            db: db.clone(),
            identity: id,
            schema: SCHEMA,
            origin: "http://127.0.0.1:4173".to_owned(),
        },
        stock_api::routes().merge(stock_api::integration_routes(
            stock_api::IntegrationSettings::parse(Some("true"), Some(&Uuid::new_v4().to_string()))
                .unwrap(),
        )),
    );
    assert_eq!(
        call(&app, "GET", "/health/ready", None, Value::Null)
            .await
            .0,
        200
    );
    assert_eq!(
        call(&app, "GET", "/health/db", None, Value::Null).await.0,
        401
    );
    let a = login(&app, "responsable", &secret).await;
    let b = login(&app, "conducteur", &secret).await;
    let reader = login(&app, "lecture", &secret).await;
    let evidence = "/api/imports/activation-evidence";
    assert_eq!(
        call(&app, "GET", evidence, Some(&reader), Value::Null)
            .await
            .0,
        403
    );
    assert_eq!(
        call(&app, "GET", evidence, Some(&a), Value::Null).await.1,
        json!({"firstPallet":true,"printedLabel":false,"verifiedScan":false,"confirmedMovement":false,"complete":false})
    );
    map::check_projection(&app, &a.cookie).await;
    read::check_read(&app, &a.cookie, &a.csrf).await;
    suggest::check_suggestions(&app, &reader.cookie, &reader.csrf).await;
    quality::check(&app, &owner, &a, &b, &reader).await;
    assert_eq!(
        call(&app, "GET", "/health/db", Some(&reader), Value::Null)
            .await
            .0,
        403
    );
    assert_eq!(
        call(&app, "GET", "/health/readiness", Some(&a), Value::Null)
            .await
            .0,
        200
    );
    let url = format!("/pallets/{FIRST}/move");
    let request = movement("DEPOT-RESERVE-A1-01-N1-P01");
    let proof = format!("/pallets/move-intents/{}", Uuid::new_v4());
    assert_eq!(
        call(&app, "GET", &proof, Some(&reader), Value::Null)
            .await
            .0,
        403
    );
    assert_eq!(
        call(&app, "GET", &proof, Some(&a), Value::Null).await.0,
        404
    );
    // La sélection d'une case ne contourne jamais un blocage qualité apparu entre-temps.
    let quality_sql = "UPDATE public.pallet_lines SET quality_status=$1 WHERE pallet_id=(SELECT id FROM public.pallets WHERE code=$2)";
    sqlx::query(quality_sql)
        .bind("QUARANTINE")
        .bind(FIRST)
        .execute(&owner)
        .await
        .unwrap();
    let result = call(&app, "POST", &url, Some(&a), request.clone()).await;
    assert_eq!(result.0, 409);
    assert_eq!(result.1["code"], "PALLET_QUALITY_BLOCKED");
    sqlx::query(quality_sql)
        .bind("OK")
        .bind(FIRST)
        .execute(&owner)
        .await
        .unwrap();
    assert_eq!(call(&app, "POST", &url, None, request.clone()).await.0, 401);
    assert_eq!(
        call(&app, "POST", &url, Some(&reader), request.clone())
            .await
            .0,
        403
    );
    let forged = Session {
        cookie: b.cookie.clone(),
        csrf: "incorrect".into(),
    };
    assert_eq!(
        call(&app, "POST", &url, Some(&forged), request.clone())
            .await
            .0,
        403
    );
    let mut extra = request.clone();
    extra["actor"] = json!("responsable");
    assert_eq!(call(&app, "POST", &url, Some(&b), extra).await.0, 400);
    let scan = call(
        &app,
        "POST",
        "/scan/resolve",
        Some(&b),
        json!({"code":FIRST}),
    )
    .await;
    assert_eq!(
        scan.1["pallet"]["currentLocationCode"],
        "DEPOT-RESERVE-A1-01-N1-P01"
    );
    let blocked = call(
        &app,
        "POST",
        "/pallets/PAL-2026-000004/move",
        Some(&a),
        movement("DEPOT-RESERVE-B1-01-N1-P04"),
    )
    .await;
    assert_eq!(blocked.1["code"], "PALLET_NOT_ACCESSIBLE");
    // En privant temporairement le compte de l’écriture de l’audit dans cette base de test,
    // je vérifie qu’un mouvement déjà inséré ne survit pas à une transaction incomplète.
    sqlx::query(&format!("REVOKE INSERT ON public.audit_events FROM {role}"))
        .execute(&owner)
        .await
        .unwrap();
    assert_eq!(call(&app, "POST", &url, Some(&a), request).await.0, 503);
    sqlx::query(&format!("GRANT INSERT ON public.audit_events TO {role}"))
        .execute(&owner)
        .await
        .unwrap();
    race(&app, &db, &a, &b).await;
    let after = call(&app, "GET", evidence, Some(&a), Value::Null).await;
    assert_eq!(after.1["confirmedMovement"], true);
    assert_eq!(after.1["complete"], false);
    let count: i64 = sqlx::query_scalar("SELECT count(*) FROM public.movements")
        .fetch_one(&db)
        .await
        .unwrap();
    assert_eq!(count, 7);
    assert!(
        sqlx::query("DELETE FROM public.movements")
            .execute(&owner)
            .await
            .is_err()
    );
    assert!(
        sqlx::query("UPDATE public.audit_events SET operation='ERASED'")
            .execute(&owner)
            .await
            .is_err()
    );
    trial::populate(&owner, id).await.unwrap();
    labels::check_labels(&app, &a, &reader, &db).await;
    external::check_external(&app, &a, &reader, &db).await;
    receive::check_receipt(&app, &a.cookie, &a.csrf, &db).await;
    characteristics::check_characteristics(&app, &a, &reader, &db).await;
    installation::check_settings(&app, &a, &reader, &db).await;
    catalogue::check_catalogue(&app, &a, &reader, &db).await;
    racks::check_racks(&app, &a, &reader, &db).await;
    capacity::check_capacity(&app, &db, &a, &b).await;
    team::check_team(&app, &a, &reader, &db, &secret).await;
    receipts::check_receipts(&app, &a, &reader, &db).await;
    summary::check_summary(&app, &a, &reader, &owner).await;
    inventory::check(&app, &db, &a, &b, &reader).await;
    // La session de lecture expirée ne peut plus servir à consulter le stock.
    sqlx::query(
        "UPDATE public.sessions SET expires_at=now()-interval '1 second'
        WHERE account_id=(SELECT id FROM public.accounts WHERE username='lecture')",
    )
    .execute(&owner)
    .await
    .unwrap();
    assert_eq!(
        call(&app, "GET", "/pallets", Some(&reader), Value::Null)
            .await
            .0,
        401
    );
    trial::populate(&owner, id).await.unwrap();
    assert_eq!(
        sqlx::query_scalar::<_, i64>("SELECT count(*) FROM public.pallets")
            .fetch_one(&db)
            .await
            .unwrap(),
        8
    );
    // J'ai vérifié la démo intacte avant de créer le stock des nouveaux scénarios.
    let reader = login(&app, "lecture", &secret).await;
    categories::check(&app, &db, &a, &reader).await;
    imports::check(&app, &db, &owner, &a, &reader).await;
    exports::check(&app, &db, &owner, &a, &reader, &secret).await;
    rack_editor::check(&app, &db, &owner, &a, &reader).await;
    rack_csv::check(&app, &db, &a, &reader).await;
    corrections::check(&app, &db, &a, &reader).await;
    transfers::check(&app, &db, &a, &b, &reader).await;
    outbound::check(&app, &db, &a, &b, &reader).await;
    integrations::check(&app, &db, &a, &reader, &secret).await;
    exports::parts(&db, &owner, id).await;
    assert_eq!(
        call(&app, "POST", "/auth/logout", Some(&a), Value::Null)
            .await
            .0,
        204
    );
    assert_eq!(
        call(&app, "GET", "/auth/session", Some(&a), Value::Null)
            .await
            .0,
        401
    );
    db.close().await;
    assert_eq!(
        call(&app, "GET", "/health/ready", None, Value::Null)
            .await
            .0,
        503
    );
    assert_eq!(
        call(&app, "GET", "/health/liveness", None, Value::Null)
            .await
            .0,
        200
    );
    owner.close().await;
}
