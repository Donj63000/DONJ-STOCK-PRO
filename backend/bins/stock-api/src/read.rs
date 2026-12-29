//! Je sers la liste, la fiche et les scans à partir du même état physique.
//! Une consultation ne modifie aucun emplacement. Le déplacement sera toujours
//! contrôlé séparément dans une transaction qui revalide la position réelle.
mod filters;
mod queries;
mod rack;

use crate::{ApiError, auth::user};
use axum::{
    Extension, Json,
    extract::{Path, RawQuery},
    http::HeaderMap,
};
use filters::Filters;
use platform::Context;
use serde::Deserialize;
use serde_json::{Value, json};
use stock_domain::{ScanKind, parse_scan};
use uuid::Uuid;

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct ScanInput {
    pub(crate) code: String,
    pub(crate) site_id: Option<Uuid>,
}

/// Je conserve la même fiche avant et après correction. La lecture a lieu
/// dans la transaction courante, donc sans attendre un second accès à la base.
pub(crate) async fn snapshot(db: &mut sqlx::PgConnection, code: &str) -> Result<Value, ApiError> {
    sqlx::query_scalar(queries::DETAILS)
        .bind(None::<Vec<Uuid>>)
        .bind(code)
        .bind(None::<Uuid>)
        .fetch_optional(db)
        .await?
        .ok_or(ApiError::Missing("PALLET_NOT_FOUND"))
}

/// Je partage la fiche de la palette entre la recherche directe et la douchette.
/// Le filtre facultatif de site est appliqué en base avant toute restitution.
async fn details(ctx: &Context, code: &str, site: Option<Uuid>) -> Result<Value, ApiError> {
    sqlx::query_scalar(queries::DETAILS)
        .bind(None::<Vec<Uuid>>)
        .bind(code)
        .bind(site)
        .fetch_optional(&ctx.db)
        .await?
        .ok_or(ApiError::Missing("PALLET_NOT_FOUND"))
}

/// Le décompte et la page sont issus du même instantané. Une modification concurrente
/// ne peut pas faire apparaître la palette à une autre adresse entre les deux lectures.
pub async fn list(
    Extension(ctx): Extension<Context>,
    headers: HeaderMap,
    RawQuery(query): RawQuery,
) -> Result<Json<Value>, ApiError> {
    user(&ctx, &headers, false).await?;
    let filters = Filters::parse(query.as_deref().unwrap_or_default())?;
    let (page, size) = filters.pagination()?;
    let mut tx = ctx.db.begin().await?;
    sqlx::query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY")
        .execute(&mut *tx)
        .await?;
    sqlx::query("SET LOCAL statement_timeout = '5s'")
        .execute(&mut *tx)
        .await?;
    let (total, ids) = filters.matching(&mut tx, page, size).await?;
    let expected = ids.len();
    let mut items: Vec<Value> = sqlx::query_scalar(queries::DETAILS)
        .bind(ids)
        .bind(None::<String>)
        .bind(None::<Uuid>)
        .fetch_all(&mut *tx)
        .await?;
    tx.commit().await?;
    if items.len() != expected {
        return Err(ApiError::Unavailable);
    }
    // Les champs réservés à l'édition ne figurent pas dans le résumé de liste.
    for item in &mut items {
        let fields = item.as_object_mut().ok_or(ApiError::Unavailable)?;
        for field in ["version", "sscc", "heightMm"] {
            fields.remove(field);
        }
    }
    Ok(Json(
        json!({"items":items, "total":total, "page":page, "pageSize":size}),
    ))
}

/// Une adresse de case ne doit jamais être interprétée comme un numéro de palette.
pub async fn pallet(
    Extension(ctx): Extension<Context>,
    Path(code): Path<String>,
    h: HeaderMap,
) -> Result<Json<Value>, ApiError> {
    user(&ctx, &h, false).await?;
    let parsed = parse_scan(&code).map_err(|_| ApiError::Invalid)?;
    if parsed.kind != ScanKind::Pallet {
        return Err(ApiError::Invalid);
    }
    Ok(Json(details(&ctx, &parsed.code, None).await?))
}

/// Le scan partage les mêmes règles que la carte. Ni une position ni un alias
/// externe ne sont déduits d'une ressemblance avec un code connu.
pub async fn scan(
    Extension(ctx): Extension<Context>,
    h: HeaderMap,
    body: Result<Json<ScanInput>, axum::extract::rejection::JsonRejection>,
) -> Result<Json<Value>, ApiError> {
    user(&ctx, &h, true).await?;
    let input = body.map_err(|_| ApiError::Invalid)?.0;
    let resolved = crate::external::resolve(&ctx.db, &input.code, input.site_id).await?;
    let (parsed, source) = match resolved {
        crate::external::Resolution::Product(data) => return Ok(Json(data)),
        crate::external::Resolution::Internal(scan, source) => (scan, source),
    };
    // Pour une association, le site désigne le périmètre du code externe.
    // Le résolveur l'a déjà vérifié avant de nous transmettre l'identité stable.
    let site = if source.is_some() {
        None
    } else {
        input.site_id
    };
    let code = parsed.code;
    let mut data = match parsed.kind {
        ScanKind::Pallet => {
            let pallet = details(&ctx, &code, site).await?;
            let mut result = json!({"kind":"PALLET","code":code,"pallet":pallet});
            if pallet["locationKind"] == "RACK_SLOT"
                && let Some(address) = pallet["currentLocationCode"].as_str()
            {
                let (rack, _) = address.rsplit_once("-N").ok_or(ApiError::Invalid)?;
                let (locations, _) = crate::map::scan_rack(&ctx.db, rack, site).await?;
                result["sourceAccess"] = source_access(&locations, &code, address);
            }
            result
        }
        ScanKind::Location(_) => {
            let rack = code.rsplit_once("-N").ok_or(ApiError::Invalid)?.0;
            let (locations, _) = crate::map::scan_rack(&ctx.db, rack, site).await?;
            let location = locations
                .into_iter()
                .find(|row| row["code"] == code)
                .ok_or(ApiError::Missing("LOCATION_NOT_FOUND"))?;
            json!({"kind":"LOCATION","code":code,"location":location})
        }
        ScanKind::Rack => {
            let (locations, timestamp) = crate::map::scan_rack(&ctx.db, &code, site).await?;
            let rack = rack::contents(&code, locations, timestamp)?;
            json!({"kind":"RACK","code":code,"rack":rack})
        }
        ScanKind::Dock => {
            let position =
                crate::receipts::position(&mut *ctx.db.acquire().await?, &code, site).await?;
            json!({"kind":"POSITION","code":code,"position":position})
        }
        _ => return Err(ApiError::Missing("EXTERNAL_CODE_UNKNOWN")),
    };
    if let Some(source) = source {
        data["resolvedFrom"] = source;
    }
    Ok(Json(data))
}

/// Je montre au cariste les palettes à dégager et leurs adresses sur le même état
/// que la carte. Si un autre poste a déjà déplacé la palette, je demande une relecture.
/// Le déplacement effectif garde ses propres contrôles sous verrou.
fn source_access(locations: &[Value], pallet: &str, address: &str) -> Value {
    let Some(source) = locations
        .iter()
        .find(|row| row["code"] == address && row["pallet"]["code"] == pallet)
    else {
        return json!({"status":"CHANGED","blockingPallets":[]});
    };
    let blockers: Vec<Value> = source["blockedByPalletCodes"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(Value::as_str)
        .map(|code| {
            let at = locations.iter().find(|row| row["pallet"]["code"] == code);
            json!({"palletCode":code, "locationCode":at.map(|row| &row["code"])})
        })
        .collect();
    let status = if !blockers.is_empty() {
        "OBSTRUCTED"
    } else if source["isAccessible"] == true {
        "CLEAR"
    } else {
        "RESTRICTED"
    };
    json!({"status":status,"blockingPallets":blockers})
}

/// Je réserve le diagnostic détaillé à un administrateur authentifié.
pub async fn diagnostic(
    Extension(ctx): Extension<Context>,
    h: HeaderMap,
) -> Result<Json<Value>, ApiError> {
    let actor = user(&ctx, &h, false).await?;
    if actor.role != "ADMIN" {
        return Err(ApiError::Forbidden);
    }
    ctx.schema
        .verify(&ctx.db, ctx.identity)
        .await
        .map_err(|_| ApiError::Unavailable)?;
    let timestamp: String = sqlx::query_scalar(
        "SELECT to_char(clock_timestamp() AT TIME ZONE 'UTC','YYYY-MM-DD\"T\"HH24:MI:SS.MS\"Z\"')",
    )
    .fetch_one(&ctx.db)
    .await?;
    let revisions = sqlx::query_scalar::<_, String>(
        "SELECT revision::text FROM public.donj_migrations ORDER BY revision",
    )
    .fetch_all(&ctx.db)
    .await?;
    Ok(Json(
        json!({"service":ctx.identity.service.name(),"status":"ok","timestamp":timestamp,
   "database":{"configured":true,"reachable":true},"migrations":{"ready":true,"expected":revisions,"applied":revisions,"missing":[]}}),
    ))
}
