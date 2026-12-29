//! L'adresse vient de la connexion TCP. Un en-tête transmis par le client
//! ne peut pas modifier la limite ni la liste des réseaux autorisés. Les
//! quotas par raccordement sont atomiques et communs aux processus HTTP.
use super::Principal;
use crate::{ApiError, auth};
use axum::http::{HeaderMap, StatusCode};
use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
use platform::Context;
use rand::{RngCore, rngs::OsRng};
use ring::hmac;
use sqlx::Row;
use std::{
    collections::HashMap,
    net::IpAddr,
    sync::{Arc, Mutex},
    time::{Duration, Instant},
};

type Windows = HashMap<IpAddr, (Instant, u32)>;

#[derive(Clone)]
pub(super) struct Guard {
    secret: Arc<hmac::Key>,
    windows: Arc<Mutex<Windows>>,
}

/// Le préfixe public sert uniquement à retrouver une empreinte candidate.
/// Le serveur garde un HMAC calculé sur toute la clé, jamais la clé brute.
pub(super) fn generate(secret: &hmac::Key) -> (String, String, Vec<u8>) {
    let mut prefix = [0u8; 9];
    let mut suffix = [0u8; 36];
    OsRng.fill_bytes(&mut prefix);
    OsRng.fill_bytes(&mut suffix);
    let prefix = URL_SAFE_NO_PAD.encode(prefix);
    let raw = format!("rsp_live_{prefix}_{}", URL_SAFE_NO_PAD.encode(suffix));
    let hash = hmac::sign(secret, raw.as_bytes()).as_ref().to_vec();
    (raw, prefix, hash)
}

/// Un seul en-tête sans ambiguïté. Je rejette tout mélange avec le cookie
/// d'un utilisateur, même si les deux identités seraient valables séparément.
fn token(headers: &HeaderMap) -> Result<(&str, &str), ApiError> {
    if headers.contains_key("cookie")
        || headers.get_all("x-api-key").iter().count()
            + headers.get_all("authorization").iter().count()
            != 1
    {
        return Err(ApiError::Unauthorized);
    }
    let raw = headers
        .get("x-api-key")
        .and_then(|v| v.to_str().ok())
        .or_else(|| {
            let (scheme, value) = headers
                .get("authorization")?
                .to_str()
                .ok()?
                .split_once(' ')?;
            scheme.eq_ignore_ascii_case("bearer").then_some(value)
        })
        .ok_or(ApiError::Unauthorized)?;
    let bytes = raw.as_bytes();
    if bytes.len() != 70
        || !raw.starts_with("rsp_live_")
        || bytes[21] != b'_'
        || !bytes
            .iter()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, b'_' | b'-'))
    {
        return Err(ApiError::Unauthorized);
    }
    Ok((raw, &raw[9..21]))
}

impl Guard {
    /// Toutes les routes de ce serveur partagent la même limite par pair.
    pub(super) fn new(secret: Arc<hmac::Key>) -> Self {
        Self {
            secret,
            windows: Arc::default(),
        }
    }

    /// Une saturation refuse une nouvelle adresse au lieu de libérer
    /// arbitrairement la fenêtre encore active d'une autre machine.
    fn admit(&self, peer: IpAddr) -> Result<(), ApiError> {
        let mut table = self.windows.lock().map_err(|_| ApiError::Unavailable)?;
        let ttl = Duration::from_secs(60);
        if table.len() >= 10000 && !table.contains_key(&peer) {
            table.retain(|_, (start, _)| start.elapsed() < ttl);
            if table.len() >= 10000 {
                return Err(ApiError::Busy);
            }
        }
        let window = table.entry(peer).or_insert((Instant::now(), 0));
        if window.0.elapsed() >= ttl {
            *window = (Instant::now(), 0);
        }
        if window.1 >= 12000 {
            return Err(ApiError::Busy);
        }
        window.1 += 1;
        Ok(())
    }

    /// Après contrôle de l'empreinte, la réservation du quota vérifie encore
    /// la clé et la politique sous verrou. Un changement simultané ne permet
    /// ni une opération avec une clé révoquée ni un dépassement du plafond.
    pub(super) async fn authenticate(
        &self,
        ctx: &Context,
        headers: &HeaderMap,
        peer: IpAddr,
        scope: &str,
    ) -> Result<Principal, ApiError> {
        self.admit(peer)?;
        let (raw, prefix) = token(headers)?;
        let (key, digest) = sqlx::query_as::<_, (i64, Vec<u8>)>(
            "SELECT id,key_hash FROM public.integration_keys WHERE key_prefix=$1",
        )
        .bind(prefix)
        .fetch_optional(&ctx.db)
        .await?
        .ok_or(ApiError::Unauthorized)?;
        hmac::verify(&self.secret, raw.as_bytes(), &digest).map_err(|_| ApiError::Unauthorized)?;
        let mut tx = ctx.db.begin().await?;
        let row=sqlx::query("SELECT c.id,c.name,c.actor_id,k.name label,a.username,a.display_name,
            $2=ANY(k.scopes) permitted, (cardinality(c.allowed_ips)=0 OR $3::text::inet <<= ANY(c.allowed_ips)) network
            FROM public.integration_keys k JOIN public.integration_clients c ON c.id=k.client_id
            JOIN public.accounts a ON a.id=c.actor_id
            WHERE k.id=$1 AND c.status='ACTIVE' AND k.revoked_at IS NULL AND k.expires_at>clock_timestamp()
              AND a.active AND a.technical FOR UPDATE OF c FOR SHARE OF k,a")
            .bind(key).bind(scope).bind(peer.to_string()).fetch_optional(&mut *tx).await?.ok_or(ApiError::Unauthorized)?;
        if !row.try_get::<bool, _>("network")? {
            return Err(ApiError::Forbidden);
        }
        if !row.try_get::<bool, _>("permitted")? {
            return Err(ApiError::Access(
                StatusCode::FORBIDDEN,
                "INTEGRATION_SCOPE_FORBIDDEN",
                "La clé ne possède pas le droit demandé.",
            ));
        }
        let client: i64 = row.try_get("id")?;
        let limits = sqlx::query(
            "WITH tick AS (SELECT date_trunc('minute',statement_timestamp()) AS minute,
               (statement_timestamp() AT TIME ZONE 'UTC')::date AS day)
            UPDATE public.integration_clients c SET usage_minute=t.minute,usage_day=t.day,
                minute_count=CASE WHEN c.usage_minute=t.minute THEN c.minute_count+1 ELSE 1 END,
                daily_count=CASE WHEN c.usage_day=t.day THEN c.daily_count+1 ELSE 1 END
            FROM tick t WHERE c.id=$1
            AND (c.usage_minute IS DISTINCT FROM t.minute OR c.minute_count<c.minute_limit)
            AND (c.usage_day IS DISTINCT FROM t.day OR c.daily_count<c.daily_quota)",
        )
        .bind(client)
        .execute(&mut *tx)
        .await?;
        if limits.rows_affected() != 1 {
            let daily: bool = sqlx::query_scalar(
                "SELECT coalesce(usage_day=(statement_timestamp() AT TIME ZONE 'UTC')::date
                AND daily_count>=daily_quota,false) FROM public.integration_clients WHERE id=$1",
            )
            .bind(client)
            .fetch_one(&mut *tx)
            .await?;
            return Err(if daily {
                ApiError::Access(
                    StatusCode::TOO_MANY_REQUESTS,
                    "INTEGRATION_DAILY_QUOTA_EXCEEDED",
                    "Quota quotidien atteint. Reprise à minuit UTC.",
                )
            } else {
                ApiError::Busy
            });
        }
        tx.commit().await?;
        Ok(Principal {
            actor: auth::technical_actor(
                row.try_get("actor_id")?,
                row.try_get("username")?,
                row.try_get("display_name")?,
            ),
            client,
            key,
            name: row.try_get("name")?,
            label: row.try_get("label")?,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    /// Un préfixe correct ne vaut pas authentification et deux en-têtes
    /// techniques ne peuvent pas choisir deux identités différentes.
    #[test]
    fn header_is_unambiguous() {
        let key = hmac::Key::new(hmac::HMAC_SHA256, &[1; 32]);
        let (raw, prefix, digest) = generate(&key);
        let mut headers = HeaderMap::new();
        assert!(token(&headers).is_err());
        headers.insert("x-api-key", raw.parse().unwrap());
        assert!(token(&headers).is_ok_and(|(key, id)| key == raw && id == prefix));
        assert!(hmac::verify(&key, raw.as_bytes(), &digest).is_ok());
        headers.append("x-api-key", raw.parse().unwrap());
        assert!(token(&headers).is_err());
        headers.remove("x-api-key");
        headers.insert("authorization", format!("Bearer {raw}").parse().unwrap());
        assert!(token(&headers).is_ok());
        headers.insert("cookie", "demo=1".parse().unwrap());
        assert!(token(&headers).is_err());
    }
}
