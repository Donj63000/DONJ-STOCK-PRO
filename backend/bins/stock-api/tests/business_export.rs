//! Je compare un export fractionné à la situation physique avant deux
//! déplacements simultanés à son écriture. La version de développement
//! essaie 4 000 palettes. La version optimisée impose 100 000 palettes
//! et 1 000 000 de mouvements dans une installation exclusivement jetable.
#![cfg(feature = "volume-test")]

#[path = "volume/guard.rs"]
mod guard;
#[path = "support/http.rs"]
mod http;
#[path = "volume/reconciliation.rs"]
mod reconciliation;
use axum::Router;
use platform::{Context, Identity, MfaRequirement, Service};
use serde_json::{Value, json};
use sqlx::PgPool;
use std::{
    env, fs,
    path::Path,
    process::Command,
    time::{Duration, Instant},
};
use stock_api::{SCHEMA, bootstrap};
use uuid::Uuid;

const COUNT: i64 = if cfg!(debug_assertions) {
    4_000
} else {
    100_000
};

/// Les événements représentent neuf mesures successives, chacune ajoutant
/// un millimètre à la mesure précédente. Une seule transaction publie la
/// préparation, les neuf mouvements, leurs audits et la version finale.
async fn history(owner: &PgPool) {
    let start = Instant::now();
    let mut tx = owner.begin().await.unwrap();
    let source = include_str!("volume/seed.sql");
    let script = if cfg!(debug_assertions) {
        source.replace(
            "generate_series(1,50) AS aisles(a)",
            "generate_series(1,2) AS aisles(a)",
        )
    } else {
        source.to_owned()
    };
    sqlx::raw_sql(&script).execute(&mut *tx).await.unwrap();
    sqlx::query("SET LOCAL statement_timeout='5min'")
        .execute(&mut *tx)
        .await
        .unwrap();
    for step in 1..=9_i32 {
        let rows=sqlx::query("WITH corrected AS (
          INSERT INTO public.movements(id,pallet_id,actor_id,from_id,to_id,kind,intention,request,result,happened_at)
          SELECT gen_random_uuid(),p.id,a.id,p.location_id,p.location_id,'CORRECTION',gen_random_uuid(),
              jsonb_build_object('reason','Mesure de chargement fictive','beforeHeightMm',1199+$1::integer),
              jsonb_build_object('heightMm',1200+$1,'version',1+$1),statement_timestamp()
          FROM public.pallets p CROSS JOIN public.accounts a WHERE a.username='volume'
          RETURNING id,pallet_id,actor_id,happened_at)
        INSERT INTO public.audit_events(actor_id,operation,subject_id,details,happened_at)
        SELECT actor_id,'PALLET_CORRECTED',pallet_id,jsonb_build_object('movementId',id,'version',1+$1),happened_at
        FROM corrected").bind(step).execute(&mut *tx).await.unwrap();
        assert_eq!(rows.rows_affected(), COUNT as u64);
        println!(
            "Historique préparé pour le test, {} mouvements, durée {:?}.",
            COUNT * i64::from(step + 1),
            start.elapsed()
        );
    }
    sqlx::query("UPDATE public.pallets SET version=10,height_mm=1209")
        .execute(&mut *tx)
        .await
        .unwrap();
    sqlx::query("ANALYZE public.pallets,public.movements,public.audit_events")
        .execute(&mut *tx)
        .await
        .unwrap();
    tx.commit().await.unwrap();
    let counts=sqlx::query_as::<_,(i64,i64,i64)>("SELECT (SELECT count(*) FROM public.pallets),
        (SELECT count(*) FROM public.movements),(SELECT count(*) FROM public.audit_events WHERE operation IN ('CREATE','PALLET_CORRECTED'))")
        .fetch_one(owner).await.unwrap();
    assert_eq!(counts, (COUNT, 10 * COUNT, 10 * COUNT));
    println!("Stock engagé et compté en {:?}.", start.elapsed());
}

/// Je n'hérite d'aucune configuration d'entreprise. Le programme testé est
/// le binaire d'administration construit pour ce profil, avec les identifiants
/// de la seule base vérifiée par le lanceur du banc local.
fn command(root: &Path, identity: Identity, role: &str, action: &str) -> Command {
    let mut cmd = Command::new(env!("CARGO_BIN_EXE_stock-admin"));
    cmd.env_clear().arg(action);
    for name in ["SystemRoot", "WINDIR", "TEMP", "TMP", "PATH"] {
        if let Some(value) = env::var_os(name) {
            cmd.env(name, value);
        }
    }
    cmd.env(
        "DONJ_STOCK_ADMIN_DATABASE_URL",
        env::var("DONJ_TEST_DATABASE_URL").unwrap(),
    )
    .env("DONJ_STOCK_RUNTIME_ROLE", role)
    .env("DONJ_STOCK_INSTALLATION_ID", identity.id.to_string())
    .env("DONJ_STOCK_MODE", identity.mode)
    .env("DONJ_STOCK_EXPORT_DIRECTORY", root);
    cmd
}

/// Ces deux demandes passent par le serveur de stock, avec la session
/// humaine, le jeton et la version de chaque palette au début de la copie.
async fn during_copy(app: &Router, session: &http::Session) {
    for (code, depth, target) in [("000001", "01", "09"), ("000002", "02", "10")] {
        let request = json!({"expectedVersion":10,"expectedSourceLocationCode":format!("TEST-VOL-A1-01-N1-P{depth}"),
            "toLocationCode":format!("TEST-VOL-A1-01-N1-P{target}"),"idempotencyKey":Uuid::new_v4(),
            "reason":"Déplacement pendant la copie contrôlée"});
        let result = http::call(
            app,
            "POST",
            &format!("/pallets/PAL-2026-{code}/move"),
            Some(session),
            request,
        )
        .await;
        assert_eq!(result.0, 201, "{}", result.1);
    }
}

/// Le premier fichier de données prouve que l'instantané est déjà ouvert.
/// Les mouvements doivent réussir avant la publication du manifeste final.
async fn verify(
    app: &Router,
    db: &PgPool,
    identity: Identity,
    role: &str,
    session: &http::Session,
) {
    let (status, rejected, _) = http::call(
        app,
        "POST",
        "/exports",
        Some(session),
        json!({"idempotencyKey":Uuid::new_v4()}),
    )
    .await;
    assert_eq!(status, 409, "{rejected}");
    assert_eq!(rejected["code"], "EXPORT_TOO_LARGE");
    assert_eq!(
        sqlx::query_scalar::<_, i64>("SELECT count(*) FROM public.business_export_jobs")
            .fetch_one(db)
            .await
            .unwrap(),
        0
    );
    let initial = sqlx::query_as::<_, (String, Uuid)>(
        "SELECT code,location_id FROM public.pallets
        WHERE code IN ('PAL-2026-000001','PAL-2026-000002') ORDER BY code",
    )
    .fetch_all(db)
    .await
    .unwrap();
    assert_eq!(initial.len(), 2);
    let root = env::temp_dir().join(format!("donj-parts-run-{}", Uuid::new_v4()));
    fs::create_dir(&root).unwrap();
    let mut cmd = command(&root, identity, role, "export-business-parts");
    let start = Instant::now();
    let running = tokio::task::spawn_blocking(move || cmd.output().unwrap());
    while !running.is_finished() && fs::read_dir(&root).unwrap().next().is_none() {
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    if running.is_finished() {
        let output = running.await.unwrap();
        panic!(
            "L'export n'a pas laissé de fenêtre de mouvement. {}",
            String::from_utf8_lossy(&output.stderr)
        );
    }
    during_copy(app, session).await;
    let live = sqlx::query_as::<_, (i64, i64)>(
        "SELECT (SELECT count(*) FROM public.movements),
        (SELECT count(*) FROM public.pallets WHERE version=11)",
    )
    .fetch_one(db)
    .await
    .unwrap();
    assert_eq!(live, (10 * COUNT + 2, 2));
    let output = running.await.unwrap();
    assert!(
        output.status.success(),
        "{}",
        String::from_utf8_lossy(&output.stderr)
    );
    let (id, proof) = sqlx::query_as::<_, (Uuid, Value)>(
        "SELECT subject_id,details FROM public.audit_events
        WHERE operation='BUSINESS_EXPORT_PARTS_PREPARED'",
    )
    .fetch_one(db)
    .await
    .unwrap();
    let overlap=sqlx::query_scalar::<_,bool>("SELECT max(m.happened_at)<(SELECT happened_at FROM public.audit_events
        WHERE subject_id=$1 AND operation='BUSINESS_EXPORT_PARTS_PREPARED') FROM public.movements m WHERE kind='MOVE'")
        .bind(id).fetch_one(db).await.unwrap();
    assert!(
        overlap,
        "Les deux mouvements doivent précéder la fin de la préparation."
    );
    assert!(
        String::from_utf8_lossy(&output.stdout).contains(proof["manifestSha256"].as_str().unwrap())
    );
    println!(
        "Extraction et relecture de {} octets en {} parties, durée {:?}. Deux déplacements validés en parallèle.",
        proof["byteLength"],
        proof["partCount"],
        start.elapsed()
    );
    let start = Instant::now();
    let output = command(&root, identity, role, "reconstruct-export")
        .env("DONJ_STOCK_EXPORT_ID", id.to_string())
        .output()
        .unwrap();
    assert!(
        output.status.success(),
        "{}",
        String::from_utf8_lossy(&output.stderr)
    );
    assert!(String::from_utf8_lossy(&output.stdout).contains(proof["sha256"].as_str().unwrap()));
    reconciliation::check(&root, id, &proof, &initial, COUNT);
    println!(
        "Reconstitution et rapprochement intégral en {:?}. Empreinte SHA-256 {}.",
        start.elapsed(),
        proof["sha256"]
    );
    for n in 1..=proof["partCount"].as_u64().unwrap() {
        fs::remove_file(root.join(format!("donj-stock-{id}.{n:06}.part"))).unwrap();
    }
    fs::remove_file(root.join(format!("donj-stock-{id}.manifest.json"))).unwrap();
    fs::remove_file(root.join(format!("donj-stock-{id}.json"))).unwrap();
    fs::remove_dir(root).unwrap();
}

/// Le scénario n'est jamais exécuté par une simple compilation ou une suite
/// ordinaire. Le rôle courant doit prouver l'isolation du serveur PostgreSQL.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
#[ignore = "Exige le lanceur PostgreSQL temporaire et un espace libre suffisant"]
async fn export_during_movements() {
    let (owner, db, role) = guard::pools().await;
    let identity = Identity::new(Service::Stock, &Uuid::new_v4().to_string(), "trial").unwrap();
    SCHEMA.initialize(&owner, identity, &role).await.unwrap();
    SCHEMA.verify(&db, identity).await.unwrap();
    let secret = Uuid::new_v4().to_string();
    bootstrap(&owner, "volume", &secret).await.unwrap();
    history(&owner).await;
    let app = platform::application(
        Context {
            db: db.clone(),
            identity,
            schema: SCHEMA,
            origin: "http://127.0.0.1:4173".into(),
            mfa: MfaRequirement::Optional,
        },
        stock_api::routes(),
    );
    let session = http::login(&app, "volume", &secret).await;
    verify(&app, &db, identity, &role, &session).await;
    db.close().await;
    owner.close().await;
}
