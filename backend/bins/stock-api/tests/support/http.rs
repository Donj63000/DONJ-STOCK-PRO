//! Je traverse le routeur de stock avec une session réelle de la base jetable.
//! Les mêmes contrôles de connexion, de requête et de réponse protègent la
//! recette initiale et le premier mouvement après restauration d'une copie.
use axum::{
    Router,
    body::{Body, to_bytes},
    http::{HeaderMap, Request},
};
use serde_json::{Value, json};
use tower::ServiceExt;

pub(super) struct Session {
    pub(super) cookie: String,
    pub(super) csrf: String,
}

/// Je lis les cookies renvoyés par le serveur comme le ferait un navigateur.
pub(super) async fn call(
    app: &Router,
    method: &str,
    url: &str,
    session: Option<&Session>,
    data: Value,
) -> (u16, Value, HeaderMap) {
    let mut req = Request::builder()
        .method(method)
        .uri(url)
        .header("content-type", "application/json")
        .header("origin", "http://127.0.0.1:4173")
        .header("x-rackpro-login", "1");
    if let Some(session) = session {
        req = req
            .header("cookie", &session.cookie)
            .header("x-csrf-token", &session.csrf);
    }
    let response = app
        .clone()
        .oneshot(req.body(Body::from(data.to_string())).unwrap())
        .await
        .unwrap();
    let status = response.status().as_u16();
    let h = response.headers().clone();
    assert!(h.contains_key("x-request-id"));
    let bytes = to_bytes(response.into_body(), 256 * 1024).await.unwrap();
    let value = if bytes.is_empty() {
        Value::Null
    } else if h
        .get("content-type")
        .is_some_and(|v| v.as_bytes().starts_with(b"text/csv"))
    {
        Value::String(String::from_utf8(bytes.to_vec()).expect("Fichier CSV UTF-8"))
    } else {
        serde_json::from_slice(&bytes).expect("Réponse JSON attendue")
    };
    (status, value, h)
}

/// Je garde les cookies et le jeton de la session délivrée par le serveur.
pub(super) async fn login(app: &Router, name: &str, password: &str) -> Session {
    let (status, json, h) = call(
        app,
        "POST",
        "/api/auth/login",
        None,
        json!({"username":name,"password":password}),
    )
    .await;
    assert_eq!(status, 200);
    let cookie = h
        .get_all("set-cookie")
        .iter()
        .map(|s| s.to_str().unwrap().split(';').next().unwrap())
        .collect::<Vec<_>>()
        .join("; ");
    Session {
        cookie,
        csrf: json["csrfToken"].as_str().unwrap().to_string(),
    }
}
