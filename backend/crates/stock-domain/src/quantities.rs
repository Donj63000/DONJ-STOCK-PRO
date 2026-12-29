//! Je tiens les quantités en millièmes d'unité et les masses en grammes.
//! Des types distincts empêchent d'additionner par erreur les pièces et les kilogrammes.

use crate::DomainError;
use std::{collections::BTreeMap, fmt, str::FromStr};

/// Je lis les décimales du formulaire exactement, sans flottant, exposant ni arrondi implicite.
fn parse_thousandths(raw: &str) -> Result<u64, DomainError> {
    let text = raw.trim();
    let (whole, fraction) = match text.split_once('.') {
        Some((_, "")) => return Err(DomainError::InvalidNumber),
        Some(pair) => pair,
        None => (text, ""),
    };
    if whole.is_empty()
        || fraction.len() > 3
        || !whole
            .bytes()
            .chain(fraction.bytes())
            .all(|b| b.is_ascii_digit())
    {
        return Err(DomainError::InvalidNumber);
    }
    let mut result = whole
        .parse::<u64>()
        .map_err(|_| DomainError::InvalidNumber)?;
    for digit in fraction.bytes().chain([b'0'; 3]).take(3) {
        result = result
            .checked_mul(10)
            .and_then(|v| v.checked_add(u64::from(digit - b'0')))
            .ok_or(DomainError::InvalidNumber)?;
    }
    Ok(result)
}

/// Je restitue une chaîne décimale lisible et réutilisable comme entrée sans perte.
fn write_thousandths(value: u64, f: &mut fmt::Formatter<'_>) -> fmt::Result {
    write!(f, "{}", value / 1000)?;
    let fraction = value % 1000;
    if fraction != 0 {
        write!(f, ".{}", format!("{fraction:03}").trim_end_matches('0'))?;
    }
    Ok(())
}

/// Quantité commerciale exprimée dans l'unité d'un produit.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Default)]
pub struct Quantity(u64);

impl Quantity {
    /// J'accepte zéro pour un solde. Une ligne de palette est contrôlée séparément.
    pub const fn from_milli(value: u64) -> Self {
        Self(value)
    }
    /// Je retourne les millièmes d'unité sans changer de référentiel.
    pub const fn as_milli(self) -> u64 {
        self.0
    }
    /// Je refuse tout dépassement de capacité numérique dans un cumul.
    pub fn checked_add(self, other: Self) -> Result<Self, DomainError> {
        self.0
            .checked_add(other.0)
            .map(Self)
            .ok_or(DomainError::InvalidNumber)
    }
    /// Je refuse une sortie ou un reclassement supérieur au solde.
    pub fn checked_sub(self, other: Self) -> Result<Self, DomainError> {
        self.0
            .checked_sub(other.0)
            .map(Self)
            .ok_or(DomainError::InvalidNumber)
    }
}

impl FromStr for Quantity {
    type Err = DomainError;
    /// Je convertis le texte en millièmes de l'unité déclarée.
    fn from_str(raw: &str) -> Result<Self, Self::Err> {
        parse_thousandths(raw).map(Self)
    }
}

impl fmt::Display for Quantity {
    /// Je retire uniquement les zéros fractionnaires non significatifs.
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write_thousandths(self.0, f)
    }
}

/// Masse physique. Le stockage en grammes préserve la précision du kilogramme à trois décimales.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Default)]
pub struct Mass(u64);

impl Mass {
    /// Je construis une masse à partir d'une mesure en grammes.
    pub const fn from_grams(value: u64) -> Self {
        Self(value)
    }
    /// Je lis le nombre entier de grammes pour les contrôles de capacité.
    pub const fn as_grams(self) -> u64 {
        self.0
    }
    /// Je refuse une pesée manquante ou hors du domaine de la colonne numeric(12,3).
    pub(crate) fn valid_measurement(self) -> bool {
        (1..=999_999_999_999).contains(&self.0)
    }
    /// Je vérifie l'addition même pour des lots fournis par un outil externe.
    pub fn checked_add(self, other: Self) -> Result<Self, DomainError> {
        self.0
            .checked_add(other.0)
            .map(Self)
            .ok_or(DomainError::InvalidNumber)
    }
}

impl FromStr for Mass {
    type Err = DomainError;
    /// Je lis des kilogrammes, avec trois décimales au maximum.
    fn from_str(raw: &str) -> Result<Self, Self::Err> {
        parse_thousandths(raw).map(Self)
    }
}

impl fmt::Display for Mass {
    /// Je restitue les kilogrammes attendus sur les formulaires.
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write_thousandths(self.0, f)
    }
}

/// Une ligne validée par le catalogue peut avoir un poids net encore inconnu.
#[derive(Debug, Clone, Copy)]
pub struct PalletLine {
    pub quantity: Quantity,
    pub net_mass: Option<Mass>,
}

/// Je contrôle les lignes et la somme connue même si un poids manque.
/// Je retourne le net total seulement si toutes les lignes ont été pesées.
pub fn validate_composition(
    lines: &[PalletLine],
    gross: Mass,
) -> Result<Option<Mass>, DomainError> {
    validate_arrival(lines, Some(gross))
}

/// Une palette en attente au quai peut être non pesée. Je valide quand même
/// toutes ses lignes sans inventer un poids ni dispenser le futur contrôle.
pub fn validate_arrival(
    lines: &[PalletLine],
    gross: Option<Mass>,
) -> Result<Option<Mass>, DomainError> {
    if !(1..=20).contains(&lines.len()) || gross.is_some_and(|mass| !mass.valid_measurement()) {
        return Err(DomainError::InvalidComposition);
    }
    let mut total = Mass::default();
    let mut complete = true;
    for line in lines {
        if !(1..=999_999_999_999).contains(&line.quantity.0) {
            return Err(DomainError::InvalidComposition);
        }
        match line.net_mass {
            Some(net) if net.valid_measurement() => total = total.checked_add(net)?,
            Some(_) => return Err(DomainError::InvalidComposition),
            None => complete = false,
        }
    }
    if gross.is_some_and(|mass| total > mass) || (total.as_grams() > 999_999_999_999) {
        return Err(DomainError::NetExceedsGross);
    }
    Ok(complete.then_some(total))
}

/// Chaque ligne physique du site est fournie une seule fois après contrôle de sa position.
#[derive(Debug, Clone, Copy)]
pub struct StockLine {
    pub site_id: u64,
    pub product_id: u64,
    pub unit_id: u64,
    pub quantity: Quantity,
    pub reserved: bool,
    pub blocked: bool,
}

/// Une ligne peut figurer dans les deux colonnes d'indisponibilité.
#[derive(Debug, Default, PartialEq, Eq)]
pub struct StockTotal {
    pub physical: Quantity,
    pub reserved: Quantity,
    pub blocked: Quantity,
    pub available: Quantity,
}

/// Je sépare site, produit et unité. Je n'ajoute au disponible que les lignes libres,
/// ce qui évite de déduire deux fois une réservation frappée d'un blocage qualité.
pub fn stock_totals(
    lines: impl IntoIterator<Item = StockLine>,
) -> Result<BTreeMap<(u64, u64, u64), StockTotal>, DomainError> {
    let mut totals = BTreeMap::new();
    for line in lines {
        if line.site_id == 0 || line.product_id == 0 || line.unit_id == 0 || line.quantity.0 == 0 {
            return Err(DomainError::InvalidComposition);
        }
        let total: &mut StockTotal = totals
            .entry((line.site_id, line.product_id, line.unit_id))
            .or_default();
        total.physical = total.physical.checked_add(line.quantity)?;
        if line.reserved {
            total.reserved = total.reserved.checked_add(line.quantity)?;
        }
        if line.blocked {
            total.blocked = total.blocked.checked_add(line.quantity)?;
        }
        if !line.reserved && !line.blocked {
            total.available = total.available.checked_add(line.quantity)?;
        }
    }
    Ok(totals)
}
