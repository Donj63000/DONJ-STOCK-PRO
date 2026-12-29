//! Je traverse le routeur partagé et la base d'entreprise jetable. Je vérifie
//! l'enrôlement, la récupération par une seconde personne et l'usage unique
//! du code sur deux connexions concurrentes. Aucune valeur secrète n'est tracée.
use super::{Session, call, login};
use axum::{Router, http::HeaderMap};
use base64::{Engine, engine::general_purpose::STANDARD};
use data_encoding::BASE32_NOPAD;
use platform::{Context, Identity};
use ring::hmac;
use serde_json::{Value, json};
use sqlx::PgPool;
use stock_api::{Factor, LoginPolicy, SCHEMA};
use uuid::Uuid;

const BEGIN: &str = "/users/me/mfa/begin";
const CONFIRM: &str = "/api/users/me/mfa/confirm";

/// Ce simulateur agit comme le téléphone de l'utilisateur et ne lit que la clé
/// remise par le formulaire. Le serveur ne fournit aucune fonction de test HTTP.
fn handset(secret: &str, delta: i64) -> String {
    let key = BASE32_NOPAD.decode(secret.as_bytes()).unwrap();
    let interval = sqlx::types::chrono::Utc::now().timestamp() / 30 + delta;
    let digest = hmac::sign(
        &hmac::Key::new(hmac::HMAC_SHA1_FOR_LEGACY_USE_ONLY, &key),
        &interval.to_be_bytes(),
    );
    let bytes = digest.as_ref();
    let offset = usize::from(bytes[19] % 16);
    let slice = bytes[offset..offset + 4].try_into().unwrap();
    format!(
        "{:06}",
        (u32::from_be_bytes(slice) & 0x7fff_ffff) % 1_000_000
    )
}

/// Le navigateur réutilise les cookies de la seule réponse de connexion acceptée.
fn accepted((status, body, headers): (u16, Value, HeaderMap)) -> Session {
    assert_eq!(status, 200);
    assert_eq!(body["user"]["mfaRequired"], false);
    let cookie = headers
        .get_all("set-cookie")
        .iter()
        .map(|value| value.to_str().unwrap().split(';').next().unwrap())
        .collect::<Vec<_>>()
        .join("; ");
    Session {
        cookie,
        csrf: body["csrfToken"].as_str().unwrap().to_string(),
    }
}

/// Les deux appels en concurrence partagent le même code. Un seul peut
/// créer une session, même en mélangeant les deux préfixes d'URL.
async fn enroll(
    app: &Router,
    session: &Session,
    name: &str,
    password: &str,
    db: &PgPool,
) -> Session {
    let start = call(
        app,
        "POST",
        BEGIN,
        Some(session),
        json!({"password":password}),
    )
    .await;
    assert_eq!(start.0, 201);
    let secret = start.1["secret"].as_str().unwrap();
    assert!(
        start.1["provisioningUri"]
            .as_str()
            .unwrap()
            .starts_with("otpauth://totp/DONJ%20STOCK%20PRO")
    );
    let code = handset(secret, 0);
    let confirm = call(
        app,
        "POST",
        CONFIRM,
        Some(session),
        json!({"password":password,"otpCode":code}),
    )
    .await;
    assert_eq!(confirm.0, 201);
    assert_eq!(
        call(app, "GET", "/auth/session", Some(session), Value::Null)
            .await
            .0,
        401
    );
    let plain = json!({"username":name,"password":password});
    let refusal = call(app, "POST", "/auth/login", None, plain).await;
    assert_eq!(refusal.0, 401);
    assert_eq!(refusal.1["code"], "MFA_CODE_REQUIRED");
    let reused = json!({"username":name,"password":password,"otpCode":code});
    assert_eq!(call(app, "POST", "/auth/login", None, reused).await.0, 401);
    let fresh = json!({"username":name,"password":password,"otpCode":handset(secret,1)});
    let (a, b) = tokio::join!(
        call(app, "POST", "/auth/login", None, fresh.clone()),
        call(app, "POST", "/api/auth/login", None, fresh)
    );
    let (winner, other) = if a.0 == 200 { (a, b) } else { (b, a) };
    assert_eq!(other.0, 401);
    assert!(other.2.get("set-cookie").is_none());
    let stored:(Vec<u8>,i64,bool)=sqlx::query_as(
        "SELECT a.mfa_box,(SELECT count(*) FROM public.sessions s WHERE s.account_id=a.id AND s.mfa_verified),
            NOT EXISTS(SELECT FROM public.audit_events WHERE details::text LIKE '%'||$2||'%' OR details::text LIKE '%'||$3||'%')
         FROM public.accounts a WHERE username=$1"
    ).bind(name).bind(secret).bind(password).fetch_one(db).await.unwrap();
    assert!(stored.0.len() == 48 && stored.1 == 1 && stored.2);
    let ready = accepted(winner);
    assert_eq!(
        call(app, "GET", "/installation", Some(&ready), Value::Null)
            .await
            .0,
        200
    );
    ready
}

/// Les trois profils réutilisent les mêmes sessions. Un changement de politique
/// au redémarrage ne doit pas laisser passer une ancienne session non protégée.
pub async fn check_factors(
    owner: &PgPool,
    db: &PgPool,
    id: Identity,
    password: &str,
    previous: &Session,
) {
    let key = STANDARD.encode(rand::random::<[u8; 32]>());
    let build = |mode: &str| {
        let factor = Factor::parse(Some(mode), Some(&key)).unwrap();
        let ctx = Context {
            db: db.clone(),
            identity: id,
            schema: SCHEMA,
            origin: "http://127.0.0.1:4173".into(),
            mfa: factor.requirement,
        };
        let app = platform::application(
            ctx.clone(),
            stock_api::secured_routes(LoginPolicy::parse(Some("60")).unwrap(), factor.clone()),
        );
        (app, ctx, factor)
    };
    let (app, ctx, factor) = build("all");
    let (admins, _, _) = build("admins");
    let (optional, _, _) = build("optional");
    let reader = login(&admins, "releve-1", password).await;
    assert_eq!(
        call(&admins, "GET", "/installation", Some(&reader), Value::Null)
            .await
            .0,
        200
    );
    for limited in [&reader, previous] {
        let view = call(&app, "GET", "/auth/session", Some(limited), Value::Null).await;
        assert_eq!(view.1["user"]["mfaRequired"], true);
        for path in ["/installation", "/api/pallets", "/users"] {
            let refusal = call(&app, "GET", path, Some(limited), Value::Null).await;
            assert_eq!(refusal.0, 403);
            assert_eq!(refusal.1["code"], "MFA_ENROLLMENT_REQUIRED");
        }
    }
    let body = json!({"password":password});
    let start = call(&app, "POST", BEGIN, Some(previous), body.clone()).await;
    assert_eq!(start.0, 201);
    let other = login(&app, "direction", password).await;
    let confirm =
        json!({"password":password,"otpCode":handset(start.1["secret"].as_str().unwrap(),0)});
    assert_eq!(
        call(&app, "POST", CONFIRM, Some(&other), confirm.clone())
            .await
            .0,
        401
    );
    sqlx::query("UPDATE public.accounts SET mfa_pending_until=now()-interval '1 second' WHERE username='direction'")
        .execute(owner).await.unwrap();
    assert_eq!(
        call(&app, "POST", CONFIRM, Some(previous), confirm).await.0,
        401
    );
    let primary = enroll(&app, previous, "direction", password, db).await;
    assert_eq!(
        call(&app, "GET", "/auth/session", Some(&other), Value::Null)
            .await
            .0,
        401
    );
    factor.verify(&ctx).await.unwrap();
    assert!(Factor::default().verify(&ctx).await.is_err());
    let wrong = Factor::parse(
        Some("admins"),
        Some(&STANDARD.encode(rand::random::<[u8; 32]>())),
    )
    .unwrap();
    assert!(wrong.verify(&ctx).await.is_err());
    // Un deuxième administrateur fictif est réservé à cet exercice de récupération.
    let target=sqlx::query_scalar::<_,Uuid>("INSERT INTO public.accounts(username,display_name,password_hash,roles)
         SELECT 'secours','Secours',password_hash,ARRAY['ADMIN'] FROM public.accounts WHERE username='direction' RETURNING id")
         .fetch_one(owner).await.unwrap();
    let target_url = format!("/users/{target}/reset-mfa");
    let second = login(&admins, "secours", password).await;
    let request =
        json!({"password":password,"expectedVersion":2,"reason":"Téléphone de recette remplacé"});
    let primary_id = call(&app, "GET", "/auth/session", Some(&primary), Value::Null)
        .await
        .1["user"]["id"]
        .as_str()
        .unwrap()
        .to_owned();
    let self_url = format!("/users/{primary_id}/reset-mfa");
    assert_eq!(
        call(&app, "POST", &self_url, Some(&primary), request.clone())
            .await
            .0,
        403
    );
    assert_eq!(
        call(&optional, "POST", &self_url, Some(&second), request.clone())
            .await
            .0,
        403
    );
    let secondary = enroll(&admins, &second, "secours", password, db).await;
    let mut stale = request.clone();
    stale["expectedVersion"] = json!(1);
    assert_eq!(
        call(&app, "POST", &target_url, Some(&primary), stale)
            .await
            .0,
        409
    );
    assert_eq!(
        call(&app, "POST", &target_url, Some(&primary), request)
            .await
            .0,
        201
    );
    assert_eq!(
        call(&app, "GET", "/auth/session", Some(&secondary), Value::Null)
            .await
            .0,
        401
    );
    let renewed = login(&optional, "secours", password).await;
    assert_eq!(
        call(
            &optional,
            "GET",
            "/installation",
            Some(&renewed),
            Value::Null
        )
        .await
        .0,
        403
    );
    assert_eq!(
        call(
            &optional,
            "POST",
            "/auth/logout",
            Some(&renewed),
            Value::Null
        )
        .await
        .0,
        204
    );
}
