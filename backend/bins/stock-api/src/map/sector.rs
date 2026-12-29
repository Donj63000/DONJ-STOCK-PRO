//! Je limite le rendu à un secteur de travées entières. Même à la frontière
//! d'un secteur, aucune palette en profondeur ne perd ses obstacles à l'écran.
use super::ApiError;
use serde::Serialize;
use std::ops::Range;

const MAX_SLOTS: i32 = 2500;

/// Les bornes sont les adresses physiques complètes. Une allée peut avoir
/// le même nom dans deux dépôts, et un secteur peut couvrir plusieurs allées.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct Summary {
    sector: u32,
    first_rack: String,
    last_rack: String,
    location_count: i32,
}

/// Je signale explicitement que les totaux affichés portent sur un sous-ensemble.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Window {
    sector: u32,
    sector_count: u32,
    scope_locations: i64,
    sectors: Vec<Summary>,
    #[serde(skip)]
    pub range: Range<usize>,
    #[serde(skip)]
    pub expected: i64,
}

/// Je parcours une fois les tailles de travées. Une grille est limitée à 20
/// niveaux de 30 cases. Une taille hors limites indique une incohérence en base.
pub(super) fn select(sizes: &[i32], codes: &[String], requested: u32) -> Result<Window, ApiError> {
    if sizes.len() != codes.len() || codes.windows(2).any(|pair| pair[0] >= pair[1]) {
        return Err(ApiError::Unavailable);
    }
    let mut window = Window {
        sector: requested,
        sector_count: 1,
        scope_locations: 0,
        sectors: Vec::new(),
        range: 0..0,
        expected: 0,
    };
    let (mut start, mut used) = (0, 0);
    for (index, &size) in sizes.iter().enumerate() {
        if !(1..=600).contains(&size) {
            return Err(ApiError::Unavailable);
        }
        if used + size > MAX_SLOTS {
            window.record(codes, start..index, used);
            start = index;
            used = 0;
        }
        used += size;
        window.scope_locations += i64::from(size);
    }
    if used > 0 {
        window.record(codes, start..sizes.len(), used);
    }
    if requested == 0 || requested > window.sector_count {
        return Err(ApiError::Invalid);
    }
    Ok(window)
}

impl Window {
    /// La plage servant à lire les palettes fournit aussi les bornes du sommaire.
    /// Une travée qui dépasse le budget commence toujours le secteur suivant.
    fn record(&mut self, codes: &[String], range: Range<usize>, volume: i32) {
        self.sector_count = self.sectors.len() as u32 + 1;
        self.sectors.push(Summary {
            sector: self.sector_count,
            first_rack: codes[range.start].clone(),
            last_rack: codes[range.end - 1].clone(),
            location_count: volume,
        });
        if self.sector_count == self.sector {
            self.range = range;
            self.expected = i64::from(volume);
        }
    }

    /// Les petites cartes conservent le contrat actuel et leurs totaux complets.
    pub(super) fn is_single(&self) -> bool {
        self.sector_count == 1
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Une travée de 600 cases ne se fractionne jamais pour remplir une page.
    #[test]
    fn sectors_keep_each_rack_whole() {
        let sizes = [600, 600, 600, 600, 101, 600, 600, 600, 599, 1];
        let codes = (1..=10)
            .map(|i| format!("SITE-ZONE-A1-{i:02}"))
            .collect::<Vec<_>>();
        let part =
            |page| select(&sizes, &codes, page).unwrap_or_else(|_| panic!("Secteur {page} absent"));
        let a = part(1);
        let b = part(2);
        let c = part(3);
        assert_eq!((a.range, b.range, c.range), (0..4, 4..9, 9..10));
        assert_eq!((a.expected, b.expected, c.expected), (2400, 2500, 1));
        assert_eq!(a.scope_locations, 4901);
        assert_eq!(b.sector_count, 3);
        for (page, start, end, volume) in [(1, 0, 3, 2400), (2, 4, 8, 2500), (3, 9, 9, 1)] {
            let summary = &b.sectors[page - 1];
            assert_eq!(summary.sector, page as u32);
            assert_eq!(summary.first_rack, codes[start]);
            assert_eq!(summary.last_rack, codes[end]);
            assert_eq!(summary.location_count, volume);
        }
        assert!(select(&sizes, &codes, 0).is_err());
        assert!(select(&sizes, &codes, 4).is_err());
        assert!(select(&[601], &codes[..1], 1).is_err());
        assert!(select(&[], &[], 1).is_ok_and(|window| window.is_single()));
    }

    /// Je contrôle la vue intermédiaire et la fin d'une grande zone sur les seules
    /// dimensions de travées. Aucune palette n'est nécessaire pour établir le sommaire.
    #[test]
    fn full_directory_matches_a_direct_jump() {
        let codes = (1..=50)
            .flat_map(|aisle| (1..=50).map(move |bay| format!("DEPOT-Z-A{aisle:02}-{bay:02}")))
            .collect::<Vec<_>>();
        let sizes = vec![50; codes.len()];
        let directory = |page| {
            let window = select(&sizes, &codes, page).unwrap_or_else(|_| panic!("Sommaire absent"));
            assert_eq!(window.scope_locations, 125_000);
            assert_eq!(window.sector_count, 50);
            assert_eq!(window.expected, 2500);
            assert_eq!(window.range.start, (page as usize - 1) * 50);
            serde_json::to_value(window).unwrap()["sectors"].clone()
        };
        let first = directory(1);
        assert_eq!(directory(27), first);
        assert_eq!(directory(50), first);
        assert_eq!(
            first[26],
            serde_json::json!({"sector":27,"firstRack":"DEPOT-Z-A27-01","lastRack":"DEPOT-Z-A27-50","locationCount":2500})
        );
        assert!(select(&sizes, &codes[1..], 1).is_err());
        assert!(select(&[1, 1], &[codes[1].clone(), codes[0].clone()], 1).is_err());
    }
}
