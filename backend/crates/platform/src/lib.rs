//! Je partage uniquement les mécanismes techniques qui doivent rester identiques dans les deux services.
#![forbid(unsafe_code)]
mod config;
mod database;
mod server;
mod web;
pub use config::{Identity, Service, connect};
pub use database::Schema;
pub use server::{Context, MfaRequirement, administration, application, serve, serve_checked};

/// Une erreur SQL peut contenir le nom du poste ou des données de stock.
/// Je communique uniquement la famille d’erreur à la commande qui a échoué.
#[derive(Debug, PartialEq, Eq)]
pub enum Failure {
    Config,
    Database,
    Role,
    Incompatible,
    Bind,
    Shutdown,
}
impl From<sqlx::Error> for Failure {
    fn from(error: sqlx::Error) -> Self {
        if let Some(code) = error.as_database_error().and_then(|e| e.code()) {
            eprintln!("Erreur PostgreSQL, code {code}.");
        }
        Self::Database
    }
}
impl std::fmt::Display for Failure {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(match self {
            Self::Config=>"Configuration invalide ou incomplète. Vérifiez le mode, le port et les variables dédiées.",
            Self::Database=>"La base de données est indisponible ou ne permet pas cette opération.",
            Self::Role=>"Le rôle de l’application est absent ou possède trop de droits.",
            Self::Incompatible=>"Base non conforme à cette installation. Initialisation refusée.",
            Self::Bind=>"Impossible de réserver le port local.",
            Self::Shutdown=>"Le service a été interrompu."
        })
    }
}

/// Les deux familles de commandes rendent un code d’échec exploitable par le lanceur.
pub fn report(result: Result<(), Failure>) -> std::process::ExitCode {
    match result {
        Ok(()) => std::process::ExitCode::SUCCESS,
        Err(reason) => {
            eprintln!("{reason}");
            std::process::ExitCode::FAILURE
        }
    }
}
