//! Je relie un code de l'entreprise ou un identifiant GS1 à un objet déjà connu.
//! Le responsable motive et archive chaque association. Un scan ne modifie ni
//! la palette, ni sa version, ni sa position, ni l'historique de ses mouvements.

mod registry;
mod scan;

pub(crate) use scan::{Resolution, resolve};

use crate::{ApiError, auth};
use axum::{
    Extension, Json, Router,
    extract::{
        Path, Query,
        rejection::{JsonRejection, QueryRejection},
    },
    http::{HeaderMap, StatusCode},
    routing::{get, post},
};
use platform::Context;
use serde::Deserialize;
use serde_json::{Map, Value, json};
use sqlx::{Postgres, Transaction};
use stock_domain::{ScanKind, parse_scan};
use uuid::{Uuid, Variant};

type Body = Result<Json<Map<String, Value>>, JsonRejection>;

/// La consultation du registre révèle les associations de toute l'entreprise.
/// Je lui applique les mêmes droits qu'à l'ajout et à l'archivage.
pub fn routes() -> Router {
    Router::new()
        .route("/external-codes", get(list).post(register))
        .route("/external-codes/{id}/archive", post(archive))
}

/// Le client distingue une saisie irréparable d'une réponse serveur incertaine.
fn invalid() -> ApiError {
    ApiError::Access(
        StatusCode::BAD_REQUEST,
        "INVALID_EXTERNAL_CODE",
        "Vérifiez le code, la cible, le site et le motif de cette association.",
    )
}

/// Les raisons sont conservées dans le journal. J'interdis les caractères de
/// contrôle et les valeurs vides même si le navigateur n'a pas validé la saisie.
fn text(value: &str, min: usize, max: usize) -> Result<&str, ApiError> {
    if value.encode_utf16().count() > max
        || value.trim().encode_utf16().count() < min
        || value.chars().any(char::is_control)
    {
        return Err(invalid());
    }
    Ok(value.trim())
}

/// Je n'accepte qu'un identifiant UUID v4 complet pour une nouvelle intention.
fn intent(value: &str) -> Result<Uuid, ApiError> {
    let id = Uuid::parse_str(value).map_err(|_| invalid())?;
    if id.get_version_num() != 4
        || id.get_variant() != Variant::RFC4122
        || !id.to_string().eq_ignore_ascii_case(value)
    {
        return Err(invalid());
    }
    Ok(id)
}

/// Le parseur commun reconnaît aussi les étiquettes internes. Elles gardent
/// la priorité et ne peuvent pas être enregistrées comme raccourcis externes.
fn external_kind(kind: ScanKind) -> Option<&'static str> {
    match kind {
        ScanKind::Alias => Some("ALIAS"),
        ScanKind::Sscc => Some("GS1_SSCC"),
        ScanKind::Gtin => Some("GS1_GTIN"),
        _ => None,
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Register {
    idempotency_key: String,
    scanned_code: String,
    site_id: Option<Uuid>,
    target_kind: String,
    target_code: String,
    reason: String,
}

/// Je fige les valeurs normalisées utilisées à la fois pour le rejeu, la
/// vérification de la cible et la preuve d'association dans le journal.
struct Request {
    key: Uuid,
    kind: &'static str,
    code: String,
    site: Option<Uuid>,
    target_kind: String,
    target_code: String,
    reason: String,
}

impl Request {
    fn parse(body: Body) -> Result<Self, ApiError> {
        let fields = body.map_err(|_| invalid())?.0;
        if fields.get("siteId").is_some_and(Value::is_null) {
            return Err(invalid());
        }
        let input: Register =
            serde_json::from_value(Value::Object(fields)).map_err(|_| invalid())?;
        let scan = parse_scan(&input.scanned_code).map_err(|_| invalid())?;
        let kind = external_kind(scan.kind).ok_or_else(invalid)?;
        if !matches!(
            input.target_kind.as_str(),
            "PALLET" | "LOCATION" | "RACK" | "PRODUCT"
        ) || (scan.kind == ScanKind::Sscc && input.target_kind != "PALLET")
            || (scan.kind == ScanKind::Gtin && input.target_kind != "PRODUCT")
            || input.site_id.is_some_and(|id| id.is_nil())
        {
            return Err(invalid());
        }
        Ok(Self {
            key: intent(&input.idempotency_key)?,
            kind,
            code: scan.code,
            site: input.site_id,
            target_kind: input.target_kind,
            target_code: text(&input.target_code, 1, 120)?.to_owned(),
            reason: text(&input.reason, 3, 500)?.to_owned(),
        })
    }
}

/// Je relis les rôles sous verrou dans la transaction qui écrit l'audit.
/// Un compte inactif ou lecteur ne peut pas récupérer la liste des codes clients.
async fn start(
    ctx: &Context,
    headers: &HeaderMap,
    write: bool,
) -> Result<(Uuid, Transaction<'static, Postgres>), ApiError> {
    let actor = auth::user(ctx, headers, write).await?;
    let mut tx = ctx.db.begin().await?;
    sqlx::query("SET LOCAL statement_timeout='5s'")
        .execute(&mut *tx)
        .await?;
    let allowed = sqlx::query_scalar::<_, bool>(
        "SELECT active AND roles && ARRAY['ADMIN','STOCK_MANAGER']
        FROM public.accounts WHERE id=$1 FOR SHARE",
    )
    .bind(actor.id)
    .fetch_optional(&mut *tx)
    .await?;
    if allowed != Some(true) {
        return Err(ApiError::Access(
            StatusCode::FORBIDDEN,
            "ROLE_FORBIDDEN",
            "Les associations de codes sont réservées au responsable du stock.",
        ));
    }
    Ok((actor.id, tx))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Page {
    page: Option<i32>,
}

/// Le total et la page proviennent de la même requête, même au-delà de la
/// dernière page. Les archives restent consultables après réattribution du code.
async fn list(
    Extension(ctx): Extension<Context>,
    headers: HeaderMap,
    query: Result<Query<Page>, QueryRejection>,
) -> Result<Json<Value>, ApiError> {
    let (_, mut tx) = start(&ctx, &headers, false).await?;
    let page = query.map_err(|_| invalid())?.0.page.unwrap_or(1);
    if !(1..=100_000).contains(&page) {
        return Err(invalid());
    }
    let response = registry::list(&mut tx, page).await?;
    tx.commit().await?;
    Ok(Json(response))
}

/// L'enregistrement de l'association et de sa preuve est indivisible.
async fn register(
    Extension(ctx): Extension<Context>,
    headers: HeaderMap,
    body: Body,
) -> Result<(StatusCode, Json<Value>), ApiError> {
    let (actor, mut tx) = start(&ctx, &headers, true).await?;
    let request = Request::parse(body)?;
    let result = registry::register(&mut tx, actor, &request).await?;
    tx.commit().await?;
    Ok((StatusCode::CREATED, Json(result)))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Archive {
    reason: String,
}

/// Une nouvelle tentative après coupure retrouve l'archive et ne remplace ni
/// son premier motif ni son auteur. Aucune suppression physique n'est proposée.
async fn archive(
    Extension(ctx): Extension<Context>,
    Path(id): Path<String>,
    headers: HeaderMap,
    body: Body,
) -> Result<(StatusCode, Json<Value>), ApiError> {
    let (actor, mut tx) = start(&ctx, &headers, true).await?;
    let id = intent(&id)?;
    let input: Archive = serde_json::from_value(Value::Object(body.map_err(|_| invalid())?.0))
        .map_err(|_| invalid())?;
    registry::archive(&mut tx, actor, id, text(&input.reason, 3, 500)?).await?;
    tx.commit().await?;
    Ok((StatusCode::CREATED, Json(json!({"archived":true}))))
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Ce contrôle reste exécutable sans base de données. Le SSCC est conservé
    /// comme texte et un code interne ne peut jamais devenir son propre alias.
    #[test]
    fn normalizes_scans_without_accepting_internal_or_ambiguous_values() {
        let body = |raw: &str| {
            let value = json!({
                "idempotencyKey":Uuid::new_v4(),"scannedCode":raw,"targetKind":"PALLET",
                "targetCode":"PAL-2026-000001","reason":"  Code de réception  "
            });
            Ok(Json(value.as_object().unwrap().clone()))
        };
        let Ok(sscc) = Request::parse(body("]C100195201234567891232")) else {
            panic!("Le lecteur a transmis un SSCC complet et valide")
        };
        assert_eq!(sscc.kind, "GS1_SSCC");
        assert_eq!(sscc.code, "195201234567891232");
        assert_eq!(sscc.reason, "Code de réception");
        for raw in [
            "PAL-2026-000001",
            "RACK:DEPOT-RESERVE-A1-01",
            "(01)09520123456788",
            "(00)195201234567891233",
            "(00)195201234567891232(10)LOT",
            "../codes",
            "CLIENT\n42",
        ] {
            assert!(Request::parse(body(raw)).is_err(), "{raw}");
        }
    }

    /// Une intention réutilisée par erreur dans un autre format n'est jamais
    /// considérée comme une nouvelle opération ou une demande d'archivage.
    #[test]
    fn requires_a_complete_version_four_uuid() {
        let id = Uuid::new_v4();
        assert_eq!(intent(&id.to_string().to_ascii_uppercase()).ok(), Some(id));
        assert!(intent(&id.simple().to_string()).is_err());
        assert!(intent("00000000-0000-4000-0000-000000000000").is_err());
        assert!(intent("00000000-0000-1000-8000-000000000000").is_err());
    }
}
