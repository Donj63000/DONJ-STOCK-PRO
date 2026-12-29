//! Je réceptionne une palette entière sur une case de rack ou un quai identifié.
//! Les quantités, la position, le mouvement et l'audit sont enregistrés ensemble.
//! Après une coupure, le même opérateur retrouve la réponse initiale par son UUID.

mod dock;
use crate::{ApiError, auth};
use axum::{
    Extension, Json, Router,
    extract::{Path, rejection::JsonRejection},
    http::{HeaderMap, StatusCode},
    routing::{get, post},
};
use platform::Context;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sqlx::{PgConnection, Postgres, Transaction, types::chrono::NaiveDate};
use std::collections::HashSet;
use stock_application::movement::Refusal;
use stock_domain::{
    DimensionsMm, Mass, Pallet, PalletLine, Position, ScanKind, check_admission,
    check_loaded_height, parse_scan, validate_arrival,
};
use stock_postgres::physical::{grid, lock_racks};
use uuid::Uuid;

/// La même autorisation protège la création et la consultation du résultat perdu.
pub fn routes() -> Router {
    integration_routes().route("/receipts/{id}/pallets", post(receive_for_document))
}

/// Je limite le raccordement aux deux opérations prévues, sans ouvrir
/// les procédures de contrôle des bons de réception du quai.
pub(crate) fn integration_routes() -> Router {
    Router::new()
        .route("/pallets", post(receive))
        .route("/pallets/creation-intents/{key}", get(result))
}

/// La requête décrit uniquement l'intention. L'opérateur, le statut, le code
/// palette et les capacités physiques sont déterminés par le serveur.
#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Request {
    idempotency_key: Uuid,
    site_id: Option<Uuid>,
    zone_id: Option<Uuid>,
    location_code: String,
    gross_weight_kg: Option<String>,
    height_mm: Option<i32>,
    pallet_support_id: Uuid,
    storage_category_id: Option<Uuid>,
    #[serde(default)]
    pallet_characteristic_ids: Vec<Uuid>,
    receipt_id: Option<String>,
    expected_receipt_version: Option<i64>,
    items: Vec<Item>,
}

/// Une ligne ne donne jamais au client le choix de l'unité d'un produit connu.
#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Item {
    product_id: Uuid,
    quantity: String,
    net_weight_kg: Option<String>,
    lot_number: Option<String>,
    dlc: Option<String>,
}

/// Le poids net global reste inconnu tant qu'une seule pesée manque.
struct Checked {
    gross: Option<Mass>,
    height: Option<i32>,
    net: Option<Mass>,
    lines: Vec<PalletLine>,
    destination: Destination,
}

/// Une destination de quai transporte l'identifiant du document. Je ne lui
/// invente ni niveau ni profondeur.
enum Destination {
    Rack(Position),
    Dock(i64),
    // Cet état interne ne permet aucune écriture de palette.
    DockPreview,
}

/// Une réception et une correction doivent produire le même identifiant de lot
/// et refuser les mêmes dates impossibles, indépendamment du terminal.
pub(crate) fn normalize_lot(
    lot_number: &mut Option<String>,
    dlc: Option<&str>,
) -> Result<(), ApiError> {
    if let Some(lot) = lot_number {
        *lot = lot.trim().to_ascii_uppercase();
        if !(1..=64).contains(&lot.len())
            || !lot.as_bytes()[0].is_ascii_alphanumeric()
            || !lot
                .bytes()
                .all(|c| c.is_ascii_alphanumeric() || b"._/ -".contains(&c))
        {
            return Err(ApiError::Invalid);
        }
    }
    if let Some(value) = dlc {
        let date = value.parse::<NaiveDate>().map_err(|_| ApiError::Invalid)?;
        if value.len() != 10 || value.starts_with("0000") || date.to_string() != value {
            return Err(ApiError::Invalid);
        }
    }
    Ok(())
}

/// Une réception sans document exige des mesures complètes et un véritable rack.
fn validate(input: &mut Request) -> Result<Checked, ApiError> {
    validate_destination(input, false)
}

/// L'aperçu examine une position réelle sans inventer un bon de réception.
/// Seul un document existant et versionné donne le droit de déposer la palette.
fn validate_destination(input: &mut Request, preview: bool) -> Result<Checked, ApiError> {
    // POS peut aussi être le nom du site. Je distingue un quai d'une travée
    // par l'adresse complète, comme la douchette et la carte.
    let scan = parse_scan(&input.location_code).map_err(|_| ApiError::Invalid)?;
    let dock = scan.kind == ScanKind::Dock;
    let document_required = dock && !preview;
    if input.receipt_id.is_some() != document_required
        || input.expected_receipt_version.is_some() != document_required
        || (preview && !dock)
        || input.storage_category_id.is_some_and(|id| id.is_nil())
    {
        return Err(Refusal::Conflict(
            "RECEIPT_SCOPE_UNSUPPORTED",
            "Vérifiez le document de réception et l’adresse du quai.",
        )
        .into());
    }
    // Deux sélections identiques dans un ordre différent constituent la même intention.
    crate::characteristics::normalize_ids(&mut input.pallet_characteristic_ids)?;
    let destination = match (scan.kind, input.receipt_id.as_deref()) {
        (ScanKind::Location(position), None) => Destination::Rack(position),
        (ScanKind::Dock, None) if preview => Destination::DockPreview,
        (ScanKind::Dock, Some(raw)) if input.expected_receipt_version.is_some_and(|v| v > 0) => {
            Destination::Dock(dock::document_id(raw)?)
        }
        _ => return Err(ApiError::Invalid),
    };
    if input.pallet_support_id.is_nil()
        || scan.code != input.location_code
        || !(1..=20).contains(&input.items.len())
        || (input.zone_id.is_some() && input.site_id.is_none())
    {
        return Err(ApiError::Invalid);
    }
    let height = input.height_mm;
    let gross = input
        .gross_weight_kg
        .as_deref()
        .map(str::parse::<Mass>)
        .transpose()
        .map_err(|_| ApiError::Invalid)?;
    if height.is_some_and(|v| !(1..=10_000).contains(&v))
        || (!dock && (height.is_none() || gross.is_none()))
    {
        return Err(ApiError::Invalid);
    }
    let mut seen = HashSet::new();
    let mut lines = Vec::with_capacity(input.items.len());
    for item in &mut input.items {
        normalize_lot(&mut item.lot_number, item.dlc.as_deref())?;
        // Un lot d'un même produit ne peut pas porter deux dates différentes.
        // Sans lot, la date distingue deux lignes du même produit.
        let date_key = if item.lot_number.is_none() {
            item.dlc.clone()
        } else {
            None
        };
        if item.product_id.is_nil()
            || !seen.insert((item.product_id, item.lot_number.clone(), date_key))
        {
            return Err(ApiError::Invalid);
        }
        lines.push(PalletLine {
            quantity: item.quantity.parse().map_err(|_| ApiError::Invalid)?,
            net_mass: item
                .net_weight_kg
                .as_deref()
                .map(str::parse)
                .transpose()
                .map_err(|_| ApiError::Invalid)?,
        });
    }
    let net = validate_arrival(&lines, gross).map_err(|_| ApiError::Invalid)?;
    Ok(Checked {
        gross,
        height,
        net,
        lines,
        destination,
    })
}

/// Le contrôle du gabarit reste identique pour une saisie et pour un fichier.
async fn support(
    db: &mut PgConnection,
    input: &Request,
    checked: &Checked,
) -> Result<(String, i32, i32), ApiError> {
    // Le premier usage peut verrouiller les dimensions. Je prends le verrou
    // d'écriture dès la lecture pour ne jamais convertir deux verrous partagés.
    let (label, width, depth, support_height, active) =
        sqlx::query_as::<_, (String, i32, i32, Option<i32>, bool)>(
            "SELECT label,width_mm,depth_mm,height_mm,archived_at IS NULL
         FROM public.pallet_supports WHERE id=$1 FOR UPDATE",
        )
        .bind(input.pallet_support_id)
        .fetch_optional(&mut *db)
        .await?
        .ok_or(ApiError::Missing("PALLET_SUPPORT_NOT_FOUND"))?;
    if !active {
        return Err(ApiError::Conflict(
            "CATALOGUE_ARCHIVED",
            "Ce support est archivé. Choisissez un support actif.",
        ));
    }
    // Même sur un quai sans limite de hauteur, une mesure connue doit
    // correspondre au minimum physique du support relu sous verrou.
    check_loaded_height(checked.height, support_height).map_err(Refusal::Physical)?;
    Ok((label, width, depth))
}

/// La phase de lecture contrôle le lieu, les mesures et le catalogue sans
/// réserver de numéro. À la confirmation, je repasse par la réception réelle,
/// avec le bon du lot. La transaction appartient toujours au lot complet.
pub(crate) async fn opening_stock(
    db: &mut PgConnection,
    actor: Uuid,
    raw: Value,
    preview: bool,
) -> Result<Value, ApiError> {
    let mut input: Request = serde_json::from_value(raw).map_err(|_| ApiError::Invalid)?;
    let checked = validate_destination(&mut input, preview)?;
    if matches!(checked.destination, Destination::Rack(_)) {
        return Err(ApiError::Invalid);
    }
    if preview {
        let site = input.site_id.ok_or(ApiError::Invalid)?;
        crate::catalogue::storage_category(db, input.storage_category_id, true).await?;
        dock::check_position(db, &input, &checked, site).await?;
        support(db, &input, &checked).await?;
        let items = catalogue(db, &input, &checked, None).await?;
        return Ok(json!({"items":items}));
    }
    store(db, actor, &input, &checked, &json!({"create":input})).await
}

/// Je relis les dimensions du support et la grille après le même verrou que pour
/// les déplacements. Un autre cariste peut avoir occupé la case entre les deux lectures.
async fn admit(
    db: &mut PgConnection,
    input: &Request,
    checked: &Checked,
) -> Result<(Option<Uuid>, Option<i64>, String, i32, i32), ApiError> {
    let (location, quay) = match checked.destination {
        Destination::DockPreview => return Err(ApiError::Invalid),
        Destination::Dock(id) => (None, Some(dock::admit(db, input, checked, id).await?)),
        Destination::Rack(position) => {
            let rack = sqlx::query_scalar::<_, i64>(
                "SELECT rack_id FROM public.locations WHERE code=$1 AND archived_at IS NULL",
            )
            .bind(&input.location_code)
            .fetch_optional(&mut *db)
            .await?
            .ok_or(ApiError::Missing("LOCATION_NOT_FOUND"))?;
            lock_racks(db, rack, rack).await?;
            let destination = sqlx::query_scalar::<_, Uuid>(
                "SELECT l.id FROM public.locations l JOIN public.racks r ON r.id=l.rack_id
         WHERE l.archived_at IS NULL AND r.archived_at IS NULL AND l.rack_id=$1 AND l.code=$2 AND l.level_no=$3 AND l.depth_no=$4
           AND (r.site_id=$5 OR ($5::uuid IS NULL AND (SELECT count(*) FROM public.sites)=1))
           AND ($6::uuid IS NULL OR r.zone_id=$6)",
            )
            .bind(rack)
            .bind(&input.location_code)
            .bind(i16::from(position.level))
            .bind(i16::from(position.depth))
            .bind(input.site_id)
            .bind(input.zone_id)
            .fetch_optional(&mut *db)
            .await?
            .ok_or(ApiError::Missing("LOCATION_NOT_FOUND"))?;
            (Some((destination, rack, position)), None)
        }
    };
    let (label, width, depth) = support(db, input, checked).await?;
    let Some((destination, rack, position)) = location else {
        return Ok((None, quay, label, width, depth));
    };
    let target = grid(db, rack).await?;
    let pallet = Pallet {
        id: None,
        gross_mass: checked.gross.ok_or(ApiError::Invalid)?,
        category_id: input.storage_category_id.map(|id| id.as_u128()),
        dimensions: DimensionsMm {
            width: width as u32,
            depth: depth as u32,
            height: checked.height.ok_or(ApiError::Invalid)? as u32,
        },
    };
    check_admission(&target.rack, &target.slots, position, &pallet).map_err(Refusal::from)?;
    Ok((Some(destination), None, label, width, depth))
}

/// Deux réceptions peuvent présenter les mêmes produits dans l'ordre inverse.
/// Je fixe d'abord les produits, puis les unités par identifiant croissant. Le
/// déclencheur du premier usage ne peut donc pas rencontrer une inversion de verrous.
pub(crate) async fn lock_catalogue(
    db: &mut PgConnection,
    products: &[Uuid],
) -> Result<(), ApiError> {
    for sql in [
        "SELECT archived_at IS NULL FROM public.products WHERE id=ANY($1::uuid[]) ORDER BY id FOR UPDATE",
        "SELECT archived_at IS NULL FROM public.quantity_units
         WHERE id IN (SELECT unit_id FROM public.products WHERE id=ANY($1::uuid[]))
         ORDER BY id FOR UPDATE",
    ] {
        let active = sqlx::query_scalar::<_, bool>(sql)
            .bind(products)
            .fetch_all(&mut *db)
            .await?;
        if active.contains(&false) {
            return Err(ApiError::Conflict(
                "CATALOGUE_ARCHIVED",
                "Un produit ou son unité est archivé. Choisissez des références actives.",
            ));
        }
    }
    Ok(())
}

/// Le produit est déjà verrouillé. La date ne peut être ajoutée qu'une fois,
/// sur un lot sain et avec la trace de l'auteur. Une prévisualisation reste
/// entièrement sans effet, même lorsque ce futur enrichissement est possible.
pub(crate) async fn add_batch_date(
    db: &mut PgConnection,
    actor: Uuid,
    reference: &str,
    lot: &str,
    date: &str,
) -> Result<(), ApiError> {
    let batch = sqlx::query_scalar::<_, Uuid>(
        "UPDATE public.product_batches SET dlc=$3::text::date,version=version+1
         WHERE reference=$1 AND lot_number=$2 AND dlc IS NULL AND quality_status='OK'
         RETURNING id",
    )
    .bind(reference)
    .bind(lot)
    .bind(date)
    .fetch_optional(&mut *db)
    .await?
    .ok_or(ApiError::Conflict(
        "BATCH_CONFLICT",
        "Relisez la date et l’état du lot.",
    ))?;
    crate::operations::audit(
        db,
        actor,
        "BATCH_DATE_ADDED",
        batch,
        json!({"productReference":reference,"lotNumber":lot,"dlc":date}),
    )
    .await
}

/// Les produits, leurs unités et leurs dates de lot proviennent du catalogue du serveur.
/// Je garde l'ordre du formulaire et charge toutes les lignes par une seule requête.
async fn catalogue(
    db: &mut PgConnection,
    input: &Request,
    checked: &Checked,
    actor: Option<Uuid>,
) -> Result<Vec<Value>, ApiError> {
    let products: Vec<_> = input.items.iter().map(|item| item.product_id).collect();
    lock_catalogue(db, &products).await?;
    let lots: Vec<_> = input
        .items
        .iter()
        .map(|item| item.lot_number.clone())
        .collect();
    let keys: Vec<_> = input
        .items
        .iter()
        .filter_map(|item| {
            item.lot_number
                .as_ref()
                .map(|lot| format!("{}/{}", item.product_id, lot))
        })
        .collect();
    if !keys.is_empty() {
        // Deux racks distincts peuvent recevoir simultanément le même lot.
        // Trier les verrous évite une attente circulaire entre deux palettes mixtes.
        sqlx::query(
            "SELECT pg_advisory_xact_lock(17430984,k)
            FROM (SELECT DISTINCT hashtext(v) k FROM unnest($1::text[]) t(v) ORDER BY k) locks",
        )
        .bind(keys)
        .execute(&mut *db)
        .await?;
    }
    let rows = sqlx::query_as::<_,(String,String,Uuid,String,Option<String>,Option<bool>,Value)>(
        "SELECT p.reference,p.name,u.id,u.label,b.dlc::text,b.quality_status='OK',
            jsonb_build_object('familyId',p.family_id,'familyLabel',f.label,'formatId',p.format_id,'formatLabel',t.label)
         FROM unnest($1::uuid[],$2::text[]) WITH ORDINALITY AS q(product,lot,ord)
         JOIN public.products p ON p.id=q.product JOIN public.quantity_units u ON u.id=p.unit_id
         LEFT JOIN public.catalogue_entries f ON f.id=p.family_id
         LEFT JOIN public.catalogue_entries t ON t.id=p.format_id
         LEFT JOIN public.product_batches b ON b.reference=p.reference AND b.lot_number=q.lot
         WHERE p.archived_at IS NULL AND u.archived_at IS NULL ORDER BY q.ord"
    ).bind(products).bind(lots).fetch_all(&mut *db).await?;
    if rows.len() != input.items.len() {
        return Err(ApiError::Missing("PRODUCT_NOT_FOUND"));
    }
    let mut items = Vec::with_capacity(rows.len());
    for ((item, line), (reference, name, unit_id, unit, first, allowed, properties)) in
        input.items.iter().zip(&checked.lines).zip(rows)
    {
        if allowed == Some(false) || (first.is_some() && item.dlc.is_some() && item.dlc != first) {
            return Err(Refusal::Conflict(
                "BATCH_CONFLICT",
                "Vérifiez la date et l’état du lot déjà enregistré.",
            )
            .into());
        }
        if allowed == Some(true)
            && first.is_none()
            && let (Some(actor), Some(lot), Some(date)) = (actor, &item.lot_number, &item.dlc)
        {
            add_batch_date(db, actor, &reference, lot, date).await?;
        }
        let date = item.dlc.as_ref().or(first.as_ref());
        items.push(
            json!({"productId":item.product_id,"productReference":reference,"productName":name,
            "familyId":properties["familyId"],"familyLabel":properties["familyLabel"],
            "formatId":properties["formatId"],"formatLabel":properties["formatLabel"],
            "quantity":line.quantity.to_string(),"netWeightKg":line.net_mass.map(|n|n.to_string()),
            "unitId":unit_id,"unitLabel":unit,"qualityStatus":"OK","lotNumber":item.lot_number,
            "batchLotNumber":item.lot_number,"dlc":date}),
        );
    }
    Ok(items)
}

/// Une séquence épuisée ne repart jamais au début. Le cariste doit savoir
/// que la réception a été refusée et prévenir le responsable de l'installation.
fn numbering_error(error: sqlx::Error) -> ApiError {
    if error
        .as_database_error()
        .and_then(|cause| cause.code())
        .as_deref()
        == Some("2200H")
    {
        return ApiError::Conflict(
            "PALLET_NUMBERS_EXHAUSTED",
            "Tous les numéros de palette sont utilisés. Prévenez votre administrateur.",
        );
    }
    error.into()
}

/// La séquence PostgreSQL attribue un code stable même sous charge. Un numéro
/// consommé par une transaction annulée ne doit jamais être réutilisé.
async fn store(
    db: &mut PgConnection,
    actor: Uuid,
    input: &Request,
    checked: &Checked,
    body: &Value,
) -> Result<Value, ApiError> {
    let category = crate::catalogue::storage_category(db, input.storage_category_id, true).await?;
    let (destination, quay, label, width, depth) = admit(db, input, checked).await?;
    let document = match checked.destination {
        Destination::DockPreview => return Err(ApiError::Invalid),
        Destination::Dock(id) => Some(id),
        Destination::Rack(_) => None,
    };
    let state = if quay.is_some() {
        "WAITING_CHECK"
    } else {
        "NONE"
    };
    let items = catalogue(db, input, checked, Some(actor)).await?;
    crate::characteristics::lock_active(db, &input.pallet_characteristic_ids).await?;
    let (id,code) = sqlx::query_as::<_,(Uuid,String)>(
        "INSERT INTO public.pallets(code,support_id,location_id,status,gross_g,width_mm,depth_mm,height_mm,receipt_id,receiving_position_id,receipt_state,category_id)
         VALUES(public.format_pallet_code(now(),nextval('public.pallet_code_seq')),
           $1,$2,'IN_STOCK',$3,$4,$5,$6,$7,$8,$9,$10) RETURNING id,code"
    ).bind(input.pallet_support_id).bind(destination).bind(checked.gross.map(|m|m.as_grams() as i64))
        .bind(width).bind(depth).bind(checked.height).bind(document).bind(quay).bind(state).bind(input.storage_category_id)
        .fetch_one(&mut *db).await.map_err(numbering_error)?;
    // Les décimales contrôlées restent exactes pendant la conversion en millièmes et grammes.
    sqlx::query("INSERT INTO public.pallet_lines(pallet_id,line_no,reference,unit_id,unit,quantity_milli,net_g,lot_number,dlc)
         SELECT $1,n::smallint,item->>'productReference',(item->>'unitId')::uuid,item->>'unitLabel',
            ((item->>'quantity')::numeric*1000)::bigint,((item->>'netWeightKg')::numeric*1000)::bigint,
            item->>'lotNumber',(item->>'dlc')::date
         FROM jsonb_array_elements($2::jsonb) WITH ORDINALITY AS lines(item,n)")
        .bind(id).bind(sqlx::types::Json(&items)).execute(&mut *db).await?;
    let characteristics =
        crate::characteristics::assign(db, id, actor, &input.pallet_characteristic_ids).await?;
    let movement = Uuid::new_v4();
    let audit = Uuid::new_v4();
    let first = &items[0];
    let result = json!({"movementId":movement,"auditLogId":audit,"pallet":{
        "id":id,"code":code,"status":"IN_STOCK","currentLocationCode":input.location_code,
        "palletSupportId":input.pallet_support_id,"palletSupportLabel":label,"palletCharacteristics":characteristics,
        "storageCategoryId":input.storage_category_id,"storageCategoryLabel":category,
        "grossWeightKg":checked.gross.map(|m|m.to_string()),"netWeightKg":checked.net.map(|n|n.to_string()),
        "receiptId":input.receipt_id,"receiptState":state,
        "heightMm":checked.height,"productId":first["productId"],"productName":first["productName"],
        "productReference":first["productReference"],"lotNumber":first["lotNumber"],"dlc":first["dlc"],
        "familyId":first["familyId"],"familyLabel":first["familyLabel"],
        "formatId":first["formatId"],"formatLabel":first["formatLabel"],
        "isMixed":items.len()>1,"items":items
    }});
    sqlx::query(
        "INSERT INTO public.movements(id,pallet_id,actor_id,to_id,kind,intention,request,result,to_position_id)
         VALUES($1,$2,$3,$4,'CREATE',$5,$6,$7,$8)",
    )
    .bind(movement)
    .bind(id)
    .bind(actor)
    .bind(destination)
    .bind(input.idempotency_key)
    .bind(body)
    .bind(&result)
    .bind(quay)
    .execute(&mut *db)
    .await?;
    sqlx::query("INSERT INTO public.audit_events(event_id,actor_id,operation,subject_id,details)
        VALUES($1,$2,'CREATE',$3,$4)")
        .bind(audit).bind(actor).bind(movement)
        .bind(json!({"palletCharacteristicIds":input.pallet_characteristic_ids,"palletCharacteristics":characteristics}))
        .execute(db).await?;
    Ok(result)
}

/// Le formulaire efface sa demande locale uniquement si le serveur confirme son UUID.
/// Je consomme ici la transaction avant tout COMMIT. Une interruption du ROLLBACK
/// ou une erreur technique laisse le résultat incertain et ne donne jamais cette preuve.
async fn reject_creation(
    tx: Transaction<'_, Postgres>,
    key: Uuid,
    error: ApiError,
) -> Result<(StatusCode, Json<Value>), ApiError> {
    tx.rollback().await?;
    // Je limite la preuve aux refus métier connus de la réception. Une future erreur
    // de clé, de session ou de connexion restera sans preuve par défaut.
    let (status, code, message) = match error {
        ApiError::Missing(
            code @ ("LOCATION_NOT_FOUND" | "PRODUCT_NOT_FOUND" | "PALLET_SUPPORT_NOT_FOUND"),
        ) => (
            StatusCode::NOT_FOUND,
            code,
            "Emplacement, produit ou support introuvable. Vérifiez la réception.",
        ),
        ApiError::Movement(Refusal::Conflict("BATCH_CONFLICT", message)) => {
            (StatusCode::CONFLICT, "BATCH_CONFLICT", message)
        }
        ApiError::Movement(Refusal::Conflict("RECEIPT_SCOPE_UNSUPPORTED", message)) => {
            (StatusCode::CONFLICT, "RECEIPT_SCOPE_UNSUPPORTED", message)
        }
        ApiError::Invalid => (
            StatusCode::BAD_REQUEST,
            "INVALID_INPUT",
            "Vérifiez les données saisies.",
        ),
        ApiError::Missing("RECEIPT_NOT_FOUND") => (
            StatusCode::NOT_FOUND,
            "RECEIPT_NOT_FOUND",
            "Le document de réception est introuvable.",
        ),
        ApiError::Conflict(
            code @ ("PALLET_NUMBERS_EXHAUSTED"
            | "CATALOGUE_ARCHIVED"
            | "STORAGE_CATEGORY_NOT_FOUND"
            | "PALLET_VERSION_CONFLICT"
            | "OPERATION_SCOPE_MISMATCH"
            | "LOCATION_ALREADY_OCCUPIED"
            | "LOCATION_UNAVAILABLE"),
            message,
        ) => (StatusCode::CONFLICT, code, message),
        ApiError::Access(StatusCode::BAD_REQUEST, "INVALID_INPUT", message) => {
            (StatusCode::BAD_REQUEST, "INVALID_INPUT", message)
        }
        ApiError::Movement(Refusal::Physical(reason)) => {
            let message = crate::error::physical_message(&reason);
            (StatusCode::CONFLICT, reason.code(), message)
        }
        other => return Err(other),
    };
    Ok((
        status,
        Json(json!({"code":code, "message":message, "creationRejectedKey":key})),
    ))
}

/// L'intention et la preuve de succès partagent le verrou des déplacements.
/// Un rejeu identique doit réussir même si la position a changé depuis la réception.
async fn receive(
    Extension(ctx): Extension<Context>,
    headers: HeaderMap,
    body: Result<Json<Request>, JsonRejection>,
) -> Result<(StatusCode, Json<Value>), ApiError> {
    let actor = auth::user(&ctx, &headers, true).await?;
    let input = body.map_err(|_| ApiError::Invalid)?.0;
    create(&ctx, actor, input).await
}

/// Le bon impose son site. Les deux formulaires passent ensuite par la même
/// transaction pour qu'une reprise sur un autre écran ne double pas le stock.
async fn receive_for_document(
    Extension(ctx): Extension<Context>,
    Path(raw): Path<String>,
    headers: HeaderMap,
    body: Result<Json<Request>, JsonRejection>,
) -> Result<(StatusCode, Json<Value>), ApiError> {
    let actor = auth::user(&ctx, &headers, true).await?;
    if !actor.roles.iter().any(|r| {
        matches!(
            r.as_str(),
            "ADMIN" | "STOCK_MANAGER" | "OPERATOR" | "FORKLIFT_DRIVER"
        )
    }) {
        return Err(ApiError::Forbidden);
    }
    let id = dock::document_id(&raw)?;
    let mut input = body.map_err(|_| ApiError::Invalid)?.0;
    if input.receipt_id.is_some() || input.site_id.is_some() {
        return Err(ApiError::Invalid);
    }
    input.receipt_id = Some(raw);
    // Un refus métier confirmé transporte un statut et la preuve d'annulation.
    // Je ne le remplace jamais par le bon inchangé assorti d'un faux succès.
    let outcome = create(&ctx, actor, input).await?;
    if outcome.0 != StatusCode::CREATED {
        return Ok(outcome);
    }
    let mut db = ctx.db.acquire().await?;
    Ok((
        StatusCode::CREATED,
        Json(crate::receipts::detail(&mut db, id).await?),
    ))
}

/// Je complète le site avant de comparer les intentions. Le document est
/// relu sous verrou au dépôt pour contrôler son état et sa version actuels.
async fn prepare_input(db: &mut PgConnection, input: &mut Request) -> Result<Checked, ApiError> {
    let checked = validate(input)?;
    if let Destination::Dock(id) = checked.destination
        && input.site_id.is_none()
    {
        input.site_id = Some(
            sqlx::query_scalar("SELECT site_id FROM public.receipts WHERE id=$1")
                .bind(id)
                .fetch_optional(db)
                .await?
                .ok_or(ApiError::Missing("RECEIPT_NOT_FOUND"))?,
        );
    }
    Ok(checked)
}

/// Une clé déjà enregistrée ne donne jamais une preuve de refus. Même un
/// formulaire devenu invalide ne doit pas faire oublier un succès antérieur.
async fn create(
    ctx: &Context,
    actor: auth::Actor,
    mut input: Request,
) -> Result<(StatusCode, Json<Value>), ApiError> {
    let key = input.idempotency_key;
    if key.get_version_num() != 4 {
        return Err(ApiError::Invalid);
    }
    let mut tx = ctx.db.begin().await?;
    crate::integrations::bind(&mut tx, actor.id).await?;
    sqlx::query("SELECT pg_advisory_xact_lock($1)")
        .bind((key.as_u128() >> 64) as i64)
        .execute(&mut *tx)
        .await?;
    let allowed = sqlx::query_scalar::<_, bool>(
        "SELECT EXISTS(SELECT 1 FROM public.accounts
        WHERE id=$1 AND active AND (roles && ARRAY['ADMIN','STOCK_MANAGER','OPERATOR']
            OR ($2 AND 'FORKLIFT_DRIVER'=ANY(roles))) FOR SHARE)",
    )
    .bind(actor.id)
    .bind(input.receipt_id.is_some())
    .fetch_one(&mut *tx)
    .await?;
    if !allowed {
        return Err(ApiError::Forbidden);
    }
    // La même clé protège la réception, l'inventaire et le déplacement.
    // Les transactions concurrentes sont déjà ordonnées par le verrou de la clé.
    if sqlx::query_scalar::<_, bool>(
        "SELECT EXISTS(SELECT FROM public.stock_confirmations WHERE intention=$1)
             OR EXISTS(SELECT FROM public.receipt_actions WHERE intention=$1)",
    )
    .bind(key)
    .fetch_one(&mut *tx)
    .await?
    {
        return Err(Refusal::Conflict(
            "IDEMPOTENCY_KEY_CONFLICT",
            "Cette confirmation appartient à une autre demande.",
        )
        .into());
    }
    let previous = sqlx::query_as::<_, (Uuid, Value, Value)>(
        "SELECT actor_id,request,result FROM public.movements WHERE intention=$1",
    )
    .bind(key)
    .fetch_optional(&mut *tx)
    .await?;
    // J'attends d'avoir la clé et les droits avant de valider le formulaire.
    // Seule une intention sans succès antérieur peut être libérée après refus.
    let checked = prepare_input(&mut tx, &mut input).await;
    let body = json!({"create":input});
    let response = match (previous, checked) {
        (_, Err(ApiError::Unavailable)) => return Err(ApiError::Unavailable),
        (Some((who, original, response)), Ok(_)) if who == actor.id && original == body => response,
        (Some(_), _) => {
            // Une autre demande a déjà abouti. Même un rollback certain de la
            // présente transaction ne prouve pas l'absence de ce succès antérieur.
            tx.rollback().await?;
            return Err(Refusal::Conflict(
                "IDEMPOTENCY_KEY_CONFLICT",
                "Cette confirmation appartient à une autre demande.",
            )
            .into());
        }
        (None, Err(error)) => return reject_creation(tx, key, error).await,
        (None, Ok(checked)) => match store(&mut tx, actor.id, &input, &checked, &body).await {
            Ok(response) => response,
            Err(error) => return reject_creation(tx, key, error).await,
        },
    };
    tx.commit().await?;
    Ok((StatusCode::CREATED, Json(response)))
}

/// Un opérateur ne reçoit jamais la preuve privée d'un autre collègue.
async fn result(
    Extension(ctx): Extension<Context>,
    Path(key): Path<Uuid>,
    headers: HeaderMap,
) -> Result<Json<Value>, ApiError> {
    let actor = auth::user(&ctx, &headers, false).await?;
    if !actor.roles.iter().any(|r| {
        matches!(
            r.as_str(),
            "ADMIN" | "STOCK_MANAGER" | "OPERATOR" | "FORKLIFT_DRIVER"
        )
    }) {
        return Err(ApiError::Forbidden);
    }
    if key.get_version_num() != 4 {
        return Err(ApiError::Invalid);
    }
    let result = sqlx::query_scalar::<_, Value>(
        "SELECT result FROM public.movements
        WHERE kind='CREATE' AND actor_id=$1 AND intention=$2 AND request ? 'create'
          AND ($3 OR request #>> '{create,receiptId}' IS NOT NULL)",
    )
    .bind(actor.id)
    .bind(key)
    .bind(
        actor
            .roles
            .iter()
            .any(|r| matches!(r.as_str(), "ADMIN" | "STOCK_MANAGER" | "OPERATOR")),
    )
    .fetch_optional(&ctx.db)
    .await?;
    Ok(Json(result.unwrap_or(Value::Null)))
}

#[cfg(test)]
mod tests {
    use super::*;

    /// La ligne de référence a une quantité précise sans poids net connu.
    fn example() -> Request {
        serde_json::from_value(json!({
            "idempotencyKey":Uuid::new_v4(),"locationCode":"DEPOT-RESERVE-A1-01-N1-P04",
            "palletSupportId":Uuid::new_v4(),"heightMm":1234,"grossWeightKg":"22.5",
            "items":[{"productId":Uuid::new_v4(),"quantity":"9.027","dlc":"2032-02-29"}]
        }))
        .unwrap()
    }

    /// La même entreprise POS peut avoir un rack et un quai. La travée
    /// exige une adresse complète et le quai un document avec sa version.
    #[test]
    fn site_called_pos_is_not_the_dock_prefix() {
        let mut input = example();
        input.location_code = "POS-KIT-S1-01-N1-P01".into();
        assert!(matches!(
            validate(&mut input).map(|selection| selection.destination),
            Ok(Destination::Rack(Position { level: 1, depth: 1 }))
        ));
        input.location_code = "POS-POS-KIT-Q1".into();
        assert!(validate(&mut input).is_err());
        input.receipt_id = Some("5".into());
        input.expected_receipt_version = Some(2);
        assert!(matches!(
            validate(&mut input).map(|selection| selection.destination),
            Ok(Destination::Dock(5))
        ));
        input.location_code = "POS-KIT-S1-01-N1-P01".into();
        assert!(validate(&mut input).is_err());
    }

    /// Une date valide sans lot est conservée sans inventer ni lot ni masse.
    #[test]
    fn separate_commercial_quantity_from_unknown_net_weight() {
        let mut input = example();
        let checked = validate(&mut input).ok().unwrap();
        assert_eq!(checked.lines[0].quantity.as_milli(), 9027);
        assert_eq!(checked.gross.unwrap().as_grams(), 22500);
        assert_eq!(checked.net, None);
        assert_eq!(input.items[0].lot_number, None);
        input.items[0].net_weight_kg = Some("22.501".into());
        assert!(validate(&mut input).is_err());
    }

    /// Je refuse une date impossible, une précision excessive et un doublon de lot
    /// même si le second code a été lu avec des espaces ou une casse différente.
    #[test]
    fn reject_invalid_or_ambiguous_contents() {
        let mut input = example();
        input.items[0].dlc = Some("2031-02-29".into());
        assert!(validate(&mut input).is_err());
        input.items[0].dlc = None;
        input.items[0].quantity = "0.0001".into();
        assert!(validate(&mut input).is_err());
        input.items[0].quantity = "1".into();
        input.items[0].lot_number = Some("lot-10".into());
        let mut second = example().items.remove(0);
        second.product_id = input.items[0].product_id;
        second.lot_number = Some(" LOT-10 ".into());
        input.items.push(second);
        assert!(validate(&mut input).is_err());
    }
}
