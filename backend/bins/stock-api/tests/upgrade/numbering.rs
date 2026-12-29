//! Je vérifie le passage du million sur la seule copie restaurée du test de mise à niveau.
//! Je relis et réimprime le numéro réellement délivré par l'API, sans imprimante physique.
use super::{
    TestDb,
    http::{Session, call, login},
};
use axum::Router;
use platform::{Context, Failure, Identity, MfaRequirement};
use serde_json::{Value, json};
use sqlx::PgPool;
use stock_api::SCHEMA;
use uuid::Uuid;

/// Un code saisi manuellement et le code scanné retrouvent la même palette.
/// Les deux préparations impriment les mêmes données et possèdent deux traces distinctes.
async fn check_label(api: &Router, user: &Session, code: &str) {
    let get = format!("/pallets/{code}");
    let (status, pallet, _) = call(api, "GET", &get, Some(user), Value::Null).await;
    assert_eq!(status, 200);
    let (status, scan, _) = call(
        api,
        "POST",
        "/scan/resolve",
        Some(user),
        json!({"code":code}),
    )
    .await;
    assert_eq!(status, 200);
    assert_eq!(scan["pallet"], pallet);
    let first = format!("/labels/pallets/{code}/first-print-job");
    let jobs = format!("/labels/pallets/{code}/print-jobs");
    let (status, job, _) = call(
        api,
        "POST",
        &first,
        Some(user),
        json!({"sizePreset":"COMPACT_60X40"}),
    )
    .await;
    assert_eq!(status, 201, "{job}");
    assert_eq!(job["label"]["code"], code);
    let proof = json!({"status":"PRINTED","verifiedCode":code});
    assert_eq!(
        call(
            api,
            "POST",
            &format!("{first}/confirm"),
            Some(user),
            proof.clone()
        )
        .await
        .0,
        200
    );
    let (status, copy, _) = call(
        api,
        "POST",
        &jobs,
        Some(user),
        json!({"sizePreset":"COMPACT_60X40","reason":"Étiquette abîmée"}),
    )
    .await;
    assert_eq!(status, 201, "{copy}");
    assert_ne!(copy["job"]["id"], job["job"]["id"]);
    assert_eq!(copy["job"]["targetCode"], code);
    for image in ["qrDataUri", "barcodeDataUri"] {
        assert!(
            job["label"][image]
                .as_str()
                .unwrap()
                .starts_with("data:image/svg+xml;base64,")
        );
        assert_eq!(copy["label"][image], job["label"][image]);
    }
    let confirm = format!(
        "/labels/print-jobs/{}/confirm",
        copy["job"]["id"].as_str().unwrap()
    );
    assert_eq!(call(api, "POST", &confirm, Some(user), proof).await.0, 200);
    let (status, history, _) = call(api, "GET", &jobs, Some(user), Value::Null).await;
    assert_eq!(status, 200);
    assert_eq!(history["total"], 2);
    for row in history["jobs"].as_array().unwrap() {
        assert_eq!(row["job"]["status"], "PRINTED");
        assert_eq!(row["label"]["code"], code);
    }
}

/// Je compare deux instants séparés d'une seconde. La date UTC change mais le
/// numéro global reste croissant et les autres fuseaux n'influencent pas l'étiquette.
async fn clock_and_integrity(db: &PgPool) {
    let result = sqlx::query_as::<_, (String, String, String, bool)>(
        "SELECT public.format_pallet_code('2027-01-01 00:59:59+01',999999),
                public.format_pallet_code('2027-01-01 01:00:00+01',1000000),
                public.format_pallet_code('2027-01-01 01:00:01+01',999999999),
                public.format_pallet_code(now(),1000000000) IS NULL",
    )
    .fetch_one(db)
    .await
    .unwrap();
    assert_eq!(
        result,
        (
            "PAL-2026-999999".into(),
            "PAL-2027-1000000".into(),
            "PAL-2027-999999999".into(),
            true
        )
    );
    let err = sqlx::query(
        "UPDATE public.pallets SET code='PAL-2027-0000001' WHERE code='PAL-2026-000001'",
    )
    .execute(db)
    .await
    .unwrap_err();
    assert_eq!(
        err.as_database_error().unwrap().constraint(),
        Some("pallet_code_format")
    );
}

/// Le compteur est déjà proche de sa limite précédente lors de la restauration.
/// Je le fais uniquement avancer sur la copie jetable. Ni le stock réel ni la
/// sauvegarde source ne font l'objet d'un réglage ou d'une remise à zéro.
pub(super) async fn exercise(copy: &TestDb, app: &TestDb, id: Identity, password: &str) {
    let owner = &copy.pool;
    clock_and_integrity(owner).await;
    sqlx::query("ALTER TABLE public.audit_events DISABLE TRIGGER map_committed_changes")
        .execute(owner)
        .await
        .unwrap();
    assert_eq!(
        SCHEMA.verify(&app.pool, id).await,
        Err(Failure::Incompatible)
    );
    sqlx::query("ALTER TABLE public.audit_events ENABLE TRIGGER map_committed_changes")
        .execute(owner)
        .await
        .unwrap();
    assert!(copy.admin(id, &app.role, &["pallet-numbers"]));
    let api = platform::application(
        Context {
            mfa: MfaRequirement::Optional,
            db: app.pool.clone(),
            identity: id,
            schema: SCHEMA,
            origin: "http://127.0.0.1:4173".to_owned(),
        },
        stock_api::routes(),
    );
    let user = login(&api, "responsable", password).await;
    check_label(&api, &user, "PAL-2026-000002").await;
    let (site,zone,support,product) = sqlx::query_as::<_,(Uuid,Uuid,Uuid,Uuid)>(
        "SELECT r.site_id,r.zone_id,p.support_id,prod.id FROM public.racks r
         CROSS JOIN public.pallets p CROSS JOIN public.products prod WHERE r.code='DEPOT-RESERVE-A1-01'
         AND p.code='PAL-2026-000002' AND prod.reference='CARTON-40'")
        .fetch_one(owner).await.unwrap();
    let request = |target: &str| {
        json!({"siteId":site,"zoneId":zone,"idempotencyKey":Uuid::new_v4(),
        "locationCode":target,"palletSupportId":support,"palletCharacteristicIds":[],
        "grossWeightKg":"101.234","heightMm":1200,
        "items":[{"productId":product,"quantity":"15","netWeightKg":"64.001"}]})
    };
    for (place, number) in [("P01", "999999"), ("P03", "1000000"), ("P04", "999999999")] {
        if place == "P04" {
            // Le grand pas temporaire évite de consommer un milliard de valeurs durant la recette.
            sqlx::raw_sql(
                "ALTER SEQUENCE public.pallet_code_seq INCREMENT BY 998999998;
                SELECT nextval('public.pallet_code_seq');
                ALTER SEQUENCE public.pallet_code_seq INCREMENT BY 1;",
            )
            .execute(owner)
            .await
            .unwrap();
        }
        let input = request(&format!("DEPOT-RESERVE-A1-01-N2-{place}"));
        let (status, created, _) = call(&api, "POST", "/pallets", Some(&user), input.clone()).await;
        assert_eq!(status, 201, "{created}");
        let code = created["pallet"]["code"].as_str().unwrap();
        assert_eq!(code.split('-').next_back().unwrap(), number);
        let (status, replayed, _) = call(&api, "POST", "/pallets", Some(&user), input).await;
        assert_eq!(status, 201);
        assert_eq!(replayed, created);
        check_label(&api, &user, code).await;
    }
    // Une limite atteinte ne transforme jamais le prochain code en doublon.
    let input = request("DEPOT-RESERVE-B1-01-N2-P03");
    let (status, rejected, _) = call(&api, "POST", "/pallets", Some(&user), input.clone()).await;
    assert_eq!(status, 409, "{rejected}");
    assert_eq!(rejected["code"], "PALLET_NUMBERS_EXHAUSTED");
    assert_eq!(rejected["creationRejectedKey"], input["idempotencyKey"]);
    assert_eq!(
        sqlx::query_scalar::<_, i64>("SELECT count(*) FROM public.pallets")
            .fetch_one(owner)
            .await
            .unwrap(),
        9
    );
    assert!(copy.admin(id, &app.role, &["pallet-numbers"]));
}
