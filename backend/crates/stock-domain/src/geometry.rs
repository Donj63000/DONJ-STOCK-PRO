//! Je déduis les centres et volumes des cases à partir des mesures attestées.
//! Les limites restent exactes au demi-millimètre, y compris pour les dimensions impaires.

use crate::{DomainError, Position};

/// Les axes x et y sont horizontaux. Le niveau monte selon z dans le repère du dépôt.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct PointMm {
    pub x: i32,
    pub y: i32,
    pub z: i32,
}

/// Dimensions utiles d'une case ou encombrement d'une palette chargée.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct DimensionsMm {
    pub width: u32,
    pub depth: u32,
    pub height: u32,
}

impl DimensionsMm {
    /// Je contrôle les trois mesures avant tout calcul. Zéro ne représente jamais une mesure valide.
    pub(crate) fn validate(self) -> Result<(), DomainError> {
        if [self.width, self.depth, self.height]
            .into_iter()
            .all(|mm| (1..=100_000).contains(&mm))
        {
            Ok(())
        } else {
            Err(DomainError::MeasurementsMissing)
        }
    }

    /// Je ne fais pas tourner le support pour tenter de le faire entrer.
    pub fn check_fit(self, load: Self) -> Result<(), DomainError> {
        self.validate()?;
        load.validate()?;
        if load.width > self.width {
            return Err(DomainError::TooWide);
        }
        if load.depth > self.depth {
            return Err(DomainError::TooDeep);
        }
        if load.height > self.height {
            return Err(DomainError::TooHigh);
        }
        Ok(())
    }
}

/// L'origine décrit N1/P01. Le pas horizontal suit la profondeur, le pas vertical le niveau.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Geometry {
    pub origin: PointMm,
    pub step: PointMm,
}

impl Geometry {
    /// Je contrôle les valeurs de l'éditeur et les indices avant la multiplication.
    /// Même à trente profondeurs, les coordonnées calculées tiennent dans un entier signé de 32 bits.
    pub fn coordinates(self, position: Position) -> Result<PointMm, DomainError> {
        position.validate()?;
        for point in [self.origin, self.step] {
            if [point.x, point.y, point.z]
                .into_iter()
                .any(|v| v.unsigned_abs() > 10_000_000)
            {
                return Err(DomainError::InvalidGeometry);
            }
        }
        let depth_offset = i32::from(position.depth - 1);
        Ok(PointMm {
            x: self.origin.x + self.step.x * depth_offset,
            y: self.origin.y + self.step.y * depth_offset,
            z: self.origin.z + self.step.z * i32::from(position.level - 1),
        })
    }

    /// Pour une grille régulière, les deux extrémités suffisent à borner tous les centres.
    /// Les éventuelles exceptions de case nécessitent un calcul avec leurs volumes réels.
    pub fn grid_bounds(
        self,
        levels: u8,
        depths: u8,
        size: DimensionsMm,
    ) -> Result<Bounds, DomainError> {
        size.validate()?;
        let last = self.coordinates(Position {
            level: levels,
            depth: depths,
        })?;
        if (levels > 1 && self.step.z.unsigned_abs() < size.height)
            || (depths > 1
                && self.step.x.unsigned_abs() < size.width
                && self.step.y.unsigned_abs() < size.depth)
        {
            return Err(DomainError::InvalidGeometry);
        }
        Ok(Bounds::new(self.origin, size)?.merge(Bounds::new(last, size)?))
    }
}

/// Je stocke le double des coordonnées pour conserver les demi-millimètres sans arrondir.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Bounds {
    min: [i64; 3],
    max: [i64; 3],
}

impl Bounds {
    /// Je calcule le volume fermé autour du centre mesuré.
    pub fn new(center: PointMm, size: DimensionsMm) -> Result<Self, DomainError> {
        size.validate()?;
        let middle = [center.x, center.y, center.z].map(|v| i64::from(v) * 2);
        let extent = [size.width, size.depth, size.height].map(i64::from);
        Ok(Self {
            min: std::array::from_fn(|i| middle[i] - extent[i]),
            max: std::array::from_fn(|i| middle[i] + extent[i]),
        })
    }

    /// Je fournis les deux coins en demi-millimètres pour l'exclusion géométrique en base.
    pub const fn half_mm(self) -> ([i64; 3], [i64; 3]) {
        (self.min, self.max)
    }

    /// J'inclus les mesures extrêmes, même lorsque la profondeur avance dans le sens négatif.
    pub fn merge(self, other: Self) -> Self {
        Self {
            min: std::array::from_fn(|i| self.min[i].min(other.min[i])),
            max: std::array::from_fn(|i| self.max[i].max(other.max[i])),
        }
    }

    /// Un simple contact entre faces reste permis. L'appelant compare des objets de la même zone.
    pub fn overlaps(self, other: Self) -> bool {
        (0..3).all(|i| self.min[i] < other.max[i] && other.min[i] < self.max[i])
    }
}
