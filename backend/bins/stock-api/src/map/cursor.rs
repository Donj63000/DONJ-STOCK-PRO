//! Une consultation de quelques octets permet à un second poste de voir si sa
//! carte a changé, sans télécharger les cases ni redessiner la 3D à chaque fois.
use super::{ApiError, Context, Extension, HeaderMap, Json, Serialize, authorize};
use axum::extract::RawQuery;
use sqlx::PgConnection;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Check {
    pub(super) cursor: String,
    checked_at: String,
}

/// Le repère résume au plus 128 valeurs aléatoires. Son égalité suffit à
/// l'interface et ne révèle aucun numéro de transaction, acteur ou code métier.
pub(super) async fn read(db: &mut PgConnection) -> Result<Check, ApiError> {
    let (cursor, checked_at) = sqlx::query_as::<_, (String, String)>(
        r#"SELECT encode(sha256(convert_to(coalesce(string_agg(marker::text,'' ORDER BY slot),''),'UTF8')),'hex'),
             to_char(transaction_timestamp() AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
           FROM public.map_updates"#,
    )
    .fetch_one(db)
    .await?;
    Ok(Check { cursor, checked_at })
}

/// L'installation est celle de la session connectée. Le navigateur n'a aucune
/// raison de désigner une entreprise ou de fournir lui-même une version SQL.
pub(super) async fn check(
    Extension(ctx): Extension<Context>,
    headers: HeaderMap,
    RawQuery(query): RawQuery,
) -> Result<Json<Check>, ApiError> {
    authorize(&ctx, &headers).await?;
    if query.is_some_and(|raw| !raw.is_empty()) {
        return Err(ApiError::Invalid);
    }
    let mut db = ctx.db.acquire().await?;
    Ok(Json(read(&mut db).await?))
}
