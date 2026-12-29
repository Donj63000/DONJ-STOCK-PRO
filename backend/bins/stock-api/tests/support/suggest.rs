//! Je vérifie depuis le routeur de recette qu'une suggestion de réception ou
//! de déplacement ne réserve aucune case et ne modifie aucune palette.
//! Ce contrôle utilise le dépôt d'essai intact avant les premiers déplacements.

use super::{Session, call};
use axum::Router;
use serde_json::{Value, json};
use uuid::Uuid;

const PATH: &str = "/api/pallets/putaway-suggestions";
const MAP: &str = "/storage-locations/rack-map";
const MOVE: &str = "/api/pallets/PAL-2026-000001/move-suggestions";

/// Une réponse de classement est liée à une session et à un état du stock précis.
/// Le navigateur ne doit pas la réutiliser après un changement d'opérateur.
async fn suggest(app: &Router, session: Option<&Session>, body: &Value, expected: u16) -> Value {
    let (status, result, headers) = call(app, "POST", PATH, session, body.clone()).await;
    assert_eq!(status, expected, "{result}");
    assert_eq!(headers["cache-control"], "no-store");
    result
}

/// Une tentative de forcer le site, le catalogue ou l'identité doit échouer avant
/// le classement. Une catégorie non prise en charge ne doit jamais être ignorée.
async fn refusals(app: &Router, session: &Session, request: &Value) {
    suggest(app, None, request, 401).await;
    let invalid = Session {
        cookie: session.cookie.clone(),
        csrf: "incorrect".into(),
    };
    suggest(app, Some(&invalid), request, 403).await;
    for (field, value, status, code) in [
        ("actorId", json!(Uuid::new_v4()), 400, "INVALID_INPUT"),
        (
            "siteId",
            json!(Uuid::new_v4()),
            404,
            "OPERATION_SCOPE_NOT_FOUND",
        ),
        (
            "zoneId",
            json!(Uuid::new_v4()),
            404,
            "OPERATION_SCOPE_NOT_FOUND",
        ),
        (
            "palletSupportId",
            json!(Uuid::new_v4()),
            404,
            "PALLET_SUPPORT_NOT_FOUND",
        ),
        (
            "storageCategoryId",
            json!(Uuid::new_v4()),
            409,
            "STORAGE_CATEGORY_NOT_FOUND",
        ),
        ("grossWeightKg", json!("199.999"), 400, "INVALID_INPUT"),
        (
            "items",
            json!([request["items"][0], request["items"][0]]),
            400,
            "INVALID_INPUT",
        ),
        ("limit", json!(0), 400, "INVALID_INPUT"),
    ] {
        let mut candidate = request.clone();
        candidate[field] = value;
        assert_eq!(
            suggest(app, Some(session), &candidate, status).await["code"],
            code,
            "{field}"
        );
    }
    let mut unknown = request.clone();
    unknown["items"][0]["productId"] = json!(Uuid::new_v4());
    assert_eq!(
        suggest(app, Some(session), &unknown, 404).await["code"],
        "PRODUCT_NOT_FOUND"
    );
}

/// Le rack libre contient deux palettes de cartons dont une mixte. Les autres
/// emplacements libres de B1 sont interdits tant que N2-P03 n'est pas occupé.
async fn ranking(app: &Router, session: &Session, request: &Value) {
    let result = suggest(app, Some(session), request, 201).await;
    assert!(result["generatedAt"].as_str().unwrap().ends_with('Z'));
    assert!(result["message"].is_null());
    let rows = result["recommendations"].as_array().unwrap();
    assert_eq!(rows.len(), 6);
    let first = &rows[0];
    assert_eq!(first["locationCode"], "DEPOT-RESERVE-A1-01-N1-P04");
    assert_eq!(first["rackAccessMode"], "FREE");
    assert_eq!(first["score"], -495);
    assert_eq!(first["sameProductPalletCount"], 2);
    assert_eq!(first["sameLotPalletCount"], 0);
    assert!(first["nearestDlc"].is_null());
    assert!(!first["reason"].as_str().unwrap().is_empty());
    assert_eq!(first["warnings"], json!([]));
    assert_eq!(rows[5]["locationCode"], "DEPOT-RESERVE-B1-01-N2-P03");
    assert_eq!(rows[5]["rackAccessMode"], "SINGLE_SIDE_LIFO");

    // Une date courte favorise l'entrée. Le nombre souhaité ne change jamais le meilleur choix.
    let mut dated = request.clone();
    dated["items"][0]["dlc"] = json!("2001-01-01");
    let all = suggest(app, Some(session), &dated, 201).await;
    let top = &all["recommendations"][0];
    assert_eq!(top["locationCode"], "DEPOT-RESERVE-A1-01-N2-P01");
    assert_eq!(top["score"], -451);
    assert_eq!(
        all["recommendations"][5]["warnings"]
            .as_array()
            .unwrap()
            .len(),
        1
    );
    dated["limit"] = json!(1);
    assert_eq!(
        suggest(app, Some(session), &dated, 201).await["recommendations"],
        json!([top])
    );
}

/// La palette de départ ne peut pas se proposer elle-même comme voisine ou comme
/// destination. La palette mixte restante compte pour un seul voisin de même produit.
async fn move_ranking(app: &Router, session: &Session, pallet: &Value) {
    let input = json!({"siteId":pallet["siteId"], "zoneId":pallet["zoneId"], "limit":10});
    let (status, result, headers) = call(app, "POST", MOVE, Some(session), input).await;
    assert_eq!(status, 201, "{result}");
    assert_eq!(headers["cache-control"], "no-store");
    assert!(result["generatedAt"].as_str().unwrap().ends_with('Z'));
    assert!(result["message"].is_null());
    let rows = result["recommendations"].as_array().unwrap();
    assert_eq!(rows.len(), 6);
    assert_eq!(rows[0]["locationCode"], "DEPOT-RESERVE-A1-01-N1-P04");
    assert_eq!(rows[0]["sameProductPalletCount"], 1);
    assert_eq!(rows[0]["score"], -245);
    assert!(
        rows.iter()
            .all(|row| row["locationCode"] != "DEPOT-RESERVE-A1-01-N1-P01")
    );

    // Au départ de B1, les deux palettes du fond restent dans le calcul et
    // l'emplacement N2-P03 est le seul rangement prioritaire de ce rack.
    let (status, result, _) = call(
        app,
        "POST",
        "/pallets/PAL-2026-000006/move-suggestions",
        Some(session),
        json!({"limit":1}),
    )
    .await;
    assert_eq!(status, 201, "{result}");
    let best = result["recommendations"].as_array().unwrap();
    assert_eq!(best.len(), 1);
    assert_eq!(best[0]["locationCode"], "DEPOT-RESERVE-B1-01-N2-P03");
    assert_eq!(best[0]["sameProductPalletCount"], 2);

    // Les deux lignes de la palette mixte rapprochent celle-ci des deux autres
    // palettes distinctes. Le client qui omet la limite reçoit cinq choix au plus.
    let (status, result, _) = call(
        app,
        "POST",
        "/pallets/PAL-2026-000003/move-suggestions",
        Some(session),
        json!({}),
    )
    .await;
    assert_eq!(status, 201, "{result}");
    assert_eq!(result["recommendations"].as_array().unwrap().len(), 5);
    assert_eq!(result["recommendations"][0]["sameProductPalletCount"], 2);
}

/// Une place libre dans A1 ne rend pas accessibles les palettes bloquées de B1.
/// Je refuse aussi tout essai de fournir une masse ou un identifiant de substitution.
async fn move_refusals(app: &Router, session: &Session) {
    assert_eq!(call(app, "POST", MOVE, None, json!({})).await.0, 401);
    let invalid = Session {
        cookie: session.cookie.clone(),
        csrf: "incorrect".into(),
    };
    assert_eq!(
        call(app, "POST", MOVE, Some(&invalid), json!({})).await.0,
        403
    );
    for (code, status, expected) in [
        ("PAL-2026-000004", 409, "PALLET_NOT_ACCESSIBLE"),
        ("PAL-2026-000005", 409, "PALLET_NOT_ACCESSIBLE"),
        ("PAL-2026-099999", 404, "PALLET_NOT_FOUND"),
        ("DEPOT-RESERVE-A1-01", 400, "INVALID_INPUT"),
    ] {
        let path = format!("/pallets/{code}/move-suggestions");
        let (actual, error, _) = call(app, "POST", &path, Some(session), json!({})).await;
        assert_eq!(actual, status, "{code} {error}");
        assert_eq!(error["code"], expected);
        assert!(error.get("recommendations").is_none());
    }
    for (body, expected) in [
        (json!({"siteId":Uuid::new_v4()}), "OPERATION_SCOPE_REQUIRED"),
        (json!({"zoneId":Uuid::new_v4()}), "OPERATION_SCOPE_MISMATCH"),
        (json!({"siteId":null}), "INVALID_INPUT"),
        (json!({"limit":0}), "INVALID_INPUT"),
        (json!({"limit":1.5}), "INVALID_INPUT"),
        (json!({"palletId":Uuid::new_v4()}), "INVALID_INPUT"),
        (json!({"grossWeightKg":"1"}), "INVALID_INPUT"),
        (json!({"actorId":Uuid::new_v4()}), "INVALID_INPUT"),
        (json!([]), "INVALID_INPUT"),
    ] {
        let (status, error, _) = call(app, "POST", MOVE, Some(session), body).await;
        assert_eq!(status, 400, "{error}");
        assert_eq!(error["code"], expected);
    }
}

/// Je relis les identifiants réels de la fiche. Une palette trop haute ou trop lourde
/// donne une explication sans jamais proposer un rangement hors capacité.
pub async fn check_suggestions(app: &Router, cookie: &str, csrf: &str) {
    let session = Session {
        cookie: cookie.into(),
        csrf: csrf.into(),
    };
    let (_, before, _) = call(app, "GET", MAP, Some(&session), Value::Null).await;
    let (status, pallet, _) = call(
        app,
        "GET",
        "/pallets/PAL-2026-000001",
        Some(&session),
        Value::Null,
    )
    .await;
    assert_eq!(status, 200);
    let request = json!({
        "siteId":pallet["siteId"],"zoneId":pallet["zoneId"],
        "palletSupportId":pallet["palletSupportId"],"storageCategoryId":null,
        "grossWeightKg":"218.000","heightMm":1200,"limit":10,
        "items":[{"productId":pallet["productId"],"quantity":"800","netWeightKg":"200"}]
    });
    refusals(app, &session, &request).await;
    ranking(app, &session, &request).await;
    move_refusals(app, &session).await;
    move_ranking(app, &session, &pallet).await;
    for (field, value) in [
        ("heightMm", json!(1801)),
        ("grossWeightKg", json!("800.001")),
    ] {
        let mut too_large = request.clone();
        too_large[field] = value;
        let none = suggest(app, Some(&session), &too_large, 201).await;
        assert_eq!(none["recommendations"], json!([]));
        assert!(!none["message"].as_str().unwrap().is_empty());
    }
    let (status, after, _) = call(app, "GET", MAP, Some(&session), Value::Null).await;
    assert_eq!(status, 200);
    assert_eq!(after["locations"], before["locations"]);
    assert_eq!(after["stats"], before["stats"]);
}
