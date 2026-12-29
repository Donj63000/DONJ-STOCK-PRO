//! Je fournis une page de catalogue et son total à partir du même état de la base.
//! Les sélecteurs du formulaire de réception n'ont jamais à charger tout le stock.
use super::{
    can_manage,
    records::{ENTRIES, ENTRY, LINKS, PRODUCT},
    text,
};
use crate::{ApiError, auth};
use axum::{
    Extension, Json,
    extract::{Query, rejection::QueryRejection},
    http::HeaderMap,
};
use platform::Context;
use serde::Deserialize;
use serde_json::{Value, json};

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub(super) struct Filters {
    kind: Option<String>,
    q: Option<String>,
    page: Option<i32>,
    page_size: Option<i32>,
    include_archived: Option<bool>,
}

/// Le total reste exact au-delà de la dernière page. Les bornes empêchent
/// qu'un poste demande une réponse démesurée ou provoque un débordement.
struct Page {
    kind: Option<String>,
    include_archived: bool,
    search: Option<String>,
    number: i32,
    size: i32,
}

impl Page {
    /// La lecture est ouverte aux comptes actifs. Je contrôle séparément le
    /// droit de demander les archives, y compris si aucun résultat ne correspond.
    async fn read(
        ctx: &Context,
        headers: &HeaderMap,
        query: Result<Query<Filters>, QueryRejection>,
        products: bool,
    ) -> Result<Self, ApiError> {
        let actor = auth::user(ctx, headers, false).await?;
        let filters = query.map_err(|_| ApiError::Invalid)?.0;
        if filters.include_archived == Some(true) && !can_manage(&actor) {
            return Err(ApiError::Forbidden);
        }
        let number = filters.page.unwrap_or(1);
        let size = filters.page_size.unwrap_or(50);
        if !(1..=1_000_000).contains(&number)
            || !(1..=100).contains(&size)
            || filters.kind.as_deref().is_some_and(|k| {
                products
                    || !matches!(
                        k,
                        "UNIT" | "SUPPORT" | "FAMILY" | "FORMAT" | "STORAGE_CATEGORY"
                    )
            })
        {
            return Err(ApiError::Invalid);
        }
        let search = filters
            .q
            .as_deref()
            .map(|q| text(q, 80))
            .transpose()?
            .map(str::to_owned);
        Ok(Self {
            kind: filters.kind,
            include_archived: filters.include_archived.unwrap_or(false),
            search,
            number,
            size,
        })
    }

    /// Les pages visibles commencent à un, les positions SQL commencent à zéro.
    fn offset(&self) -> i32 {
        (self.number - 1) * self.size
    }

    /// Je conserve une réponse identique pour les deux listes et les pages vides.
    fn response(&self, (total, items): (i64, Value)) -> Json<Value> {
        Json(json!({"page":self.number,"pageSize":self.size,"total":total,"items":items}))
    }
}

/// Les cinq référentiels sont réunis avant le tri. La comparaison reprend la clé
/// des créations et traite pourcent et souligné comme de simples caractères.
pub(super) async fn entries(
    Extension(ctx): Extension<Context>,
    headers: HeaderMap,
    query: Result<Query<Filters>, QueryRejection>,
) -> Result<Json<Value>, ApiError> {
    let page = Page::read(&ctx, &headers, query, false).await?;
    let sql = format!(
        "WITH entries AS ({ENTRIES}), matches AS (
             SELECT *,public.catalogue_key(label) sort_key FROM entries
             WHERE ($1::text IS NULL OR kind=$1) AND ($5 OR archived_at IS NULL)
                 AND ($2::text IS NULL OR strpos(public.catalogue_key(label),public.catalogue_key($2))>0)
         ), selected AS (
             SELECT * FROM matches ORDER BY sort_key,id LIMIT $3 OFFSET $4
         )
         SELECT (SELECT count(*) FROM matches),coalesce(jsonb_agg({ENTRY}
             ORDER BY e.sort_key,e.id),'[]'::jsonb) FROM selected e"
    );
    let result = sqlx::query_as(&sql)
        .bind(&page.kind)
        .bind(&page.search)
        .bind(page.size)
        .bind(page.offset())
        .bind(page.include_archived)
        .fetch_one(&ctx.db)
        .await?;
    Ok(page.response(result))
}

/// Les propriétés historiques restent lisibles. Seules les références actives
/// sont proposées par défaut dans les sélecteurs de réception.
pub(super) async fn products(
    Extension(ctx): Extension<Context>,
    headers: HeaderMap,
    query: Result<Query<Filters>, QueryRejection>,
) -> Result<Json<Value>, ApiError> {
    let page = Page::read(&ctx, &headers, query, true).await?;
    let result = sqlx::query_as(&format!(
        "WITH matches AS (
             SELECT id,lower(name COLLATE pg_catalog.pg_unicode_fast) sort_key FROM public.products
             WHERE ($4 OR archived_at IS NULL) AND ($1::text IS NULL OR strpos(
                 lower((reference || ' ' || name) COLLATE pg_catalog.pg_unicode_fast),
                 lower($1 COLLATE pg_catalog.pg_unicode_fast))>0)
         ), selected AS (
             SELECT * FROM matches ORDER BY sort_key,id LIMIT $2 OFFSET $3
         )
         SELECT (SELECT count(*) FROM matches),coalesce(jsonb_agg({PRODUCT}
             ORDER BY s.sort_key,p.id),'[]'::jsonb)
         FROM selected s JOIN public.products p ON p.id=s.id {LINKS}"
    ))
    .bind(&page.search)
    .bind(page.size)
    .bind(page.offset())
    .bind(page.include_archived)
    .fetch_one(&ctx.db)
    .await?;
    Ok(page.response(result))
}
