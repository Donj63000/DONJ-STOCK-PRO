//! Je contrôle un instantané complet du rack, dont les positions sont exprimées depuis l'allée.
//! Les réservations étrangères sont signalées comme indisponibles par le serveur. Les palettes
//! présentes continuent à peser et à bloquer le passage, indépendamment de leur disponibilité.

use crate::{DimensionsMm, DomainError, Mass};
use std::{cmp::Reverse, collections::HashSet, str::FromStr};

/// Je limite les mécaniques aux deux modes pour lesquels les règles physiques sont définies.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AccessMode {
    Free,
    SingleSideLifo,
}

impl FromStr for AccessMode {
    type Err = DomainError;
    /// Je refuse tout mode inconnu au lieu de présumer un accès libre.
    fn from_str(raw: &str) -> Result<Self, Self::Err> {
        match raw {
            "FREE" => Ok(Self::Free),
            "SINGLE_SIDE_LIFO" => Ok(Self::SingleSideLifo),
            _ => Err(DomainError::InvalidRack),
        }
    }
}

/// Une adresse locale est toujours associée au rack chargé par le serveur.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub struct Position {
    pub level: u8,
    pub depth: u8,
}

impl Position {
    /// Je refuse les indices zéro et les valeurs au-delà du gabarit géré.
    pub(crate) fn validate(self) -> Result<(), DomainError> {
        if !(1..=20).contains(&self.level) || !(1..=30).contains(&self.depth) {
            return Err(DomainError::InvalidPosition);
        }
        Ok(())
    }

    /// Le remplissage part du fond, du niveau le plus bas vers le plus haut.
    fn priority(self) -> (Reverse<u8>, u8) {
        (Reverse(self.depth), self.level)
    }
}

/// Je distingue la disponibilité locale de l'occupation physique.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SlotStatus {
    Available,
    Reserved,
    Blocked,
    Maintenance,
    Disabled,
}

/// Les identifiants sont fournis par l'installation courante, jamais par le nom court du rack.
#[derive(Debug, Clone, Copy)]
pub struct Rack {
    pub id: u64,
    pub mode: AccessMode,
    pub levels: u8,
    pub depths: u8,
    pub available: bool,
    pub measurements_attested: bool,
    pub first_level_on_ground: bool,
    pub max_mass: Option<Mass>,
    /// L'identifiant complet évite de confondre deux catégories UUID.
    pub category_id: Option<u128>,
}

impl Rack {
    /// Je n'exclus une palette de la charge portée que sur un niveau explicitement au sol.
    fn carried(&self, position: Position) -> bool {
        !(self.first_level_on_ground && position.level == 1)
    }

    /// Je refuse un instantané filtré, une case en double ou une palette comptée deux fois.
    /// Sans ce contrôle, une lecture partielle pourrait masquer un bloqueur ou une surcharge.
    fn validate_grid(&self, slots: &[Slot], target: Position) -> Result<(), DomainError> {
        Position {
            level: self.levels,
            depth: self.depths,
        }
        .validate()?;
        if self.id == 0 || slots.len() != usize::from(self.levels) * usize::from(self.depths) {
            return Err(DomainError::InvalidRack);
        }
        let inside = |p: Position| {
            (1..=self.levels).contains(&p.level) && (1..=self.depths).contains(&p.depth)
        };
        if !inside(target) {
            return Err(DomainError::InvalidPosition);
        }
        let mut positions = [0u32; 20];
        let mut pallets = HashSet::with_capacity(slots.len());
        for slot in slots {
            let p = slot.position;
            if slot.rack_id != self.id || !inside(p) {
                return Err(DomainError::InvalidRack);
            }
            let mask = 1u32 << (p.depth - 1);
            let row = &mut positions[usize::from(p.level - 1)];
            if *row & mask != 0 {
                return Err(DomainError::InvalidRack);
            }
            *row |= mask;
            if let Some(occupant) = slot.occupant
                && (occupant.id == 0 || !pallets.insert(occupant.id))
            {
                return Err(DomainError::InvalidRack);
            }
        }
        Ok(())
    }

    /// Je vérifie les mesures du rack attesté et calcule une seule fois la charge portée.
    /// En transfert interne, la masse de la palette déplacée sera ajoutée à sa destination.
    fn carried_mass(&self, slots: &[Slot], moving_id: Option<u64>) -> Result<Mass, DomainError> {
        if !self.measurements_attested
            || invalid_limit(
                self.max_mass,
                !self.first_level_on_ground || self.levels > 1,
            )
        {
            return Err(DomainError::MeasurementsMissing);
        }
        let mut carried = Mass::default();
        for slot in slots {
            slot.dimensions.validate()?;
            let on_beam = self.carried(slot.position);
            if invalid_limit(slot.max_mass, on_beam) {
                return Err(DomainError::MeasurementsMissing);
            }
            if let Some(existing) = slot.occupant
                && on_beam
                && Some(existing.id) != moving_id
            {
                let mass = existing
                    .gross_mass
                    .filter(|m| m.valid_measurement())
                    .ok_or(DomainError::MeasurementsMissing)?;
                carried = carried.checked_add(mass)?;
            }
        }
        Ok(carried)
    }
}

/// Toute capacité déclarée doit être strictement positive, même au sol.
fn invalid_limit(limit: Option<Mass>, required: bool) -> bool {
    limit.map_or(required, |m| !m.valid_measurement())
}

/// Une palette physiquement présente peut encore avoir un poids brut inconnu.
#[derive(Debug, Clone, Copy)]
pub struct Occupant {
    pub id: u64,
    pub gross_mass: Option<Mass>,
}

/// L'occupation reste explicite même lorsque la case est bloquée, réservée ou en maintenance.
#[derive(Debug, Clone, Copy)]
pub struct Slot {
    pub rack_id: u64,
    pub position: Position,
    pub status: SlotStatus,
    pub dimensions: DimensionsMm,
    pub max_mass: Option<Mass>,
    pub occupant: Option<Occupant>,
}

/// La largeur et la profondeur sont celles du support. La hauteur inclut la charge.
/// L'identifiant absent correspond à une nouvelle palette en cours de création.
#[derive(Debug, Clone, Copy)]
pub struct Pallet {
    pub id: Option<u64>,
    pub dimensions: DimensionsMm,
    pub gross_mass: Mass,
    /// L'identifiant complet évite de confondre deux catégories UUID.
    pub category_id: Option<u128>,
}

impl Slot {
    /// Je réutilise la même vérification physique pour la cible et chaque case prioritaire.
    fn fits(&self, rack: &Rack, pallet: &Pallet, carried: Mass) -> Result<(), DomainError> {
        if self.status != SlotStatus::Available {
            return Err(DomainError::LocationUnavailable);
        }
        if self.occupant.is_some() {
            return Err(DomainError::Occupied);
        }
        self.dimensions.check_fit(pallet.dimensions)?;
        if self.max_mass.is_some_and(|limit| pallet.gross_mass > limit) {
            return Err(DomainError::TooHeavy);
        }
        if rack.carried(self.position) {
            let limit = rack.max_mass.ok_or(DomainError::MeasurementsMissing)?;
            if carried.checked_add(pallet.gross_mass)? > limit {
                return Err(DomainError::RackTooHeavy);
            }
        }
        Ok(())
    }
}

/// Je liste les palettes devant la cible, de l'entrée au fond et du haut vers le bas.
/// Une palette plus haute que la cible ou à la même profondeur ne bloque pas son approche.
fn path_blockers(rack: &Rack, slots: &[Slot], target: Position, excluded: Option<u64>) -> Vec<u64> {
    if rack.mode == AccessMode::Free {
        return Vec::new();
    }
    let mut found = Vec::new();
    for slot in slots {
        if let Some(occupant) = slot.occupant
            && Some(occupant.id) != excluded
            && slot.position.depth < target.depth
            && slot.position.level <= target.level
        {
            found.push((
                slot.position.depth,
                Reverse(slot.position.level),
                occupant.id,
            ));
        }
    }
    found.sort_unstable();
    found.into_iter().map(|(_, _, id)| id).collect()
}

/// Je peux encore identifier les obstacles d'une palette dans un rack à mesurer de nouveau.
pub fn blockers(rack: &Rack, slots: &[Slot], target: Position) -> Result<Vec<u64>, DomainError> {
    rack.validate_grid(slots, target)?;
    Ok(path_blockers(rack, slots, target, None))
}

/// Lors d'une correction sur place, la charge précédente quitte le calcul
/// une seule fois. J'exige la même palette dans la même case sans simuler
/// un déplacement qui serait impossible au fond d'un rack profond.
pub fn check_correction(
    rack: &Rack,
    slots: &[Slot],
    target: Position,
    pallet: &Pallet,
) -> Result<(), DomainError> {
    check_fit(rack, slots, target, pallet, true).map(|_| ())
}

/// Je garde exactement les mêmes limites pour une arrivée, un déplacement
/// et une correction afin de ne pas autoriser une surcharge après rangement.
fn check_fit(
    rack: &Rack,
    slots: &[Slot],
    target: Position,
    pallet: &Pallet,
    replacing: bool,
) -> Result<Mass, DomainError> {
    rack.validate_grid(slots, target)?;
    if !rack.available {
        return Err(DomainError::LocationUnavailable);
    }
    if pallet.id == Some(0) || pallet.category_id == Some(0) || rack.category_id == Some(0) {
        return Err(DomainError::InvalidComposition);
    }
    if rack.category_id.is_some() && rack.category_id != pallet.category_id {
        return Err(DomainError::CategoryMismatch);
    }
    if !pallet.gross_mass.valid_measurement() {
        return Err(DomainError::MeasurementsMissing);
    }
    let carried = rack.carried_mass(slots, pallet.id)?;
    let mut selected = slots
        .iter()
        .find(|slot| slot.position == target)
        .copied()
        .ok_or(DomainError::InvalidPosition)?;
    if replacing {
        if pallet.id.is_none() || selected.occupant.map(|o| o.id) != pallet.id {
            return Err(DomainError::InvalidPosition);
        }
        selected.occupant = None;
    }
    selected.fits(rack, pallet, carried)?;
    Ok(carried)
}

/// Je contrôle uniquement l'adresse demandée. La source d'un autre rack doit être
/// vérifiée séparément avec blockers, sous les mêmes verrous que la destination.
pub fn check_admission(
    rack: &Rack,
    slots: &[Slot],
    target: Position,
    pallet: &Pallet,
) -> Result<(), DomainError> {
    let carried = check_fit(rack, slots, target, pallet, false)?;
    if rack.mode == AccessMode::Free {
        return Ok(());
    }
    if let Some(source) = slots
        .iter()
        .find(|s| s.occupant.is_some_and(|o| Some(o.id) == pallet.id))
    {
        let obstacles = path_blockers(rack, slots, source.position, None);
        if !obstacles.is_empty() {
            return Err(DomainError::SourceBlocked(obstacles));
        }
    }
    let priority = slots
        .iter()
        .filter(|s| {
            s.position.priority() < target.priority() && s.fits(rack, pallet, carried).is_ok()
        })
        .min_by_key(|s| s.position.priority());
    if let Some(slot) = priority {
        return Err(DomainError::PutawayOrder(slot.position));
    }
    let obstacles = path_blockers(rack, slots, target, pallet.id);
    if !obstacles.is_empty() {
        return Err(DomainError::PathBlocked(obstacles));
    }
    Ok(())
}
