//! Je relie chaque authentificateur à une personne et une installation.
//! La clé de protection reste chez l'exploitant. Les opérateurs saisissent
//! les six chiffres temporaires de leur application, jamais cette clé.
use crate::ApiError;
use axum::http::StatusCode;
use base64::{Engine, engine::general_purpose::STANDARD};
use platform::{Context, Failure, MfaRequirement};
use rand::{RngCore, rngs::OsRng};
use ring::{
    aead::{AES_256_GCM, Aad, LessSafeKey, Nonce, UnboundKey},
    hmac,
};
use sqlx::PgConnection;
use std::sync::Arc;
use subtle::ConstantTimeEq;
use uuid::Uuid;
use zeroize::Zeroizing;

#[derive(Clone, Default)]
pub struct Factor {
    key: Option<Arc<LessSafeKey>>,
    pub requirement: MfaRequirement,
}

/// Le choix de l'entreprise ne désactive jamais une preuve déjà activée sur un compte.
pub(super) fn required(policy: MfaRequirement, role: &str, reset: bool, verified: bool) -> bool {
    !verified
        && (reset
            || policy == MfaRequirement::All
            || policy == MfaRequirement::Administrators && role == "ADMIN")
}

impl Factor {
    /// J'exige une clé dédiée dès que l'enrôlement devient obligatoire.
    /// Une valeur fournie mais mal formée bloque aussi le mode facultatif.
    pub fn parse(mode: Option<&str>, raw: Option<&str>) -> Result<Self, Failure> {
        let requirement = match mode.unwrap_or("optional") {
            "optional" => MfaRequirement::Optional,
            "admins" => MfaRequirement::Administrators,
            "all" => MfaRequirement::All,
            _ => return Err(Failure::Config),
        };
        let key = match raw {
            None if requirement == MfaRequirement::Optional => None,
            None => return Err(Failure::Config),
            Some(value) => {
                let key = Zeroizing::new(STANDARD.decode(value).map_err(|_| Failure::Config)?);
                if key.len() != 32 || key.iter().all(|b| *b == key[0]) {
                    return Err(Failure::Config);
                }
                let key = UnboundKey::new(&AES_256_GCM, &key).map_err(|_| Failure::Config)?;
                Some(Arc::new(LessSafeKey::new(key)))
            }
        };
        Ok(Self { key, requirement })
    }

    /// Une restauration sans la bonne clé est refusée avant l'ouverture HTTP.
    /// Je contrôle tous les comptes activés par lots bornés, sans journaliser de secret.
    pub async fn verify(&self, ctx: &Context) -> Result<(), Failure> {
        let mut last = None::<Uuid>;
        loop {
            let rows = sqlx::query_as::<_, (Uuid, Vec<u8>)>(
                "SELECT id,mfa_box FROM public.accounts WHERE mfa_last_step IS NOT NULL
                 AND ($1::uuid IS NULL OR id>$1) ORDER BY id LIMIT 100",
            )
            .bind(last)
            .fetch_all(&ctx.db)
            .await?;
            for (id, sealed) in &rows {
                self.open(ctx.identity.id, *id, sealed)
                    .map_err(|_| Failure::Config)?;
                last = Some(*id);
            }
            if rows.len() < 100 {
                return Ok(());
            }
        }
    }

    /// Je signale une configuration manquante sans jamais créer de clé de secours.
    fn key(&self) -> Result<&LessSafeKey, ApiError> {
        self.key.as_deref().ok_or(ApiError::Access(
            StatusCode::SERVICE_UNAVAILABLE,
            "MFA_NOT_CONFIGURED",
            "L’exploitant doit configurer le second facteur de cette installation.",
        ))
    }

    /// La donnée associée interdit de transférer une clé chiffrée vers un autre
    /// compte ou une autre société. Le nonce est renouvelé pour chaque préparation.
    pub(super) fn seal(
        &self,
        installation: Uuid,
        user: Uuid,
        value: &[u8],
    ) -> Result<Vec<u8>, ApiError> {
        let mut nonce = [0; 12];
        OsRng
            .try_fill_bytes(&mut nonce)
            .map_err(|_| ApiError::Unavailable)?;
        let mut data = value.to_vec();
        self.key()?
            .seal_in_place_append_tag(
                Nonce::assume_unique_for_key(nonce),
                Aad::from(format!("donj-mfa-v1/{installation}/{user}")),
                &mut data,
            )
            .map_err(|_| ApiError::Unavailable)?;
        Ok([nonce.as_slice(), data.as_slice()].concat())
    }

    /// Je vérifie l'authenticité avant toute utilisation. Le tampon temporaire
    /// est effacé à sa libération, y compris si la vérification échoue.
    pub(super) fn open(
        &self,
        installation: Uuid,
        user: Uuid,
        sealed: &[u8],
    ) -> Result<Zeroizing<Vec<u8>>, ApiError> {
        if sealed.len() != 48 {
            return Err(ApiError::Unavailable);
        }
        let mut data = Zeroizing::new(sealed[12..].to_vec());
        self.key()?
            .open_in_place(
                Nonce::try_assume_unique_for_key(&sealed[..12])
                    .map_err(|_| ApiError::Unavailable)?,
                Aad::from(format!("donj-mfa-v1/{installation}/{user}")),
                &mut data,
            )
            .map_err(|_| ApiError::Unavailable)?;
        data.truncate(20);
        Ok(data)
    }

    /// Je relis la version du compte après la vérification du mot de passe.
    /// Le verrou reste détenu jusqu'à l'écriture de la session et de l'audit.
    /// Si le journal échoue, la consommation du code est également annulée.
    pub(super) async fn authenticate(
        &self,
        db: &mut PgConnection,
        installation: Uuid,
        account: Uuid,
        version: i64,
        input: Option<&str>,
    ) -> Result<(bool, bool), ApiError> {
        let (sealed, last, reset) = sqlx::query_as::<_, (Option<Vec<u8>>, Option<i64>, bool)>(
            "SELECT mfa_box,mfa_last_step,mfa_reset FROM public.accounts
             WHERE id=$1 AND active AND version=$2 FOR UPDATE",
        )
        .bind(account)
        .bind(version)
        .fetch_optional(&mut *db)
        .await?
        .ok_or(ApiError::Unauthorized)?;
        let Some(last) = last else {
            return Ok((false, reset));
        };
        let secret = self.open(installation, account, &sealed.ok_or(ApiError::Unavailable)?)?;
        let step = matching_step(&secret, input.unwrap_or_default(), Some(last), now()).ok_or(
            ApiError::Access(
                StatusCode::UNAUTHORIZED,
                "MFA_CODE_REQUIRED",
                "Saisissez un nouveau code de votre authentificateur.",
            ),
        )?;
        sqlx::query("UPDATE public.accounts SET mfa_last_step=$2 WHERE id=$1")
            .bind(account)
            .bind(step)
            .execute(db)
            .await?;
        Ok((true, false))
    }
}

/// Les authentificateurs utilisent l'heure UTC par intervalles de trente secondes.
pub(super) fn now() -> i64 {
    sqlx::types::chrono::Utc::now().timestamp().div_euclid(30)
}

/// J'utilise le profil TOTP du client existant. Le calcul HMAC est confié à ring.
/// La réduction à six chiffres suit les vecteurs publics de la RFC 6238.
pub(crate) fn code(secret: &[u8], step: i64) -> String {
    let key = hmac::Key::new(hmac::HMAC_SHA1_FOR_LEGACY_USE_ONLY, secret);
    let mac = hmac::sign(&key, &step.to_be_bytes());
    let bytes = mac.as_ref();
    let offset = usize::from(bytes[19] & 15);
    let value = u32::from_be_bytes([
        bytes[offset],
        bytes[offset + 1],
        bytes[offset + 2],
        bytes[offset + 3],
    ]) & 0x7fff_ffff;
    format!("{:06}", value % 1_000_000)
}

/// Je tolère un pas de décalage d'horloge et refuse les pas déjà utilisés.
/// La comparaison des six chiffres ne s'arrête pas au premier chiffre différent.
pub(super) fn matching_step(
    secret: &[u8],
    input: &str,
    last: Option<i64>,
    current: i64,
) -> Option<i64> {
    if input.len() != 6 || !input.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    let mut matched = None;
    for step in [current, current - 1, current + 1] {
        let same = code(secret, step).as_bytes().ct_eq(input.as_bytes());
        if bool::from(same) && step >= 0 && matched.is_none() {
            matched = Some(step);
        }
    }
    matched.filter(|step| last.is_none_or(|previous| *step > previous))
}

#[cfg(test)]
mod tests {
    use super::*;
    /// Deux instants des vecteurs publiés, réduits à six chiffres comme le client.
    #[test]
    fn published_vectors_and_replay() {
        let secret = b"12345678901234567890";
        assert_eq!(code(secret, 1), "287082");
        assert_eq!(code(secret, 1_111_111_109 / 30), "081804");
        assert_eq!(matching_step(secret, "287082", None, 2), Some(1));
        assert_eq!(matching_step(secret, "287082", Some(1), 2), None);
        assert_eq!(matching_step(secret, "287082", None, 3), None);
        assert_eq!(matching_step(secret, "28708", None, 1), None);
    }

    /// Ni une configuration incomplète ni une copie sur un autre compte ne doivent être acceptées.
    #[test]
    fn installation_key_is_mandatory_and_bound() {
        for mode in ["admins", "all", "invalid"] {
            assert!(Factor::parse(Some(mode), None).is_err());
        }
        for raw in [
            "invalid".to_owned(),
            STANDARD.encode([1; 31]),
            STANDARD.encode([0; 32]),
        ] {
            assert!(Factor::parse(None, Some(&raw)).is_err());
        }
        let first = Factor::parse(
            Some("all"),
            Some(&STANDARD.encode(rand::random::<[u8; 32]>())),
        )
        .unwrap();
        let user = Uuid::new_v4();
        let site = Uuid::new_v4();
        let secret = rand::random::<[u8; 20]>();
        let mut data = first.seal(site, user, &secret).ok().unwrap();
        assert!(
            first
                .open(site, user, &data)
                .is_ok_and(|v| v.as_slice() == secret)
        );
        assert!(first.open(site, Uuid::new_v4(), &data).is_err());
        assert!(first.open(Uuid::new_v4(), user, &data).is_err());
        data[19] ^= 1;
        assert!(first.open(site, user, &data).is_err());
    }
}
