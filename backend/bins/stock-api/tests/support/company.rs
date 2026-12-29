//! Je prépare une seconde installation indépendante, sans charger l'essai.
//! Le premier produit et la première palette doivent être ceux de l'entreprise.
use super::{Session, call, isolated_pool, login};
use axum::Router;
use platform::{Context, Identity, Service};
use serde_json::{Value, json};
use stock_api::{SCHEMA, bootstrap, trial};
use uuid::Uuid;

/// Tout le catalogue et les positions sont créés par l'API avec le rôle normal.
async fn create(app: &Router, admin: &Session, path: &str, data: Value) -> Value {
    let response = call(app, "POST", path, Some(admin), data).await;
    assert_eq!(response.0, 201, "{path} {}", response.1);
    response.1
}

#[tokio::test]
#[ignore = "Exige la troisième base du lanceur de recette"]
async fn empty_company_to_first_movement() {
    let owner = isolated_pool("DONJ_TEST_COMPANY_DATABASE_URL", "donj_test_").await;
    let db = isolated_pool("DONJ_TEST_COMPANY_APP_DATABASE_URL", "donj_app_").await;
    let role: String = sqlx::query_scalar("SELECT current_user::text")
        .fetch_one(&db)
        .await
        .unwrap();
    let id = Identity::new(Service::Stock, &Uuid::new_v4().to_string(), "company").unwrap();
    SCHEMA.initialize(&owner, id, &role).await.unwrap();
    let secret = Uuid::new_v4().to_string();
    bootstrap(&owner, "direction", &secret).await.unwrap();
    // Même si un appelant essaye de présenter le bon UUID sous le mauvais mode,
    // les données d'essai ne sont jamais introduites.
    assert!(
        trial::populate(
            &owner,
            Identity {
                mode: "trial",
                ..id
            }
        )
        .await
        .is_err()
    );
    let app = platform::application(
        Context {
            mfa: platform::MfaRequirement::Optional,
            db: db.clone(),
            identity: id,
            schema: SCHEMA,
            origin: "http://127.0.0.1:4173".into(),
        },
        // Ce profil autorise une relève de cinquante lecteurs et la connexion de la direction.
        stock_api::routes_with_login_policy(stock_api::LoginPolicy::parse(Some("60")).unwrap()),
    );
    let admin = login(&app, "direction", &secret).await;
    let view = call(&app, "GET", "/installation", Some(&admin), Value::Null).await;
    assert_eq!(
        view.1,
        json!({"companyName":null,"instanceId":id.id,"version":0,"outboundPolicyEnabled":true,"sites":[]})
    );
    for path in [
        "/catalogue/entries",
        "/catalogue/products",
        "/racks",
        "/pallets?scopeMode=ALL_SITES",
    ] {
        let result = call(&app, "GET", path, Some(&admin), Value::Null).await;
        assert_eq!(result.1["total"], 0, "{path} {}", result.1);
    }
    let settings = json!({"companyName":"Atelier de recette","expectedVersion":0});
    assert_eq!(
        call(&app, "PUT", "/installation", Some(&admin), settings)
            .await
            .0,
        200
    );
    // POS est un code de site valable. Seule la structure complète de l'adresse
    // distingue sa travée d'une position de réception commençant aussi par POS.
    let site = create(
        &app,
        &admin,
        "/installation/sites",
        json!({"name":"Atelier","code":"POS"}),
    )
    .await;
    let site_id = &site["sites"][0]["id"];
    let path = format!("/installation/sites/{}/zones", site_id.as_str().unwrap());
    let place = create(&app, &admin, &path, json!({"name":"Stock","code":"KIT"})).await;
    let unit = create(
        &app,
        &admin,
        "/catalogue/entries",
        json!({"kind":"UNIT","label":"bobine"}),
    )
    .await;
    let support = create(
        &app,
        &admin,
        "/catalogue/entries",
        json!({"kind":"SUPPORT","label":"Caisse","widthMm":600,"depthMm":400,"heightMm":150}),
    )
    .await;
    let product = create(
        &app,
        &admin,
        "/catalogue/products",
        json!({"unitId":unit["entry"]["id"],"name":"Fil de cuivre","reference":"F-48"}),
    )
    .await;
    let rack = json!({"siteCode":"POS","zoneCode":"KIT","aisle":"S1","bay":1,"levels":1,"depths":2,
        "firstLevelOnGround":false,"accessMode":"FREE","status":"AVAILABLE",
        "locationWidthMm":1200,"locationDepthMm":1000,"locationHeightMm":1200,"locationMaxWeightKg":"400",
        "xOriginMm":1000,"yOriginMm":500,"zOriginMm":800,"xStepMm":0,"yStepMm":1100,"zStepMm":1700,
        "reason":"Installation initiale"});
    create(&app, &admin, "/racks", rack).await;
    let from = "POS-KIT-S1-01-N1-P01";
    let to = "POS-KIT-S1-01-N1-P02";
    let load = json!({"siteId":site_id,"zoneId":place["sites"][0]["zones"][0]["id"],"locationCode":from,
        "palletSupportId":support["entry"]["id"],"grossWeightKg":"36.5","heightMm":150,
        "items":[{"productId":product["product"]["id"],"quantity":"3","netWeightKg":"33.5"}],
        "idempotencyKey":Uuid::new_v4()});
    // Un brouillon doit interdire la première entrée, puis l'autoriser une fois
    // les mesures et la capacité confirmées sur la même travée.
    let mut unconfirmed = load.clone();
    unconfirmed["idempotencyKey"] = json!(Uuid::new_v4());
    let rejected = call(&app, "POST", "/pallets", Some(&admin), unconfirmed).await;
    assert_eq!(rejected.0, 409, "{}", rejected.1);
    assert_eq!(rejected.1["code"], "PHYSICAL_DIMENSIONS_MISSING");
    let mut proof = json!({"expectedVersion":1,"measurementAttestation":{"source":"Relevé de recette"},
        "reason":"Vérification de la capacité"});
    let path = "/racks/POS-KIT-S1-01";
    let missing = call(&app, "PATCH", path, Some(&admin), proof.clone()).await;
    assert_eq!(missing.0, 409, "{}", missing.1);
    proof["maxWeightKg"] = json!("1000");
    let saved = call(&app, "PATCH", path, Some(&admin), proof).await;
    assert_eq!(saved.0, 200, "{}", saved.1);
    assert_eq!(saved.1["rack"]["maxWeightKg"], "1000");
    check_support_height(&app, &admin, &db, &load).await;
    let received = create(&app, &admin, "/pallets", load).await;
    let code = received["pallet"]["code"].as_str().unwrap();
    let movement = json!({"idempotencyKey":Uuid::new_v4(),"expectedVersion":1,"expectedSourceLocationCode":from,"toLocationCode":to});
    check_previous_measurement(&app, &admin, &owner, code, &movement).await;
    create(&app, &admin, &format!("/pallets/{code}/move"), movement).await;
    // Un redémarrage ne doit pas recréer le catalogue ni dupliquer le stock.
    SCHEMA.initialize(&owner, id, &role).await.unwrap();
    SCHEMA.verify(&db, id).await.unwrap();
    let current = call(
        &app,
        "GET",
        "/pallets?scopeMode=ALL_SITES",
        Some(&admin),
        Value::Null,
    )
    .await;
    assert_eq!(current.1["total"], 1);
    assert_eq!(current.1["items"][0]["currentLocationCode"], to);
    assert_eq!(
        current.1["items"][0]["items"][0]["productReference"],
        "F-48"
    );
    super::shift::check_shift(&app, &owner, &secret, code, to).await;
    super::factor::check_factors(&owner, &db, id, &secret, &admin).await;
    db.close().await;
    owner.close().await;
}

/// Le classement et le rangement définitif doivent tous les deux refuser une
/// hauteur totale inférieure aux 150 mm du support. Une égalité reste admise.
async fn check_support_height(app: &Router, admin: &Session, db: &sqlx::PgPool, load: &Value) {
    let mut invalid = load.clone();
    invalid["heightMm"] = json!(100);
    let (status, error, _) = call(app, "POST", "/pallets", Some(admin), invalid.clone()).await;
    assert_eq!(status, 409);
    assert_eq!(error["code"], "PALLET_HEIGHT_BELOW_SUPPORT");
    assert_eq!(error["creationRejectedKey"], load["idempotencyKey"]);
    let path = "/pallets/putaway-suggestions";
    let fields = invalid.as_object_mut().unwrap();
    fields.remove("idempotencyKey");
    fields.remove("locationCode");
    let (status, error, _) = call(app, "POST", path, Some(admin), invalid.clone()).await;
    assert_eq!(status, 409);
    assert_eq!(error["code"], "PALLET_HEIGHT_BELOW_SUPPORT");
    invalid["heightMm"] = load["heightMm"].clone();
    assert!(
        !create(app, admin, path, invalid).await["recommendations"]
            .as_array()
            .unwrap()
            .is_empty()
    );
    let counts: (i64, i64, i64) = sqlx::query_as(
        "SELECT (SELECT count(*) FROM public.pallets), (SELECT count(*) FROM public.movements),
         (SELECT count(*) FROM public.audit_events WHERE operation='CREATE')",
    )
    .fetch_one(db)
    .await
    .unwrap();
    assert_eq!(counts, (0, 0, 0));
}

/// Dans cette base jetable uniquement, je simule une ancienne erreur de saisie.
/// Aucune suggestion ou confirmation de déplacement ne doit l'ignorer.
async fn check_previous_measurement(
    app: &Router,
    admin: &Session,
    owner: &sqlx::PgPool,
    code: &str,
    movement: &Value,
) {
    let update = "UPDATE public.pallets SET height_mm=$1 WHERE code=$2";
    sqlx::query(update)
        .bind(100)
        .bind(code)
        .execute(owner)
        .await
        .unwrap();
    for (action, input) in [("move-suggestions", json!({})), ("move", movement.clone())] {
        let url = format!("/pallets/{code}/{action}");
        let (status, error, _) = call(app, "POST", &url, Some(admin), input).await;
        assert_eq!(status, 409);
        assert_eq!(error["code"], "PALLET_HEIGHT_BELOW_SUPPORT");
    }
    sqlx::query(update)
        .bind(150)
        .bind(code)
        .execute(owner)
        .await
        .unwrap();
}
