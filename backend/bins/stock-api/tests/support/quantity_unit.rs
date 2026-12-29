//! Je réceptionne le premier article d'une unité inédite pendant que le
//! responsable essaie de la renommer. Quand la dernière ligne est corrigée,
//! le libellé acquis à la réception doit rester lisible dans l'historique.
use super::{PgPool, Router, Session, Uuid, Value, call, json, request};

/// La case avant de la travée de recette est encore vide. Le changement de
/// produit qui suit conserve la palette à sa place et retire la seule ligne
/// active exprimée dans l'unité de l'exercice.
pub(super) async fn check(app: &Router, db: &PgPool, admin: &Session, template: Value) {
    let entry = request(
        app,
        admin,
        "POST",
        "/catalogue/entries",
        json!({"kind":"UNIT","label":"Lot témoin"}),
        201,
    )
    .await;
    let unit = &entry["entry"];
    let unit_id = unit["id"].as_str().unwrap();
    let path = format!("/catalogue/entries/{unit_id}");
    let item = request(
        app,
        admin,
        "POST",
        "/catalogue/products",
        json!({"reference":"ACC-002","name":"Article de contrôle","unitId":unit_id}),
        201,
    )
    .await;
    let mut body = template.clone();
    body["idempotencyKey"] = json!(Uuid::new_v4());
    body["locationCode"] = json!("NORD-RESERVE-C2-83-N1-P01");
    body["items"] = json!([{"productId":item["product"]["id"],"quantity":"12","netWeightKg":"24.009","lotNumber":"ACC002"}]);
    let rename = json!({"label":"Série témoin","expectedVersion":unit["version"]});

    // Les deux ordres sont légitimes. Si la réception gagne, le changement
    // de nom est refusé. Sinon la palette doit avoir le tout nouveau libellé.
    let (created, renamed) = tokio::join!(
        request(app, admin, "POST", "/pallets", body.clone(), 201),
        call(app, "PATCH", &path, Some(admin), rename)
    );
    let (label, version) = match renamed.0 {
        200 => ("Série témoin", 2),
        409 => ("Lot témoin", 1),
        status => panic!("Statut inattendu du renommage concurrent {status}"),
    };
    let code = created["pallet"]["code"].as_str().unwrap();
    let details = format!("/pallets/{code}");
    let current = request(app, admin, "GET", &details, Value::Null, 200).await;
    for pallet in [&created["pallet"], &current] {
        assert_eq!(pallet["items"][0]["unitId"], unit_id);
        assert_eq!(pallet["items"][0]["unitLabel"], label);
    }

    let correction = json!({"idempotencyKey":Uuid::new_v4(),"expectedVersion":1,
        "siteId":template["siteId"],"zoneId":template["zoneId"],"palletSupportId":template["palletSupportId"],
        "reason":"Remplacement après vérification de la seule ligne","status":"IN_STOCK",
        "grossWeightKg":"101.234","heightMm":1200,"palletCharacteristicIds":[],"storageCategoryId":null,
        "items":[{"productId":template["items"][0]["productId"],"lotNumber":"ACC002-REMPLACEMENT",
            "quantity":"12","netWeightKg":"24.009","qualityStatus":"OK"}]});
    request(
        app,
        admin,
        "POST",
        &format!("{details}/corrections"),
        correction,
        201,
    )
    .await;
    // Le numéro de version est à jour. Un refus ne peut donc pas s'expliquer
    // par un simple formulaire périmé. Le verrou doit survivre à la correction.
    let evidence = sqlx::query_as::<_,(String,i64,bool,i64,i64)>(
        "SELECT u.label,u.version::bigint,u.quantity_label_locked_at IS NOT NULL,
           (SELECT count(*) FROM public.pallet_lines l WHERE l.unit_id=u.id AND l.retired_at IS NULL),
           (SELECT count(*) FROM public.pallet_lines l WHERE l.unit_id=u.id AND l.retired_at IS NOT NULL AND l.unit=u.label)
         FROM public.quantity_units u WHERE u.id::text=$1")
        .bind(unit_id).fetch_one(db).await.unwrap();
    assert_eq!(evidence, (label.to_owned(), version, true, 0, 1));
    let refused = request(
        app,
        admin,
        "PATCH",
        &path,
        json!({"label":"Unité détournée","expectedVersion":version}),
        409,
    )
    .await;
    assert_eq!(refused["code"], "CONFLICT");
    assert_eq!(
        request(app, admin, "POST", "/pallets", body, 201).await,
        created
    );
    let unchanged: bool = sqlx::query_scalar(
        "SELECT m.result=$1 AND u.label=$2 AND u.version::bigint=$3 FROM public.movements m
         CROSS JOIN public.quantity_units u WHERE m.id::text=$4 AND u.id::text=$5",
    )
    .bind(&created)
    .bind(label)
    .bind(version)
    .bind(created["movementId"].as_str().unwrap())
    .bind(unit_id)
    .fetch_one(db)
    .await
    .unwrap();
    assert!(unchanged);

    // Je compare aussi les libellés historiques des autres lignes de ce
    // scénario, y compris les lignes retirées par une correction antérieure.
    let mismatches: i64 = sqlx::query_scalar(
        "SELECT count(*) FROM public.pallet_lines l JOIN public.quantity_units u ON u.id=l.unit_id
         WHERE l.unit IS DISTINCT FROM u.label OR u.quantity_label_locked_at IS NULL",
    )
    .fetch_one(db)
    .await
    .unwrap();
    assert_eq!(mismatches, 0);
}
