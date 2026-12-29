//! Je réconcilie les chiffres affichés avec le stock fictif et les justificatifs
//! du routeur réel. Les réglages d'un compte ne doivent modifier ni le stock
//! ni les alertes des autres comptes connectés à cette entreprise.
use super::{Session, call};
use axum::Router;
use serde_json::{Value, json};
use sqlx::PgPool;
use uuid::Uuid;

const ALL: &str = "/api/stock-summary?scopeMode=ALL_SITES";
const PREFS: &str = "/stock-summary/preferences";
const MIXED: &str = "PAL-2026-000003";

/// Une indisponibilité n'est pas une réponse à zéro. Les lectures authentifiées
/// ne doivent pas rester dans le cache d'un poste de travail partagé.
async fn get(app: &Router, session: &Session, path: &str) -> Value {
    let (status, body, headers) = call(app, "GET", path, Some(session), Value::Null).await;
    assert_eq!(status, 200, "{path} {body}");
    assert_eq!(headers["cache-control"], "no-store");
    body
}

/// Il existe deux sites à ce stade. Je vérifie le choix explicite de la portée
/// et les bornes de page avant de comparer les quantités.
async fn filters(app: &Router, reader: &Session, owner: &PgPool) {
    let (site, zone, north): (Uuid, Uuid, Uuid) = sqlx::query_as(
        "SELECT s.id,z.id,(SELECT id FROM public.sites WHERE code='NORD')
         FROM public.sites s JOIN public.zones z ON z.site_id=s.id
         WHERE s.code='DEPOT' AND z.code='RESERVE'",
    )
    .fetch_one(owner)
    .await
    .unwrap();
    assert_eq!(call(app, "GET", ALL, None, Value::Null).await.0, 401);
    for (path, status) in [
        ("/stock-summary".to_owned(), 409),
        (format!("{ALL}&siteId={site}"), 409),
        (format!("/stock-summary?siteId={north}&zoneId={zone}"), 409),
        (format!("{ALL}&pageSize=101"), 400),
        (format!("{ALL}&page=100001"), 400),
        (format!("{ALL}&page=1&page=2"), 400),
        (format!("{ALL}&metric=physical"), 400),
        (format!("{ALL}&productId=incorrect"), 400),
        (
            "/stock-summary/lines?scopeMode=ALL_SITES&metric=physical".to_owned(),
            400,
        ),
        ("/stock-summary/alerts?scopeMode=INCONNU".to_owned(), 400),
    ] {
        assert_eq!(
            call(app, "GET", &path, Some(reader), Value::Null).await.0,
            status,
            "{path}"
        );
    }
    let local = format!("/stock-summary?scopeMode=SITE&siteId={site}&zoneId={zone}");
    assert_eq!(get(app, reader, &local).await["total"], 3);
    let empty = format!("/stock-summary?siteId={north}");
    assert_eq!(get(app, reader, &empty).await["total"], 0);
}

/// Les deux palettes profondes restent à préparer seulement si la palette de
/// devant n'a pas gagné la course de charge du test précédent.
async fn quantities(app: &Router, reader: &Session, owner: &PgPool) -> Value {
    let page = get(app, reader, &format!("{ALL}&pageSize=1")).await;
    assert_eq!(page["total"], 3);
    assert_eq!(page["items"].as_array().unwrap().len(), 1);
    assert_eq!(page["inventoryCoverage"], "AVAILABLE");
    assert_eq!(page["unknownContentPalletCount"], 0);
    assert!(page["calculatedAt"].as_str().unwrap().ends_with('Z'));
    let carton = &page["items"][0];
    assert_eq!(carton["productReference"], "CARTON-40");
    assert_eq!(carton["physical"], "1182.000");
    assert_eq!(carton["awaiting"], "0");
    let film = get(app, reader, &format!("{ALL}&pageSize=1&page=2")).await;
    let group = &film["items"][0];
    assert_eq!(group["productReference"], "FILM-50");
    assert_eq!(group["unitLabel"], "rouleau");
    assert_eq!(group["physical"], "67.125");
    assert_eq!(group["available"], "67.125");
    let profile = get(app, reader, &format!("{ALL}&pageSize=1&page=3")).await;
    let profile = &profile["items"][0];
    // Les deux plans SQL doivent rendre exactement les mêmes douze quantités,
    // notamment si un autre article occupe l’entrée ou partage la palette.
    for expected in [carton, group, profile] {
        let product = expected["productId"].as_str().unwrap();
        let scoped = get(app, reader, &format!("{ALL}&productId={product}")).await;
        assert_eq!(scoped["items"], serde_json::json!([expected]));
    }
    let obstructed: bool = sqlx::query_scalar(
        "SELECT EXISTS(SELECT FROM public.pallets p JOIN public.locations l ON l.id=p.location_id
           WHERE l.code='DEPOT-RESERVE-B1-01-N1-P03')",
    )
    .fetch_one(owner)
    .await
    .unwrap();
    assert_eq!(profile["physical"], "1050.500");
    assert_eq!(
        profile["available"],
        if obstructed { "250.500" } else { "1050.500" }
    );
    assert_eq!(
        profile["preparation"],
        if obstructed { "800.000" } else { "0" }
    );
    let after = get(app, reader, &format!("{ALL}&pageSize=1&page=4")).await;
    assert_eq!(after["total"], 3);
    assert_eq!(after["items"], json!([]));
    group.clone()
}

/// Les trois lignes de rouleaux sont réparties sur deux pages et conservent
/// jusqu'au dernier millième, même dans les palettes mixtes.
async fn lines(app: &Router, reader: &Session, group: &Value) -> String {
    let query = format!(
        "/stock-summary/lines?scopeMode=ALL_SITES&productId={}&unitId={}&groupSiteId={}",
        group["productId"].as_str().unwrap(),
        group["unitId"].as_str().unwrap(),
        group["siteId"].as_str().unwrap()
    );
    let path = format!("{query}&metric=physical&pageSize=2");
    let first = get(app, reader, &path).await;
    let last = get(app, reader, &format!("{path}&page=2")).await;
    assert_eq!(first["total"], 3);
    assert_eq!(first["items"][0]["quantity"], "48.000");
    assert_eq!(first["items"][1]["quantity"], "12.000");
    assert_eq!(last["total"], 3);
    assert_eq!(last["items"].as_array().unwrap().len(), 1);
    assert_eq!(last["items"][0]["quantity"], "7.125");
    let invalid = format!("{query}&metric=quantity");
    assert_eq!(
        call(app, "GET", &invalid, Some(reader), Value::Null)
            .await
            .0,
        400
    );
    let elsewhere = path.replace(group["siteId"].as_str().unwrap(), "UNKNOWN");
    assert_eq!(get(app, reader, &elsewhere).await["total"], 0);
    query
}

/// Dans la seule base jetable, je provoque un défaut sur les cartons accompagnant
/// les rouleaux. Je réserve la case sans dépendre de l'issue de la course de charge.
/// La seconde exécution rend à ces deux lignes leurs valeurs fictives initiales.
async fn mixed_case(owner: &PgPool, active: bool) {
    let mut tx = owner.begin().await.unwrap();
    let lines = sqlx::query(
        "UPDATE public.pallet_lines SET
           quality_status=CASE WHEN $1 AND reference='CARTON-40' THEN 'DAMAGED' ELSE 'OK' END,
           dlc=CASE WHEN NOT $1 THEN NULL WHEN reference='FILM-50' THEN CURRENT_DATE+5 ELSE CURRENT_DATE-1 END
         WHERE pallet_id=(SELECT id FROM public.pallets WHERE code=$2)"
    ).bind(active).bind(MIXED).execute(&mut *tx).await.unwrap();
    assert_eq!(lines.rows_affected(), 2);
    let place = sqlx::query(
        "UPDATE public.locations SET status=$1 WHERE id=(SELECT location_id FROM public.pallets WHERE code=$2)"
    ).bind(if active { "RESERVED" } else { "AVAILABLE" }).bind(MIXED)
        .execute(&mut *tx).await.unwrap();
    assert_eq!(place.rows_affected(), 1);
    tx.commit().await.unwrap();
}

/// L'article voisin reste indisponible même lorsque le filtre demandé masque le
/// carton endommagé. Une même quantité bloquée et réservée ne manque qu'une fois.
async fn alerts(app: &Router, reader: &Session, product: &str, query: &str) -> String {
    let page = get(app, reader, &format!("{ALL}&productId={product}")).await;
    assert_eq!(page["total"], 1);
    let row = &page["items"][0];
    assert_eq!(row["available"], "55.125");
    for metric in ["blocked", "reserved", "reservedBlocked", "expiring"] {
        assert_eq!(row[metric], "12.000");
        let detail = get(app, reader, &format!("{query}&metric={metric}")).await;
        assert_eq!(detail["total"], 1);
        assert_eq!(detail["items"][0]["palletCode"], MIXED);
        assert_eq!(detail["items"][0]["quantity"], "12.000");
    }
    let path = format!("/stock-summary/alerts?scopeMode=ALL_SITES&productId={product}");
    let result = get(app, reader, &path).await;
    assert_eq!(result["total"], 2);
    assert_eq!(result["items"][0]["type"], "BLOCKED");
    assert_eq!(result["items"][1]["type"], "EXPIRING");
    assert_eq!(result["items"], get(app, reader, &path).await["items"]);
    path
}

/// La session et les droits sont vérifiés sur le serveur. Seules les demandes
/// valides modifient une préférence et produisent une trace nominative.
async fn preferences(app: &Router, admin: &Session, reader: &Session, owner: &PgPool, path: &str) {
    let default = json!({"expiryDays":30,"showDates":true,"showBlocked":true,"showMissions":true});
    assert_eq!(get(app, admin, PREFS).await, default);
    assert_eq!(
        call(app, "POST", PREFS, Some(reader), default.clone())
            .await
            .0,
        403
    );
    let forged = Session {
        cookie: admin.cookie.clone(),
        csrf: "incorrect".into(),
    };
    assert_eq!(
        call(app, "POST", PREFS, Some(&forged), default.clone())
            .await
            .0,
        403
    );
    for (field, value) in [
        ("expiryDays", json!(366)),
        ("expiryDays", json!(-1)),
        ("expiryDays", json!(2.5)),
        ("showDates", json!("true")),
        ("userId", json!(Uuid::new_v4())),
    ] {
        let mut bad = default.clone();
        bad[field] = value;
        assert_eq!(call(app, "POST", PREFS, Some(admin), bad).await.0, 400);
    }
    let hidden = json!({"expiryDays":0,"showDates":true,"showBlocked":false,"showMissions":false});
    let enabled =
        json!({"expiryDays":365,"showDates":false,"showBlocked":true,"showMissions":true});
    for (prefs, count) in [(hidden, 0), (enabled, 1), (default.clone(), 2)] {
        let result = call(app, "POST", PREFS, Some(admin), prefs.clone()).await;
        assert_eq!(result.0, 201, "{}", result.1);
        assert_eq!(result.1, prefs);
        assert_eq!(get(app, admin, PREFS).await, prefs);
        assert_eq!(get(app, admin, path).await["total"], count);
        assert_eq!(get(app, reader, PREFS).await, default);
        assert_eq!(get(app, reader, path).await["total"], 2);
    }
    let audit: (i64, i64, bool) = sqlx::query_as(
        "SELECT (SELECT count(*) FROM public.stock_alert_preferences), count(*),
            bool_and(a.actor_id=a.subject_id AND u.username='responsable' AND a.details ? 'expiryDays')
         FROM public.audit_events a JOIN public.accounts u ON u.id=a.actor_id
         WHERE a.operation='STOCK_ALERT_PREFERENCES_CHANGED'"
    ).fetch_one(owner).await.unwrap();
    assert_eq!(audit, (1, 3, true));
}

/// Je relis enfin les alertes après correction pour vérifier qu'aucune ancienne
/// alerte ni aucun acquittement ne subsiste en dehors du stock réel.
pub async fn check_summary(app: &Router, admin: &Session, reader: &Session, owner: &PgPool) {
    super::read::check_mixed_filters(app, &reader.cookie).await;
    filters(app, reader, owner).await;
    let group = quantities(app, reader, owner).await;
    let query = lines(app, reader, &group).await;
    mixed_case(owner, true).await;
    let path = alerts(app, reader, group["productId"].as_str().unwrap(), &query).await;
    preferences(app, admin, reader, owner, &path).await;
    mixed_case(owner, false).await;
    assert_eq!(get(app, reader, &path).await["total"], 0);
}
