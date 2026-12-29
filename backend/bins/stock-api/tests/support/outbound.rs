//! Je reprends la palette mixte réellement transférée depuis DEPOT. Le client
//! commande 150 cartons. 152 cartons et 7,125 unités d'un autre article sont
//! chargés seulement après deux contrôles indépendants et une mission complète.
use super::{
    Session, call,
    inventory::request,
    transfers::{dock, scan, site},
};
use axum::Router;
use serde_json::{Value, json};
use sqlx::PgPool;
use uuid::Uuid;

pub(super) async fn check(
    app: &Router,
    db: &PgPool,
    admin: &Session,
    driver: &Session,
    reader: &Session,
) {
    let (north, zone) = site(db, "NORD").await;
    let (pallet, product) = sqlx::query_as::<_, (String, Uuid)>(
        "SELECT p.code,a.id FROM public.pallets p
        JOIN public.locations l ON l.id=p.location_id CROSS JOIN public.products a
        WHERE l.code='NORD-RESERVE-C2-85-N1-P01' AND a.reference='CARTON-40'",
    )
    .fetch_one(db)
    .await
    .unwrap();
    let position = dock(app, admin, zone, "S85", "shipping").await;
    let policy = "/outbound-orders/policy";
    let rules = request(app, reader, "GET", policy, Value::Null, 200).await;
    assert_eq!(rules["unrequested"], "FORBID");
    let payload = json!({"siteId":north,"reason":"Demande de départ","destination":"Atelier de démonstration",
        "lines":[{"productId":product,"quantity":"150"}],"idempotencyKey":Uuid::new_v4()});
    request(
        app,
        reader,
        "POST",
        "/outbound-orders",
        payload.clone(),
        403,
    )
    .await;
    let order = request(app, admin, "POST", "/outbound-orders", payload, 201).await;
    let path = format!("/outbound-orders/{}", order["id"].as_str().unwrap());
    let line = &order["lines"][0]["id"];
    let result = request(
        app,
        admin,
        "POST",
        &format!("{path}/suggestions/{}", line.as_str().unwrap()),
        json!({}),
        201,
    )
    .await;
    let plan = &result["calculation"]["recommendation"];
    assert_eq!(plan["selectedPallets"][0]["code"], pallet, "{result}");
    let plans = json!([{"lineId":line,"proposalId":plan["proposalId"],"planId":plan["id"],"selectedPalletCodes":[pallet]}]);
    let preview = request(
        app,
        admin,
        "POST",
        &format!("{path}/preview"),
        json!({"expectedVersion":1,"plans":plans}),
        201,
    )
    .await;
    let balance = preview["balance"].as_array().unwrap();
    assert!(
        balance
            .iter()
            .any(|r| r["delta"] == "2" && r["unrequested"] == false)
    );
    assert!(
        balance
            .iter()
            .any(|r| r["delta"] == "7.125" && r["unrequested"] == true)
    );
    let reserve = format!("{path}/allocate");
    let mut allocation = json!({"expectedVersion":1,"plans":plans,"destinations":[{"palletCode":pallet,"positionCode":position}],
        "reason":"Palettes entières","idempotencyKey":Uuid::new_v4()});
    request(app, driver, "POST", &reserve, allocation.clone(), 403).await;
    request(app, admin, "POST", &reserve, allocation.clone(), 409).await;
    let mut settings = json!({"expectedVersion":0,"surplus":"TOLERANCE","unrequested":"MANAGER",
        "tolerances":[{"productId":product,"quantity":"2"}],"reason":"Marge du conditionnement","idempotencyKey":Uuid::new_v4()});
    request(app, driver, "POST", policy, settings.clone(), 403).await;
    request(app, admin, "POST", policy, settings.clone(), 201).await;
    allocation["consent"] = json!({"policyVersion":1});
    let refusal = request(app, admin, "POST", &reserve, allocation.clone(), 409).await;
    assert_eq!(refusal["code"], "ORDER_UNREQUESTED");
    assert_eq!(
        request(app, reader, "GET", &path, Value::Null, 200).await["allocationCount"],
        0
    );
    allocation["consent"]["unrequestedReason"] = json!("Le destinataire accepte le film");
    allocation["idempotencyKey"] = json!(Uuid::new_v4());
    let mut rival = allocation.clone();
    rival["idempotencyKey"] = json!(Uuid::new_v4());
    let (left, right) = tokio::join!(
        call(app, "POST", &reserve, Some(admin), allocation.clone()),
        call(app, "POST", &reserve, Some(admin), rival.clone())
    );
    let accepted = match (left.0, right.0) {
        (201, 409) => left.1,
        (409, 201) => right.1,
        _ => panic!("Concurrence {:?} {:?}", left.1, right.1),
    };
    assert_eq!(accepted["lines"][0]["surplusQuantity"], "2");
    let line_path = format!(
        "{path}/allocations/{}",
        accepted["allocations"][0]["id"].as_str().unwrap()
    );
    let prep = request(
        app,
        driver,
        "POST",
        &format!("{line_path}/prepare"),
        json!({"expectedVersion":2,"idempotencyKey":Uuid::new_v4()}),
        201,
    )
    .await;
    let mission = format!(
        "/pallet-exit-missions/{}",
        prep["missionCode"].as_str().unwrap()
    );
    request(
        app,
        driver,
        "POST",
        &format!("{mission}/start"),
        json!({"expectedMissionVersion":1,"idempotencyKey":Uuid::new_v4()}),
        201,
    )
    .await;
    let pick = json!({"expectedMissionVersion":2,"idempotencyKey":Uuid::new_v4(),"palletCode":pallet,
        "verification":scan(&pallet,"NORD-RESERVE-C2-85-N1-P01"),"destinationVerification":scan(&pallet,&position)});
    request(
        app,
        driver,
        "POST",
        &format!("{mission}/ship-target"),
        pick,
        201,
    )
    .await;
    let load = json!({"expectedVersion":4,"idempotencyKey":Uuid::new_v4(),"verification":scan(&pallet,&position)});
    let loaded = request(app, driver, "POST", &format!("{line_path}/load"), load, 201).await;
    assert_eq!(loaded["allocations"][0]["state"], "LOADED");
    assert_eq!(loaded["shippedCount"], 0);
    request(
        app,
        admin,
        "POST",
        &format!("{path}/cancel"),
        json!({"expectedVersion":5,
        "idempotencyKey":Uuid::new_v4(),"reason":"Tentative après chargement"}),
        409,
    )
    .await;
    let mut start = json!({"expectedVersion":5,"idempotencyKey":Uuid::new_v4(),"verifications":[scan(&pallet,&position)],
        "reason":"Départ du camion"});
    let departure = format!("{path}/depart");
    let mut wrong = start.clone();
    wrong["verifications"][0]["locationCode"] = json!("NORD-RESERVE-C2-85-N1-P01");
    request(app, driver, "POST", &departure, wrong, 409).await;
    // Un changement de règle au dernier instant exige une nouvelle décision.
    settings["expectedVersion"] = json!(1);
    settings["idempotencyKey"] = json!(Uuid::new_v4());
    request(app, admin, "POST", policy, settings, 201).await;
    assert_eq!(
        request(app, driver, "POST", &departure, start.clone(), 409).await["code"],
        "ORDER_POLICY_CHANGED"
    );
    request(app,admin,"POST",&format!("{path}/approve"),json!({"expectedVersion":5,"idempotencyKey":Uuid::new_v4(),
        "consent":{"policyVersion":2,"unrequestedReason":"Film confirmé à nouveau"},"reason":"Nouvelle lecture du bon"}),201).await;
    start["expectedVersion"] = json!(6);
    start["idempotencyKey"] = json!(Uuid::new_v4());
    let end = request(app, driver, "POST", &departure, start.clone(), 201).await;
    assert_eq!(
        request(app, driver, "POST", &departure, start, 201).await,
        end
    );
    assert_eq!(end["status"], "CLOSED");
    assert_eq!(end["lines"][0]["shippedQuantity"], "152");
    let proof=sqlx::query_as::<_,(i64,i64,bool)>("SELECT count(*) FILTER(WHERE m.kind='LOAD'),
        count(*) FILTER(WHERE m.kind='SHIP'),bool_and(q.reserved_for_id IS NULL AND p.receiving_position_id IS NULL AND p.status='SHIPPED')
        FROM public.movements m JOIN public.pallets p ON p.id=m.pallet_id CROSS JOIN public.receiving_positions q
        WHERE p.code=$1 AND q.code=$2").bind(&pallet).bind(&position).fetch_one(db).await.unwrap();
    assert_eq!(proof, (1, 1, true));
}
