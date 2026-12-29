//! Une transaction commencée plus tôt peut finir plus tard. J'attribue donc
//! le curseur après le commit de chaque mouvement. Les logiciels raccordés
//! peuvent reprendre leur lecture même après une rotation de clé.
use crate::{ApiError, operations};
use axum::{
    Extension, Json,
    extract::{Query, rejection::QueryRejection},
};
use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
use platform::Context;
use serde::Deserialize;
use serde_json::{Value, json};
use sqlx::{
    PgConnection,
    types::chrono::{DateTime, Utc},
};

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub(super) struct Filters {
    cursor: Option<String>,
    kind: Option<String>,
    event_type: Option<String>,
    limit: Option<i64>,
}

#[derive(Deserialize)]
#[serde(untagged, deny_unknown_fields)]
enum Cursor {
    Publication {
        v: u8,
        #[serde(rename = "publishedId")]
        published: String,
    },
    Legacy {
        #[serde(rename = "createdAt")]
        date: DateTime<Utc>,
        #[serde(rename = "sourceOrder")]
        order: u8,
        id: String,
    },
}

/// Les anciens horodatages ne prouvent aucun ordre de commit. Je les accepte
/// uniquement pour reprendre depuis le début et laisser le lecteur dédupliquer.
fn decode(raw: Option<&str>) -> Result<i64, ApiError> {
    let Some(value) = raw.filter(|s| !s.is_empty()) else {
        return Ok(0);
    };
    if value.len() > 500 {
        return Err(ApiError::Invalid);
    }
    let bytes = URL_SAFE_NO_PAD
        .decode(value)
        .map_err(|_| ApiError::Invalid)?;
    match serde_json::from_slice::<Cursor>(&bytes).map_err(|_| ApiError::Invalid)? {
        Cursor::Publication { v: 2, published } if published == "0" => Ok(0),
        Cursor::Publication { v: 2, published } => operations::positive(&published),
        Cursor::Legacy {
            date,
            order: 1 | 2,
            id,
        } if date.timestamp_millis() > 0 && operations::positive(&id).is_ok() => Ok(0),
        _ => Err(ApiError::Invalid),
    }
}

/// Les nombres longs restent des chaînes pour les clients JavaScript.
fn encode(id: i64) -> String {
    URL_SAFE_NO_PAD.encode(format!(r#"{{"v":2,"publishedId":"{id}"}}"#))
}

/// Seuls les lecteurs du flux partagent ce verrou. Un lot borné empêche un
/// premier rattrapage volumineux de bloquer tous les lecteurs du serveur.
async fn publish(db: &mut PgConnection) -> Result<(i64, bool), ApiError> {
    sqlx::query("SELECT pg_advisory_xact_lock(17430984,57612)")
        .execute(&mut *db)
        .await?;
    let previous: i64 =
        sqlx::query_scalar("SELECT coalesce(max(published_id),0) FROM public.integration_feed")
            .fetch_one(&mut *db)
            .await?;
    let assigned=sqlx::query("WITH pending AS MATERIALIZED(
            SELECT pending_id FROM public.integration_feed WHERE published_id IS NULL ORDER BY pending_id LIMIT 1000 FOR UPDATE
        ), numbered AS (SELECT pending_id,row_number() OVER(ORDER BY pending_id) AS n FROM pending)
        UPDATE public.integration_feed f SET published_id=$1+n.n FROM numbered n WHERE f.pending_id=n.pending_id")
        .bind(previous).execute(&mut *db).await?.rows_affected();
    let remaining: bool = sqlx::query_scalar(
        "SELECT EXISTS(SELECT FROM public.integration_feed WHERE published_id IS NULL)",
    )
    .fetch_one(db)
    .await?;
    Ok((previous + assigned as i64, remaining))
}

// Le filtrage et la limite précèdent la lecture du détail. Les documents
// complets, mots de passe et corps des confirmations restent hors du flux.
const PAGE:&str="WITH page AS MATERIALIZED(
    SELECT * FROM public.integration_feed
    WHERE published_id>$1 AND published_id<=$2 AND ($3::text IS NULL OR kind=$3)
        AND ($4::text IS NULL OR event_type=$4) ORDER BY published_id LIMIT $5
)
SELECT f.published_id,jsonb_build_object('id',f.source_id,'kind',f.kind,'eventType',f.event_type,
    'createdAt',coalesce(m.happened_at,a.happened_at),'actorUsername',u.username,'palletCode',p.code,
    'fromLocationCode',coalesce(l.code,q.code),'toLocationCode',coalesce(t.code,d.code),
    'details',jsonb_build_object('movementId',m.id,'palletId',p.id,'auditLogId',a.event_id,'entityId',a.subject_id,
        'integrationApiClientId',coalesce(m.integration_client_id,a.integration_client_id)::text,
        'integrationApiKeyId',coalesce(m.integration_key_id,a.integration_key_id)::text))
FROM page f
LEFT JOIN public.movements m ON f.kind='MOVEMENT' AND m.id=f.source_id
LEFT JOIN public.audit_events a ON f.kind='AUDIT' AND a.event_id=f.source_id
LEFT JOIN public.pallets p ON p.id=coalesce(m.pallet_id,a.subject_id)
LEFT JOIN public.accounts u ON u.id=coalesce(m.actor_id,a.actor_id)
LEFT JOIN public.locations l ON l.id=m.from_id LEFT JOIN public.locations t ON t.id=m.to_id
LEFT JOIN public.receiving_positions q ON q.id=m.from_position_id LEFT JOIN public.receiving_positions d ON d.id=m.to_position_id
ORDER BY f.published_id";

/// Une page filtrée vide avance au dernier événement publié. Si une ligne
/// supplémentaire correspond, je reprends après la dernière ligne livrée.
pub(super) async fn changes(
    Extension(ctx): Extension<Context>,
    query: Result<Query<Filters>, QueryRejection>,
) -> Result<Json<Value>, ApiError> {
    let filters = query.map_err(|_| ApiError::Invalid)?.0;
    let limit = filters.limit.unwrap_or(100);
    let after = decode(filters.cursor.as_deref())?;
    if !(1..=500).contains(&limit)
        || !matches!(filters.kind.as_deref(), None | Some("AUDIT" | "MOVEMENT"))
        || filters.event_type.as_ref().is_some_and(|s| {
            !(1..=100).contains(&s.len())
                || !s
                    .bytes()
                    .all(|c| c.is_ascii_uppercase() || c.is_ascii_digit() || c == b'_')
        })
    {
        return Err(ApiError::Invalid);
    }
    let mut tx = ctx.db.begin().await?;
    sqlx::query("SET LOCAL statement_timeout='5s'")
        .execute(&mut *tx)
        .await?;
    let (watermark, pending) = publish(&mut tx).await?;
    if after > watermark {
        return Err(ApiError::Invalid);
    }
    let mut rows = sqlx::query_as::<_, (i64, Value)>(PAGE)
        .bind(after)
        .bind(watermark)
        .bind(filters.kind)
        .bind(filters.event_type)
        .bind(limit + 1)
        .fetch_all(&mut *tx)
        .await?;
    let unread = rows.len() > limit as usize;
    if unread {
        rows.pop();
    }
    let mut items = Vec::with_capacity(rows.len());
    for (id, mut value) in rows {
        value["cursor"] = json!(encode(id));
        items.push(value);
    }
    let next = if unread {
        items.last().ok_or(ApiError::Unavailable)?["cursor"].clone()
    } else {
        json!(encode(watermark))
    };
    tx.commit().await?;
    Ok(Json(
        json!({"items":items,"nextCursor":next,"hasMore":pending||unread,"generatedAt":Utc::now()}),
    ))
}

#[cfg(test)]
mod tests {
    use super::*;
    /// Les entiers hors de la plage de JavaScript doivent rester exacts.
    #[test]
    fn exact_cursor() {
        for n in [0, 1, i64::MAX] {
            assert_eq!(decode(Some(&encode(n))).ok(), Some(n));
        }
        for n in ["-1", "01", "9223372036854775808"] {
            let bad = URL_SAFE_NO_PAD.encode(json!({"v":2,"publishedId":n}).to_string());
            assert!(decode(Some(&bad)).is_err());
        }
    }
}
