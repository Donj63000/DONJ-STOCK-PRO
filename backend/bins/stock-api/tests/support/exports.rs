//! Je me place du côté de deux responsables et d'un lecteur. Le fichier
//! doit rester fidèle à la date d'extraction, vérifiable et privé, même
//! après un double envoi ou un changement d'équipe sur le même poste.
use super::{Session, inventory::request, login};
use axum::{
    Router,
    body::{Body, to_bytes},
    http::Request,
};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use sqlx::PgPool;
use tower::ServiceExt;
use uuid::Uuid;

const ROUTE: &str = "/exports";
fn key() -> Value {
    json!({"idempotencyKey":Uuid::new_v4()})
}

/// Je compare directement les octets transmis, avant toute transformation
/// dans un tableur ou un interpréteur JSON.
async fn download(app: &Router, session: &Session, job: &Value) -> Value {
    let url = format!("/exports/{}/download", job["id"].as_str().unwrap());
    let req = Request::builder()
        .method("GET")
        .uri(url)
        .header("cookie", &session.cookie)
        .header("origin", "http://127.0.0.1:4173")
        .body(Body::empty())
        .unwrap();
    let result = app.clone().oneshot(req).await.unwrap();
    assert_eq!(result.status(), 200);
    assert!(
        result.headers()["cache-control"]
            .to_str()
            .unwrap()
            .contains("no-store")
    );
    assert!(
        result.headers()["content-disposition"]
            .to_str()
            .unwrap()
            .starts_with("attachment")
    );
    let bytes = to_bytes(result.into_body(), 25 * 1024 * 1024)
        .await
        .unwrap();
    assert_eq!(job["byteLength"], bytes.len());
    assert_eq!(job["sha256"], format!("{:x}", Sha256::digest(&bytes)));
    serde_json::from_slice(&bytes).unwrap()
}

/// Je vérifie la propriété du fichier, la cohérence du dictionnaire, les
/// nombres exacts, la limitation à cinq fichiers et la fin des 24 heures.
pub(super) async fn check(
    app: &Router,
    db: &PgPool,
    owner: &PgPool,
    admin: &Session,
    reader: &Session,
    secret: &str,
) {
    sqlx::query(
        "INSERT INTO public.accounts(username,display_name,password_hash,roles)
       SELECT 'magasin','Responsable magasin',password_hash,ARRAY['STOCK_MANAGER']
       FROM public.accounts WHERE username='responsable'",
    )
    .execute(owner)
    .await
    .unwrap();
    let manager = login(app, "magasin", secret).await;
    request(app, reader, "GET", ROUTE, Value::Null, 403).await;
    request(app, reader, "POST", ROUTE, key(), 403).await;
    request(
        app,
        admin,
        "POST",
        ROUTE,
        json!({"idempotencyKey":Uuid::nil()}),
        400,
    )
    .await;
    let intent = key();
    let (a, b) = tokio::join!(
        request(app, admin, "POST", ROUTE, intent.clone(), 201),
        request(app, admin, "POST", ROUTE, intent.clone(), 201)
    );
    assert_eq!(a, b);
    let id = Uuid::parse_str(a["id"].as_str().unwrap()).unwrap();
    let url = format!("/exports/{id}/download");
    request(app, reader, "GET", &url, Value::Null, 403).await;
    request(app, &manager, "GET", &url, Value::Null, 404).await;
    request(app, &manager, "POST", ROUTE, intent.clone(), 409).await;
    assert_eq!(
        request(app, &manager, "GET", ROUTE, Value::Null, 200).await,
        json!([])
    );
    let payload = download(app, admin, &a).await;
    assert_eq!(payload["snapshot"]["isolation"], "REPEATABLE READ");
    assert_eq!(payload["format"], "RACKPRO_BUSINESS_JSON_V2");
    let tables = &payload["tables"];
    for (name, rows) in tables.as_object().unwrap() {
        assert_eq!(rows.as_array().unwrap().len(), a["rowCounts"][name]);
        assert!(!payload["dictionary"][name].as_array().unwrap().is_empty());
    }
    for private in [
        "sessions",
        "access_links",
        "business_export_jobs",
        "stock_confirmations",
    ] {
        assert!(tables[private].is_null());
    }
    assert!(
        tables["accounts"]
            .as_array()
            .unwrap()
            .iter()
            .all(|u| u.as_object().unwrap().len() == 5
                && u["technical"].is_boolean()
                && u["password_hash"].is_null()
                && u["mfa_box"].is_null())
    );
    assert!(tables["pallet_lines"][0]["quantity_milli"].is_string());
    assert!(
        tables["import_jobs"]
            .as_array()
            .unwrap()
            .iter()
            .all(|j| j["status"] == "COMPLETED" && j["payload"].is_null())
    );
    assert!(
        payload["dictionary"]["pallet_lines"]
            .as_array()
            .unwrap()
            .iter()
            .any(|c| c["reference"]["table"] == "pallets")
    );
    assert!(
        tables["audit_events"]
            .as_array()
            .unwrap()
            .iter()
            .any(|e| e["operation"] == "MOVE")
    );
    assert_eq!(
        sqlx::query_scalar::<_, i64>(
            "SELECT count(*) FROM public.audit_events WHERE subject_id=$1
        AND operation IN ('BUSINESS_EXPORT_CREATED','BUSINESS_EXPORT_DOWNLOADED')"
        )
        .bind(id)
        .fetch_one(db)
        .await
        .unwrap(),
        2
    );
    // La base de recette simule un remplacement du contenu et de sa somme.
    // La preuve initiale ne change pas et le serveur ne livre aucun octet.
    sqlx::query(
        "UPDATE public.business_export_jobs SET payload=$2,byte_length=octet_length($2::bytea),
        sha256=encode(sha256($2),'hex') WHERE id=$1",
    )
    .bind(id)
    .bind(vec![b'{', b'}'])
    .execute(owner)
    .await
    .unwrap();
    assert_eq!(
        request(app, admin, "GET", &url, Value::Null, 409).await["code"],
        "EXPORT_INTEGRITY_FAILED"
    );
    for _ in 0..4 {
        request(app, admin, "POST", ROUTE, key(), 201).await;
    }
    assert_eq!(
        request(app, admin, "POST", ROUTE, key(), 409).await["code"],
        "EXPORT_LIMIT_REACHED"
    );
    sqlx::query("UPDATE public.business_export_jobs SET created_at=now()-interval '25 hours',expires_at=now()-interval '1 hour' WHERE id=$1")
        .bind(id).execute(owner).await.unwrap();
    request(app, admin, "GET", &url, Value::Null, 410).await;
    assert_eq!(
        request(app, admin, "POST", ROUTE, intent, 201).await["status"],
        "EXPIRED"
    );
    request(app, admin, "POST", ROUTE, key(), 201).await;
    assert!(
        sqlx::query_scalar::<_, bool>(
            "SELECT payload IS NULL FROM public.business_export_jobs WHERE id=$1"
        )
        .bind(id)
        .fetch_one(db)
        .await
        .unwrap()
    );
    request(app, &manager, "POST", ROUTE, key(), 201).await;
}

/// Je simule un client qui copie une partie abîmée puis le bon manifeste.
/// Le rapprochement compare les relations des commandes, missions et
/// transferts, et refuse d'écraser une reconstitution déjà livrée.
pub(super) async fn parts(db: &PgPool, owner: &PgPool, identity: platform::Identity) {
    use std::{env, fs};
    use stock_api::{administrative_export_parts, reconstruct_export};
    let root = env::temp_dir().join(format!("donj-pieces-test-{}", Uuid::new_v4()));
    fs::create_dir(&root).unwrap();
    assert!(
        administrative_export_parts(db, identity, &root)
            .await
            .is_err()
    );
    let (id, size, digest) = administrative_export_parts(owner, identity, &root)
        .await
        .unwrap();
    let index = root.join(format!("donj-stock-{id}.manifest.json"));
    let target = root.join(format!("donj-stock-{id}.json"));
    let first = root.join(format!("donj-stock-{id}.000001.part"));
    let manifest = fs::read(&index).unwrap();
    assert_eq!(format!("{:x}", Sha256::digest(&manifest)), digest);
    let meta: Value = serde_json::from_slice(&manifest).unwrap();
    let bytes = fs::read(&first).unwrap();
    let mut broken = bytes.clone();
    broken[0] ^= 1;
    fs::write(&first, broken).unwrap();
    assert!(
        reconstruct_export(owner, identity, &root, id)
            .await
            .is_err()
    );
    assert!(!target.exists());
    fs::write(&first, bytes).unwrap();
    fs::write(&index, b"{}").unwrap();
    assert!(
        reconstruct_export(owner, identity, &root, id)
            .await
            .is_err()
    );
    assert!(!target.exists());
    fs::write(&index, &manifest).unwrap();
    let result = reconstruct_export(owner, identity, &root, id)
        .await
        .unwrap();
    assert_eq!(result.0, size);
    assert_eq!(meta["sha256"], result.1);
    assert!(
        reconstruct_export(owner, identity, &root, id)
            .await
            .is_err()
    );
    let data = fs::read(&target).unwrap();
    assert_eq!(format!("{:x}", Sha256::digest(&data)), result.1);
    let snapshot: Value = serde_json::from_slice(&data).unwrap();
    assert_eq!(snapshot["dictionary"], meta["dictionary"]);
    let tables = &snapshot["tables"];
    for (name, rows) in tables.as_object().unwrap() {
        assert_eq!(rows.as_array().unwrap().len(), meta["rowCounts"][name]);
    }
    for private in [
        "integration_keys",
        "integration_clients",
        "integration_feed",
        "sessions",
        "access_links",
        "business_export_jobs",
        "stock_confirmations",
    ] {
        assert!(tables[private].is_null());
    }
    for (table, column, parent) in [
        ("outbound_lines", "order_id", "outbound_orders"),
        ("stock_mission_items", "mission_id", "stock_missions"),
        ("stock_transfer_pallets", "transfer_id", "stock_transfers"),
        ("stock_transfer_pallets", "pallet_id", "pallets"),
        ("outbound_allocations", "order_id", "outbound_orders"),
    ] {
        let rows = tables[table].as_array().unwrap();
        assert!(!rows.is_empty(), "{table}");
        assert!(
            rows.iter().all(|row| tables[parent]
                .as_array()
                .unwrap()
                .iter()
                .any(|linked| linked["id"] == row[column])),
            "{column}"
        );
    }
    let count = meta["parts"].as_array().unwrap().len();
    for n in 1..=count {
        fs::remove_file(root.join(format!("donj-stock-{id}.{n:06}.part"))).unwrap();
    }
    fs::remove_file(index).unwrap();
    fs::remove_file(target).unwrap();
    fs::remove_dir(root).unwrap();
}
