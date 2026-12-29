//! Je compare en millièmes les palettes entières, sans faire d'appoint fictif.
//! Jusqu'à 18 palettes je parcours toutes les combinaisons. Au-delà, je borne
//! les états en mémoire et conserve séparément la meilleure preuve de volume.
use super::{
    input::{Criteria, milli},
    scoring::{Calculator, Score, Stop},
    stale,
};
use crate::ApiError;
use serde_json::Value;
use sqlx::types::chrono::NaiveDate;
use std::{
    cmp::{Ordering, Reverse},
    collections::{BTreeMap, BTreeSet},
    time::Instant,
};

#[derive(Clone, Debug)]
pub(super) struct Candidate {
    pub qty: i64,
    pub days: Vec<(i32, i64)>,
    pub penalty: i64,
    pub stop: Stop,
}
impl Candidate {
    /// La date d'une palette mixte ne remplace jamais la répartition des lots.
    /// Une quantité sans échéance reste derrière les dates connues.
    pub fn new(v: &Value, stop: Stop, penalty: i64) -> Result<Self, ApiError> {
        let mut groups = BTreeMap::new();
        for line in v["matchingItems"].as_array().ok_or_else(stale)? {
            let day = if let Some(date) = line["dlc"].as_str() {
                NaiveDate::parse_from_str(date, "%Y-%m-%d")
                    .map_err(|_| ApiError::Invalid)?
                    .signed_duration_since(NaiveDate::MIN)
                    .num_days() as i32
            } else {
                i32::MAX
            };
            *groups.entry(day).or_insert(0) += milli(line["quantity"].as_str().ok_or_else(stale)?)?;
        }
        Ok(Self {
            qty: groups.values().sum(),
            days: groups.into_iter().collect(),
            penalty,
            stop,
        })
    }
}

#[derive(Clone, Default, Debug)]
pub(super) struct State {
    pub ids: Vec<usize>,
    pub qty: i64,
    // Une liste ordonnée de (jour, quantité prioritaire) se compare directement.
    profile: Vec<(i32, Reverse<i64>)>,
    pub score: Score,
}

impl State {
    /// Je plafonne la couverture par date à la demande. Un surplus de lots
    /// urgents ne permet pas de prendre une deuxième palette déjà inutile.
    fn add(
        &self,
        index: usize,
        rows: &[Candidate],
        c: &Criteria,
        calculator: &mut Calculator,
    ) -> Self {
        let row = &rows[index];
        let mut next = self.clone();
        next.ids.push(index);
        next.qty += row.qty;
        next.score = calculator.evaluate(rows, &next.ids, next.qty);
        if c.mode == "FEFO_STRICT" {
            for (day, qty) in &row.days {
                match next.profile.binary_search_by_key(day, |p| p.0) {
                    Ok(i) => next.profile[i].1.0 += qty,
                    Err(i) => next.profile.insert(i, (*day, Reverse(*qty))),
                }
            }
            let mut left = c.target.unwrap_or(i64::MAX);
            next.profile.retain_mut(|(_, Reverse(q))| {
                *q = (*q).min(left);
                left -= *q;
                *q > 0
            });
        }
        next
    }

    /// L'égalité complète est départagée par les indices de la liste SQL stable.
    fn compare(&self, other: &Self, c: &Criteria) -> Ordering {
        let missing = |qty: i64| c.target.map_or(0, |t| (t - qty).max(0));
        let surplus = |qty: i64| c.target.map_or(0, |t| (qty - t).max(0));
        missing(self.qty)
            .cmp(&missing(other.qty))
            .then_with(|| {
                if c.mode == "FEFO_STRICT" {
                    // À préfixe égal et sans cible, une quantité supplémentaire
                    // sur une date ultérieure améliore la couverture cumulée.
                    self.profile
                        .iter()
                        .zip(&other.profile)
                        .map(|(a, b)| a.cmp(b))
                        .find(|ord| *ord != Ordering::Equal)
                        .unwrap_or_else(|| other.profile.len().cmp(&self.profile.len()))
                } else {
                    self.score.total().cmp(&other.score.total())
                }
            })
            .then_with(|| surplus(self.qty).cmp(&surplus(other.qty)))
            .then_with(|| self.score.racks.cmp(&other.score.racks))
            .then_with(|| self.score.access.cmp(&other.score.access))
            .then_with(|| self.ids.cmp(&other.ids))
    }
}

fn save(best: &mut Vec<State>, candidate: &State, c: &Criteria) {
    if best.len() > c.alternatives
        && best
            .last()
            .is_some_and(|s| s.compare(candidate, c) != Ordering::Greater)
    {
        return;
    }
    let at = best.partition_point(|s| s.compare(candidate, c) == Ordering::Less);
    if best.get(at).is_none_or(|s| s.ids != candidate.ids) {
        best.insert(at, candidate.clone());
        best.truncate(c.alternatives + 1);
    }
}

/// En cas de date limite atteinte la boucle elle-même s'arrête. Un délai HTTP
/// seul ne suffirait pas à interrompre une tâche bloquante côté serveur.
pub(super) fn select(
    rows: &[Candidate],
    c: &Criteria,
    deadline: Instant,
) -> Result<Vec<State>, ApiError> {
    let mut calculator = Calculator::new(rows, c);
    let mut best = Vec::new();
    if Instant::now() >= deadline {
        return Err(ApiError::Busy);
    }
    if let Some(target) = c.target {
        // Le plafond de 260 n'inclut pas cette branche. Le tri SQL garde aussi
        // les 40 plus fortes quantités sur l'ensemble du dépôt.
        let mut large = (0..rows.len()).collect::<Vec<_>>();
        large.sort_by_key(|i| Reverse(rows[*i].qty));
        let mut ids = Vec::new();
        let mut total = 0;
        for i in large.into_iter().take(40) {
            ids.push(i);
            total += rows[i].qty;
            if total >= target {
                break;
            }
        }
        if !ids.is_empty() {
            ids.sort_unstable();
            let fallback = ids
                .into_iter()
                .fold(State::default(), |s, i| s.add(i, rows, c, &mut calculator));
            save(&mut best, &fallback, c);
        }
    }
    let mut states = vec![State::default()];
    for i in 0..rows.len().min(260) {
        if Instant::now() >= deadline {
            return Err(ApiError::Busy);
        }
        let n = states.len();
        for ix in 0..n {
            if ix % 256 == 0 && Instant::now() >= deadline {
                return Err(ApiError::Busy);
            }
            if states[ix].ids.len() >= 40 {
                continue;
            }
            let next = states[ix].add(i, rows, c, &mut calculator);
            save(&mut best, &next, c);
            // Même une demande couverte peut profiter d'une palette placée
            // devant la cible : la prendre évite de la déplacer puis de la remettre.
            if c.target.is_some() && i + 1 < rows.len().min(260) {
                states.push(next);
            }
        }
        if rows.len() > 18 && states.len() > 750 {
            // Plusieurs volumes et nombres de palettes restent représentés
            // afin de pouvoir combiner un petit reliquat avec la prochaine charge.
            states.sort_unstable_by(|a, b| a.compare(b, c));
            let mut buckets = BTreeMap::<(i64, usize), usize>::new();
            let mut kept = BTreeSet::new();
            states.retain(|s| {
                if s.ids.is_empty() {
                    return true;
                }
                if kept.len() >= 749 {
                    return false;
                }
                let bucket = (
                    s.qty.saturating_mul(100) / c.target.unwrap_or(1),
                    s.ids.len(),
                );
                let count = buckets.entry(bucket).or_default();
                if *count >= 5 {
                    return false;
                }
                *count += 1;
                kept.insert(s.ids.clone());
                true
            });
        }
    }
    if Instant::now() >= deadline {
        return Err(ApiError::Busy);
    }
    Ok(best)
}
