//! Je vérifie une réception réelle au travers de l'API du parcours de stock.
//! Les refus précèdent deux confirmations concurrentes d'une même palette et
//! la relecture des quantités, du mouvement et de l'audit dans la base isolée.

use super::{Session, call};
use axum::Router;
use serde_json::{Value, json};
use sqlx::PgPool;
use uuid::Uuid;

const DESTINATION: &str = "DEPOT-RESERVE-A1-01-N1-P04";

/// Je relis les identifiants générés pour cette démonstration. La quantité en
/// pièces et le poids en kilogrammes restent volontairement différents.
pub(super) async fn request(db: &PgPool) -> Value {
    let (site, zone, support, carton, film) = sqlx::query_as::<_, (Uuid, Uuid, Uuid, Uuid, Uuid)>(
        "SELECT r.site_id,r.zone_id,p.support_id,
         (SELECT id FROM public.products WHERE reference='CARTON-40'),
         (SELECT id FROM public.products WHERE reference='FILM-50')
         FROM public.locations l JOIN public.racks r ON r.id=l.rack_id
         CROSS JOIN (SELECT support_id FROM public.pallets WHERE code='PAL-2026-000001') p
         WHERE l.code=$1",
    )
    .bind(DESTINATION)
    .fetch_one(db)
    .await
    .unwrap();
    json!({"siteId":site,"zoneId":zone,"idempotencyKey":Uuid::new_v4(),
        "locationCode":DESTINATION,"palletSupportId":support,"palletCharacteristicIds":[],
        "storageCategoryId":null,"grossWeightKg":"101.234","heightMm":1200,
        "items":[{"productId":carton,"quantity":"152","netWeightKg":"64.001",
            "lotNumber":"cn-10","dlc":"2030-07-26"},
            {"productId":film,"quantity":"7.125","netWeightKg":null}]
    })
}

/// Une saisie refusée ne doit ni consommer l'intention ni occuper la destination.
async fn check_rejections(app: &Router, session: &Session, request: &Value) {
    assert_eq!(
        call(app, "POST", "/pallets", None, request.clone()).await.0,
        401
    );
    let wrong = Session {
        cookie: session.cookie.clone(),
        csrf: "incorrect".into(),
    };
    assert_eq!(
        call(app, "POST", "/pallets", Some(&wrong), request.clone())
            .await
            .0,
        403
    );
    for (field, value, code) in [
        ("actorId", json!(Uuid::new_v4()), "INVALID_INPUT"),
        ("siteId", json!(Uuid::new_v4()), "LOCATION_NOT_FOUND"),
        ("zoneId", json!(Uuid::new_v4()), "LOCATION_NOT_FOUND"),
        (
            "palletSupportId",
            json!(Uuid::new_v4()),
            "PALLET_SUPPORT_NOT_FOUND",
        ),
        ("grossWeightKg", json!("64"), "INVALID_INPUT"),
        ("heightMm", json!(1801), "PALLET_TOO_HIGH"),
        ("receiptId", json!("2"), "RECEIPT_SCOPE_UNSUPPORTED"),
        (
            "locationCode",
            json!("POS-DEPOT-RESERVE-QUAI"),
            "RECEIPT_SCOPE_UNSUPPORTED",
        ),
        (
            "storageCategoryId",
            json!(Uuid::new_v4()),
            "STORAGE_CATEGORY_NOT_FOUND",
        ),
    ] {
        let mut candidate = request.clone();
        candidate[field] = value;
        let response = call(app, "POST", "/pallets", Some(session), candidate).await;
        assert_eq!(response.1["code"], code, "Champ en cause : {field}");
        // Le champ étranger échoue à la lecture JSON. Les autres refus sont vérifiés
        // après avoir exclu sous verrou le succès d'un précédent envoi.
        if field == "actorId" {
            assert!(response.1.get("creationRejectedKey").is_none());
        } else {
            assert_eq!(response.1["creationRejectedKey"], request["idempotencyKey"]);
        }
    }
    // Une sélection invalide ou absente du catalogue peut être rectifiée
    // dès que le serveur a vérifié puis annulé cette demande précise.
    let id = Uuid::new_v4();
    for ids in [
        vec![id, id],
        vec![Uuid::nil()],
        (0..11).map(|_| Uuid::new_v4()).collect(),
        vec![id],
    ] {
        let mut candidate = request.clone();
        candidate["palletCharacteristicIds"] = json!(ids);
        let result = call(app, "POST", "/pallets", Some(session), candidate).await;
        assert_eq!(result.0, 400, "{}", result.1);
        assert_eq!(result.1["code"], "INVALID_INPUT");
        assert_eq!(result.1["creationRejectedKey"], request["idempotencyKey"]);
    }
}

/// Deux confirmations de la même intention ont exactement le même résultat,
/// même si le second appel retrouve une case désormais occupée par la première.
pub async fn check_receipt(app: &Router, cookie: &str, csrf: &str, db: &PgPool) {
    let session = Session {
        cookie: cookie.into(),
        csrf: csrf.into(),
    };
    let mut request = request(db).await;
    let mut ids = Vec::new();
    for label in ["Sensible", "À conserver"] {
        let created = call(
            app,
            "POST",
            "/pallet-characteristics",
            Some(&session),
            json!({"label":label}),
        )
        .await;
        assert_eq!(created.0, 201, "{}", created.1);
        ids.push(created.1["characteristic"]["id"].clone());
    }
    request["palletCharacteristicIds"] = json!(ids);
    check_rejections(app, &session, &request).await;
    let key = Uuid::parse_str(request["idempotencyKey"].as_str().unwrap()).unwrap();
    let intent = format!("/pallets/creation-intents/{key}");
    let empty = call(app, "GET", &intent, Some(&session), Value::Null).await;
    assert_eq!((empty.0, empty.1), (200, Value::Null));
    // Le même formulaire transmis dans un ordre de sélection différent reste
    // une seule intention et ne doit créer qu'une seule paire d'affectations.
    ids.reverse();
    let mut reordered = request.clone();
    reordered["palletCharacteristicIds"] = json!(ids);
    let (first, second) = tokio::join!(
        call(app, "POST", "/pallets", Some(&session), request.clone()),
        call(app, "POST", "/pallets", Some(&session), reordered)
    );
    assert_eq!(first.0, 201, "{}", first.1);
    assert_eq!(second.0, 201);
    assert_eq!(first.1, second.1);
    let pallet = &first.1["pallet"];
    assert_eq!(pallet["currentLocationCode"], DESTINATION);
    assert_eq!(pallet["isMixed"], true);
    assert_eq!(pallet["grossWeightKg"], "101.234");
    assert_eq!(pallet["netWeightKg"], Value::Null);
    assert_eq!(pallet["items"][0]["lotNumber"], "CN-10");
    assert_eq!(pallet["items"][1]["quantity"], "7.125");
    let traits = pallet["palletCharacteristics"].as_array().unwrap();
    assert_eq!(traits.len(), 2);
    for id in &ids {
        assert!(
            traits
                .iter()
                .any(|entry| &entry["id"] == id && entry["archivedAt"].is_null())
        );
    }
    let proof = call(app, "GET", &intent, Some(&session), Value::Null).await;
    assert_eq!((proof.0, proof.1), (200, first.1.clone()));
    let mut changed = request.clone();
    changed["heightMm"] = json!(1100);
    // Une collision de clé ne doit surtout pas effacer l'intention d'un succès perdu.
    let conflict = call(app, "POST", "/pallets", Some(&session), changed).await;
    assert_eq!(conflict.0, 409);
    assert_eq!(conflict.1["code"], "IDEMPOTENCY_KEY_CONFLICT");
    assert!(conflict.1.get("creationRejectedKey").is_none());
    // Une version mal remplie du formulaire ne peut pas faire oublier le
    // succès d'une version antérieure envoyée avec la même intention.
    let mut invalid = request.clone();
    invalid["grossWeightKg"] = json!("0");
    let duplicate = call(app, "POST", "/pallets", Some(&session), invalid).await;
    assert_eq!(duplicate.0, 409);
    assert_eq!(duplicate.1["code"], "IDEMPOTENCY_KEY_CONFLICT");
    assert!(duplicate.1.get("creationRejectedKey").is_none());
    let replay = call(app, "GET", &intent, Some(&session), Value::Null).await;
    assert_eq!(replay.1, first.1);
    let mut other = request.clone();
    other["idempotencyKey"] = json!(Uuid::new_v4());
    // Une nouvelle demande sur cette destination est annulée. Seule sa propre
    // clé peut être abandonnée par l'écran de réception.
    let occupied = call(app, "POST", "/pallets", Some(&session), other.clone()).await;
    assert_eq!(occupied.0, 409);
    assert_eq!(occupied.1["code"], "LOCATION_ALREADY_OCCUPIED");
    assert_eq!(occupied.1["creationRejectedKey"], other["idempotencyKey"]);
    let rejected = format!(
        "/pallets/creation-intents/{}",
        other["idempotencyKey"].as_str().unwrap()
    );
    let empty = call(app, "GET", &rejected, Some(&session), Value::Null).await;
    assert_eq!((empty.0, empty.1), (200, Value::Null));
    other["locationCode"] = json!("DEPOT-RESERVE-A1-01-N2-P04");
    other["items"][0]["dlc"] = json!("2031-07-26");
    assert_eq!(
        call(app, "POST", "/pallets", Some(&session), other).await.1["code"],
        "BATCH_CONFLICT"
    );

    // Je rapproche l'unique preuve de réception du contenu physique et de son auteur.
    let valid=sqlx::query_scalar::<_,bool>(
        "SELECT count(*)=1 FROM public.movements m
         JOIN public.pallets p ON p.id=m.pallet_id AND p.location_id=m.to_id
         JOIN public.audit_events a ON a.subject_id=m.id AND a.actor_id=m.actor_id AND a.operation='CREATE'
         JOIN public.pallet_lines c ON c.pallet_id=p.id AND c.line_no=1
         JOIN public.pallet_lines f ON f.pallet_id=p.id AND f.line_no=2
         WHERE m.intention=$1 AND m.kind='CREATE' AND m.result=$2 AND p.gross_g=101234
           AND a.event_id::text=m.result->>'auditLogId' AND m.id::text=m.result->>'movementId'
           AND a.details->'palletCharacteristics'=m.result->'pallet'->'palletCharacteristics'
           AND public.pallet_traits(p.id)=a.details->'palletCharacteristics'
           AND (SELECT count(*) FROM public.pallet_characteristic_assignments ca
                WHERE ca.pallet_id=p.id AND ca.created_by=m.actor_id)=2
           AND c.net_g=64001 AND c.quantity_milli=152000 AND c.lot_number='CN-10'
           AND c.dlc=DATE '2030-07-26' AND f.net_g IS NULL AND f.quantity_milli=7125"
    ).bind(key).bind(&first.1).fetch_one(db).await.unwrap();
    assert!(valid);
    check_archived(app, &session, &request, &first.1).await;
}

/// Une nouvelle réception ne peut plus utiliser un produit ou un support archivé.
/// En revanche, la preuve d'une réception antérieure reste identique après archivage.
async fn check_archived(app: &Router, session: &Session, request: &Value, success: &Value) {
    for (resource, id) in [
        ("products", &request["items"][0]["productId"]),
        ("entries", &request["palletSupportId"]),
    ] {
        let url = format!("/catalogue/{resource}/{}", id.as_str().unwrap());
        let archive = call(
            app,
            "POST",
            &format!("{url}/archive"),
            Some(session),
            json!({"expectedVersion":1,"reason":"Fin de série de recette"}),
        )
        .await;
        assert_eq!(archive.0, 201, "{}", archive.1);
        let replay = call(app, "POST", "/pallets", Some(session), request.clone()).await;
        assert_eq!(replay.0, 201);
        assert_eq!(&replay.1, success);
        let mut fresh = request.clone();
        fresh["idempotencyKey"] = json!(Uuid::new_v4());
        fresh["locationCode"] = json!("DEPOT-RESERVE-A1-01-N2-P04");
        let blocked = call(app, "POST", "/pallets", Some(session), fresh.clone()).await;
        assert_eq!(blocked.0, 409, "{}", blocked.1);
        assert_eq!(blocked.1["code"], "CATALOGUE_ARCHIVED");
        assert_eq!(blocked.1["creationRejectedKey"], fresh["idempotencyKey"]);
        let restore = call(
            app,
            "POST",
            &format!("{url}/restore"),
            Some(session),
            json!({"expectedVersion":2,"reason":"Poursuite de la recette"}),
        )
        .await;
        assert_eq!(restore.0, 201, "{}", restore.1);
    }
}
