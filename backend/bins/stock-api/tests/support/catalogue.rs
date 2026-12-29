//! Je traverse le routeur et le compte PostgreSQL de l'application. Les données
//! créées ici n'existent que dans la base éphémère du scénario d'intégration.
use super::{Session, call};
use axum::Router;
use serde_json::{Value, json};
use sqlx::PgPool;
use uuid::Uuid;

const ENTRIES: &str = "/api/catalogue/entries";
const PRODUCTS: &str = "/api/catalogue/products";

/// L'identifiant communiqué au navigateur doit désigner la bonne création,
/// par le responsable connecté, avec toutes les valeurs qui ont été acceptées.
async fn check_audit(db: &PgPool, response: &Value, field: &str, operation: &str) {
    let existing: bool = sqlx::query_scalar(
        "SELECT EXISTS(SELECT FROM public.audit_events a JOIN public.accounts u ON u.id=a.actor_id
         WHERE u.username='responsable' AND a.event_id::text=$1 AND a.operation=$2
         AND a.subject_id::text=$3 AND a.details->'after'=$4::jsonb)",
    )
    .bind(response["auditLogId"].as_str().unwrap())
    .bind(operation)
    .bind(response[field]["id"].as_str().unwrap())
    .bind(&response[field])
    .fetch_one(db)
    .await
    .unwrap();
    assert!(existing);
}

/// Un lecteur peut consulter le catalogue actif. Une session absente, un rôle
/// insuffisant ou un jeton de formulaire erroné ne doivent rien laisser écrire.
async fn check_access(app: &Router, admin: &Session, reader: &Session) {
    let forged = Session {
        cookie: admin.cookie.clone(),
        csrf: "incorrect".into(),
    };
    for path in [ENTRIES, PRODUCTS] {
        assert_eq!(call(app, "GET", path, None, Value::Null).await.0, 401);
        assert_eq!(
            call(app, "POST", path, Some(reader), json!({})).await.0,
            403
        );
        assert_eq!(
            call(app, "POST", path, Some(&forged), json!({})).await.0,
            403
        );
        let archives = format!("{path}?includeArchived=true");
        assert_eq!(
            call(app, "GET", &archives, Some(reader), Value::Null)
                .await
                .0,
            403
        );
        let all = call(app, "GET", &archives, Some(admin), Value::Null).await;
        assert_eq!(all.0, 200, "{}", all.1);
        assert_eq!(all.1["page"], 1);
        assert_eq!(all.1["pageSize"], 50);
    }
    for filter in [
        "page=0",
        "page=1000001",
        "pageSize=101",
        "q=%20",
        "q=a&q=b",
        "includeArchived=1",
        "unknown=1",
        "kind=UNIT",
    ] {
        let path = format!("{PRODUCTS}?{filter}");
        assert_eq!(
            call(app, "GET", &path, Some(reader), Value::Null).await.0,
            400,
            "{filter}"
        );
    }
}

/// Une empreinte incomplète ou une dimension attachée à une unité serait
/// ambiguë lors de la réception. Le serveur doit aussi refuser les champs privés.
async fn reject_invalid_entries(app: &Router, admin: &Session) {
    for input in [
        json!({"kind":"UNIT","label":" "}),
        json!({"kind":"UNIT","label":"a".repeat(65)}),
        json!({"kind":"UNIT","label":"Lot","heightMm":1}),
        json!({"kind":"UNIT","label":"Lot","actorId":Uuid::new_v4()}),
        json!({"kind":"FAMILY","label":"Famille","depthMm":2}),
        json!({"kind":"UNKNOWN","label":"Famille"}),
        json!({"kind":"SUPPORT","label":"Base","widthMm":500}),
        json!({"kind":"SUPPORT","label":"Base","widthMm":0,"depthMm":100}),
        json!({"kind":"SUPPORT","label":"Base","widthMm":500,"depthMm":100,"heightMm":10001}),
    ] {
        assert_eq!(call(app, "POST", ENTRIES, Some(admin), input).await.0, 400);
    }
}

/// Deux libellés visuellement équivalents, même avec des accents décomposés,
/// ne doivent jamais attribuer deux identités à la même unité.
async fn create_unit(app: &Router, admin: &Session, db: &PgPool) -> Value {
    let first = json!({"kind":"UNIT","label":" Série  étalon "});
    let other = json!({"kind":"UNIT","label":"SERIE E\u{301}TALON"});
    let (a, b) = tokio::join!(
        call(app, "POST", ENTRIES, Some(admin), first),
        call(app, "POST", ENTRIES, Some(admin), other)
    );
    let (ok, duplicate) = if a.0 == 201 { (a, b) } else { (b, a) };
    assert_eq!(ok.0, 201, "{}", ok.1);
    assert_eq!(duplicate.0, 409, "{}", duplicate.1);
    assert_eq!(ok.1["entry"]["kind"], "UNIT");
    assert!(ok.1["entry"]["heightMm"].is_null());
    check_audit(db, &ok.1, "entry", "CATALOGUE_ENTRY_CREATED").await;
    ok.1["entry"].clone()
}

/// Je relis les dimensions réellement fournies. Le tri puis la pagination
/// s'appliquent à l'ensemble des référentiels, avant la projection de la page.
async fn check_supports(app: &Router, admin: &Session, reader: &Session, db: &PgPool) {
    let mut support =
        json!({"kind":"SUPPORT","label":"Socle étalon A","widthMm":600,"depthMm":900});
    let first = call(app, "POST", ENTRIES, Some(admin), support.clone()).await;
    assert_eq!(first.0, 201, "{}", first.1);
    assert!(first.1["entry"]["heightMm"].is_null());
    check_audit(db, &first.1, "entry", "CATALOGUE_ENTRY_CREATED").await;
    support["label"] = json!("SOCLE  ETALON A");
    support["heightMm"] = json!(120);
    assert_eq!(
        call(app, "POST", ENTRIES, Some(admin), support.clone())
            .await
            .0,
        409
    );
    support["label"] = json!("Socle étalon B");
    let second = call(app, "POST", ENTRIES, Some(admin), support).await;
    assert_eq!(second.0, 201, "{}", second.1);
    assert_eq!(second.1["entry"]["heightMm"], 120);
    check_audit(db, &second.1, "entry", "CATALOGUE_ENTRY_CREATED").await;
    for (number, expected) in [
        (1, json!([first.1["entry"]])),
        (2, json!([second.1["entry"]])),
        (3, json!([])),
    ] {
        let page = format!("{ENTRIES}?kind=SUPPORT&q=ETALON&pageSize=1&page={number}");
        let response = call(app, "GET", &page, Some(reader), Value::Null).await;
        assert_eq!(
            response.1,
            json!({"page":number,"pageSize":1,"total":2,"items":expected})
        );
    }
}

/// Un produit doit conserver la référence normalisée et l'identité de son unité.
/// Aucune tentative refusée ne doit ajouter de trace de création réussie.
pub async fn check_catalogue(app: &Router, admin: &Session, reader: &Session, db: &PgPool) {
    check_access(app, admin, reader).await;
    reject_invalid_entries(app, admin).await;
    let unit = create_unit(app, admin, db).await;
    check_supports(app, admin, reader, db).await;
    let units = format!("{ENTRIES}?kind=UNIT&q=etalon");
    let result = call(app, "GET", &units, Some(reader), Value::Null).await;
    assert_eq!(result.1["items"], json!([unit]));
    let mut input = json!({"reference":" ref_01 ","name":" Étalon 5% ","unitId":Uuid::new_v4()});
    assert_eq!(
        call(app, "POST", PRODUCTS, Some(admin), input.clone())
            .await
            .0,
        404
    );
    input["unitId"] = unit["id"].clone();
    for field in ["familyId", "formatId"] {
        let mut extra = input.clone();
        extra[field] = json!(Uuid::new_v4());
        assert_eq!(call(app, "POST", PRODUCTS, Some(admin), extra).await.0, 404);
        input[field] = Value::Null;
    }
    let ok = call(app, "POST", PRODUCTS, Some(admin), input.clone()).await;
    assert_eq!(ok.0, 201, "{}", ok.1);
    let product = &ok.1["product"];
    assert_eq!(product["reference"], "REF_01");
    assert_eq!(product["name"], "Étalon 5%");
    assert_eq!(product["unitId"], unit["id"]);
    assert_eq!(product["unitLabel"], unit["label"]);
    check_audit(db, &ok.1, "product", "PRODUCT_CREATED").await;
    input["reference"] = json!("REF_01");
    assert_eq!(call(app, "POST", PRODUCTS, Some(admin), input).await.0, 409);
    for search in ["ref_01", "%C3%A9talon", "%25"] {
        let page = format!("{PRODUCTS}?q={search}");
        let result = call(app, "GET", &page, Some(reader), Value::Null).await;
        assert_eq!(result.1["items"], json!([product]));
        assert_eq!(result.1["total"], 1);
    }
    let count: i64 = sqlx::query_scalar(
        "SELECT count(*) FROM public.audit_events WHERE operation IN ('CATALOGUE_ENTRY_CREATED','PRODUCT_CREATED')"
    ).fetch_one(db).await.unwrap();
    assert_eq!(count, 4);
    check_edits(app, admin, reader, db, product).await;
    check_locks(app, admin, db, &unit).await;
}

/// Le résultat des mutations permet de vérifier ensuite le même identifiant dans
/// l'historique et dans les listes visibles par les équipes.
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

/// Je crée une propriété dans l'installation de recette en passant par les droits
/// ordinaires du responsable et en relisant la valeur renvoyée au navigateur.
async fn property(app: &Router, admin: &Session, kind: &str, label: &str) -> Value {
    let result = request(
        app,
        admin,
        "POST",
        ENTRIES,
        json!({"kind":kind,"label":label}),
        201,
    )
    .await;
    let entry = &result["entry"];
    let page = request(
        app,
        admin,
        "GET",
        &format!("{ENTRIES}?kind={kind}"),
        Value::Null,
        200,
    )
    .await;
    assert!(page["items"].as_array().unwrap().contains(entry));
    entry.clone()
}

/// La nouvelle fiche ne doit pas écraser la modification du poste qui a gagné.
/// L'archive conserve le motif et les anciennes valeurs, et garde sa propre identité
/// même si le libellé est réutilisé avant la restauration.
async fn check_edits(
    app: &Router,
    admin: &Session,
    reader: &Session,
    db: &PgPool,
    product: &Value,
) {
    let family = property(app, admin, "FAMILY", "Bobinage").await;
    let format = property(app, admin, "FORMAT", "Standard").await;
    let category = property(app, admin, "STORAGE_CATEGORY", "Standard").await;
    let url = format!("{ENTRIES}/{}", family["id"].as_str().unwrap());
    let patch = json!({"label":"Bobines","expectedVersion":1});
    request(app, reader, "PATCH", &url, patch.clone(), 403).await;
    request(
        app,
        admin,
        "PATCH",
        &url,
        json!({"label":"Altération","kind":"UNIT","expectedVersion":1}),
        400,
    )
    .await;
    let (a, b) = tokio::join!(
        call(app, "PATCH", &url, Some(admin), patch.clone()),
        call(app, "PATCH", &url, Some(admin), patch.clone())
    );
    let (ok, stale) = if a.0 == 200 { (a, b) } else { (b, a) };
    assert_eq!(ok.0, 200, "{}", ok.1);
    assert_eq!(ok.1["entry"]["version"], 2);
    assert_eq!(stale.0, 409);
    check_audit(db, &ok.1, "entry", "CATALOGUE_ENTRY_UPDATED").await;
    let target = format!("{PRODUCTS}/{}", product["id"].as_str().unwrap());
    let mut edit = json!({"reference":"ref_02","name":"Enrouleur","unitId":product["unitId"],
        "familyId":category["id"],"formatId":format["id"],"expectedVersion":1});
    request(app, admin, "PATCH", &target, edit.clone(), 409).await;
    edit["familyId"] = family["id"].clone();
    let changed = request(app, admin, "PATCH", &target, edit.clone(), 200).await;
    assert_eq!(changed["product"]["familyLabel"], "Bobines");
    assert_eq!(changed["product"]["formatLabel"], "Standard");
    assert_eq!(changed["product"]["version"], 2);
    check_audit(db, &changed, "product", "PRODUCT_UPDATED").await;
    request(app, admin, "PATCH", &target, edit.clone(), 409).await;

    let archive = format!("{url}/archive");
    let reason = json!({"reason":"Arrêt de la gamme","expectedVersion":2});
    request(app, reader, "POST", &archive, reason.clone(), 403).await;
    request(
        app,
        admin,
        "POST",
        &archive,
        json!({"reason":" ","expectedVersion":2}),
        400,
    )
    .await;
    let archived = request(app, admin, "POST", &archive, reason.clone(), 201).await;
    assert!(archived["entry"]["archivedAt"].is_string());
    let active = request(
        app,
        reader,
        "GET",
        &format!("{ENTRIES}?kind=FAMILY&q=bobines"),
        Value::Null,
        200,
    )
    .await;
    assert_eq!(active["total"], 0);
    let history = request(
        app,
        admin,
        "GET",
        &format!("{ENTRIES}?kind=FAMILY&q=bobines&includeArchived=true"),
        Value::Null,
        200,
    )
    .await;
    assert_eq!(history["items"], json!([archived["entry"]]));
    let details:Value=sqlx::query_scalar("SELECT details FROM public.audit_events WHERE event_id::text=$1 AND operation='CATALOGUE_ARCHIVED'")
        .bind(archived["auditLogId"].as_str().unwrap()).fetch_one(db).await.unwrap();
    assert_eq!(
        details,
        json!({"before":ok.1["entry"],"after":archived["entry"],"reason":reason["reason"]})
    );
    request(
        app,
        admin,
        "PATCH",
        &url,
        json!({"label":"Non","expectedVersion":3}),
        409,
    )
    .await;
    let mut creation = edit.clone();
    creation.as_object_mut().unwrap().remove("expectedVersion");
    creation["reference"] = json!("REF_03");
    request(app, admin, "POST", PRODUCTS, creation.clone(), 409).await;
    let replacement = property(app, admin, "FAMILY", "BÔBINES").await;
    let restore = json!({"reason":"Retour en service","expectedVersion":3});
    request(
        app,
        admin,
        "POST",
        &format!("{url}/restore"),
        restore.clone(),
        409,
    )
    .await;
    let replacement_url = format!("{ENTRIES}/{}/archive", replacement["id"].as_str().unwrap());
    request(
        app,
        admin,
        "POST",
        &replacement_url,
        json!({"expectedVersion":1,"reason":"Doublon"}),
        201,
    )
    .await;
    let restored = request(
        app,
        admin,
        "POST",
        &format!("{url}/restore"),
        restore.clone(),
        201,
    )
    .await;
    assert_eq!(restored["entry"]["version"], 4);
    assert!(restored["entry"]["archivedAt"].is_null());
    let created = request(app, admin, "POST", PRODUCTS, creation, 201).await;
    assert_eq!(created["product"]["familyId"], family["id"]);
    assert_eq!(created["product"]["formatId"], format["id"]);

    let removed = request(
        app,
        admin,
        "POST",
        &format!("{target}/archive"),
        reason,
        201,
    )
    .await;
    let query = format!("{PRODUCTS}?q=ref_02");
    assert_eq!(
        request(app, reader, "GET", &query, Value::Null, 200).await["total"],
        0
    );
    let page = request(
        app,
        admin,
        "GET",
        &format!("{query}&includeArchived=true"),
        Value::Null,
        200,
    )
    .await;
    assert_eq!(page["items"], json!([removed["product"]]));
    let final_record = request(
        app,
        admin,
        "POST",
        &format!("{target}/restore"),
        restore,
        201,
    )
    .await;
    assert_eq!(final_record["product"]["version"], 4);
    check_audit(db, &final_record, "product", "CATALOGUE_RESTORED").await;
}

/// Les données d'essai ont déjà servi en stock. Une modification de l'unité
/// ou de la hauteur du support est interdite dans l'API et dans PostgreSQL.
async fn check_locks(app: &Router, admin: &Session, db: &PgPool, other_unit: &Value) {
    let page = request(
        app,
        admin,
        "GET",
        &format!("{PRODUCTS}?q=CARTON-40"),
        Value::Null,
        200,
    )
    .await;
    let item = &page["items"][0];
    assert!(item["unitLockedAt"].is_string());
    let url = format!("{PRODUCTS}/{}", item["id"].as_str().unwrap());
    let mut data = json!({"reference":"AUTRE","name":item["name"],"unitId":item["unitId"],"expectedVersion":item["version"]});
    request(app, admin, "PATCH", &url, data.clone(), 409).await;
    data["reference"] = item["reference"].clone();
    data["unitId"] = other_unit["id"].clone();
    request(app, admin, "PATCH", &url, data, 409).await;
    let url = format!("{ENTRIES}/{}", item["unitId"].as_str().unwrap());
    request(
        app,
        admin,
        "PATCH",
        &url,
        json!({"label":"Autre unité","expectedVersion":1}),
        409,
    )
    .await;
    let id: Uuid =
        sqlx::query_scalar("SELECT support_id FROM public.pallets WHERE code='PAL-2026-000001'")
            .fetch_one(db)
            .await
            .unwrap();
    let support = request(
        app,
        admin,
        "GET",
        &format!("{ENTRIES}?kind=SUPPORT"),
        Value::Null,
        200,
    )
    .await;
    let support = support["items"]
        .as_array()
        .unwrap()
        .iter()
        .find(|row| row["id"] == json!(id))
        .unwrap();
    let details = json!({"label":support["label"],"widthMm":1200,"depthMm":800,"heightMm":101,"expectedVersion":support["version"]});
    request(
        app,
        admin,
        "PATCH",
        &format!("{ENTRIES}/{id}"),
        details,
        409,
    )
    .await;
    let blocked = sqlx::query("UPDATE public.pallet_supports SET height_mm=101 WHERE id=$1")
        .bind(id)
        .execute(db)
        .await
        .unwrap_err();
    assert_eq!(
        blocked.as_database_error().unwrap().code().as_deref(),
        Some("23514")
    );
    let forbidden =
        sqlx::query("UPDATE public.pallet_supports SET dimensions_locked_at=NULL WHERE id=$1")
            .bind(id)
            .execute(db)
            .await
            .unwrap_err();
    assert_eq!(
        forbidden.as_database_error().unwrap().code().as_deref(),
        Some("42501")
    );
}
