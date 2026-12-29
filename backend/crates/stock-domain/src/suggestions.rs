//! Je classe les emplacements pendant la lecture des racks d'un même site.
//! Les appels ne réservent aucune place. Le serveur valide le site, la zone, le catalogue,
//! la composition et l'accessibilité de la source, puis relit la destination sous verrou
//! à la confirmation. Aucune limite de résultat ne doit devenir une limite de lecture SQL.

use crate::{
    AccessMode, DomainError, Pallet, Position, Rack, ScanKind, Slot, SlotStatus, check_admission,
    parse_scan,
};
use std::{cmp::Reverse, collections::HashMap};

const DEFAULT_LIMIT: usize = 5;
const MAX_LIMIT: usize = 10;
const SHORT_DLC_DAYS: i32 = 365;

/// Le catalogue fournit une clé de produit stable et une date effective déjà résolue.
/// Les dates sont des numéros de jour UTC dans le même repère que le jour de la demande.
#[derive(Debug, Clone, Copy)]
pub struct Item<'a> {
    pub product: &'a str,
    pub lot: Option<&'a str>,
    pub dlc_day: Option<i32>,
}

/// Je relie chaque ligne à l'identifiant physique de la palette occupant une case.
#[derive(Debug, Clone, Copy)]
pub struct StoredLine<'a> {
    pub pallet_id: u64,
    pub item: Item<'a>,
}

/// Le motif principal reste distinct de l'avertissement de profondeur.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Reason {
    SameLot,
    SameProduct,
    ShortDlcAccessible,
    ShortDlcDeep,
    Compatible,
}

/// Le score le plus faible est le meilleur. Les comptages portent sur des palettes distinctes.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Suggestion {
    pub location_code: String,
    pub aisle: String,
    pub bay: u8,
    pub position: Position,
    pub mode: AccessMode,
    pub score: i32,
    pub same_product_pallet_count: u16,
    pub same_lot_pallet_count: u16,
    pub nearest_dlc_day: Option<i32>,
    pub reason: Reason,
    pub warn_short_dlc_depth: bool,
}

/// Je distingue la couverture du dépôt du nombre de contrôles physiques réellement nécessaires.
#[derive(Debug, Default, PartialEq, Eq)]
pub struct SearchResult {
    pub recommendations: Vec<Suggestion>,
    pub inspected_racks: usize,
    pub inspected_slots: usize,
    pub admission_checks: usize,
}

/// Je reproduis les départages du calcul de référence sur les codes alphanumériques normalisés.
/// En cas d'allées homonymes, le code complet départage aussi les zones de façon déterministe.
#[derive(Debug, PartialEq, Eq, PartialOrd, Ord)]
struct Rank<'a> {
    score: i32,
    lots: Reverse<u16>,
    products: Reverse<u16>,
    aisle: &'a str,
    bay: u8,
    depth: u8,
    level: u8,
    rack: &'a str,
}

impl Suggestion {
    /// La partie rack de l'adresse est séparée des deux suffixes de position.
    fn rank(&self) -> Rank<'_> {
        Rank {
            score: self.score,
            lots: Reverse(self.same_lot_pallet_count),
            products: Reverse(self.same_product_pallet_count),
            aisle: &self.aisle,
            bay: self.bay,
            depth: self.position.depth,
            level: self.position.level,
            rack: self
                .location_code
                .rsplitn(3, '-')
                .nth(2)
                .unwrap_or_default(),
        }
    }
}

/// Je calcule une seule fois les affinités de l'ensemble du rack.
#[derive(Default)]
struct Affinity {
    products: u16,
    lots: u16,
    nearest_dlc: Option<i32>,
}

/// Je conserve les meilleurs résultats confirmés, même si les derniers racks sont les plus adaptés.
/// L'appelant doit fournir chacun des racks une seule fois, avec sa grille et toutes ses lignes.
pub struct Search<'a> {
    pallet: Pallet,
    requested: &'a [Item<'a>],
    short_dlc: bool,
    limit: usize,
    site: Option<String>,
    result: SearchResult,
}

impl<'a> Search<'a> {
    /// Je fige la date de référence pour que le classement reste stable au passage de minuit.
    pub fn new(
        pallet: Pallet,
        requested: &'a [Item<'a>],
        today_utc_day: i32,
        limit: Option<usize>,
    ) -> Result<Self, DomainError> {
        let limit = limit.unwrap_or(DEFAULT_LIMIT).min(MAX_LIMIT);
        if limit == 0
            || !(1..=20).contains(&requested.len())
            || pallet.id == Some(0)
            || pallet.category_id == Some(0)
            || !pallet.gross_mass.valid_measurement()
            || requested.iter().any(|line| {
                line.product.trim().is_empty() || line.lot.is_some_and(|lot| lot.trim().is_empty())
            })
        {
            return Err(DomainError::InvalidComposition);
        }
        pallet.dimensions.validate()?;
        let short_dlc = requested
            .iter()
            .filter_map(|line| line.dlc_day)
            .any(|day| day <= today_utc_day.saturating_add(SHORT_DLC_DAYS));
        Ok(Self {
            pallet,
            requested,
            short_dlc,
            limit,
            site: None,
            result: SearchResult {
                recommendations: Vec::with_capacity(limit),
                ..Default::default()
            },
        })
    }

    /// Je vérifie produit et lot sur la même ligne. Le lot L2 de B ne correspond pas à A/L2
    /// lorsque la palette à ranger contient A/L1 et B/L2. Deux lignes ne valent qu'une palette.
    fn affinity(&self, slots: &[Slot], lines: &[StoredLine<'_>]) -> Result<Affinity, DomainError> {
        let mut flags = HashMap::new();
        for occupant in slots.iter().filter_map(|slot| slot.occupant) {
            if flags.insert(occupant.id, (false, false)).is_some() {
                return Err(DomainError::InvalidRack);
            }
        }
        let mut counts = Affinity::default();
        for line in lines {
            let (product_counted, lot_counted) = flags
                .get_mut(&line.pallet_id)
                .ok_or(DomainError::InvalidRack)?;
            if self.pallet.id == Some(line.pallet_id) {
                continue;
            }
            for requested in self
                .requested
                .iter()
                .filter(|item| item.product == line.item.product)
            {
                if !*product_counted {
                    counts.products += 1;
                    *product_counted = true;
                }
                if !*lot_counted && requested.lot.is_some() && requested.lot == line.item.lot {
                    counts.lots += 1;
                    *lot_counted = true;
                }
                if let Some(day) = line.item.dlc_day {
                    counts.nearest_dlc = Some(counts.nearest_dlc.map_or(day, |old| old.min(day)));
                }
            }
        }
        Ok(counts)
    }

    /// Je parcours toutes les cases disponibles. Je n'écarte sans simulation qu'une case
    /// dont le rang ne peut plus battre les meilleures places déjà validées. Le seuil
    /// s'améliore au fil du parcours, indépendamment de l'ordre des résultats PostgreSQL.
    pub fn inspect(
        &mut self,
        code: &str,
        rack: &Rack,
        slots: &[Slot],
        lines: &[StoredLine<'_>],
    ) -> Result<(), DomainError> {
        let parsed = parse_scan(code)?;
        if parsed.kind != ScanKind::Rack
            || parsed.code != code
            || !(1..=20).contains(&rack.levels)
            || !(1..=30).contains(&rack.depths)
            || slots.len() != usize::from(rack.levels) * usize::from(rack.depths)
        {
            return Err(DomainError::InvalidRack);
        }
        let mut parts = code.split('-');
        let site = parts.next().ok_or(DomainError::InvalidRack)?;
        let aisle = parts.nth(1).ok_or(DomainError::InvalidRack)?;
        let bay: u8 = parts
            .next()
            .and_then(|value| value.parse().ok())
            .ok_or(DomainError::InvalidRack)?;
        if self.site.get_or_insert_with(|| site.to_owned()) != site {
            return Err(DomainError::InvalidRack);
        }
        self.result.inspected_racks += 1;
        self.result.inspected_slots += slots.len();
        if !rack.available || !rack.measurements_attested {
            return Ok(());
        }
        let counts = self.affinity(slots, lines)?;
        let bonus = 1000 * i32::from(counts.lots) + 250 * i32::from(counts.products);
        for slot in slots {
            if slot.rack_id != rack.id
                || slot.position.level > rack.levels
                || slot.position.depth > rack.depths
            {
                return Err(DomainError::InvalidRack);
            }
            slot.position.validate()?;
            if slot.occupant.is_some() || slot.status != SlotStatus::Available {
                continue;
            }
            let Position { level, depth } = slot.position;
            let depth_cost = if self.short_dlc {
                i32::from(depth) * 40
            } else {
                i32::from(rack.depths - depth) * 18
            };
            let score = i32::from(level) * 4 + i32::from(bay) + depth_cost - bonus;
            let rank = Rank {
                score,
                lots: Reverse(counts.lots),
                products: Reverse(counts.products),
                aisle,
                bay,
                depth,
                level,
                rack: code,
            };
            let index = self
                .result
                .recommendations
                .partition_point(|entry| entry.rank() < rank);
            if index >= self.limit {
                continue;
            }
            self.result.admission_checks += 1;
            match check_admission(rack, slots, slot.position, &self.pallet) {
                Ok(()) => {}
                Err(
                    error @ (DomainError::InvalidRack
                    | DomainError::InvalidPosition
                    | DomainError::InvalidComposition
                    | DomainError::SourceBlocked(_)),
                ) => return Err(error),
                Err(_) => continue,
            }
            let warn_short_dlc_depth = self.short_dlc && depth > rack.depths.div_ceil(2);
            let reason = if counts.lots > 0 {
                Reason::SameLot
            } else if counts.products > 0 {
                Reason::SameProduct
            } else if warn_short_dlc_depth {
                Reason::ShortDlcDeep
            } else if self.short_dlc {
                Reason::ShortDlcAccessible
            } else {
                Reason::Compatible
            };
            if self.result.recommendations.len() == self.limit {
                self.result.recommendations.pop();
            }
            self.result.recommendations.insert(
                index,
                Suggestion {
                    location_code: format!("{code}-N{level}-P{depth:02}"),
                    aisle: aisle.to_owned(),
                    bay,
                    position: slot.position,
                    mode: rack.mode,
                    score,
                    reason,
                    warn_short_dlc_depth,
                    same_product_pallet_count: counts.products,
                    same_lot_pallet_count: counts.lots,
                    nearest_dlc_day: counts.nearest_dlc,
                },
            );
        }
        Ok(())
    }

    /// Je rends le classement et les compteurs après lecture complète du périmètre.
    pub fn finish(self) -> SearchResult {
        self.result
    }
}

#[cfg(test)]
mod tests {
    //! Les exemples expriment les règles historiques de classement sur des grilles éphémères.
    //! La comparaison exhaustive vérifie qu'une optimisation de lecture ne modifie pas le podium.
    use super::*;
    use crate::{DimensionsMm, Mass, Occupant};

    const ITEM: Item<'static> = Item {
        product: "A",
        lot: Some("L1"),
        dlc_day: None,
    };
    const CODE: &str = "DEPOT-RESERVE-A1-01";

    /// Je crée deux niveaux de trois profondeurs, sans hypothèse sur l'ordre des lignes SQL.
    fn example() -> (Rack, Vec<Slot>, Pallet) {
        let dimensions = DimensionsMm {
            width: 1000,
            depth: 800,
            height: 1600,
        };
        let rack = Rack {
            id: 1,
            mode: AccessMode::Free,
            levels: 2,
            depths: 3,
            available: true,
            measurements_attested: true,
            first_level_on_ground: false,
            max_mass: Some(Mass::from_grams(3_000_000)),
            category_id: None,
        };
        let slots = (1..=3)
            .flat_map(|depth| {
                (1..=2).map(move |level| Slot {
                    rack_id: 1,
                    position: Position { level, depth },
                    status: SlotStatus::Available,
                    dimensions,
                    max_mass: Some(Mass::from_grams(500_000)),
                    occupant: None,
                })
            })
            .collect();
        let pallet = Pallet {
            id: None,
            gross_mass: Mass::from_grams(500_000),
            dimensions,
            category_id: None,
        };
        (rack, slots, pallet)
    }

    /// Une palette visible compte pour la charge même si ses produits ne correspondent pas.
    fn present(id: u64) -> Occupant {
        Occupant {
            id,
            gross_mass: Some(Mass::from_grams(500_000)),
        }
    }

    /// La place compatible peut se trouver bien après la première page et le plafond des réponses.
    #[test]
    fn last_slot_beyond_five_thousand_is_still_found() {
        let (mut rack, mut slots, pallet) = example();
        for slot in &mut slots {
            slot.dimensions.width -= 1;
        }
        let mut search = Search::new(pallet, &[ITEM], 0, Some(1)).unwrap();
        for number in 1..=1000 {
            rack.id = number;
            for slot in &mut slots {
                slot.rack_id = number;
            }
            if number == 1000 {
                slots[5].dimensions.width += 1;
            }
            search
                .inspect(&format!("DEPOT-RESERVE-A{number}-01"), &rack, &slots, &[])
                .unwrap();
        }
        let result = search.finish();
        assert_eq!(
            (result.inspected_racks, result.inspected_slots),
            (1000, 6000)
        );
        assert_eq!(result.recommendations.len(), 1);
        assert_eq!(
            result.recommendations[0].location_code,
            "DEPOT-RESERVE-A1000-01-N2-P03"
        );
    }

    /// Cas réel du contrat ACC-023, A/L2 ne doit jamais profiter du lot de B/L2.
    #[test]
    fn mixed_pallet_affinity_counts_exact_pairs_once_and_excludes_source() {
        let (rack, mut slots, mut pallet) = example();
        slots[0].occupant = Some(present(7));
        slots[1].occupant = Some(present(8));
        pallet.id = Some(8);
        let requested = [
            ITEM,
            Item {
                product: "B",
                lot: Some("L2"),
                dlc_day: None,
            },
        ];
        let mut lines = [
            StoredLine {
                pallet_id: 7,
                item: Item {
                    product: "A",
                    lot: Some("L2"),
                    dlc_day: Some(600),
                },
            },
            StoredLine {
                pallet_id: 7,
                item: Item {
                    product: "A",
                    lot: None,
                    dlc_day: Some(510),
                },
            },
            StoredLine {
                pallet_id: 7,
                item: Item {
                    product: "C",
                    lot: Some("L1"),
                    dlc_day: Some(1),
                },
            },
            StoredLine {
                pallet_id: 8,
                item: Item {
                    dlc_day: Some(3),
                    ..ITEM
                },
            },
        ];
        let recommend = |rows: &[StoredLine<'_>]| {
            let mut query = Search::new(pallet, &requested, 0, Some(1)).unwrap();
            query.inspect(CODE, &rack, &slots, rows).unwrap();
            query.finish().recommendations.remove(0)
        };
        let wrong_pair = recommend(&lines);
        assert_eq!(
            (
                wrong_pair.same_product_pallet_count,
                wrong_pair.same_lot_pallet_count
            ),
            (1, 0)
        );
        assert_eq!(wrong_pair.nearest_dlc_day, Some(510));
        assert_eq!(wrong_pair.reason, Reason::SameProduct);
        assert_eq!(wrong_pair.score, 5 - 250);
        lines[0].item.lot = Some("L1");
        lines[1].item.lot = Some("L1");
        let exact_pair = recommend(&lines);
        assert_eq!(
            (
                exact_pair.same_product_pallet_count,
                exact_pair.same_lot_pallet_count
            ),
            (1, 1)
        );
        assert_eq!(exact_pair.score, 5 - 250 - 1000);
        assert_eq!(exact_pair.reason, Reason::SameLot);
    }

    /// Une date à 365 jours inclus privilégie l'entrée. LIFO garde la priorité physique.
    #[test]
    fn expiry_threshold_never_overrides_physical_order() {
        let (mut rack, slots, pallet) = example();
        for (day, depth, score) in [
            (None, 3, 5),
            (Some(466), 3, 5),
            (Some(465), 1, 45),
            (Some(90), 1, 45),
        ] {
            let items = [
                ITEM,
                Item {
                    dlc_day: day,
                    ..ITEM
                },
            ];
            let mut search = Search::new(pallet, &items, 100, None).unwrap();
            search.inspect(CODE, &rack, &slots, &[]).unwrap();
            let result = search.finish();
            assert_eq!(result.recommendations.len(), 5);
            let first = &result.recommendations[0];
            assert_eq!((first.position.depth, first.score), (depth, score));
            assert!(!first.warn_short_dlc_depth);
        }
        rack.mode = AccessMode::SingleSideLifo;
        let items = [Item {
            dlc_day: Some(100),
            ..ITEM
        }];
        let mut search = Search::new(pallet, &items, 100, None).unwrap();
        search.inspect(CODE, &rack, &slots, &[]).unwrap();
        let result = search.finish();
        assert_eq!(result.recommendations.len(), 1);
        let first = &result.recommendations[0];
        assert_eq!(first.location_code, "DEPOT-RESERVE-A1-01-N1-P03");
        assert!(first.warn_short_dlc_depth);
        assert_eq!(first.reason, Reason::ShortDlcDeep);
        assert_eq!(first.score, 125);
    }

    /// Un meilleur rack tardif doit remplacer les résultats initiaux. À score égal,
    /// je retrouve les mêmes adresses lorsque le serveur fournit les lignes dans l'autre sens.
    #[test]
    fn ties_are_stable_across_racks_and_admission_work_is_bounded() {
        let (mut rack, mut slots, pallet) = example();
        let mut references = Vec::new();
        for order in [[3, 2, 1], [1, 2, 3]] {
            let mut search = Search::new(pallet, &[ITEM], 0, Some(50)).unwrap();
            for number in order {
                rack.id = number;
                slots.reverse();
                for slot in &mut slots {
                    slot.rack_id = number;
                }
                search
                    .inspect(&format!("DEPOT-RESERVE-A{number}-01"), &rack, &slots, &[])
                    .unwrap();
            }
            let result = search.finish();
            assert_eq!(result.recommendations.len(), 10);
            assert_eq!(result.inspected_slots, 18);
            assert!(result.admission_checks < result.inspected_slots);
            assert_eq!(result.recommendations[0].aisle, "A1");
            references.push(result.recommendations);
        }
        assert_eq!(references[0], references[1]);
    }

    /// J'évalue sans raccourci les 64 répartitions d'occupation de cette grille, dans
    /// les deux modes et aux deux régimes de date, puis compare le résultat du tri complet.
    #[test]
    fn bounded_ranking_matches_exhaustive_reference_for_256_grids() {
        let (mut rack, mut slots, pallet) = example();
        for mask in 0..64 {
            for (i, slot) in slots.iter_mut().enumerate() {
                slot.occupant = (mask & (1 << i) != 0).then(|| present(i as u64 + 1));
            }
            for mode in [AccessMode::Free, AccessMode::SingleSideLifo] {
                rack.mode = mode;
                for short in [false, true] {
                    let mut expected = Vec::new();
                    for slot in &slots {
                        let p = slot.position;
                        if check_admission(&rack, &slots, p, &pallet).is_ok() {
                            let cost = if short {
                                40 * i32::from(p.depth)
                            } else {
                                18 * i32::from(3 - p.depth)
                            };
                            expected.push((cost + 4 * i32::from(p.level) + 1, p.depth, p.level));
                        }
                    }
                    expected.sort_unstable();
                    expected.truncate(2);
                    let items = [Item {
                        dlc_day: short.then_some(10),
                        ..ITEM
                    }];
                    let mut query = Search::new(pallet, &items, 0, Some(2)).unwrap();
                    query.inspect(CODE, &rack, &slots, &[]).unwrap();
                    let actual: Vec<_> = query
                        .finish()
                        .recommendations
                        .into_iter()
                        .map(|s| (s.score, s.position.depth, s.position.level))
                        .collect();
                    assert_eq!(
                        actual, expected,
                        "occupation={mask}, mode={mode:?}, date courte={short}"
                    );
                }
            }
        }
    }

    /// Un rack saturé n'offre aucune place. Deux sites homonymes ne fusionnent jamais.
    #[test]
    fn saturation_and_inconsistent_scope_never_invent_an_address() {
        let (rack, mut slots, pallet) = example();
        for (index, slot) in slots.iter_mut().enumerate() {
            slot.occupant = Some(present(index as u64 + 1));
        }
        let mut search = Search::new(pallet, &[ITEM], 0, Some(1)).unwrap();
        search.inspect(CODE, &rack, &slots, &[]).unwrap();
        assert_eq!(
            search.inspect("AUTRE-RESERVE-A1-01", &rack, &slots, &[]),
            Err(DomainError::InvalidRack)
        );
        assert!(search.finish().recommendations.is_empty());
        assert!(Search::new(pallet, &[ITEM], 0, Some(0)).is_err());
        assert!(Search::new(pallet, &[], 0, None).is_err());
    }
}
