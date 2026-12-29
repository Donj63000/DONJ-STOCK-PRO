//! Je chiffre le trajet du groupe effectivement proposé. Une palette à sortir
//! ne devient pas un obstacle facturé à sa voisine. Les gestes communs à deux
//! prélèvements restent comptés une seule fois dans le calcul et sur la fiche.
use super::{combinations::Candidate, input::Criteria, stale};
use crate::ApiError;
use serde_json::Value;
use std::collections::BTreeMap;

/// Les profils reprennent les pondérations historiques en secondes de pénalité.
pub(super) fn weights(c: &Criteria) -> [i64; 7] {
    match c.mode.as_str() {
        "DLC_PRIORITY" => [240, 10, 36000, 85, 35, 120, 40],
        "ACCESS_FIRST" => [18, 8, 7200, 75, 30, 260, 60],
        "FEFO_STRICT" => [900, 10, 72000, 95, 40, 110, 35],
        _ => [75, 20, 18000, 90, 35, 160, 45],
    }
}

#[derive(Default)]
pub(super) struct Index<'a> {
    racks: BTreeMap<&'a str, usize>,
    pallets: BTreeMap<&'a str, usize>,
}

#[derive(Clone, Debug, Default)]
pub(super) struct Stop {
    pub rack: usize,
    pub pallet: usize,
    pub blockers: Vec<usize>,
    pub approach: i64,
    pub pick: i64,
}

impl<'a> Index<'a> {
    /// Je donne une adresse compacte à chaque identifiant du résultat SQL.
    /// La recherche combinatoire n'a ainsi aucune chaîne à recopier ou à trier.
    pub fn stop(&mut self, v: &'a Value) -> Result<Stop, ApiError> {
        fn key<'a>(index: &mut BTreeMap<&'a str, usize>, v: &'a Value) -> Result<usize, ApiError> {
            let next = index.len();
            Ok(*index.entry(v.as_str().ok_or_else(stale)?).or_insert(next))
        }
        let rack = key(&mut self.racks, &v["rackKey"])?;
        let pallet = key(&mut self.pallets, &v["code"])?;
        let blockers = v["obstacles"]
            .as_array()
            .ok_or_else(stale)?
            .iter()
            .map(|b| key(&mut self.pallets, &b["code"]))
            .collect::<Result<_, _>>()?;
        let approach = v["approach"].as_i64().ok_or_else(stale)?;
        let pick = 90
            + (v["depth"].as_i64().ok_or_else(stale)? - 1) * 20
            + (v["level"].as_i64().ok_or_else(stale)? - 1) * 35;
        Ok(Stop {
            rack,
            pallet,
            blockers,
            approach,
            pick,
        })
    }
}

#[derive(Debug, Clone, Copy, Default)]
pub(super) struct Score {
    pub racks: i64,
    pub access: i64,
    pub dlc: i64,
    pub quantity: i64,
    pub route: i64,
    pub blockers: i64,
    pub count: i64,
}
impl Score {
    pub fn total(&self) -> i64 {
        self.access + self.dlc + self.quantity + self.route + self.blockers + self.count
    }
}

/// Une marque différente à chaque essai dispense de vider tous les tableaux
/// pour chaque combinaison. Les limites de recherche bornent aussi la mémoire.
pub(super) struct Calculator {
    tick: usize,
    racks: Vec<(usize, i64)>,
    pallets: Vec<usize>,
    weights: [i64; 7],
    target: Option<i64>,
}
impl Calculator {
    pub fn new(rows: &[Candidate], c: &Criteria) -> Self {
        let racks = rows.iter().map(|r| r.stop.rack).max().unwrap_or(0) + 1;
        let pallets = rows
            .iter()
            .flat_map(|r| std::iter::once(r.stop.pallet).chain(r.stop.blockers.iter().copied()))
            .max()
            .unwrap_or(0)
            + 1;
        Self {
            tick: 0,
            racks: vec![(0, 0); racks],
            pallets: vec![0; pallets],
            weights: weights(c),
            target: c.target,
        }
    }

    /// Une approche par travée, à la plus courte distance observée. Le passage
    /// au niveau inférieur fait partie des obstacles devant la cible, et ne
    /// déclenche pas une seconde manutention au titre de la hauteur.
    pub fn evaluate(&mut self, rows: &[Candidate], ids: &[usize], qty: i64) -> Score {
        self.tick += 1;
        let [_, obstacle, _, missing, extra, spread, pallet] = self.weights;
        let mut racks = 0;
        let mut dlc = 0;
        let mut access = 0;
        for &i in ids {
            let item = &rows[i];
            let stop = &item.stop;
            self.pallets[stop.pallet] = self.tick;
            dlc += item.penalty;
            access += stop.pick;
            let (seen, shortest) = &mut self.racks[stop.rack];
            if *seen != self.tick {
                *seen = self.tick;
                *shortest = stop.approach;
                access += stop.approach;
                racks += 1;
            } else if stop.approach < *shortest {
                access += stop.approach - *shortest;
                *shortest = stop.approach;
            }
        }
        let mut barriers = 0;
        for &i in ids {
            for &code in &rows[i].stop.blockers {
                if self.pallets[code] != self.tick {
                    self.pallets[code] = self.tick;
                    barriers += 1;
                }
            }
        }
        let changes = (racks - 1).max(0);
        access += 55 * changes + 180 * barriers + if barriers > 0 { 25 * racks } else { 0 };
        // Le quotient est arrondi au plus proche seulement après le calcul
        // du pourcentage en millièmes entiers. Aucun flottant ne tranche un ex æquo.
        let quantity = self.target.map_or(0, |t| {
            let weight = if qty < t { missing } else { extra };
            let points = i128::from((qty - t).abs()) * 100 * i128::from(weight);
            ((points + i128::from(t) / 2) / i128::from(t)) as i64
        });
        Score {
            racks,
            access,
            dlc,
            quantity,
            route: changes * spread,
            blockers: barriers * obstacle,
            count: ids.len().saturating_sub(1) as i64 * pallet,
        }
    }
}
