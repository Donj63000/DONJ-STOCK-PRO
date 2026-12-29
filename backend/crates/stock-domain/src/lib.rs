//! Je rassemble les règles calculables à partir des mesures et du stock d'un seul rack.
//! Les appels ne lisent et ne modifient aucune base. Le serveur doit relire les données
//! sous verrou et vérifier les droits, la version, les réservations et le site avant écriture.

#![forbid(unsafe_code)]

mod admission;
mod codes;
mod geometry;
mod height;
mod quantities;
pub mod suggestions;

pub use admission::{
    AccessMode, Occupant, Pallet, Position, Rack, Slot, SlotStatus, blockers, check_admission,
    check_correction,
};
pub use codes::{Scan, ScanKind, parse_scan};
pub use geometry::{Bounds, DimensionsMm, Geometry, PointMm};
pub use height::check_loaded_height;
pub use quantities::{
    Mass, PalletLine, Quantity, StockLine, StockTotal, stock_totals, validate_arrival,
    validate_composition,
};

/// Je conserve les causes de refus et les objets bloquants pour guider l'opérateur.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum DomainError {
    InvalidNumber,
    InvalidComposition,
    NetExceedsGross,
    InvalidGeometry,
    InvalidRack,
    InvalidPosition,
    MeasurementsMissing,
    LocationUnavailable,
    Occupied,
    CategoryMismatch,
    TooWide,
    TooDeep,
    TooHigh,
    HeightBelowSupport,
    TooHeavy,
    RackTooHeavy,
    SourceBlocked(Vec<u64>),
    PathBlocked(Vec<u64>),
    PutawayOrder(Position),
    InvalidCode,
    InvalidCheckDigit,
    UnsupportedGs1,
}

impl DomainError {
    /// Je fournis un code stable pour que l'API puisse traduire le refus sans analyser un texte.
    pub const fn code(&self) -> &'static str {
        match self {
            Self::InvalidNumber | Self::InvalidComposition | Self::NetExceedsGross => {
                "INVALID_INPUT"
            }
            Self::InvalidGeometry => "INVALID_GEOMETRY",
            Self::InvalidRack => "INVALID_RACK",
            Self::InvalidPosition => "LOCATION_NOT_FOUND",
            Self::MeasurementsMissing => "PHYSICAL_DIMENSIONS_MISSING",
            Self::LocationUnavailable => "LOCATION_STATUS_FORBIDDEN",
            Self::Occupied => "LOCATION_ALREADY_OCCUPIED",
            Self::CategoryMismatch => "RACK_STORAGE_CATEGORY_FORBIDDEN",
            Self::TooWide | Self::TooDeep => "PALLET_FOOTPRINT_INCOMPATIBLE",
            Self::TooHigh => "PALLET_TOO_HIGH",
            Self::HeightBelowSupport => "PALLET_HEIGHT_BELOW_SUPPORT",
            Self::TooHeavy => "PALLET_TOO_HEAVY",
            Self::RackTooHeavy => "RACK_TOO_HEAVY",
            Self::SourceBlocked(_) => "PALLET_NOT_ACCESSIBLE",
            Self::PathBlocked(_) => "RACK_PATH_BLOCKED",
            Self::PutawayOrder(_) => "RACK_PUTAWAY_ORDER",
            Self::InvalidCode => "INVALID_EXTERNAL_CODE",
            Self::InvalidCheckDigit => "INVALID_GS1_CHECK_DIGIT",
            Self::UnsupportedGs1 => "UNSUPPORTED_GS1_PAYLOAD",
        }
    }
}
