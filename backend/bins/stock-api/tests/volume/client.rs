//! Je vérifie des lectures avec les cookies de cinquante comptes distincts.
//! Les appels traversent les middlewares et les handlers Axum en mémoire.
//! Les mesures excluent volontairement le réseau, le navigateur et le rendu.
use super::{ORIGIN, READERS};
use axum::{
    Router,
    body::{Body, to_bytes},
    http::{HeaderMap, Request},
};
use serde_json::{Value, json};
use sqlx::PgPool;
use std::{
    sync::Arc,
    time::{Duration, Instant},
};
use tokio::{sync::Barrier, task::JoinSet};
use tower::ServiceExt;
use uuid::Uuid;

/// Une réponse en erreur, sans identifiant de requête ou trop volumineuse
/// invalide la mesure. Je n'affiche jamais le corps ni les cookies de session.
async fn request(app: &Router, input: Request<Body>) -> (HeaderMap, Value) {
    // Un secteur contient les données de 2 500 places. Je borne sa taille
    // séparément pour garder le contrôle habituel sur les fiches et les listes.
    let limit = if input.uri().path() == "/api/storage-locations/rack-map" {
        8 * 1024 * 1024
    } else {
        256 * 1024
    };
    let response = app.clone().oneshot(input).await.unwrap();
    assert_eq!(response.status(), 200);
    let (parts, body) = response.into_parts();
    assert!(parts.headers.contains_key("x-request-id"));
    let bytes = to_bytes(body, limit).await.unwrap();
    (parts.headers, serde_json::from_slice(&bytes).unwrap())
}

/// Les contrôles d'identité, de mot de passe et de quota restent ceux du
/// serveur. Je vérifie que chaque compte a bien obtenu son rôle de lecteur.
async fn login(app: &Router, id: Uuid, name: &str, password: &str) -> String {
    let input = Request::post("/api/auth/login")
        .header("origin", ORIGIN)
        .header("x-rackpro-login", "1")
        .header("content-type", "application/json")
        .body(Body::from(
            json!({"username":name,"password":password}).to_string(),
        ))
        .unwrap();
    let (headers, data) = request(app, input).await;
    assert_eq!(data["user"]["id"], json!(id));
    assert_eq!(data["user"]["roles"], json!(["READ_ONLY"]));
    assert!(data["csrfToken"].is_string());
    let cookies: Vec<_> = headers
        .get_all("set-cookie")
        .iter()
        .map(|s| s.to_str().unwrap().split(';').next().unwrap())
        .collect();
    assert_eq!(cookies.len(), 2);
    cookies.join("; ")
}

/// Je réutilise l'empreinte aléatoire du test uniquement dans la base neuve.
/// Deux connexions à la fois suffisent pour préparer les sessions sans
/// mélanger le coût du calcul des mots de passe et la latence des lectures.
pub(super) async fn sessions(app: &Router, owner: &PgPool, password: &str) -> Vec<String> {
    let users = sqlx::query_as::<_, (Uuid, String)>(
        "INSERT INTO public.accounts(username,display_name,password_hash,roles)
         SELECT 'volume-'||n,'Lecteur fictif '||n,a.password_hash,ARRAY['READ_ONLY']
         FROM public.accounts a CROSS JOIN generate_series(1,$1::integer) AS serie(n)
         WHERE a.username='volume' AND a.active AND a.role='ADMIN'
         RETURNING id,username",
    )
    .bind(READERS as i32)
    .fetch_all(owner)
    .await
    .unwrap();
    assert_eq!(users.len(), READERS);
    let mut cookies = Vec::with_capacity(READERS);
    for pair in users.chunks_exact(2) {
        let (a, b) = tokio::join!(
            login(app, pair[0].0, &pair[0].1, password),
            login(app, pair[1].0, &pair[1].1, password)
        );
        cookies.extend([a, b]);
    }
    cookies.sort_unstable();
    cookies.dedup();
    assert_eq!(cookies.len(), READERS);
    let valid:i64=sqlx::query_scalar(
        "SELECT count(DISTINCT s.account_id) FROM public.sessions s
         JOIN public.accounts a ON a.id=s.account_id
         WHERE s.expires_at>now() AND s.account_version=a.version AND a.active AND a.role='READ_ONLY'"
    ).fetch_one(owner).await.unwrap();
    assert_eq!(valid, READERS as i64);
    cookies
}

/// J'inclus le passage dans le routeur, l'attente de la connexion SQL,
/// les requêtes et la lecture du JSON. Les assertions métier suivent la mesure.
pub(super) async fn read(app: &Router, cookie: &str, path: &str) -> (Value, Duration) {
    let input = Request::get(path)
        .header("origin", ORIGIN)
        .header("cookie", cookie)
        .body(Body::empty())
        .unwrap();
    let start = Instant::now();
    let (_, value) = request(app, input).await;
    (value, start.elapsed())
}

/// Je recalcule l'adresse attendue à partir du numéro. Un résultat HTTP 200
/// avec la mauvaise marchandise ou une position différente doit échouer.
fn verify(item: &Value, number: usize) {
    let index = number - 1;
    let aisle = index / 2000 + 1;
    let bay = index / 40 % 50 + 1;
    let level = index / 8 % 5 + 1;
    let depth = index % 8 + 1;
    let expected = format!("TEST-VOL-A{aisle}-{bay:02}-N{level}-P{depth:02}");
    assert_eq!(item["code"], format!("PAL-2026-{number:06}"));
    assert_eq!(item["currentLocationCode"], expected);
    assert_eq!(item["lastMovementType"], "CREATE");
    assert_eq!(item["status"], "IN_STOCK");
    assert_eq!(
        item["productReference"],
        format!("VOL-{:03}", index % 100 + 1)
    );
    assert_eq!(item["grossWeightKg"], "220.000");
    assert_eq!(item["netWeightKg"], "200.000");
    assert_eq!(item["items"][0]["quantity"], "50.000");
}

/// Les codes sont résolus par le vrai point d'entrée de lecture unitaire.
async fn detail(app: &Router, cookie: &str, number: usize) -> Duration {
    let (data, elapsed) = read(app, cookie, &format!("/api/pallets/PAL-2026-{number:06}")).await;
    verify(&data, number);
    assert_eq!(data["version"], 1);
    elapsed
}

/// Les pages de tête et de fin doivent renvoyer le même total et contenir
/// exactement les 25 palettes attendues, de la plus récente à la plus ancienne.
pub(super) async fn sample(app: &Router, cookie: &str) {
    // La requête de zone atteignait la limite SQL de cinq secondes. Je vérifie
    // par la même route que la première et la dernière page restent consultables.
    let path = "/api/storage-locations/rack-map?siteCode=TEST&zoneCode=VOL";
    let mut previous = std::collections::BTreeSet::new();
    // Le sommaire suit l'ordre textuel des codes, même quand les numéros
    // d'allée n'ont pas de zéro initial (A1, A10, A11…).
    let mut prefixes = (1..=50)
        .map(|a| format!("TEST-VOL-A{a}-"))
        .collect::<Vec<_>>();
    prefixes.sort();
    for page in [1, 50] {
        let url = if page == 1 {
            path.to_owned()
        } else {
            format!("{path}&sector={page}")
        };
        let (map, elapsed) = read(app, cookie, &url).await;
        assert_eq!(map["options"]["sectorCount"], 50);
        assert_eq!(map["options"]["sector"], page);
        assert_eq!(map["options"]["scopeLocations"], 125_000);
        let summaries = map["options"]["sectors"].as_array().unwrap();
        assert_eq!(summaries.len(), prefixes.len());
        for (index, (sector, prefix)) in summaries.iter().zip(&prefixes).enumerate() {
            assert_eq!(sector["sector"], index + 1);
            assert_eq!(sector["firstRack"], format!("{prefix}01"));
            assert_eq!(sector["lastRack"], format!("{prefix}50"));
            assert_eq!(sector["locationCount"], 2500);
        }
        assert_eq!(map["stats"]["totalLocations"], 2500);
        assert_eq!(map["stats"]["palletCount"], 2000);
        let slots = map["locations"].as_array().unwrap();
        assert_eq!(slots.len(), 2500);
        for file in slots.chunks_exact(10) {
            for (depth, slot) in file.iter().enumerate() {
                assert_eq!(slot["depth"], depth + 1);
                assert!(previous.insert(slot["code"].as_str().unwrap().to_owned()));
            }
        }
        println!("Carte de 125 000 positions, secteur {page} sur 50 en {elapsed:?}");
    }
    for number in [1, 50_000, 100_000] {
        let elapsed = detail(app, cookie, number).await;
        println!("Fiche {number} en lecture isolée : {elapsed:?}");
    }
    // J'alterne les deux extrémités, le milieu et les pages voisines. Un seul
    // aller-retour à froid ne caractérise pas le délai pour le préparateur.
    for page in [1_usize, 4000, 2000, 2001, 2, 3999, 4000, 1, 2000, 1, 4000] {
        let first = 100_000 - (page - 1) * 25;
        let path = format!("/api/pallets?scopeMode=ALL_SITES&page={page}&pageSize=25");
        let (data, elapsed) = read(app, cookie, &path).await;
        assert_eq!(data["total"], 100_000);
        assert_eq!(data["page"], page);
        assert_eq!(data["pageSize"], 25);
        let items = data["items"].as_array().unwrap();
        assert_eq!(items.len(), 25);
        for (i, row) in items.iter().enumerate() {
            verify(row, first - i);
        }
        println!("Liste de 25 palettes, page {page} sur 4 000 : {elapsed:?}");
    }
    // Une taille non divisible doit rendre la toute dernière palette une seule fois.
    let (tail, _) = read(
        app,
        cookie,
        "/api/pallets?scopeMode=ALL_SITES&page=33334&pageSize=3",
    )
    .await;
    assert_eq!(tail["items"].as_array().unwrap().len(), 1);
    verify(&tail["items"][0], 1);
}

/// La barrière libère tous les lecteurs ensemble, chacun sur une fiche
/// différente. Les centiles utilisent le rang supérieur des 50 observations.
/// Il s'agit d'une seule vague, sans répétition ni extrapolation de débit.
pub(super) async fn simultaneous(app: &Router, cookies: Vec<String>) {
    assert_eq!(cookies.len(), READERS);
    let start = Arc::new(Barrier::new(READERS + 1));
    let mut group = JoinSet::new();
    for (i, cookie) in cookies.into_iter().enumerate() {
        let app = app.clone();
        let start = Arc::clone(&start);
        group.spawn(async move {
            let number = 1 + i * 99_999 / (READERS - 1);
            start.wait().await;
            detail(&app, &cookie, number).await
        });
    }
    let wave = Instant::now();
    start.wait().await;
    let mut times = Vec::with_capacity(READERS);
    while let Some(done) = group.join_next().await {
        times.push(done.expect("Échec d'une lecture simultanée"));
    }
    let elapsed = wave.elapsed();
    assert_eq!(times.len(), READERS);
    times.sort_unstable();
    let percentile = |p: usize| times[(READERS * p).div_ceil(100) - 1];
    println!(
        "Une vague de {READERS} fiches, sessions distinctes, sans réessai. Durée totale avec synchronisation et vérifications {elapsed:?}. Latences individuelles p50 {:?}, p95 {:?}, maximum {:?}.",
        percentile(50),
        percentile(95),
        percentile(100)
    );
}

/// Les 125 000 positions dépassent déjà la limite annoncée de l'export
/// interactif. Une troncature silencieuse serait une perte pour l'entreprise.
pub(super) async fn export_limit(app: &Router, db: &PgPool, password: &str) {
    let input = Request::post("/api/auth/login")
        .header("origin", ORIGIN)
        .header("x-rackpro-login", "1")
        .header("content-type", "application/json")
        .body(Body::from(
            json!({"username":"volume","password":password}).to_string(),
        ))
        .unwrap();
    let (headers, data) = request(app, input).await;
    let cookie = headers
        .get_all("set-cookie")
        .iter()
        .map(|value| value.to_str().unwrap().split(';').next().unwrap())
        .collect::<Vec<_>>()
        .join("; ");
    let input = Request::post("/api/exports")
        .header("origin", ORIGIN)
        .header("cookie", cookie)
        .header("x-csrf-token", data["csrfToken"].as_str().unwrap())
        .header("content-type", "application/json")
        .body(Body::from(
            json!({"idempotencyKey":Uuid::new_v4()}).to_string(),
        ))
        .unwrap();
    let start = Instant::now();
    let response = app.clone().oneshot(input).await.unwrap();
    assert_eq!(response.status(), 409);
    let bytes = to_bytes(response.into_body(), 8192).await.unwrap();
    let body: Value = serde_json::from_slice(&bytes).unwrap();
    assert_eq!(body["code"], "EXPORT_TOO_LARGE");
    assert_eq!(
        sqlx::query_scalar::<_, i64>("SELECT count(*) FROM public.business_export_jobs")
            .fetch_one(db)
            .await
            .unwrap(),
        0
    );
    println!(
        "Export hors limite refusé avant livraison, aucun fichier partiel, en {:?}.",
        start.elapsed()
    );
}
