//! À la prise de poste, plusieurs personnes peuvent se connecter ensemble.
//! Je borne séparément le nombre de demandes par identifiant, le total de
//! l’installation et la mémoire consacrée aux vérifications de mots de passe.
use crate::ApiError;
use platform::Failure;
use sha2::{Digest, Sha256};
use std::{
    collections::VecDeque,
    sync::{Arc, Mutex},
    time::{Duration, Instant},
};
use tokio::sync::{OwnedSemaphorePermit, Semaphore};

const INDIVIDUAL: usize = 10;
const MINUTE: Duration = Duration::from_secs(60);

/// Le plafond habituel reste en place si l’exploitant ne choisit aucun réglage.
/// Une valeur vide, invalide ou trop grande doit arrêter le démarrage.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct LoginPolicy(usize);

impl Default for LoginPolicy {
    fn default() -> Self {
        Self(INDIVIDUAL)
    }
}

impl LoginPolicy {
    /// La plage couvre une relève de cinquante personnes, avec une limite ferme
    /// de 120 demandes en mémoire. Aucun réglage ne désactive le plafond individuel.
    pub fn parse(raw: Option<&str>) -> Result<Self, Failure> {
        let Some(value) = raw else {
            return Ok(Self::default());
        };
        let maximum = value.parse::<usize>().map_err(|_| Failure::Config)?;
        if !(INDIVIDUAL..=120).contains(&maximum) || value != maximum.to_string() {
            return Err(Failure::Config);
        }
        Ok(Self(maximum))
    }
}

/// Les deux adresses du client partagent le même registre. Je ne garde pas les
/// identifiants en clair et je ne crée pas de compteur pour les demandes refusées.
#[derive(Default)]
struct Attempts(VecDeque<(Instant, [u8; 32])>);

impl Attempts {
    /// Je réserve une place avant toute lecture SQL, y compris pour un compte
    /// inconnu. La fenêtre avance sans remettre tous les compteurs à zéro d’un coup.
    fn reserve(
        &mut self,
        policy: LoginPolicy,
        username: &str,
        now: Instant,
    ) -> Result<(), ApiError> {
        while self
            .0
            .front()
            .is_some_and(|(start, _)| now.duration_since(*start) >= MINUTE)
        {
            self.0.pop_front();
        }
        let key: [u8; 32] = Sha256::digest(username.as_bytes()).into();
        if self.0.len() >= policy.0
            || self.0.iter().filter(|(_, id)| *id == key).count() >= INDIVIDUAL
        {
            return Err(ApiError::Busy);
        }
        self.0.push_back((now, key));
        Ok(())
    }
}

#[derive(Clone)]
pub(super) struct LoginGate {
    attempts: Arc<Mutex<Attempts>>,
    policy: LoginPolicy,
    capacity: Arc<Semaphore>,
}

impl LoginGate {
    /// Les opérations de compte partagent les mêmes deux places de calcul.
    pub(super) fn new(policy: LoginPolicy, capacity: Arc<Semaphore>) -> Self {
        Self {
            attempts: Arc::default(),
            policy,
            capacity,
        }
    }

    /// Une relève peut attendre son tour sans occuper de connexion SQL.
    /// La durée maximale est inférieure à la fenêtre du quota, donc la file
    /// reste bornée même si les calculs ralentissent. Une annulation ne rend
    /// pas de tentative et la vérification conserve sa place jusqu’à sa fin.
    pub(super) async fn admit(&self, username: &str) -> Result<OwnedSemaphorePermit, ApiError> {
        self.attempts
            .lock()
            .map_err(|_| ApiError::Unavailable)?
            .reserve(self.policy, username, Instant::now())?;
        tokio::time::timeout(
            Duration::from_secs(45),
            self.capacity.clone().acquire_owned(),
        )
        .await
        .map_err(|_| ApiError::Busy)?
        .map_err(|_| ApiError::Unavailable)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Je ne laisse aucune valeur interprétée comme « sans limite » passer au démarrage.
    #[test]
    fn bounded_policy_is_explicit() {
        assert_eq!(LoginPolicy::parse(None), Ok(LoginPolicy(10)));
        for value in ["10", "50", "120"] {
            assert!(LoginPolicy::parse(Some(value)).is_ok());
        }
        for value in ["", "0", "9", "050", " 50", "+50", "121", "non"] {
            assert_eq!(LoginPolicy::parse(Some(value)), Err(Failure::Config));
        }
    }

    /// Un compte très sollicité ne dépense pas le budget de ses collègues.
    /// Je vérifie aussi la seconde exacte où la plus ancienne tentative expire.
    #[test]
    fn colleagues_have_distinct_rolling_limits() {
        let mut attempts = Attempts::default();
        let now = Instant::now();
        for i in 0..10 {
            assert!(
                attempts
                    .reserve(LoginPolicy(60), "quart", now + Duration::from_secs(i))
                    .is_ok()
            );
        }
        let later = now + Duration::from_secs(59);
        assert!(matches!(
            attempts.reserve(LoginPolicy(60), "quart", later),
            Err(ApiError::Busy)
        ));
        assert!(attempts.reserve(LoginPolicy(60), "autre", later).is_ok());
        assert!(
            attempts
                .reserve(LoginPolicy(60), "quart", now + MINUTE)
                .is_ok()
        );
        assert!(matches!(
            attempts.reserve(LoginPolicy(60), "quart", now + MINUTE),
            Err(ApiError::Busy)
        ));
    }

    /// Même en variant les noms, la file reste bornée et un refus ne remplace
    /// aucune tentative encore active. Ces compteurs ne dépendent pas du client.
    #[test]
    fn installation_budget_keeps_active_attempts() {
        let mut attempts = Attempts::default();
        let now = Instant::now();
        for i in 0..50 {
            assert!(
                attempts
                    .reserve(LoginPolicy(50), &format!("poste{i}"), now)
                    .is_ok()
            );
        }
        assert!(matches!(
            attempts.reserve(LoginPolicy(50), "autre", now),
            Err(ApiError::Busy)
        ));
        assert_eq!(attempts.0.len(), 50);
        assert!(
            attempts
                .reserve(LoginPolicy(50), "autre", now + MINUTE)
                .is_ok()
        );
        assert_eq!(attempts.0.len(), 1);
    }
}
