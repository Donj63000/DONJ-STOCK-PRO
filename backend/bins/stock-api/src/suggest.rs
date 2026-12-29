//! Je propose un emplacement pour une réception ou un déplacement dans le site demandé.
//! Les lectures se font sur la même photographie du stock, sans verrou de réservation.
//! Seule la confirmation contrôle à nouveau le stock et écrit le mouvement.

mod movement;
mod racks;

use crate::{ApiError, auth};
use axum::{
    Extension, Json, Router,
    extract::rejection::JsonRejection,
    http::{HeaderMap, StatusCode},
    routing::post,
};
use platform::Context;
use serde::Deserialize;
use serde_json::{Value, json};
use sqlx::{PgConnection, Postgres, Transaction, types::chrono::NaiveDate};
use std::collections::HashSet;
use stock_application::movement::Refusal;
use stock_domain::{
    AccessMode, DimensionsMm, Mass, Pallet, PalletLine, check_loaded_height,
    suggestions::{Item, Reason, Search, Suggestion},
    validate_composition,
};
use uuid::Uuid;

/// La plateforme installe aussi ces routes sous le préfixe public /api.
pub fn routes() -> Router {
    Router::new()
        .route("/pallets/putaway-suggestions", post(suggest))
        .route("/pallets/{code}/move-suggestions", post(movement::suggest))
}

/// Je limite la requête aux attributs du formulaire de rangement, sans identité d'opérateur.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Request {
    site_id: Option<Uuid>,
    zone_id: Option<Uuid>,
    gross_weight_kg: String,
    height_mm: u32,
    pallet_support_id: Uuid,
    storage_category_id: Option<Uuid>,
    items: Vec<Line>,
    limit: Option<usize>,
}

/// Les unités et les dimensions sont lues en base. Le navigateur fournit les mesures de la palette.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Line {
    product_id: Uuid,
    quantity: String,
    net_weight_kg: Option<String>,
    lot_number: Option<String>,
    dlc: Option<String>,
}

/// Je garde les références résolues pendant tout le classement, même lorsque les racks
/// sont lus en plusieurs lots. La date effective est exprimée en jours depuis le 01/01/1970.
struct Resolved {
    product: String,
    lot: Option<String>,
    day: Option<i32>,
}

impl Resolved {
    /// Les lignes des autres palettes et celles de la demande partagent le même référentiel.
    fn item(&self) -> Item<'_> {
        Item {
            product: &self.product,
            lot: self.lot.as_deref(),
            dlc_day: self.day,
        }
    }
}

/// Je contrôle les mêmes bornes de saisie que la réception directe avant tout calcul.
/// Deux lignes sans lot peuvent être distinguées par leur date, sans créer de lot fictif.
fn validate(input: &mut Request) -> Result<Mass, ApiError> {
    if input.storage_category_id.is_some_and(|id| id.is_nil()) {
        return Err(ApiError::Invalid);
    }
    if input.pallet_support_id.is_nil()
        || !(1..=10_000).contains(&input.height_mm)
        || !(1..=20).contains(&input.items.len())
        || input.limit == Some(0)
        || input.site_id.is_some_and(|id| id.is_nil())
        || input
            .zone_id
            .is_some_and(|id| id.is_nil() || input.site_id.is_none())
    {
        return Err(ApiError::Invalid);
    }
    let gross = input
        .gross_weight_kg
        .parse()
        .map_err(|_| ApiError::Invalid)?;
    let mut keys = HashSet::new();
    let mut composition = Vec::with_capacity(input.items.len());
    for line in &mut input.items {
        if let Some(lot) = &mut line.lot_number {
            *lot = lot.trim().to_ascii_uppercase();
            if !(1..=64).contains(&lot.len())
                || !lot.as_bytes()[0].is_ascii_alphanumeric()
                || !lot
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b"._/ -".contains(&b))
            {
                return Err(ApiError::Invalid);
            }
        }
        if let Some(raw) = &line.dlc {
            let date: NaiveDate = raw.parse().map_err(|_| ApiError::Invalid)?;
            if raw.len() != 10 || raw.starts_with("0000") || date.to_string() != *raw {
                return Err(ApiError::Invalid);
            }
        }
        let date_key = if line.lot_number.is_none() {
            line.dlc.as_deref()
        } else {
            None
        };
        if line.product_id.is_nil()
            || !keys.insert((line.product_id, line.lot_number.as_deref(), date_key))
        {
            return Err(ApiError::Invalid);
        }
        composition.push(PalletLine {
            quantity: line.quantity.parse().map_err(|_| ApiError::Invalid)?,
            net_mass: line
                .net_weight_kg
                .as_deref()
                .map(str::parse)
                .transpose()
                .map_err(|_| ApiError::Invalid)?,
        });
    }
    validate_composition(&composition, gross).map_err(|_| ApiError::Invalid)?;
    Ok(gross)
}

/// Sans site explicite, je n'accepte qu'une installation dont le site est unique.
/// Un identifiant de zone ne peut jamais déplacer la recherche vers un autre site.
async fn scope(
    db: &mut PgConnection,
    site: Option<Uuid>,
    zone: Option<Uuid>,
) -> Result<Uuid, ApiError> {
    let selected = sqlx::query_scalar::<_, Uuid>(
        "SELECT id FROM public.sites WHERE ($1::uuid IS NULL OR id=$1)
         AND ($2::uuid IS NULL OR EXISTS (SELECT FROM public.zones WHERE site_id=sites.id AND id=$2))
         LIMIT 2"
    ).bind(site).bind(zone).fetch_all(db).await?;
    match selected.as_slice() {
        [id] => Ok(*id),
        [] => Err(ApiError::Missing("OPERATION_SCOPE_NOT_FOUND")),
        _ => Err(ApiError::Conflict(
            "OPERATION_SCOPE_REQUIRED",
            "Choisissez le site avant de rechercher une place.",
        )),
    }
}

/// Je rapproche les produits et les lots en un seul aller-retour. Une contradiction de
/// date ou une qualité bloquée interdit de présenter une place que la réception refuserait.
async fn catalogue(db: &mut PgConnection, lines: &[Line]) -> Result<Vec<Resolved>, ApiError> {
    let products: Vec<_> = lines.iter().map(|line| line.product_id).collect();
    let lots: Vec<_> = lines.iter().map(|line| line.lot_number.clone()).collect();
    let rows = sqlx::query_as::<_, (String, i64, Option<NaiveDate>, Option<NaiveDate>, Option<bool>)>(
        "SELECT p.reference, count(l.pallet_id), min(l.dlc), max(l.dlc), bool_and(l.quality_status='OK')
         FROM unnest($1::uuid[], $2::text[]) WITH ORDINALITY AS q(product,lot,ord)
         JOIN public.products p ON p.id=q.product AND p.archived_at IS NULL
         JOIN public.quantity_units u ON u.id=p.unit_id AND u.archived_at IS NULL
         LEFT JOIN public.stock_contents l ON l.reference=p.reference AND l.lot_number=q.lot
         GROUP BY q.ord,p.reference ORDER BY q.ord"
    ).bind(products).bind(lots).fetch_all(db).await?;
    if rows.len() != lines.len() {
        return Err(ApiError::Missing("PRODUCT_NOT_FOUND"));
    }
    let mut resolved = Vec::with_capacity(rows.len());
    for (input, (product, count, first, last, allowed)) in lines.iter().zip(rows) {
        let date = input
            .dlc
            .as_deref()
            .map(str::parse::<NaiveDate>)
            .transpose()
            .map_err(|_| ApiError::Invalid)?;
        if count > 0
            && (allowed != Some(true) || first != last || (date.is_some() && date != first))
        {
            return Err(ApiError::Conflict(
                "BATCH_CONFLICT",
                "Vérifiez la date et l’état du lot déjà enregistré.",
            ));
        }
        resolved.push(Resolved {
            product,
            lot: input.lot_number.clone(),
            day: date.or(first).map(|d| d.to_epoch_days()),
        });
    }
    Ok(resolved)
}

/// Je restitue les explications du classement sans exposer les identifiants physiques internes.
fn response_item(suggestion: Suggestion) -> Value {
    let reason = match suggestion.reason {
        Reason::SameLot => {
            "Une palette du même produit et du même lot se trouve déjà dans ce rack."
        }
        Reason::SameProduct => "Ce rack contient déjà ce produit.",
        Reason::ShortDlcAccessible => {
            "La date limite est proche. Cette place est proche de l’entrée du rack."
        }
        Reason::ShortDlcDeep => {
            "La date limite est proche. Vérifiez le futur accès à cette palette."
        }
        Reason::Compatible => {
            "Cet emplacement respecte les dimensions, la charge et l’ordre de rangement."
        }
    };
    let warnings: Vec<_> = suggestion
        .warn_short_dlc_depth
        .then_some(
            "Date limite proche. Vérifiez l’accès à la palette avant de choisir le fond du rack.",
        )
        .into_iter()
        .collect();
    let mode = match suggestion.mode {
        AccessMode::Free => "FREE",
        AccessMode::SingleSideLifo => "SINGLE_SIDE_LIFO",
    };
    let nearest = suggestion
        .nearest_dlc_day
        .and_then(NaiveDate::from_epoch_days)
        .map(|d| d.to_string());
    json!({
        "locationCode":suggestion.location_code,"aisle":suggestion.aisle,"bay":suggestion.bay,
        "level":suggestion.position.level,"depth":suggestion.position.depth,"rackAccessMode":mode,
        "score":suggestion.score,"reason":reason,"warnings":warnings,
        "sameProductPalletCount":suggestion.same_product_pallet_count,
        "sameLotPalletCount":suggestion.same_lot_pallet_count,"nearestDlc":nearest
    })
}

/// Comme dans le client historique, les cinq rôles peuvent consulter le classement.
/// La session et le jeton CSRF restent obligatoires, sans conférer le droit de déplacer.
async fn authorize(ctx: &Context, headers: &HeaderMap) -> Result<(), ApiError> {
    let actor = auth::user(ctx, headers, true).await?;
    if actor.roles.iter().any(|role| {
        matches!(
            role.as_str(),
            "READ_ONLY" | "OPERATOR" | "FORKLIFT_DRIVER" | "STOCK_MANAGER" | "ADMIN"
        )
    }) {
        Ok(())
    } else {
        Err(ApiError::Forbidden)
    }
}

/// Le profil, les obstacles et les places libres doivent correspondre au même instant.
/// Le mode READ ONLY interdit toute réservation pendant la consultation.
async fn snapshot(ctx: &Context) -> Result<Transaction<'static, Postgres>, ApiError> {
    let mut tx = ctx.db.begin().await?;
    sqlx::query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY")
        .execute(&mut *tx)
        .await?;
    sqlx::query("SET LOCAL statement_timeout = '5s'")
        .execute(&mut *tx)
        .await?;
    Ok(tx)
}

/// Pour une réception, le support détermine la surface réelle de la nouvelle palette.
async fn suggest(
    Extension(ctx): Extension<Context>,
    headers: HeaderMap,
    body: Result<Json<Request>, JsonRejection>,
) -> Result<(StatusCode, Json<Value>), ApiError> {
    authorize(&ctx, &headers).await?;
    let mut input = body.map_err(|_| ApiError::Invalid)?.0;
    let gross_mass = validate(&mut input)?;
    let mut tx = snapshot(&ctx).await?;
    let site = scope(&mut tx, input.site_id, input.zone_id).await?;
    crate::catalogue::storage_category(&mut tx, input.storage_category_id, false).await?;
    let (width, depth, support_height) = sqlx::query_as::<_, (i32, i32, Option<i32>)>(
        "SELECT width_mm,depth_mm,height_mm FROM public.pallet_supports WHERE id=$1 AND archived_at IS NULL",
    )
    .bind(input.pallet_support_id)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or(ApiError::Missing("PALLET_SUPPORT_NOT_FOUND"))?;
    // Je contrôle la mesure avant de proposer des places que la réception
    // refuserait. La hauteur saisie a déjà été bornée à 10 000 mm.
    check_loaded_height(Some(input.height_mm as i32), support_height).map_err(Refusal::Physical)?;
    let pallet = Pallet {
        id: None,
        category_id: input.storage_category_id.map(|id| id.as_u128()),
        gross_mass,
        dimensions: DimensionsMm {
            width: width as u32,
            depth: depth as u32,
            height: input.height_mm,
        },
    };
    let resolved = catalogue(&mut tx, &input.items).await?;
    rank(tx, site, input.zone_id, input.limit, pallet, &resolved).await
}

/// Pour un déplacement, la palette conserve son identité physique. Le moteur peut
/// ainsi déduire une seule fois son poids et ne pas la compter parmi ses voisines.
async fn rank(
    mut tx: Transaction<'_, Postgres>,
    site: Uuid,
    zone: Option<Uuid>,
    limit: Option<usize>,
    pallet: Pallet,
    resolved: &[Resolved],
) -> Result<(StatusCode, Json<Value>), ApiError> {
    let moving = pallet.id.is_some();
    let (day, generated_at) = sqlx::query_as::<_, (i32, String)>(
        r#"SELECT (now() AT TIME ZONE 'UTC')::date - DATE '1970-01-01',
            to_char(now() AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')"#,
    )
    .fetch_one(&mut *tx)
    .await?;
    let items: Vec<_> = resolved.iter().map(Resolved::item).collect();
    let mut search = Search::new(pallet, &items, day, limit).map_err(|_| ApiError::Invalid)?;
    let references: Vec<_> = items.iter().map(|item| item.product).collect();
    racks::inspect(&mut tx, site, zone, &references, &mut search).await?;
    tx.commit().await?;
    let recommendations: Vec<_> = search
        .finish()
        .recommendations
        .into_iter()
        .map(response_item)
        .collect();
    let message = recommendations.is_empty().then_some(if moving {
        "Aucun emplacement disponible ne respecte les contraintes de mouvement pour cette palette."
    } else {
        "Aucun emplacement disponible ne respecte les contraintes de rangement pour cette palette."
    });
    Ok((
        StatusCode::CREATED,
        Json(
            json!({"recommendations":recommendations,"generatedAt":generated_at,"message":message}),
        ),
    ))
}
