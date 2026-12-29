//! Je teste l'équipe avec les vrais cookies et les rôles PostgreSQL de recette.
//! Les liens et mots de passe aléatoires sont limités à cette base temporaire.
use super::{Session, call, login};
use axum::Router;
use serde_json::{Value, json};
use sqlx::PgPool;
use uuid::Uuid;

const ACCEPT: &str = "/api/users/accept-access";

/// Un compte activé une seule fois peut cumuler deux rôles. Perdre son mot
/// de passe ou changer de poste ne doit jamais rouvrir un ancien accès.
pub async fn check_team(
    app: &Router,
    admin: &Session,
    reader: &Session,
    db: &PgPool,
    secret: &str,
) {
    assert_eq!(
        call(app, "GET", "/users", Some(reader), Value::Null)
            .await
            .0,
        403
    );
    let list = call(app, "GET", "/api/users?page=1", Some(admin), Value::Null).await;
    assert_eq!(list.0, 200, "{}", list.1);
    let accounts = list.1["items"].as_array().unwrap();
    let manager = accounts
        .iter()
        .find(|row| row["username"] == "responsable")
        .unwrap();
    assert_eq!(manager["activeSessions"], 1);
    assert!(!list.1.to_string().contains("password"));
    assert_eq!(
        call(app, "GET", "/users?page=0", Some(admin), Value::Null)
            .await
            .0,
        400
    );
    let manager_url = format!("/users/{}", manager["id"].as_str().unwrap());
    let disable = json!({"expectedVersion":1,"status":"DISABLED","roles":["ADMIN"],"password":secret,"reason":"Vérification du dernier accès"});
    assert_eq!(
        call(app, "PATCH", &manager_url, Some(admin), disable)
            .await
            .1["code"],
        "LAST_ADMIN_REQUIRED"
    );
    let new_account = json!({"username":"Relais","displayName":"Relais équipe","roles":["OPERATOR","FORKLIFT_DRIVER"],"password":secret,"reason":"Renfort"});
    let url = "/users/invitations";
    assert_eq!(
        call(app, "POST", url, Some(reader), new_account.clone())
            .await
            .0,
        403
    );
    let issued = call(app, "POST", url, Some(admin), new_account).await;
    assert_eq!(issued.0, 201);
    let target = format!("/users/{}", issued.1["userId"].as_str().unwrap());
    let renew = call(
        app,
        "POST",
        &format!("{target}/renew-invitation"),
        Some(admin),
        json!({"expectedVersion":1,"password":secret,"reason":"Remplacement"}),
    )
    .await;
    assert_eq!(renew.0, 201);
    let fresh = Uuid::new_v4().to_string();
    let invalid = json!({"token":issued.1["token"],"newPassword":fresh});
    assert_eq!(call(app, "POST", ACCEPT, None, invalid).await.0, 401);
    let valid = json!({"token":renew.1["token"],"newPassword":fresh});
    let (a, b) = tokio::join!(
        call(app, "POST", ACCEPT, None, valid.clone()),
        call(app, "POST", ACCEPT, None, valid.clone())
    );
    assert!(matches!((a.0, b.0), (201, 401) | (401, 201)));
    let session = login(app, "relais", &fresh).await;
    let actor = call(app, "GET", "/auth/session", Some(&session), Value::Null).await;
    assert_eq!(
        actor.1["user"]["roles"],
        json!(["FORKLIFT_DRIVER", "OPERATOR"])
    );
    let changed = Uuid::new_v4().to_string();
    let change = json!({"currentPassword":fresh,"newPassword":changed});
    assert_eq!(
        call(app, "POST", "/users/me/password", Some(&session), change)
            .await
            .0,
        201
    );
    assert_eq!(
        call(app, "GET", "/auth/session", Some(&session), Value::Null)
            .await
            .0,
        401
    );
    let session = login(app, "relais", &changed).await;
    let revoke = json!({"password":secret,"reason":"Poste fermé"});
    assert_eq!(
        call(
            app,
            "POST",
            &format!("{target}/revoke-sessions"),
            Some(admin),
            revoke
        )
        .await
        .0,
        201
    );
    assert_eq!(
        call(app, "GET", "/auth/session", Some(&session), Value::Null)
            .await
            .0,
        401
    );
    let recovery = json!({"expectedVersion":5,"password":secret,"reason":"Accès oublié"});
    let recovered = call(
        app,
        "POST",
        &format!("{target}/recovery"),
        Some(admin),
        recovery,
    )
    .await;
    assert_eq!(recovered.0, 201);
    let reset = json!({"token":recovered.1["token"],"newPassword":fresh});
    assert_eq!(call(app, "POST", ACCEPT, None, reset).await.0, 201);
    let session = login(app, "relais", &fresh).await;
    let disable = json!({"expectedVersion":7,"status":"DISABLED","roles":["READ_ONLY"],"password":secret,"reason":"Fin de mission"});
    let result = call(app, "PATCH", &target, Some(admin), disable.clone()).await;
    assert_eq!(result.1["status"], "DISABLED");
    assert_eq!(
        call(app, "PATCH", &target, Some(admin), disable).await.0,
        409
    );
    assert_eq!(
        call(app, "GET", "/auth/session", Some(&session), Value::Null)
            .await
            .0,
        401
    );
    // L'audit identifie la décision et son auteur, jamais la capacité d'activer le compte.
    let traces: String =
        sqlx::query_scalar("SELECT jsonb_agg(details)::text FROM public.audit_events")
            .fetch_one(db)
            .await
            .unwrap();
    for hidden in [
        secret,
        &fresh,
        &changed,
        issued.1["token"].as_str().unwrap(),
        renew.1["token"].as_str().unwrap(),
    ] {
        assert!(!traces.contains(hidden));
    }
}
