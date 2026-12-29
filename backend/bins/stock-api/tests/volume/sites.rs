//! Je reproduis deux dépôts qui emploient les mêmes allées. L'un ne conserve
//! qu'une place. Une commande et une recherche ne doivent pas puiser dans l'autre.
use super::*;
use serde_json::{Value, json};

/// Le schéma, les comptes et les données de capacité sont réservés au serveur jetable.
pub(super) async fn exercise() {
    let (owner, db, role) = guard::pools().await;
    let identity = Identity::new(Service::Stock, &Uuid::new_v4().to_string(), "trial").unwrap();
    SCHEMA.initialize(&owner, identity, &role).await.unwrap();
    SCHEMA.verify(&db, identity).await.unwrap();
    let secret = Uuid::new_v4().to_string();
    bootstrap(&owner, "volume", &secret).await.unwrap();
    let mut tx = owner.begin().await.unwrap();
    sqlx::query("SET LOCAL donj.two_sites='on'")
        .execute(&mut *tx)
        .await
        .unwrap();
    sqlx::raw_sql(include_str!("seed.sql"))
        .execute(&mut *tx)
        .await
        .unwrap();
    tx.commit().await.unwrap();
    evidence(&db).await;
    let api = platform::application(
        Context {
            db: db.clone(),
            identity,
            schema: SCHEMA,
            origin: ORIGIN.into(),
            mfa: MfaRequirement::Optional,
        },
        stock_api::routes(),
    );
    let session = http::login(&api, "volume", &secret).await;
    let product: Uuid =
        sqlx::query_scalar("SELECT id FROM public.products WHERE reference='VOL-001'")
            .fetch_one(&db)
            .await
            .unwrap();
    let rows=sqlx::query_as::<_,(Uuid,String,i64,i64)>("SELECT s.id,s.code,count(*),count(p.id)
        FROM public.sites s JOIN public.racks r ON r.site_id=s.id JOIN public.locations l ON l.rack_id=r.id
        LEFT JOIN public.pallets p ON p.location_id=l.id GROUP BY s.id,s.code ORDER BY s.code")
        .fetch_all(&db).await.unwrap();
    assert_eq!(rows.len(), 2);
    for ((site, code, places, count), (name, slots, occupied, lot, pallet)) in
        rows.into_iter().zip([
            ("NORD", 50000, 49999, "LOT-0001", "PAL-2026-000101"),
            ("TEST", 75000, 50001, "LOT-0500", "PAL-2026-050001"),
        ])
    {
        assert_eq!((code.as_str(), places, count), (name, slots, occupied));
        let path = format!("/api/stock-summary?siteId={site}&productId={product}");
        for n in 1..=3 {
            let start = Instant::now();
            let (status, result, _) =
                http::call(&api, "GET", &path, Some(&session), Value::Null).await;
            assert_eq!(status, 200);
            assert_eq!(result["total"], 1);
            assert_eq!(result["items"][0]["physical"], "25000.000");
            println!(
                "Synthèse {code}, lecture {n} en {:?}, 25 000 pièces",
                start.elapsed()
            );
        }
        let path = format!("/api/storage-locations/rack-map?siteCode={code}&zoneCode=VOL");
        // Comme dans le scénario à un dépôt, la réponse d'un secteur de
        // 2 500 positions possède son propre plafond, contrôlé par le client.
        let (map, _) = client::read(&api, &session.cookie, &path).await;
        assert_eq!(map["locations"].as_array().unwrap().len(), 2500);
        assert_eq!(map["options"]["scopeLocations"], slots);
        assert!(
            map["locations"]
                .as_array()
                .unwrap()
                .iter()
                .all(|l| l["code"].as_str().unwrap().starts_with(&format!("{code}-")))
        );
        let request = json!({"siteId":site,"productId":product,"targetQuantity":50,"maxAlternatives":0,"lotNumber":lot});
        let (status, result, _) = http::call(
            &api,
            "POST",
            "/api/pallets/exit-proposals",
            Some(&session),
            request,
        )
        .await;
        assert_eq!(status, 201, "{result}");
        assert_eq!(
            result["recommendation"]["selectedPallets"][0]["code"],
            pallet
        );
        println!("{code} {count}/{places} positions, sélection {pallet} vérifiée");
    }
    let movements: i64 = sqlx::query_scalar("SELECT count(*) FROM public.movements")
        .fetch_one(&db)
        .await
        .unwrap();
    assert_eq!(movements, 100000);
    db.close().await;
    owner.close().await;
}
