//! Je traverse le vrai éditeur sur un rack d'essai qui peut être démonté.
//! La réduction du plan ne doit ni effacer des adresses ni autoriser la
//! validation d'une étiquette qui correspondrait à une case disparue.
use super::{Session, call, inventory::request, racks, receive};
use axum::Router;
use serde_json::{Value, json};
use sqlx::PgPool;
use uuid::Uuid;

const URL: &str = "/racks/NORD-RESERVE-C2-75";

/// Les contrôles portent sur les versions, les identifiants immuables des
/// cases et leur disparition des outils du cariste pendant l'archivage.
pub(super) async fn check(
    app: &Router,
    db: &PgPool,
    owner: &PgPool,
    admin: &Session,
    reader: &Session,
) {
    let init = racks::request(75, 805_000);
    let response = request(app, admin, "POST", "/racks", init.clone(), 201).await;
    let original = &response["rack"]["locations"];
    let command =
        json!({"expectedVersion":1,"status":"MAINTENANCE","reason":"Travaux de l’allée C2"});
    request(app, reader, "PATCH", URL, command.clone(), 403).await;
    let state = request(app, admin, "PATCH", URL, command.clone(), 200).await;
    assert_eq!(state["rack"]["status"], "MAINTENANCE");
    assert_eq!(state["rack"]["locations"][0]["status"], "MAINTENANCE");
    assert_eq!(
        state["rack"]["measurementAttestation"],
        response["rack"]["measurementAttestation"]
    );
    request(app, admin, "PATCH", URL, command, 409).await;
    let slot = format!("{URL}/locations/NORD-RESERVE-C2-75-N2-P02");
    request(
        app,
        admin,
        "PATCH",
        &slot,
        json!({"expectedVersion":2,"reason":"Inspection du plancher","status":"BLOCKED"}),
        200,
    )
    .await;
    request(
        app,
        admin,
        "PATCH",
        URL,
        json!({"expectedVersion":3,"status":"AVAILABLE","reason":"Fin des travaux"}),
        200,
    )
    .await;
    let label = "/labels/locations/NORD-RESERVE-C2-75-N1-P02/print-jobs";
    request(app, admin, "POST", label, json!({}), 201).await;
    let resize =
        json!({"expectedVersion":4,"depths":1,"reason":"Suppression de la profondeur arrière"});
    let preview = request(
        app,
        admin,
        "POST",
        &format!("{URL}/preview"),
        resize.clone(),
        201,
    )
    .await;
    assert_eq!(preview["impact"]["locationsArchived"], 2);
    assert_eq!(preview["impact"]["labelsCancelled"], 1);
    let result = request(app, admin, "PATCH", URL, resize, 200).await;
    assert_eq!(result["rack"]["locations"][1]["id"], original[2]["id"]);
    assert_eq!(
        result["rack"]["archivedLocations"][1]["previousLocalStatus"],
        "BLOCKED"
    );
    assert_eq!(result["rack"]["totalLocations"], 2);
    assert_eq!(result["rack"]["measurementAttestation"], Value::Null);
    request(app, admin, "POST", label, json!({}), 404).await;
    assert_eq!(
        sqlx::query_scalar::<_, String>(
            "SELECT status FROM public.label_print_jobs
        WHERE target_code='NORD-RESERVE-C2-75-N1-P02'"
        )
        .fetch_one(db)
        .await
        .unwrap(),
        "CANCELLED"
    );
    let back = request(
        app,
        admin,
        "PATCH",
        URL,
        json!({"expectedVersion":5,"depths":2,
        "xOriginMm":805990,"reason":"Nouvelle implantation"}),
        200,
    )
    .await;
    for i in 0..4 {
        assert_eq!(back["rack"]["locations"][i]["id"], original[i]["id"]);
    }
    assert_eq!(back["rack"]["locations"][3]["localStatus"], "BLOCKED");
    assert_eq!(back["rack"]["locations"][0]["xMm"], 805990);
    let retire = json!({"reason":"Démontage physique de la travée","expectedVersion":6});
    let (a, b) = tokio::join!(
        call(app, "DELETE", URL, Some(admin), retire.clone()),
        call(app, "DELETE", URL, Some(admin), retire)
    );
    assert!(matches!((a.0, b.0), (200, 409) | (409, 200)), "{a:?} {b:?}");
    let hidden = request(app, reader, "GET", "/racks?q=C2-75", Value::Null, 200).await;
    assert_eq!(hidden["total"], 0);
    let shown = request(
        app,
        reader,
        "GET",
        "/racks?includeArchived=true&q=C2-75",
        Value::Null,
        200,
    )
    .await;
    assert_eq!(shown["total"], 1);
    let restore = format!("{URL}/restore");
    let reason = json!({"reason":"Retour après déplacement du voisin","expectedVersion":7});
    let resolved = format!("{slot}/resolve-archive");
    let clarification =
        json!({"expectedVersion":7,"localStatus":"MAINTENANCE","reason":"Relecture sur place"});
    request(app, admin, "POST", &resolved, clarification.clone(), 409).await;
    request(
        app,
        admin,
        "POST",
        "/racks",
        racks::request(76, 805_990),
        201,
    )
    .await;
    assert_eq!(
        request(app, admin, "POST", &restore, reason.clone(), 409).await["code"],
        "RACK_GEOMETRY_COLLISION"
    );
    request(
        app,
        admin,
        "DELETE",
        "/racks/NORD-RESERVE-C2-76",
        json!({"reason":"Fin de la démonstration"}),
        200,
    )
    .await;
    // Je simule un état antérieur inconnu sur la base de recette isolée.
    sqlx::query("UPDATE public.locations SET archive_origin='UNKNOWN' WHERE code='NORD-RESERVE-C2-75-N2-P02'")
        .execute(owner).await.unwrap();
    assert_eq!(
        request(app, admin, "POST", &restore, reason, 409).await["code"],
        "RACK_ARCHIVE_UNRESOLVED"
    );
    request(app, admin, "POST", &resolved, clarification, 201).await;
    let active = request(
        app,
        admin,
        "POST",
        &restore,
        json!({"reason":"Remise en service","expectedVersion":8}),
        201,
    )
    .await;
    assert_eq!(active["rack"]["totalLocations"], 4);
    assert_eq!(active["rack"]["locations"][3]["localStatus"], "MAINTENANCE");
    assert_eq!(active["rack"]["locations"][3]["id"], original[3]["id"]);
    assert_eq!(active["rack"]["measurementAttestation"], Value::Null);
    let events = request(app, admin, "GET", &format!("{URL}/audit"), Value::Null, 200).await;
    assert_eq!(events["entries"].as_array().unwrap().len(), 9);
    compete(app, db, admin).await;
}

/// Le cariste et le responsable s'engagent en même temps. Quel que soit
/// le gagnant il ne doit jamais exister de stock dans une archive.
async fn compete(app: &Router, db: &PgPool, admin: &Session) {
    let mut created = racks::request(77, 900_000);
    created["accessMode"] = json!("FREE");
    request(app, admin, "POST", "/racks", created, 201).await;
    let mut input = receive::request(db).await;
    let (site, zone) = sqlx::query_as::<_, (Uuid, Uuid)>(
        "SELECT site_id,zone_id FROM public.racks WHERE code='NORD-RESERVE-C2-77'",
    )
    .fetch_one(db)
    .await
    .unwrap();
    input["siteId"] = json!(site);
    input["zoneId"] = json!(zone);
    input["locationCode"] = json!("NORD-RESERVE-C2-77-N1-P01");
    let url = "/racks/NORD-RESERVE-C2-77";
    let retire = json!({"reason":"Démontage du rack en fin de poste","expectedVersion":1});
    let (a, b) = tokio::join!(
        call(app, "POST", "/pallets", Some(admin), input),
        call(app, "DELETE", url, Some(admin), retire)
    );
    assert!(
        matches!((a.0, b.0), (201, 409) | (404 | 409, 200)),
        "{} {} {} {}",
        a.0,
        a.1,
        b.0,
        b.1
    );
    let orphan:bool=sqlx::query_scalar("SELECT EXISTS(SELECT FROM public.pallets p JOIN public.locations l ON l.id=p.location_id
        JOIN public.racks r ON r.id=l.rack_id WHERE r.archived_at IS NOT NULL OR l.archived_at IS NOT NULL)").fetch_one(db).await.unwrap();
    assert!(!orphan);
    let retire = json!({"reason":"Contrôle de la travée chargée"});
    assert_eq!(
        request(
            app,
            admin,
            "DELETE",
            "/racks/DEPOT-RESERVE-B1-01",
            retire,
            409
        )
        .await["code"],
        "RACK_OCCUPIED"
    );
}
