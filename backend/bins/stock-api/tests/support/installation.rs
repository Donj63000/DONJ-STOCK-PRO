//! Je vérifie les droits de modification, les mises à jour concurrentes et l'identité des lieux.
use super::{Session, call};
use axum::Router;
use serde_json::{Value, json};
use sqlx::PgPool;
use uuid::Uuid;

/// Un second site peut avoir la même zone. Le code complet reste unique.
pub async fn check_settings(app: &Router, admin: &Session, reader: &Session, db: &PgPool) {
    let route = "/api/installation";
    let view = call(app, "GET", route, Some(reader), Value::Null).await;
    assert_eq!(view.0, 200);
    assert_eq!(view.1["sites"][0]["zones"][0]["code"], "RESERVE");
    let change =
        json!({"companyName":" Établissement fictif ","expectedVersion":view.1["version"]});
    assert_eq!(
        call(app, "PUT", route, Some(reader), change.clone())
            .await
            .0,
        403
    );
    let (one, two) = tokio::join!(
        call(app, "PUT", route, Some(admin), change.clone()),
        call(app, "PUT", route, Some(admin), change.clone())
    );
    let (success, refused) = if one.0 == 200 { (one, two) } else { (two, one) };
    assert_eq!(success.1["companyName"], "Établissement fictif");
    assert_eq!(refused.0, 409);
    let sites = "/installation/sites";
    for code in ["Z-1", " ", "A\n1", "ÉTÉ", "123456789012345678901"] {
        assert_eq!(
            call(
                app,
                "POST",
                sites,
                Some(admin),
                json!({"code":code,"name":"Site"})
            )
            .await
            .0,
            400
        );
    }
    let input = json!({"code":"nord","name":"Site Nord"});
    let created = call(app, "POST", sites, Some(admin), input.clone()).await;
    assert_eq!(created.0, 201, "{}", created.1);
    assert_eq!(call(app, "POST", sites, Some(admin), input).await.0, 409);
    let north = &created.1["sites"][1];
    assert_eq!(north["code"], "NORD");
    assert_eq!(north["zones"], json!([]));
    let zones = format!("{sites}/{}/zones", north["id"].as_str().unwrap());
    let zone = json!({"code":"RESERVE","name":"Dépôt supplémentaire"});
    let unknown = format!("{sites}/{}/zones", Uuid::new_v4());
    assert_eq!(
        call(app, "POST", &unknown, Some(admin), zone.clone())
            .await
            .0,
        404
    );
    assert_eq!(
        call(app, "POST", &zones, Some(reader), zone.clone())
            .await
            .0,
        403
    );
    let ok = call(app, "POST", &zones, Some(admin), zone.clone()).await;
    assert_eq!(ok.0, 201);
    assert_eq!(ok.1["sites"][1]["zones"][0]["name"], "Dépôt supplémentaire");
    assert_eq!(call(app, "POST", &zones, Some(admin), zone).await.0, 409);
    let traces:i64=sqlx::query_scalar("SELECT count(*) FROM public.audit_events
        WHERE operation IN ('SITE_CREATED','ZONE_CREATED','INSTALLATION_UPDATED') AND details<>'{}'::jsonb")
        .fetch_one(db).await.unwrap();
    assert_eq!(traces, 3);
}
