//! Je vérifie qu'après restauration la copie sait encore déplacer une palette
//! et prouver ce qui s'est passé. La source sert de témoin et reste intacte.
use super::http::{call, login};
use platform::{Context, Identity};
use serde_json::{Value, json};
use sqlx::PgPool;
use stock_api::SCHEMA;
use uuid::Uuid;

/// Je simule la perte de la première réponse. Un autre mouvement a déjà eu
/// lieu quand l'opérateur rouvre son poste et recherche sa preuve.
pub(super) async fn exercise(db: &PgPool, id: Identity, password: &str) {
    let app = platform::application(
        Context {
            mfa: platform::MfaRequirement::Optional,
            db: db.clone(),
            identity: id,
            schema: SCHEMA,
            origin: "http://127.0.0.1:4173".to_owned(),
        },
        stock_api::routes(),
    );
    let user = login(&app, "responsable", password).await;
    let key = Uuid::new_v4();
    let url = "/api/pallets/PAL-2026-000001/move";
    let proof_url = format!("/api/pallets/move-intents/{key}");
    let p03 = "DEPOT-RESERVE-A1-01-N1-P03";
    let p04 = "DEPOT-RESERVE-A1-01-N1-P04";
    let first = json!({"expectedVersion":1,"expectedSourceLocationCode":"DEPOT-RESERVE-A1-01-N1-P01",
        "toLocationCode":p03,"idempotencyKey":key});
    let second = json!({"expectedVersion":2,"expectedSourceLocationCode":p03,
        "toLocationCode":p04,"idempotencyKey":Uuid::new_v4()});
    let original = call(&app, "POST", url, Some(&user), first).await;
    assert_eq!(original.0, 201, "{}", original.1);
    let next = call(&app, "POST", url, Some(&user), second).await;
    assert_eq!(next.0, 201, "{}", next.1);
    let reopened = login(&app, "responsable", password).await;
    for _ in 0..2 {
        let proof = call(&app, "GET", &proof_url, Some(&reopened), Value::Null).await;
        assert_eq!(proof.0, 200);
        assert_eq!(proof.1["result"], original.1);
        assert_eq!(proof.1["currentLocationCode"], p04);
        assert_eq!(proof.1["currentVersion"], 3);
    }
    // Deux opérations, deux traces, aucune écriture de plus à la relecture.
    let counts = sqlx::query_as::<_, (i64, i64)>(
        "SELECT
        (SELECT count(*) FROM public.movements WHERE kind='MOVE'),
        (SELECT count(*) FROM public.audit_events WHERE operation='MOVE')",
    )
    .fetch_one(db)
    .await
    .unwrap();
    assert_eq!(counts, (2, 2));
}
