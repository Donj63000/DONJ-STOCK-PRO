//! R18 — Je vérifie la lecture d'un stock synthétique volumineux sur une
//! instance PostgreSQL 18 jetable. Cette sonde locale n'est pas une qualification
//! industrielle. Elle ne s'exécute qu'avec la fonctionnalité et le test explicites.
#![cfg(feature = "volume-test")]

#[path = "volume/client.rs"]
mod client;
#[path = "volume/extract.rs"]
mod extract;
#[path = "volume/guard.rs"]
mod guard;
#[path = "support/http.rs"]
mod http;
#[path = "volume/mixed.rs"]
mod mixed;
#[path = "volume/sites.rs"]
mod sites;
#[path = "volume/tasks.rs"]
mod tasks;
#[path = "volume/timing.rs"]
mod timing;

use platform::{Context, Identity, MfaRequirement, Service};
use sqlx::PgPool;
use std::time::{Duration, Instant};
use stock_api::{LoginPolicy, SCHEMA, bootstrap, routes_with_login_policy};
use uuid::Uuid;

const ORIGIN: &str = "http://127.0.0.1:4173";
const READERS: usize = 50;

/// Le volume est fixe et les écritures sont atomiques. Aucun nettoyage SQL
/// n'est nécessaire, même en cas d'erreur. Le lanceur est seul responsable
/// de l'arrêt du serveur temporaire et du retrait de son répertoire.
async fn generate(owner: &PgPool) {
    let start = Instant::now();
    let mut tx = owner.begin().await.unwrap();
    sqlx::raw_sql(include_str!("volume/seed.sql"))
        .execute(&mut *tx)
        .await
        .expect("Échec du chargement synthétique de R18");
    tx.commit().await.unwrap();
    println!(
        "Génération SQL, statistiques et validation de la transaction en {:?}.",
        start.elapsed()
    );
}

/// Les nombres seuls ne suffisent pas. Chaque palette doit posséder sa propre
/// ligne, sa position, sa création et l'audit de cette création avec le bon auteur.
async fn evidence(db: &PgPool) {
    let counts = sqlx::query_as::<_, (i64, i64, i64, i64, i64, i64)>(
        "SELECT (SELECT count(*) FROM public.racks),
                (SELECT count(*) FROM public.locations),
                (SELECT count(*) FROM public.pallets),
                (SELECT count(*) FROM public.pallet_lines),
                (SELECT count(*) FROM public.movements),
                (SELECT count(*) FROM public.audit_events WHERE operation='CREATE')",
    )
    .fetch_one(db)
    .await
    .unwrap();
    assert_eq!(counts, (2500, 125_000, 100_000, 100_000, 100_000, 100_000));
    let linked=sqlx::query_scalar::<_,i64>(
        "SELECT count(DISTINCT p.id) FROM public.pallets p
         JOIN public.pallet_lines i ON i.pallet_id=p.id AND i.line_no=1
         JOIN public.locations l ON l.id=p.location_id
         JOIN public.movements m ON m.pallet_id=p.id AND m.kind='CREATE' AND m.to_id=l.id
         JOIN public.audit_events a ON a.subject_id=m.id AND a.actor_id=m.actor_id AND a.operation='CREATE'
         WHERE m.result->>'palletCode'=p.code AND m.result->>'toLocationCode'=l.code"
    ).fetch_one(db).await.unwrap();
    assert_eq!(linked, 100_000);
    println!(
        "2 500 travées, 125 000 positions, 100 000 palettes avec ligne, événement CREATE et audit vérifiés."
    );
}

/// Seul le propriétaire prépare le schéma et les exemples. Le routeur garde
/// le rôle SQL applicatif, son pool habituel et les sessions de vrais lecteurs.
async fn run() {
    let (owner, db, role) = guard::pools().await;
    let id = Identity::new(Service::Stock, &Uuid::new_v4().to_string(), "trial").unwrap();
    SCHEMA.initialize(&owner, id, &role).await.unwrap();
    SCHEMA.verify(&db, id).await.unwrap();
    let secret = Uuid::new_v4().to_string();
    bootstrap(&owner, "volume", &secret).await.unwrap();
    generate(&owner).await;
    evidence(&db).await;
    let app = platform::application(
        Context {
            db: db.clone(),
            identity: id,
            schema: SCHEMA,
            origin: ORIGIN.into(),
            mfa: MfaRequirement::Optional,
        },
        routes_with_login_policy(LoginPolicy::parse(Some("60")).unwrap()),
    );
    let start = Instant::now();
    let cookies = client::sessions(&app, &owner, &secret).await;
    println!(
        "Préparation de {READERS} sessions deux par deux en {:?}, hors mesures des lectures.",
        start.elapsed()
    );
    client::sample(&app, &cookies[0]).await;
    client::simultaneous(&app, cookies).await;
    client::export_limit(&app, &db, &secret).await;
    extract::verify(&db, id, &role).await;
    db.close().await;
    owner.close().await;
}

/// Le délai général s'ajoute aux délais SQL. La commande cible ce seul
/// scénario pour éviter de partager sa base neuve avec les autres recettes.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
#[ignore = "R18 exige une base vierge du lanceur scripts/rust-postgres.mjs et --features volume-test"]
async fn read_one_hundred_thousand_pallets() {
    println!(
        "R18 local, assertions de débogage {}, routeur Axum en mémoire, PostgreSQL 18 local. Aucune mesure du réseau, du navigateur ou de la tenue en charge prolongée.",
        cfg!(debug_assertions)
    );
    tokio::time::timeout(Duration::from_secs(300), run())
        .await
        .expect("R18 a dépassé cinq minutes");
}

/// Ce test exige un choix explicite de la durée. La recette R18 historique
/// reste utilisable seule, sans lancer deux heures de travail par accident.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
#[ignore = "DONJ_TEST_MIXED=sites, smoke, 1 ou 4 via scripts/rust-postgres.mjs"]
async fn mixed_workload() {
    if std::env::var("DONJ_TEST_MIXED").as_deref() == Ok("sites") {
        tokio::time::timeout(Duration::from_secs(300), sites::exercise())
            .await
            .expect("Recette deux dépôts trop longue");
        return;
    }
    let Some(profile) = mixed::Profile::requested() else {
        return;
    };
    tokio::time::timeout(profile.deadline(), mixed::run(profile))
        .await
        .expect("Le banc mixte dépasse sa durée maximale");
}
