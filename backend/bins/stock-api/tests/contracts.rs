//! Je relie chaque route annoncée au contrat de référence et au routeur Axum.
//! Ces tests n'ouvrent aucune connexion. Ils ne remplacent pas le contrôle des
//! données en base et des droits de chaque opération du scénario métier.
use axum::{
    body::Body,
    http::{Request, StatusCode, header},
};
use platform::{Context, Identity, Service};
use sqlx::postgres::PgPoolOptions;
use std::collections::BTreeSet;
use tower::ServiceExt;
use uuid::Uuid;

const ROUTES: &str = include_str!("../../../../docs/rust/stock-routes.txt");
const REFERENCE: &str = include_str!("../../../../docs/rust/contracts.csv");

/// Le pool paresseux ne reçoit ni secret ni URL d'installation. Le routeur
/// résout OPTIONS sans entrer dans le traitement métier de la demande.
fn routes() -> axum::Router {
    let identity = Identity::new(Service::Stock, &Uuid::new_v4().to_string(), "trial").unwrap();
    let db = PgPoolOptions::new()
        .connect_lazy("postgresql://127.0.0.1:1/unreachable")
        .unwrap();
    platform::application(
        Context {
            mfa: platform::MfaRequirement::Optional,
            identity,
            db,
            schema: stock_api::SCHEMA,
            origin: "http://127.0.0.1:5173".into(),
        },
        stock_api::routes().merge(stock_api::integration_routes(
            stock_api::IntegrationSettings::parse(Some("true"), Some(&Uuid::new_v4().to_string()))
                .unwrap(),
        )),
    )
    .layer(axum::middleware::from_fn(
        |req: axum::extract::Request, next: axum::middleware::Next| async move {
            // Une route générique /pallets/{code} peut aussi accepter le mot
            // « export ». J'exige la forme exacte reconnue par le routeur.
            let path = req
                .extensions()
                .get::<axum::extract::MatchedPath>()
                .map(|p| p.as_str().to_owned());
            let mut response = next.run(req).await;
            if let Some(path) = path {
                response
                    .headers_mut()
                    .insert("x-test-route", path.parse().unwrap());
            }
            response
        },
    ))
}

/// Je compare les segments fixes et variables sans imposer le nom interne des paramètres.
fn signature(path: &str) -> Vec<&str> {
    path.trim_start_matches("/api/")
        .trim_start_matches('/')
        .split('/')
        .map(|s| if s.starts_with([':', '{']) { "*" } else { s })
        .collect()
}

/// Je sonde les 177 opérations dans les deux sens. La liste publiée ne peut
/// plus ignorer une route ajoutée ou présenter comme réalisée une route absente.
#[tokio::test]
async fn published_stock_routes_are_mounted_with_both_prefixes() {
    let app = routes();
    let mut seen = BTreeSet::new();
    let mut mounted = BTreeSet::new();
    for row in REFERENCE
        .lines()
        .filter_map(|line| line.strip_prefix("\"stock\",\"HTTP\",\""))
    {
        let mut fields = row.split("\",\"");
        let verb = fields.next().unwrap();
        let pattern = fields.next().unwrap();
        assert_eq!(fields.next().unwrap(), format!("/api{pattern}"));
        let line = format!("{verb} {pattern}");
        assert!(seen.insert(line.clone()));
        let url = pattern
            .split('/')
            .map(|s| if s.starts_with(':') { "EXEMPLE" } else { s })
            .collect::<Vec<_>>()
            .join("/");
        let mut found = Vec::new();
        for base in ["", "/api"] {
            let req = Request::builder()
                .method("OPTIONS")
                .uri(format!("{base}{url}"))
                .body(Body::empty())
                .unwrap();
            let response = app.clone().oneshot(req).await.unwrap();
            let headers = response.headers();
            found.push(
                response.status() == StatusCode::METHOD_NOT_ALLOWED
                    && headers.get(header::ALLOW).is_some_and(|allow| {
                        allow
                            .to_str()
                            .unwrap()
                            .split(',')
                            .any(|allowed| allowed.trim() == verb)
                    })
                    && headers.get("x-test-route").is_some_and(|route| {
                        signature(route.to_str().unwrap()) == signature(pattern)
                    }),
            );
        }
        assert_eq!(found[0], found[1], "Alias incohérent pour {line}");
        if found[0] {
            println!("ROUTE {line}");
            mounted.insert(line);
        }
    }
    assert_eq!(seen.len(), 177);
    let listed = ROUTES.lines().map(String::from).collect::<BTreeSet<_>>();
    assert_eq!(listed.len(), ROUTES.lines().count());
    assert_eq!(mounted, listed);
}

/// Un navigateur d'un autre site doit rester bloqué avant la lecture de la base.
/// Même sur la machine locale, aucune origine implicite supplémentaire n'est admise.
#[tokio::test]
async fn only_the_configured_browser_origin_is_accepted() {
    let app = routes();
    for (origin, status) in [
        ("http://127.0.0.1:5173", 200),
        ("http://localhost:5173", 403),
        ("null", 403),
        ("https://example.invalid", 403),
    ] {
        let req = Request::builder()
            .uri("/api/health")
            .header("origin", origin)
            .body(Body::empty())
            .unwrap();
        let response = app.clone().oneshot(req).await.unwrap();
        assert_eq!(response.status().as_u16(), status);
        assert!(response.headers().contains_key("x-request-id"));
        assert_eq!(response.headers()["cache-control"], "no-store");
    }
}
