//! Je ne charge ni fichier .env voisin ni URL commune aux deux produits.
//! Une erreur de sélection doit empêcher le démarrage avant tout accès au stock.
use crate::Failure;
use sqlx::{
    PgPool,
    postgres::{PgConnectOptions, PgPoolOptions, PgSslMode},
};
use std::{
    env,
    net::{Ipv4Addr, SocketAddr},
    time::Duration,
};
use uuid::Uuid;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Service {
    Stock,
    Control,
}
impl Service {
    /// Chaque service dispose d’un espace de configuration distinct.
    pub fn key(self) -> &'static str {
        match self {
            Self::Stock => "STOCK",
            Self::Control => "CONTROL",
        }
    }
    pub fn name(self) -> &'static str {
        match self {
            Self::Stock => "donj-stock-api",
            Self::Control => "donj-control-api",
        }
    }
    /// Les valeurs manquantes ne doivent jamais retomber sur la base de l’autre serveur.
    pub fn read(self, field: &str) -> Result<String, Failure> {
        env::var(format!("DONJ_{}_{field}", self.key()))
            .ok()
            .filter(|s| !s.trim().is_empty() && s.trim() == s)
            .ok_or(Failure::Config)
    }
    /// Tant que la recette complète de l’accès distant n’a pas eu lieu, je n’écoute que sur le poste.
    pub fn local_addr(self) -> Result<SocketAddr, Failure> {
        let port = self
            .read("PORT")?
            .parse::<u16>()
            .map_err(|_| Failure::Config)?;
        if port == 0 {
            return Err(Failure::Config);
        }
        Ok((Ipv4Addr::LOCALHOST, port).into())
    }
    /// Le client React peut utiliser un relais de développement sur un port distinct.
    /// J'autorise une seule origine explicite sur cette machine, sans joker ni adresse distante.
    pub fn local_origin(self, address: SocketAddr) -> Result<String, Failure> {
        let key = format!("DONJ_{}_WEB_PORT", self.key());
        let port = match env::var(&key) {
            Err(env::VarError::NotPresent) => address.port(),
            Ok(value) => value
                .parse::<u16>()
                .ok()
                .filter(|p| *p > 0)
                .ok_or(Failure::Config)?,
            _ => return Err(Failure::Config),
        };
        Ok(format!("http://127.0.0.1:{port}"))
    }
    /// Les paramètres d’administration ne sont jamais utilisés par le serveur HTTP.
    pub fn identity(self) -> Result<Identity, Failure> {
        let raw_id = self.read("INSTALLATION_ID")?;
        let mode = match self {
            Self::Stock => self.read("MODE")?,
            Self::Control => "registry".to_owned(),
        };
        Identity::new(self, &raw_id, &mode)
    }
}

/// Je conserve l’identité attendue hors de la base afin de détecter une inversion d’URL.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Identity {
    pub service: Service,
    pub id: Uuid,
    pub mode: &'static str,
}
impl Identity {
    /// Le registre ne doit jamais pouvoir devenir une démonstration ou une base de palettes.
    pub fn new(service: Service, raw_id: &str, mode: &str) -> Result<Self, Failure> {
        let id = Uuid::parse_str(raw_id).map_err(|_| Failure::Config)?;
        if id.is_nil() {
            return Err(Failure::Config);
        }
        let mode = match (service, mode) {
            (Service::Stock, "trial") => "trial",
            (Service::Stock, "company") => "company",
            (Service::Control, "registry") => "registry",
            _ => return Err(Failure::Config),
        };
        Ok(Self { service, id, mode })
    }
}

/// Les délais bornés libèrent les opérateurs si la base ne répond pas.
/// Pour les connexions distantes je force la validation du certificat.
pub async fn connect(url: &str) -> Result<PgPool, Failure> {
    let options = url
        .parse::<PgConnectOptions>()
        .map_err(|_| Failure::Config)?;
    let options = if matches!(options.get_host(), "127.0.0.1" | "::1") {
        options
    } else {
        options.ssl_mode(PgSslMode::VerifyFull)
    };
    let pool = PgPoolOptions::new()
        .max_connections(10)
        .acquire_timeout(Duration::from_secs(3))
        .after_connect(|conn, _| {
            Box::pin(async move {
                sqlx::query(
                    "SELECT pg_catalog.set_config('search_path','pg_catalog, public',false),
          pg_catalog.set_config('statement_timeout','10s',false),
          pg_catalog.set_config('lock_timeout','3s',false),
          pg_catalog.set_config('idle_in_transaction_session_timeout','15s',false)",
                )
                .execute(conn)
                .await?;
                Ok(())
            })
        })
        .connect_with(options)
        .await?;
    Ok(pool)
}

#[cfg(test)]
mod tests {
    use super::*;
    /// Une identité absente ou un mode d’une autre édition ne peut pas sélectionner une installation.
    #[test]
    fn rejects_wrong_mode_and_unassigned_identity() {
        let id = Uuid::new_v4().to_string();
        assert!(Identity::new(Service::Stock, &id, "company").is_ok());
        assert!(Identity::new(Service::Control, &id, "trial").is_err());
        assert!(Identity::new(Service::Stock, &Uuid::nil().to_string(), "trial").is_err());
    }
}
