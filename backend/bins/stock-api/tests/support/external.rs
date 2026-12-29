//! Je traverse le routeur de l'installation d'essai comme un responsable puis
//! comme un lecteur. Les codes clients doivent rester révocables et les numéros
//! GS1 vérifiables sans provoquer de mouvement ni de changement de version.

use super::{FIRST, Session, call};
use axum::Router;
use serde_json::{Value, json};
use sqlx::PgPool;
use uuid::Uuid;

const REGISTRY: &str = "/api/external-codes";
const SCAN: &str = "/scan/resolve";
const SSCC: &str = "195201234567891232";
const GTIN: &str = "09520123456788";

/// Le formulaire réel transmet l'intention et la référence interne lue sur place.
fn request(raw: &str, kind: &str, target: &str) -> Value {
    json!({"idempotencyKey":Uuid::new_v4(),"scannedCode":raw,"targetKind":kind,
        "targetCode":target,"reason":"Vérification de l'étiquette au dépôt"})
}

/// Je contrôle le statut et l'interdiction de mise en cache sur l'API et son alias.
async fn post(app: &Router, session: &Session, path: &str, body: Value, expected: u16) -> Value {
    let (status, result, h) = call(app, "POST", path, Some(session), body).await;
    assert_eq!(status, expected, "{path} {result}");
    assert_eq!(h["cache-control"], "no-store");
    result
}

/// Je photographie aussi les versions et les positions, car un nombre constant
/// de palettes ne suffirait pas à exclure une mise à jour accidentelle.
async fn stock(db: &PgPool) -> Value {
    sqlx::query_scalar(
        "SELECT jsonb_build_object('positions',jsonb_agg(
        jsonb_build_array(id,location_id,version,status) ORDER BY id),
        'mouvements',(SELECT count(*) FROM public.movements)) FROM public.pallets",
    )
    .fetch_one(db)
    .await
    .unwrap()
}

/// L'opérateur peut lire une association existante par scan sans pouvoir
/// consulter le registre complet ni ajouter un code ou en modifier la portée.
async fn refused(app: &Router, admin: &Session, reader: &Session) {
    let sample = request("CLIENT-42", "PALLET", FIRST);
    assert_eq!(
        call(app, "POST", REGISTRY, None, sample.clone()).await.0,
        401
    );
    assert_eq!(
        call(app, "GET", REGISTRY, Some(reader), Value::Null)
            .await
            .0,
        403
    );
    assert_eq!(
        post(app, reader, REGISTRY, sample.clone(), 403).await["code"],
        "ROLE_FORBIDDEN"
    );
    let wrong = Session {
        cookie: admin.cookie.clone(),
        csrf: "invalide".into(),
    };
    post(app, &wrong, REGISTRY, sample.clone(), 403).await;
    for (field, bad) in [
        ("scannedCode", json!(FIRST)),
        ("scannedCode", json!("DEPOT-RESERVE-A1-01")),
        ("scannedCode", json!("(00)195201234567891233")),
        ("scannedCode", json!("(00)195201234567891232(10)LOT")),
        ("scannedCode", json!(GTIN)),
        ("scannedCode", json!("javascript:code")),
        ("reason", json!("ab")),
        ("reason", json!("texte\njournal")),
        ("actorId", json!(Uuid::new_v4())),
        ("siteId", json!(Uuid::new_v4())),
        ("siteId", Value::Null),
        ("idempotencyKey", json!(Uuid::nil())),
        ("targetKind", json!("TABLE")),
    ] {
        let mut bad_request = sample.clone();
        bad_request[field] = bad;
        assert_eq!(
            post(app, admin, REGISTRY, bad_request, 400).await["code"],
            "INVALID_EXTERNAL_CODE",
            "{field}"
        );
    }
    post(
        app,
        admin,
        REGISTRY,
        request(SSCC, "PRODUCT", "CARTON-40"),
        400,
    )
    .await;
    assert_eq!(
        post(
            app,
            admin,
            REGISTRY,
            request("CLIENT-42", "PALLET", "PAL-2026-099999"),
            404
        )
        .await["code"],
        "EXTERNAL_CODE_TARGET_NOT_FOUND"
    );
    for query in ["page=0", "page=100001", "page=1&page=2", "all=true"] {
        assert_eq!(
            call(
                app,
                "GET",
                &format!("{REGISTRY}?{query}"),
                Some(admin),
                Value::Null
            )
            .await
            .0,
            400
        );
    }
    assert_eq!(
        call(app, "GET", REGISTRY, Some(admin), Value::Null).await.1["total"],
        0
    );
}

/// Je teste les deux écritures d'un SSCC et le zéro significatif du GTIN.
/// Les deux répétitions concurrentes doivent retrouver le même UUID et le même audit.
async fn gs1(app: &Router, admin: &Session, reader: &Session, db: &PgPool) {
    assert_eq!(
        post(app, reader, SCAN, json!({"code":SSCC}), 404).await["code"],
        "EXTERNAL_CODE_UNKNOWN"
    );
    assert_eq!(
        post(
            app,
            reader,
            SCAN,
            json!({"code":"(00)195201234567891233"}),
            400
        )
        .await["code"],
        "INVALID_EXTERNAL_CODE"
    );
    let mut body = request(&format!("(00){SSCC}"), "PALLET", FIRST);
    let (created, replayed) = tokio::join!(
        post(app, admin, REGISTRY, body.clone(), 201),
        post(app, admin, REGISTRY, body.clone(), 201)
    );
    assert_eq!(created, replayed);
    assert_eq!(created["code"], SSCC);
    assert_eq!(created["codeKind"], "GS1_SSCC");
    assert!(created["siteId"].is_null() && created["archivedAt"].is_null());
    body["scannedCode"] = json!(format!("]C100{SSCC}"));
    assert_eq!(post(app, admin, REGISTRY, body.clone(), 201).await, created);
    let resolved = post(app, reader, SCAN, json!({"code":body["scannedCode"]}), 200).await;
    assert_eq!(resolved["kind"], "PALLET");
    assert_eq!(resolved["pallet"]["code"], FIRST);
    assert_eq!(
        resolved["resolvedFrom"],
        json!({"aliasId":created["id"],"codeKind":"GS1_SSCC","value":SSCC})
    );
    body["reason"] = json!("Autre demande");
    assert_eq!(
        post(app, admin, REGISTRY, body, 409).await["code"],
        "EXTERNAL_CODE_INTENT_CONFLICT"
    );
    assert_eq!(
        post(app, admin, REGISTRY, request(SSCC, "PALLET", FIRST), 409).await["code"],
        "EXTERNAL_CODE_ALREADY_ASSIGNED"
    );
    let product = post(
        app,
        admin,
        REGISTRY,
        request(&format!("(01){GTIN}"), "PRODUCT", "CARTON-40"),
        201,
    )
    .await;
    let found = post(
        app,
        reader,
        SCAN,
        json!({"code":format!("]d201{GTIN}")}),
        200,
    )
    .await;
    assert_eq!(found["kind"], "PRODUCT");
    assert_eq!(found["code"], "CARTON-40");
    assert_eq!(found["product"]["unitLabel"], "pièce");
    assert_eq!(found["resolvedFrom"]["aliasId"], product["id"]);
    assert_eq!(found["resolvedFrom"]["value"], GTIN);
    assert_eq!(found["resolvedFrom"]["codeKind"], "GS1_GTIN");

    // La base refuse aussi une clé incorrecte si l'appelant oublie le parseur.
    let result=sqlx::query("INSERT INTO public.external_code_aliases
        (intention_id,code_kind,code,target_kind,target_code,pallet_id,created_by,reason)
        SELECT gen_random_uuid(),code_kind,'195201234567891233',target_kind,target_code,pallet_id,created_by,reason
        FROM public.external_code_aliases WHERE code_kind='GS1_SSCC'")
        .execute(db).await.unwrap_err();
    assert_eq!(
        result.as_database_error().unwrap().code().as_deref(),
        Some("23514")
    );
}

/// Deux demandes indépendantes pour une même clé métier ne doivent pas se
/// substituer. Le retrait est idempotent et ne supprime pas la première trace.
async fn concurrent_aliases(app: &Router, admin: &Session, reader: &Session, db: &PgPool) {
    let first = request("client-42", "PALLET", FIRST);
    let second = request("CLIENT-42", "PALLET", FIRST);
    let (a, b) = tokio::join!(
        call(app, "POST", REGISTRY, Some(admin), first.clone()),
        call(app, "POST", REGISTRY, Some(admin), second.clone())
    );
    let (created, refused, original) = if a.0 == 201 {
        (a, b, first)
    } else {
        (b, a, second)
    };
    assert_eq!(created.0, 201, "{}", created.1);
    assert_eq!(refused.0, 409, "{}", refused.1);
    assert_eq!(refused.1["code"], "EXTERNAL_CODE_ALREADY_ASSIGNED");
    let id = created.1["id"].as_str().unwrap();
    let path = format!("/external-codes/{id}/archive");
    let reason = json!({"reason":"Étiquette obsolète"});
    post(app, reader, &path, reason.clone(), 403).await;
    post(app, admin, &path, json!({"reason":"x"}), 400).await;
    post(
        app,
        admin,
        REGISTRY,
        request("CLIENT-42", "PRODUCT", "CARTON-40"),
        201,
    )
    .await;
    assert_eq!(
        post(app, reader, SCAN, json!({"code":"client-42"}), 409).await["code"],
        "EXTERNAL_CODE_AMBIGUOUS"
    );
    let (one, two) = tokio::join!(
        post(app, admin, &path, reason.clone(), 201),
        post(app, admin, &path, reason, 201)
    );
    assert_eq!(one, json!({"archived":true}));
    assert_eq!(one, two);
    let archived = post(app, admin, REGISTRY, original, 201).await;
    assert_eq!(archived["id"], id);
    assert!(archived["archivedAt"].is_string());
    let resolved = post(app, reader, SCAN, json!({"code":"client-42"}), 200).await;
    assert_eq!(resolved["kind"], "PRODUCT");
    assert_eq!(resolved["resolvedFrom"]["value"], "CLIENT-42");
    let audit = sqlx::query_as::<_, (i64, i64)>(
        "SELECT
        count(*) FILTER(WHERE operation='EXTERNAL_CODE_REGISTERED'),
        count(*) FILTER(WHERE operation='EXTERNAL_CODE_ARCHIVED')
        FROM public.audit_events WHERE subject_id=$1",
    )
    .bind(Uuid::parse_str(id).unwrap())
    .fetch_one(db)
    .await
    .unwrap();
    assert_eq!(audit, (1, 1));
    assert!(
        sqlx::query(
            "UPDATE public.external_code_aliases SET archived_by=NULL,
        archived_at=NULL,archive_reason=NULL WHERE archived_at IS NOT NULL"
        )
        .execute(db)
        .await
        .is_err()
    );
    assert!(
        sqlx::query("DELETE FROM public.external_code_aliases")
            .execute(db)
            .await
            .is_err()
    );
}

/// Une association locale n'est pas résolue pour un site inconnu. Lorsqu'une
/// association globale porte le même nom, la sélection ne doit rien deviner.
async fn scoped_addresses(app: &Router, admin: &Session, reader: &Session, db: &PgPool) {
    const RACK: &str = "DEPOT-RESERVE-A1-01";
    let site: Uuid = sqlx::query_scalar("SELECT id FROM public.sites WHERE code='DEPOT'")
        .fetch_one(db)
        .await
        .unwrap();
    let mut request_rack = request("RAYON.7", "RACK", RACK);
    request_rack["siteId"] = json!(site);
    let alias = post(app, admin, REGISTRY, request_rack, 201).await;
    let found = post(
        app,
        reader,
        SCAN,
        json!({"code":"rayon.7","siteId":site}),
        200,
    )
    .await;
    assert_eq!(found["resolvedFrom"]["aliasId"], alias["id"]);
    assert_eq!(found["kind"], "RACK");
    assert_eq!(found["code"], RACK);
    post(
        app,
        reader,
        SCAN,
        json!({"code":"RAYON.7","siteId":Uuid::new_v4()}),
        404,
    )
    .await;
    post(app, admin, REGISTRY, request("RAYON.7", "RACK", RACK), 201).await;
    assert_eq!(
        post(
            app,
            reader,
            SCAN,
            json!({"code":"rayon.7","siteId":site}),
            409
        )
        .await["code"],
        "EXTERNAL_CODE_AMBIGUOUS"
    );
    let position = "DEPOT-RESERVE-B1-01-N1-P03";
    post(
        app,
        admin,
        REGISTRY,
        request("CASE:9", "LOCATION", position),
        201,
    )
    .await;
    let location = post(app, reader, SCAN, json!({"code":"CASE:9"}), 200).await;
    assert_eq!(location["kind"], "LOCATION");
    assert_eq!(location["location"]["code"], position);
    assert!(
        post(app, reader, SCAN, json!({"code":position}), 200)
            .await
            .get("resolvedFrom")
            .is_none()
    );
    let list = call(
        app,
        "GET",
        "/external-codes?page=1",
        Some(admin),
        Value::Null,
    )
    .await
    .1;
    assert_eq!(list["total"], 7);
    let items = list["items"].as_array().unwrap();
    assert_eq!(items.len(), 7);
    assert_eq!(items[0]["code"], "CASE:9");
    assert_eq!(
        items.iter().filter(|v| v["archivedAt"].is_string()).count(),
        1
    );
    assert_eq!(
        call(
            app,
            "GET",
            "/external-codes?page=2",
            Some(admin),
            Value::Null
        )
        .await
        .1,
        json!({"total":7,"items":[]})
    );
}

/// Le scénario utilise les deux sessions existantes et ne déplace aucune palette.
pub async fn check_external(app: &Router, admin: &Session, reader: &Session, db: &PgPool) {
    let before = stock(db).await;
    refused(app, admin, reader).await;
    gs1(app, admin, reader, db).await;
    concurrent_aliases(app, admin, reader, db).await;
    scoped_addresses(app, admin, reader, db).await;
    assert_eq!(stock(db).await, before);
}
