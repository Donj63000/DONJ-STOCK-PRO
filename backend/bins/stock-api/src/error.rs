//! Je transforme les refus du domaine en messages compréhensibles.
//! Les requêtes, les informations de connexion et les données de l’autre compte restent privées.
use axum::{
    Json,
    http::StatusCode,
    response::{IntoResponse, Response},
};
use serde_json::json;
use stock_application::movement::Refusal;
use stock_domain::DomainError;

pub enum ApiError {
    Invalid,
    Unauthorized,
    Access(StatusCode, &'static str, &'static str),
    Forbidden,
    Busy,
    Unavailable,
    Missing(&'static str),
    Conflict(&'static str, &'static str),
    Movement(Refusal),
}
impl From<sqlx::Error> for ApiError {
    /// La classe technique suffit au diagnostic. Une erreur SQL brute pourrait
    /// contenir un identifiant scanné, le nom d'un client ou une valeur saisie.
    fn from(error: sqlx::Error) -> Self {
        if let Some(code) = error.as_database_error().and_then(|cause| cause.code()) {
            if code == "P5501" {
                return Self::Conflict(
                    "MISSION_RESERVED",
                    "Une mission réserve cette palette ou cette file. Consultez la mission avant de continuer.",
                );
            }
            eprintln!("Opération interrompue, code SQL {code}.");
        } else if matches!(
            error,
            sqlx::Error::ColumnDecode { .. } | sqlx::Error::ColumnNotFound(_)
        ) {
            eprintln!("Lecture interrompue, colonne inattendue.");
        }
        Self::Unavailable
    }
}
impl From<Refusal> for ApiError {
    fn from(cause: Refusal) -> Self {
        match cause {
            Refusal::Unknown(c) => Self::Missing(c),
            Refusal::Invalid => Self::Invalid,
            Refusal::Database => Self::Unavailable,
            Refusal::Forbidden => Self::Forbidden,
            reason => Self::Movement(reason),
        }
    }
}
/// Le même obstacle physique doit avoir la même explication lors d'une réception
/// et lors d'un déplacement. Seule la réception peut ajouter une preuve de refus.
pub(crate) fn physical_message(reason: &DomainError) -> &'static str {
    match reason {
        DomainError::Occupied => "Une autre palette occupe cet emplacement.",
        DomainError::SourceBlocked(_) => "Une palette bloque la sortie.",
        DomainError::PathBlocked(_) => "Le passage vers cet emplacement est bloqué.",
        DomainError::PutawayOrder(_) => {
            "Rangez d’abord la palette dans une position prioritaire au fond."
        }
        DomainError::TooHeavy | DomainError::RackTooHeavy => {
            "La charge dépasserait la capacité autorisée."
        }
        DomainError::TooHigh | DomainError::TooWide | DomainError::TooDeep => {
            "La palette ne tient pas dans cet emplacement."
        }
        DomainError::HeightBelowSupport => {
            "La hauteur totale doit inclure le support. Vérifiez la mesure et le support choisi."
        }
        DomainError::CategoryMismatch => {
            "La catégorie de cette palette ne correspond pas à celle exigée par le rack."
        }
        DomainError::MeasurementsMissing => "Les mesures doivent être vérifiées.",
        _ => "L’emplacement n’est pas disponible.",
    }
}

impl IntoResponse for ApiError {
    /// Une réponse incertaine doit inviter à contrôler la même demande avant tout nouvel envoi.
    fn into_response(self) -> Response {
        let (status, code, message) = match self {
            Self::Access(status, code, message) => (status, code, message),
            Self::Invalid => (
                StatusCode::BAD_REQUEST,
                "INVALID_INPUT",
                "Vérifiez les données saisies.",
            ),
            Self::Unauthorized => (
                StatusCode::UNAUTHORIZED,
                "AUTH_REQUIRED",
                "Connexion requise ou identifiants incorrects.",
            ),
            Self::Forbidden => (
                StatusCode::FORBIDDEN,
                "FORBIDDEN",
                "Vous ne pouvez pas effectuer cette action.",
            ),
            Self::Missing(code) => (StatusCode::NOT_FOUND, code, "Élément introuvable."),
            Self::Busy => {
                let retry = json!({"code":"RATE_LIMITED","message":"Patientez avant de réessayer.","retryAfterSeconds":60});
                return (
                    StatusCode::TOO_MANY_REQUESTS,
                    [("retry-after", "60")],
                    Json(retry),
                )
                    .into_response();
            }
            Self::Conflict(code, msg) | Self::Movement(Refusal::Conflict(code, msg)) => {
                (StatusCode::CONFLICT, code, msg)
            }
            Self::Movement(Refusal::Physical(reason)) => (
                StatusCode::CONFLICT,
                reason.code(),
                physical_message(&reason),
            ),
            _ => (
                StatusCode::SERVICE_UNAVAILABLE,
                "SERVICE_NOT_READY",
                "Service indisponible. Vérifiez le résultat de la demande avant de recommencer.",
            ),
        };
        (status, Json(json!({"code":code,"message":message}))).into_response()
    }
}
