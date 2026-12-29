//! Deux places libres peuvent partager une limite de charge. Je bloque la
//! travée neuve le temps que les deux opérateurs arrivent réellement au verrou.
//! L'un des deux devra tenir compte de la charge déposée par l'autre.
use super::{Session, call, map::read_cursor};
use axum::Router;
use serde_json::{Value, json};
use sqlx::PgPool;
use std::time::Duration;
use uuid::Uuid;

const RACK: &str = "DEPOT-RESERVE-Z9-01";
const THIRD: &str = "PAL-2026-000003";
const SIXTH: &str = "PAL-2026-000006";
const SOURCE_A: &str = "DEPOT-RESERVE-A1-01-N2-P02";
const SOURCE_B: &str = "DEPOT-RESERVE-B1-01-N1-P03";

/// Les deux palettes viennent de travées différentes. La première pèse 104 kg
/// et la seconde 218,4 kg. Chaque place peut les accueillir séparément.
fn request(source: &str, depth: u8) -> Value {
    json!({"expectedVersion":1,"expectedSourceLocationCode":source,
        "toLocationCode":format!("{RACK}-N1-P{depth:02}"),"idempotencyKey":Uuid::new_v4()})
}

/// Je vérifie que les deux commandes se chevauchent vraiment. Le compteur ne
/// porte que sur le rôle de cette base d'essai et ne collecte aucun texte SQL.
async fn wait_for_both(db: &PgPool) {
    tokio::time::timeout(Duration::from_secs(8), async {
        loop {
            let waiting: i64 = sqlx::query_scalar(
                "SELECT count(*) FROM pg_stat_activity WHERE datname=current_database()
                 AND usename=current_user AND state='active' AND wait_event_type='Lock'",
            )
            .fetch_one(db)
            .await
            .unwrap();
            if waiting >= 2 {
                return;
            }
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
    })
    .await
    .expect("Les deux confirmations doivent attendre le même rack");
}

/// Je crée la limite par l'API, puis je contrôle les deux versions de palette,
/// les positions physiques et le journal après libération des deux demandes.
pub async fn check_capacity(app: &Router, db: &PgPool, a: &Session, b: &Session) {
    let before = read_cursor(app, &b.cookie).await;
    let rack = json!({"siteCode":"DEPOT","zoneCode":"RESERVE","aisle":"Z9","bay":1,
        "levels":1,"depths":2,"firstLevelOnGround":false,"accessMode":"FREE",
        "status":"AVAILABLE","maxWeightKg":"300","locationMaxWeightKg":"250",
        "locationWidthMm":1300,"locationDepthMm":1000,"locationHeightMm":1600,
        "xOriginMm":50000,"yOriginMm":500,"zOriginMm":1000,
        "xStepMm":0,"yStepMm":1100,"zStepMm":1800,
        "measurementAttestation":{"source":"Mesures fictives pour la limite cumulée"},
        "reason":"Vérification de deux charges concurrentes"});
    let created = call(app, "POST", "/racks", Some(a), rack).await;
    assert_eq!(created.0, 201, "{}", created.1);
    let inserted = read_cursor(app, &b.cookie).await;
    assert_ne!(before, inserted);
    let mut hold = db.begin().await.unwrap();
    // Ce lot fictif ne sera jamais validé. Il reste invisible pour l'autre
    // session, même si le déclencheur s'est déjà exécuté dans la transaction.
    sqlx::query(
        "INSERT INTO public.audit_events(actor_id,operation,subject_id)
        SELECT gen_random_uuid(),'TEST_ROLLBACK',gen_random_uuid() FROM generate_series(1,1000)",
    )
    .execute(&mut *hold)
    .await
    .unwrap();
    assert_eq!(inserted, read_cursor(app, &b.cookie).await);
    hold.rollback().await.unwrap();
    assert_eq!(inserted, read_cursor(app, &a.cookie).await);
    let mut hold = db.begin().await.unwrap();
    sqlx::query("SELECT id FROM public.racks WHERE code=$1 FOR UPDATE")
        .bind(RACK)
        .fetch_one(&mut *hold)
        .await
        .unwrap();
    let first = format!("/pallets/{THIRD}/move");
    let second = format!("/api/pallets/{SIXTH}/move");
    let (left, right, ()) = tokio::join!(
        call(app, "POST", &first, Some(a), request(SOURCE_A, 1)),
        call(app, "POST", &second, Some(b), request(SOURCE_B, 2)),
        async {
            wait_for_both(db).await;
            hold.rollback().await.unwrap();
        }
    );
    let (winner, loser, stayed, previous) = if left.0 == 201 {
        (left, right, SIXTH, SOURCE_B)
    } else {
        (right, left, THIRD, SOURCE_A)
    };
    assert_eq!(winner.0, 201, "{}", winner.1);
    assert_eq!(loser.0, 409, "{}", loser.1);
    assert_eq!(loser.1["code"], "RACK_TOO_HEAVY");
    let state: (i64,i64,i64,i64) = sqlx::query_as(
        "SELECT
          (SELECT count(*) FROM public.pallets p JOIN public.locations l ON l.id=p.location_id
            JOIN public.racks r ON r.id=l.rack_id WHERE r.code=$1),
          (SELECT count(*) FROM public.pallets p JOIN public.locations l ON l.id=p.location_id
            WHERE p.code=$2 AND p.version=1 AND l.code=$3),
          count(m.id),count(a.event_id)
         FROM public.movements m LEFT JOIN public.audit_events a ON a.subject_id=m.id AND a.operation='MOVE'
         JOIN public.pallets p ON p.id=m.pallet_id
         WHERE p.code IN ($4,$5) AND m.kind='MOVE' AND m.to_id=p.location_id AND p.version=2"
    ).bind(RACK).bind(stayed).bind(previous).bind(THIRD).bind(SIXTH).fetch_one(db).await.unwrap();
    assert_eq!(state, (1, 1, 1, 1));
    // Le poste qui a perdu la course retrouve la position validée de l'autre
    // opérateur. La lecture légère et la nouvelle carte donnent le même repère.
    let viewer = if stayed == SIXTH { b } else { a };
    let moved = read_cursor(app, &viewer.cookie).await;
    assert_ne!(inserted, moved);
    let map = call(
        app,
        "GET",
        "/api/storage-locations/rack-map?siteCode=DEPOT&zoneCode=RESERVE&aisle=Z9",
        Some(viewer),
        Value::Null,
    )
    .await;
    assert_eq!(map.0, 200);
    assert_eq!(map.1["cursor"], moved);
    assert_eq!(map.1["stats"]["occupiedLocations"], 1);
    assert_eq!(
        map.1["locations"]
            .as_array()
            .unwrap()
            .iter()
            .find(|row| !row["pallet"].is_null())
            .unwrap()["pallet"]["code"],
        if stayed == SIXTH { THIRD } else { SIXTH }
    );
}
