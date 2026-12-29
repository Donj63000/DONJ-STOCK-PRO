//! Je vérifie les caractéristiques depuis les routes de l'éditeur et les écrans
//! de lecture. La palette affectée a été créée par le scénario de réception.
//! Les refus et les rejeux ne doivent jamais ajouter une seconde palette.
use super::{Session, call};
use axum::Router;
use serde_json::{Value, json};
use sqlx::PgPool;
use uuid::Uuid;

const ROOT: &str = "/pallet-characteristics";
const ADDRESS: &str = "DEPOT-RESERVE-A1-01-N1-P04";

/// Une réponse refusée doit toujours expliquer le problème sans écriture partielle.
async fn request(
    app: &Router,
    session: &Session,
    method: &str,
    url: &str,
    body: Value,
    expected: u16,
) -> Value {
    let (status, result, _) = call(app, method, url, Some(session), body).await;
    assert_eq!(status, expected, "{method} {url} {result}");
    result
}

/// Le profil de lecture peut reconnaître les caractéristiques historiques.
/// L'édition, l'archivage et la restauration exigent les droits du responsable.
async fn access(app: &Router, admin: &Session, reader: &Session) {
    let unknown = format!("{ROOT}/{}", Uuid::new_v4());
    assert_eq!(call(app, "GET", ROOT, None, Value::Null).await.0, 401);
    for (method, path) in [
        ("POST", ROOT.to_owned()),
        ("PATCH", unknown.clone()),
        ("DELETE", unknown.clone()),
        ("POST", format!("{unknown}/restore")),
    ] {
        request(app, reader, method, &path, json!({}), 403).await;
    }
    let forged = Session {
        cookie: admin.cookie.clone(),
        csrf: "incorrect".into(),
    };
    request(app, &forged, "POST", ROOT, json!({"label":"Test"}), 403).await;
    for body in [
        json!({"label":""}),
        json!({"label":"A\nB"}),
        json!({"label":"A".repeat(81)}),
        json!({"label":"Valeur","actorId":Uuid::new_v4()}),
    ] {
        request(app, admin, "POST", ROOT, body, 400).await;
    }
    for query in ["q=a&q=b", "includeArchived=oui", "role=ADMIN"] {
        request(
            app,
            reader,
            "GET",
            &format!("{ROOT}?{query}"),
            Value::Null,
            400,
        )
        .await;
    }
    let missing = request(
        app,
        admin,
        "PATCH",
        &unknown,
        json!({"expectedVersion":1,"label":"Absente"}),
        404,
    )
    .await;
    assert_eq!(missing["code"], "CHARACTERISTIC_NOT_FOUND");
}

/// La version attendue n'autorise qu'une modification concurrente. Le nouveau
/// libellé conserve le lien historique et la normalisation refuse les doublons.
async fn rename_and_archive(app: &Router, admin: &Session, reader: &Session, url: &str) -> Value {
    let edit = json!({"label":" Fragile   5% ","expectedVersion":1});
    let (a, b) = tokio::join!(
        call(app, "PATCH", url, Some(admin), edit.clone()),
        call(app, "PATCH", url, Some(admin), edit.clone())
    );
    let (success, stale) = if a.0 == 200 { (a, b) } else { (b, a) };
    assert_eq!(success.0, 200, "{}", success.1);
    assert_eq!(success.1["characteristic"]["label"], "Fragile 5%");
    assert_eq!(success.1["characteristic"]["palletCount"], 1);
    assert_eq!(stale.0, 409);
    assert_eq!(stale.1["code"], "CHARACTERISTIC_VERSION_CONFLICT");
    let duplicate = request(app, admin, "POST", ROOT, json!({"label":"FRAGÎLE 5%"}), 409).await;
    assert_eq!(duplicate["code"], "CHARACTERISTIC_DUPLICATE");
    let percent = request(
        app,
        reader,
        "GET",
        &format!("{ROOT}?q=%25"),
        Value::Null,
        200,
    )
    .await;
    assert_eq!(percent["total"], 1);
    request(app, admin, "DELETE", url, json!({"expectedVersion":1}), 409).await;
    request(
        app,
        admin,
        "DELETE",
        url,
        json!({"expectedVersion":2,"reason":"x".repeat(241)}),
        400,
    )
    .await;
    let archived = request(
        app,
        admin,
        "DELETE",
        url,
        json!({"expectedVersion":2,"reason":"Série terminée"}),
        200,
    )
    .await;
    let value = &archived["characteristic"];
    assert_eq!(value["version"], 3);
    assert!(value["archivedAt"].is_string());
    assert_eq!(value["palletCount"], 1);
    let repeated = request(app, admin, "DELETE", url, json!({"expectedVersion":3}), 409).await;
    assert_eq!(repeated["code"], "CHARACTERISTIC_ARCHIVED");
    let active = request(
        app,
        reader,
        "GET",
        &format!("{ROOT}?q=fragile"),
        Value::Null,
        200,
    )
    .await;
    assert_eq!(active["total"], 0);
    let past = request(
        app,
        reader,
        "GET",
        &format!("{ROOT}?q=fragile&includeArchived=true"),
        Value::Null,
        200,
    )
    .await;
    assert_eq!(past["items"], json!([value]));
    value.clone()
}

/// L'écran de stock doit exiger toutes les caractéristiques demandées, la
/// carte et la fiche doivent conserver le même lien après archivage.
async fn projections(app: &Router, reader: &Session, archived: &Value, other: &str, code: &str) {
    let id = archived["id"].as_str().unwrap();
    let base = format!("/pallets?scopeMode=ALL_SITES&palletCharacteristicIds={id}");
    let list = request(
        app,
        reader,
        "GET",
        &format!("{base}&palletCharacteristicIds={other}"),
        Value::Null,
        200,
    )
    .await;
    assert_eq!(list["total"], 1);
    let missing = request(
        app,
        reader,
        "GET",
        &format!("{base}&palletCharacteristicIds={}", Uuid::new_v4()),
        Value::Null,
        200,
    )
    .await;
    assert_eq!(missing["total"], 0);
    request(
        app,
        reader,
        "GET",
        &format!("{base}&palletCharacteristicIds={id}"),
        Value::Null,
        400,
    )
    .await;
    let details = request(
        app,
        reader,
        "GET",
        &format!("/pallets/{code}"),
        Value::Null,
        200,
    )
    .await;
    let traits = &details["palletCharacteristics"];
    assert_eq!(&list["items"][0]["palletCharacteristics"], traits);
    let linked = traits
        .as_array()
        .unwrap()
        .iter()
        .find(|row| row["id"] == id)
        .unwrap();
    assert_eq!(linked["label"], archived["label"]);
    assert_eq!(linked["archivedAt"], archived["archivedAt"]);
    let map = request(
        app,
        reader,
        "GET",
        "/storage-locations/rack-map?siteCode=DEPOT&zoneCode=RESERVE&aisle=A1",
        Value::Null,
        200,
    )
    .await;
    let location = map["locations"]
        .as_array()
        .unwrap()
        .iter()
        .find(|row| row["code"] == ADDRESS)
        .unwrap();
    assert_eq!(&location["pallet"]["palletCharacteristics"], traits);
}

/// Un choix retiré reste visible dans une preuve de réception. Il ne peut
/// plus être affecté à une nouvelle palette, même sur une place encore libre.
async fn receipt(app: &Router, admin: &Session, db: &PgPool) -> String {
    let (mut original, proof) = sqlx::query_as::<_, (Value, Value)>(
        "SELECT request->'create',result FROM public.movements WHERE kind='CREATE'
         AND request->'create'->>'locationCode'=$1",
    )
    .bind(ADDRESS)
    .fetch_one(db)
    .await
    .unwrap();
    let replay = request(app, admin, "POST", "/pallets", original.clone(), 201).await;
    assert_eq!(replay, proof);
    original["locationCode"] = json!("DEPOT-RESERVE-A1-01-N2-P04");
    original["idempotencyKey"] = json!(Uuid::new_v4());
    let rejected = request(app, admin, "POST", "/pallets", original.clone(), 400).await;
    assert_eq!(rejected["code"], "INVALID_INPUT");
    assert_eq!(rejected["creationRejectedKey"], original["idempotencyKey"]);
    proof["pallet"]["code"].as_str().unwrap().to_owned()
}

/// Je provoque un conflit de restauration, puis je réactive la valeur initiale
/// après archivage du doublon. Le journal de l'identité initiale reste complet.
pub async fn check_characteristics(app: &Router, admin: &Session, reader: &Session, db: &PgPool) {
    access(app, admin, reader).await;
    let labels = request(
        app,
        reader,
        "GET",
        "/api/pallet-characteristics",
        Value::Null,
        200,
    )
    .await;
    let labels = labels["items"].as_array().unwrap();
    let find = |label: &str| {
        labels.iter().find(|item| item["label"] == label).unwrap()["id"]
            .as_str()
            .unwrap()
    };
    let id = find("Sensible");
    let other = find("À conserver");
    let url = format!("{ROOT}/{id}");
    let restore = format!("{url}/restore");
    let archived = rename_and_archive(app, admin, reader, &url).await;
    let code = receipt(app, admin, db).await;
    projections(app, reader, &archived, other, &code).await;
    let replacement = request(app, admin, "POST", ROOT, json!({"label":"Fragile 5%"}), 201).await;
    let duplicate = request(app, admin, "POST", &restore, json!({}), 409).await;
    assert_eq!(duplicate["code"], "CHARACTERISTIC_DUPLICATE");
    let second = format!(
        "{ROOT}/{}",
        replacement["characteristic"]["id"].as_str().unwrap()
    );
    request(
        app,
        admin,
        "DELETE",
        &second,
        json!({"expectedVersion":1}),
        200,
    )
    .await;
    let restored = request(
        app,
        admin,
        "POST",
        &restore,
        json!({"reason":"Retour en service"}),
        201,
    )
    .await;
    assert_eq!(restored["characteristic"]["version"], 4);
    assert_eq!(restored["characteristic"]["palletCount"], 1);
    assert!(restored["characteristic"]["archivedAt"].is_null());
    request(app, admin, "POST", &restore, json!({}), 400).await;
    let traces=sqlx::query_as::<_,(i64,i64,bool)>(
        "SELECT count(*),count(DISTINCT operation),bool_and(details->'after'->>'id'=subject_id::text)
         FROM public.audit_events a JOIN public.accounts u ON u.id=a.actor_id
         WHERE a.subject_id::text=$1 AND u.username='responsable'
            AND operation IN ('PALLET_CHARACTERISTIC_CREATED','PALLET_CHARACTERISTIC_UPDATED',
                'PALLET_CHARACTERISTIC_ARCHIVED','PALLET_CHARACTERISTIC_RESTORED')"
    ).bind(id).fetch_one(db).await.unwrap();
    assert_eq!(traces, (4, 4, true));
}
