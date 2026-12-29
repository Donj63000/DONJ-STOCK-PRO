//! Je simule un raccordement tiers sur la base de recette. Aucun secret de
//! machine n'est lu, affiché ou conservé. Le logiciel tente une reprise après
//! rotation et lit un événement dont la transaction se termine en retard.
use super::{Session, inventory::request, racks, receive};
use axum::{
    Router,
    body::{Body, to_bytes},
    extract::ConnectInfo,
    http::Request,
};
use serde_json::{Value, json};
use sqlx::PgPool;
use std::net::SocketAddr;
use tower::ServiceExt;
use uuid::Uuid;

const CLIENTS: &str = "/integrations/admin/clients";

/// J'injecte le pair TCP du banc local sans session ni en-tête de navigateur.
/// En cas d'échec je ne recopie jamais la requête contenant le secret.
async fn external(
    app: &Router,
    method: &str,
    path: &str,
    key: &str,
    body: Value,
    expected: u16,
) -> Value {
    let request = Request::builder()
        .method(method)
        .uri(format!("/api/integrations/v1{path}"))
        .header("content-type", "application/json")
        .header("x-api-key", key)
        .extension(ConnectInfo(
            "127.0.0.1:51800".parse::<SocketAddr>().unwrap(),
        ))
        .body(Body::from(body.to_string()))
        .unwrap();
    let result = app.clone().oneshot(request).await.unwrap();
    let status = result.status().as_u16();
    let bytes = to_bytes(result.into_body(), 1024 * 1024).await.unwrap();
    let value: Value = serde_json::from_slice(&bytes).unwrap();
    assert_eq!(
        status, expected,
        "{method} {path}, code métier {}",
        value["code"]
    );
    value
}

/// Deux validations dans l'ordre inverse doivent chacune apparaître une fois
/// dans le flux. Aucune horloge client n'intervient dans le calcul du curseur.
async fn reverse_commit(app: &Router, db: &PgPool, key: &str, cursor: &str) {
    let mut tx = db.begin().await.unwrap();
    let add="INSERT INTO public.audit_events(actor_id,operation,subject_id)
             SELECT id,'RACK_LOCATION_UPDATED',gen_random_uuid() FROM public.accounts WHERE username='responsable'
             RETURNING event_id";
    let delayed: Uuid = sqlx::query_scalar(add).fetch_one(&mut *tx).await.unwrap();
    let first: Uuid = sqlx::query_scalar(add).fetch_one(db).await.unwrap();
    let before = external(
        app,
        "GET",
        &format!("/changes?cursor={cursor}&kind=AUDIT&eventType=RACK_LOCATION_UPDATED"),
        key,
        Value::Null,
        200,
    )
    .await;
    assert_eq!(before["items"].as_array().unwrap().len(), 1);
    assert_eq!(before["items"][0]["id"], json!(first));
    tx.commit().await.unwrap();
    let cursor = before["nextCursor"].as_str().unwrap();
    let after = external(
        app,
        "GET",
        &format!("/changes?cursor={cursor}&kind=AUDIT"),
        key,
        Value::Null,
        200,
    )
    .await;
    assert_eq!(after["items"].as_array().unwrap().len(), 1);
    assert_eq!(after["items"][0]["id"], json!(delayed));
}

/// Le quota et l'identité sont ceux du logiciel, même après remplacement
/// du secret. Une clé de simple diagnostic n'ouvre jamais les palettes.
async fn limited(app: &Router, a: &Session, password: &str) {
    let limited = request(
        app,
        a,
        "POST",
        CLIENTS,
        json!({"clientName":"Diagnostic limité","keyName":"Connexion",
        "scopes":["health:read"],"dailyQuota":1,"rateLimitPerMinute":60,"expiresInDays":1,
        "password":password,"reason":"Vérification de la limite"}),
        201,
    )
    .await;
    let key = limited["rawKey"].as_str().unwrap();
    external(app, "GET", "/pallets", key, Value::Null, 403).await;
    external(app, "POST", "/pallets", key, json!({}), 403).await;
    external(app, "GET", "/ping", key, Value::Null, 200).await;
    let rotate = format!(
        "/integrations/admin/keys/{}/rotate",
        limited["keyId"].as_str().unwrap()
    );
    let fresh = request(
        app,
        a,
        "POST",
        &rotate,
        json!({"password":password,"reason":"Remplacement après consommation"}),
        201,
    )
    .await;
    let quota = external(
        app,
        "GET",
        "/ping",
        fresh["rawKey"].as_str().unwrap(),
        Value::Null,
        429,
    )
    .await;
    assert_eq!(quota["code"], "INTEGRATION_DAILY_QUOTA_EXCEEDED");
}

/// Le logiciel crée, déplace puis corrige une palette réelle du site de test.
/// Je rapproche les traces du premier secret et du nouveau après rotation.
pub(super) async fn check(
    app: &Router,
    db: &PgPool,
    a: &Session,
    reader: &Session,
    password: &str,
) {
    let command = json!({"clientName":"Recette logistique","keyName":"Logiciel de recette",
        "scopes":["health:read","stock:read","stock:write","stock:correct","sync:read"],
        "rateLimitPerMinute":1200,"dailyQuota":10000,"expiresInDays":10,
        "password":password,"reason":"Premier raccordement contrôlé"});
    request(app, reader, "GET", CLIENTS, Value::Null, 403).await;
    request(app, reader, "POST", CLIENTS, command.clone(), 403).await;
    let mut wrong = command.clone();
    wrong["password"] = json!(Uuid::new_v4());
    request(app, a, "POST", CLIENTS, wrong, 401).await;
    let created = request(app, a, "POST", CLIENTS, command, 201).await;
    let key = created["rawKey"].as_str().unwrap();
    let key_id = created["keyId"].as_str().unwrap();
    let ping = external(app, "GET", "/ping", key, Value::Null, 200).await;
    assert_eq!(ping["client"]["keyId"], key_id);
    let list = request(app, a, "GET", CLIENTS, Value::Null, 200).await;
    assert!(!list.to_string().contains(key));
    let actor = list["items"][0]["actorUserId"].as_str().unwrap();
    assert!(
        sqlx::query_scalar::<_, bool>(
            "SELECT technical AND password_hash IS NULL FROM public.accounts WHERE id::text=$1"
        )
        .bind(actor)
        .fetch_one(db)
        .await
        .unwrap()
    );
    let staff = request(app, a, "GET", "/anomalies/assignees", Value::Null, 200).await;
    assert!(!staff.to_string().contains(actor));
    request(app, a, "POST", "/racks", racks::request(84, 1_150_000), 201).await;
    let (site, zone) = sqlx::query_as::<_, (Uuid, Uuid)>(
        "SELECT site_id,zone_id FROM public.racks WHERE code='NORD-RESERVE-C2-84'",
    )
    .fetch_one(db)
    .await
    .unwrap();
    let mut input = receive::request(db).await;
    input["siteId"] = json!(site);
    input["zoneId"] = json!(zone);
    input["locationCode"] = json!("NORD-RESERVE-C2-84-N1-P02");
    input["items"] = json!([{"productId":input["items"][0]["productId"],"quantity":"45.002","lotNumber":"R13-TEST"}]);
    external(
        app,
        "GET",
        "/changes?cursor=invalide",
        key,
        Value::Null,
        400,
    )
    .await;
    let cursor = external(
        app,
        "GET",
        "/changes?eventType=NEVER",
        key,
        Value::Null,
        200,
    )
    .await;
    let cursor = cursor["nextCursor"].as_str().unwrap();
    let entry = external(app, "POST", "/pallets", key, input.clone(), 201).await;
    let code = entry["pallet"]["code"].as_str().unwrap();
    let path = format!("/pallets/{code}");
    let pallet = external(app, "GET", &path, key, Value::Null, 200).await;
    assert_eq!(pallet["code"], code);
    let screen = external(app, "POST", "/scan/resolve", key, json!({"code":code}), 200).await;
    assert_eq!(screen["pallet"]["code"], code);
    external(
        app,
        "GET",
        "/locations/NORD-RESERVE-C2-84-N1-P02",
        key,
        Value::Null,
        200,
    )
    .await;
    external(
        app,
        "GET",
        "/racks/NORD-RESERVE-C2-84",
        key,
        Value::Null,
        200,
    )
    .await;
    let first = external(
        app,
        "GET",
        &format!("/changes?limit=1&cursor={cursor}"),
        key,
        Value::Null,
        200,
    )
    .await;
    assert_eq!(first["items"][0]["details"]["integrationApiKeyId"], key_id);
    assert_eq!(first["hasMore"], true);
    let rotate = format!("/integrations/admin/keys/{key_id}/rotate");
    let reason = json!({"reason":"Rotation de recette","password":password});
    let next = request(app, a, "POST", &rotate, reason.clone(), 201).await;
    let renewed = next["rawKey"].as_str().unwrap();
    assert_ne!(created["keyId"], next["keyId"]);
    assert_eq!(created["clientId"], next["clientId"]);
    external(app, "GET", "/ping", key, Value::Null, 401).await;
    assert_eq!(
        external(app, "POST", "/pallets", renewed, input.clone(), 201).await,
        entry
    );
    let proof = format!(
        "/pallets/creation-intents/{}",
        input["idempotencyKey"].as_str().unwrap()
    );
    assert_eq!(
        external(app, "GET", &proof, renewed, Value::Null, 200).await,
        entry
    );
    let movement = json!({"expectedVersion":1,"expectedSourceLocationCode":input["locationCode"],
        "toLocationCode":"NORD-RESERVE-C2-84-N2-P02","idempotencyKey":Uuid::new_v4(),"reason":"Réorganisation du stock"});
    let moved = external(
        app,
        "POST",
        &format!("{path}/move"),
        renewed,
        movement.clone(),
        201,
    )
    .await;
    assert_eq!(
        external(app, "POST", &format!("{path}/move"), renewed, movement, 201).await,
        moved
    );
    let mut correction = json!({"siteId":site,"zoneId":zone,"expectedVersion":2,"reason":"Nouvelle pesée",
        "idempotencyKey":Uuid::new_v4(),"status":"IN_STOCK","storageCategoryId":null,"palletSupportId":input["palletSupportId"],
        "grossWeightKg":"101.234","heightMm":1100,"palletCharacteristicIds":[],"items":input["items"]});
    correction["items"][0]["qualityStatus"] = json!("OK");
    external(
        app,
        "POST",
        &format!("{path}/corrections"),
        renewed,
        correction,
        201,
    )
    .await;
    let resume = external(
        app,
        "GET",
        &format!("/changes?cursor={}", first["nextCursor"].as_str().unwrap()),
        renewed,
        Value::Null,
        200,
    )
    .await;
    assert_eq!(resume["items"].as_array().unwrap().len(), 5);
    assert_eq!(resume["items"][0]["details"]["integrationApiKeyId"], key_id);
    assert_eq!(
        resume["items"][4]["details"]["integrationApiKeyId"],
        next["keyId"]
    );
    reverse_commit(app, db, renewed, resume["nextCursor"].as_str().unwrap()).await;
    let revoke = format!(
        "/integrations/admin/keys/{}/revoke",
        next["keyId"].as_str().unwrap()
    );
    request(app, a, "POST", &revoke, reason.clone(), 201).await;
    request(app, a, "POST", &revoke, reason, 201).await;
    external(app, "GET", "/ping", renewed, Value::Null, 401).await;
    let traces = sqlx::query_as::<_, (i64, i64, bool)>(
        "SELECT count(*),count(DISTINCT integration_key_id),
       bool_and(integration_client_id::text=$2) FROM public.movements WHERE actor_id::text=$1",
    )
    .bind(actor)
    .bind(created["clientId"].as_str().unwrap())
    .fetch_one(db)
    .await
    .unwrap();
    assert_eq!(traces, (3, 2, true));
    limited(app, a, password).await;
}
