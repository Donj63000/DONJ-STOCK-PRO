//! Je reproduis une relève de cinquante personnes sur une base PostgreSQL
//! éphémère. Le rythme dépend d'une horloge commune, jamais du temps mis
//! par la tâche précédente. Toutes les mesures restent locales au routeur.
use super::{
    http::{Session, call, login},
    tasks::{Fixture, PERIOD, ROLES, STAFF, Terminal, group},
    timing::Measure,
    *,
};
use axum::Router;
use serde_json::{Value, json};
use std::sync::Arc;
use tokio::{task::JoinSet, time::sleep_until};

#[derive(Clone, Copy)]
pub(super) struct Profile {
    rounds: usize,
    short: bool,
}
impl Profile {
    pub fn requested() -> Option<Self> {
        match std::env::var("DONJ_TEST_MIXED").as_deref() {
            Err(std::env::VarError::NotPresent) => None,
            Ok("smoke") => Some(Self {
                rounds: 1,
                short: true,
            }),
            Ok(s @ ("1" | "4")) => {
                if cfg!(debug_assertions) {
                    panic!("Utiliser --release pour un essai chronométré");
                }
                Some(Self {
                    rounds: if s == "1" { 1 } else { 4 },
                    short: false,
                })
            }
            _ => panic!("Profil de charge inconnu, choisir smoke, 1 ou 4"),
        }
    }
    fn period(self, g: usize) -> u64 {
        if self.short { 6 } else { PERIOD[g] }
    }
    fn duration(self) -> u64 {
        if self.short { 12 } else { 1800 }
    }
    fn per_account(self, g: usize) -> usize {
        (self.duration() / self.period(g)) as usize
    }
    pub fn deadline(self) -> Duration {
        Duration::from_secs(420 + self.duration() * self.rounds as u64)
    }
}

/// Les comptes sont fictifs, avec le secret éphémère de cette installation
/// uniquement. Les droits et la limitation de connexion restent actifs.
async fn authenticate(app: &Router, account: usize, secret: &str) -> Session {
    let name = format!("mix-{account:02}");
    let session = login(app, &name, secret).await;
    let (status, profile, _) =
        call(app, "GET", "/api/auth/session", Some(&session), Value::Null).await;
    assert_eq!(status, 200);
    assert_eq!(profile["user"]["username"], name);
    assert_eq!(profile["user"]["roles"], json!([ROLES[group(account).0]]));
    session
}

async fn shifts(owner: &PgPool, app: &Router, secret: &str) -> Vec<(usize, Session)> {
    let roles = (0..READERS)
        .map(|i| ROLES[group(i).0].to_owned())
        .collect::<Vec<_>>();
    sqlx::query(
        "INSERT INTO public.accounts(username,display_name,password_hash,roles)
      SELECT 'mix-'||lpad((n-1)::text,2,'0'),'Opérateur de recette '||n,a.password_hash,ARRAY[r]
      FROM public.accounts a CROSS JOIN unnest($1::text[]) WITH ORDINALITY AS u(r,n)
      WHERE a.username='volume' AND a.active AND a.role='ADMIN'",
    )
    .bind(roles)
    .execute(owner)
    .await
    .unwrap();
    let mut sessions = Vec::new();
    for wave in 0..5 {
        let t = Instant::now();
        let mut batch = JoinSet::new();
        for account in wave * 10..wave * 10 + 10 {
            let app = app.clone();
            let secret = secret.to_owned();
            batch.spawn(async move { (account, authenticate(&app, account, &secret).await) });
        }
        while let Some(done) = batch.join_next().await {
            sessions.push(done.unwrap());
        }
        println!(
            "Vague {} de dix connexions contrôlées en {:?}",
            wave + 1,
            t.elapsed()
        );
    }
    let count:i64=sqlx::query_scalar("SELECT count(DISTINCT a.id) FROM public.accounts a JOIN public.sessions s
    ON a.id=s.account_id AND s.account_version=a.version WHERE a.username LIKE 'mix-%' AND s.expires_at>now()")
    .fetch_one(owner).await.unwrap();
    assert_eq!(count, READERS as i64);
    sessions
}

/// Je décale les départs des comptes au sein d'un même métier. Chaque
/// utilisateur reprend sa propre session avant les trente minutes, sans
/// réessayer automatiquement un mouvement dont la réponse est incertaine.
struct Worker {
    app: Router,
    account: usize,
    session: Session,
    secret: Arc<String>,
    stock: Arc<Fixture>,
}

impl Worker {
    async fn run(mut self, profile: Profile, start: Instant) -> Vec<Measure> {
        let (kind, local) = group(self.account);
        let per = profile.per_account(kind);
        let period = Duration::from_secs(profile.period(kind));
        let offset = period * local as u32 / (STAFF[kind] as u32 * 2);
        let mut refresh = Instant::now() + Duration::from_secs(24 * 60 + self.account as u64);
        let mut times = Vec::new();
        for index in 0..per * profile.rounds {
            let due = start + offset + period * index as u32;
            if due >= refresh {
                sleep_until((due - Duration::from_secs(4)).into()).await;
                self.session = authenticate(&self.app, self.account, &self.secret).await;
                refresh = Instant::now() + Duration::from_secs(24 * 60);
            }
            sleep_until(due.into()).await;
            let begin = Instant::now();
            let terminal = Terminal {
                app: &self.app,
                session: &self.session,
                stock: &self.stock,
            };
            let result = terminal.execute(self.account, index).await;
            let elapsed = begin.elapsed();
            let delay = begin.saturating_duration_since(due);
            times.push(Measure {
                account: self.account,
                round: index / per,
                delay,
                elapsed,
                error: result.err(),
            });
            if let Err(status) = result {
                println!(
                    "Arrêt du compte {} à la tâche {}, statut {} (0 = incohérence métier).",
                    self.account,
                    index + 1,
                    status
                );
                break;
            }
            if self.account == 0 && (index + 1) % 75 == 0 {
                println!(
                    "Banc mixte en cours, {} consultations du compte témoin.",
                    index + 1
                );
            }
        }
        times
    }
}

/// Je rapproche les gestes et le stock au terme du dernier cycle. La quantité
/// reçue égale la quantité sortie. Les palettes parties restent dans l'historique.
async fn reconcile(db: &PgPool, profile: Profile) {
    let operations = |g: usize| (STAFF[g] * profile.per_account(g) * profile.rounds) as i64;
    let (moves, entries, departures) = (operations(1), operations(2), operations(3));
    let (all,physical,shipped,unique)=sqlx::query_as::<_,(i64,i64,i64,i64)>("SELECT count(*),
    count(*) FILTER(WHERE status='IN_STOCK' AND location_id IS NOT NULL),
    count(*) FILTER(WHERE status='SHIPPED' AND location_id IS NULL),count(DISTINCT location_id) FROM public.pallets")
    .fetch_one(db).await.unwrap();
    assert_eq!(
        (all, physical, shipped, unique),
        (100_000 + entries, 100_000, departures, 100_000)
    );
    let quantity_milli: i64 = sqlx::query_scalar(
        "SELECT sum(l.quantity_milli)::bigint FROM public.pallet_lines l
    JOIN public.pallets p ON p.id=l.pallet_id WHERE p.status='IN_STOCK' AND l.retired_at IS NULL",
    )
    .fetch_one(db)
    .await
    .unwrap();
    assert_eq!(quantity_milli, 5_000_000_000);
    // Deux écarts opposés peuvent donner un total juste. Je reconstruis
    // donc les soldes depuis le programme des opérateurs et les compare
    // référence par référence à l'état physique, en pièces puis en grammes.
    let mut expected = [1_000_i64; 100];
    expected[0] += entries;
    for shipment in 0..departures {
        expected[(shipment * 40 % 100) as usize] -= 1;
    }
    let balances = sqlx::query_as::<_, (String, String, i64, i64)>(
        "SELECT l.reference, l.unit, sum(l.quantity_milli)::bigint, sum(l.net_g)::bigint
         FROM public.pallet_lines l JOIN public.pallets p ON p.id=l.pallet_id
         WHERE p.status='IN_STOCK' AND l.retired_at IS NULL
         GROUP BY l.reference,l.unit ORDER BY l.reference",
    )
    .fetch_all(db)
    .await
    .unwrap();
    assert_eq!(balances.len(), expected.len());
    for (i, (reference, unit, quantity, grams)) in balances.into_iter().enumerate() {
        assert_eq!(reference, format!("VOL-{:03}", i + 1));
        assert_eq!(unit, "pièce");
        assert_eq!(quantity, expected[i] * 50_000, "{reference}");
        assert_eq!(grams, expected[i] * 200_000, "{reference}");
    }
    let pairs=sqlx::query_as::<_,(i64,i64,i64,i64)>("SELECT count(*),count(*) FILTER(WHERE m.kind='CREATE'),
    count(*) FILTER(WHERE m.kind='MOVE'),count(*) FILTER(WHERE m.kind='SHIP') FROM public.movements m")
    .fetch_one(db).await.unwrap();
    assert_eq!(
        pairs,
        (
            100_000 + entries + moves + departures,
            100_000 + entries,
            moves,
            departures
        )
    );
    let audited:i64=sqlx::query_scalar("SELECT count(DISTINCT m.id) FROM public.movements m JOIN public.audit_events a
     ON m.id=a.subject_id AND m.actor_id=a.actor_id AND m.kind=a.operation WHERE m.kind IN ('MOVE','CREATE')")
    .fetch_one(db).await.unwrap();
    assert_eq!(audited, 100_000 + moves + entries);
    let closed:i64=sqlx::query_scalar("SELECT count(DISTINCT m.id) FROM public.stock_missions m
    JOIN public.stock_mission_items i ON i.mission_id=m.id AND i.state='SHIPPED'
    JOIN public.movements s ON s.pallet_id=i.pallet_id AND s.kind='SHIP' AND s.request->>'missionId'=m.id::text
    JOIN public.audit_events a ON a.subject_id=m.public_id AND a.operation='MISSION_TARGET' AND a.actor_id=s.actor_id
    WHERE m.status='CLOSED'").fetch_one(db).await.unwrap();
    assert_eq!(closed, departures);
    assert_eq!(
        sqlx::query_scalar::<_, i64>("SELECT count(*) FROM public.stock_missions")
            .fetch_one(db)
            .await
            .unwrap(),
        departures
    );
    println!(
        "DONJ_MIXED {}",
        json!({"supports":all,"stock_physique":physical,"sorties":closed,
    "receptions":entries,"deplacements":moves,"quantite_milli":quantity_milli,"references_controlees":expected.len(),"mouvements":pairs.0,"rapprochement":"OK"})
    );
}

/// J'échantillonne les attentes de verrou sans lire les requêtes des
/// opérateurs. Un pic plus court que l'intervalle peut échapper au relevé.
async fn sample(owner: &PgPool, start: Instant, profile: Profile) {
    let seconds = profile.duration() * profile.rounds as u64;
    let mut active = 0;
    let mut locked = 0;
    let mut waiting = Vec::new();
    for offset in (0..seconds).step_by(if profile.short { 2 } else { 15 }) {
        sleep_until((start + Duration::from_secs(offset)).into()).await;
        let begin = Instant::now();
        let (running, blocked) = sqlx::query_as::<_, (i64, i64)>(
            "SELECT count(*) FILTER(WHERE state='active'), count(*) FILTER(WHERE wait_event_type='Lock')
             FROM pg_catalog.pg_stat_activity WHERE datname=current_database() AND pid<>pg_backend_pid()",
        )
        .fetch_one(owner)
        .await
        .unwrap();
        waiting.push(begin.elapsed());
        active = active.max(running);
        locked = locked.max(blocked);
    }
    println!(
        "DONJ_MIXED {}",
        json!({"sondes":waiting.len(),"max_actifs":active,"max_attente_verrou":locked,
            "latence_sonde_us":timing::stats(waiting)})
    );
}

pub(super) async fn run(profile: Profile) {
    let (owner, db, role) = guard::pools().await;
    let id = Identity::new(Service::Stock, &Uuid::new_v4().to_string(), "trial").unwrap();
    SCHEMA.initialize(&owner, id, &role).await.unwrap();
    SCHEMA.verify(&db, id).await.unwrap();
    let secret = Arc::new(Uuid::new_v4().to_string());
    bootstrap(&owner, "volume", &secret).await.unwrap();
    generate(&owner).await;
    evidence(&db).await;
    let stock = Arc::new(Fixture::load(&owner).await);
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
    let sessions = shifts(&owner, &app, &secret).await;
    let warmup = if profile.short { 1 } else { 60 };
    let start = Instant::now() + Duration::from_secs(warmup);
    println!(
        "Routeur Axum local avec PostgreSQL, {} cycle(s) de {} s après {} s de stabilisation. Profil court = {}.",
        profile.rounds,
        profile.duration(),
        warmup,
        profile.short
    );
    let mut tasks = JoinSet::new();
    for (account, session) in sessions {
        let w = Worker {
            app: app.clone(),
            account,
            session,
            secret: Arc::clone(&secret),
            stock: Arc::clone(&stock),
        };
        tasks.spawn(w.run(profile, start));
    }
    let sampling = {
        let pool = owner.clone();
        tokio::spawn(async move { sample(&pool, start, profile).await })
    };
    let mut observations = Vec::new();
    while let Some(done) = tasks.join_next().await {
        observations.extend(done.unwrap());
    }
    sleep_until((start + Duration::from_secs(profile.duration() * profile.rounds as u64)).into())
        .await;
    sampling.await.unwrap();
    let duration = start.elapsed();
    let expected = if profile.short { 100 } else { 5850 };
    for round in 0..profile.rounds {
        timing::report(&observations, round, expected);
    }
    println!(
        "DONJ_MIXED {}",
        json!({"duree_ms":duration.as_millis(),"taches_par_seconde":observations.len() as f64/duration.as_secs_f64()})
    );
    reconcile(&db, profile).await;
    db.close().await;
    owner.close().await;
}

#[test]
fn expected_counts() {
    let p = Profile {
        rounds: 4,
        short: false,
    };
    assert_eq!(
        STAFF
            .iter()
            .enumerate()
            .map(|(i, n)| n * p.per_account(i))
            .collect::<Vec<_>>(),
        [4500, 600, 150, 150, 450]
    );
    assert_eq!(group(49), (4, 4));
}
