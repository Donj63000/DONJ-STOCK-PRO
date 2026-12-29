//! Je mesure la durée de la tâche complète et le retard de démarrage
//! séparément. Une tentative refusée ne disparaît pas dans une moyenne.
use super::tasks::{NAMES, group};
use serde_json::{Value, json};
use std::time::Duration;

#[derive(Clone, Copy)]
pub(super) struct Measure {
    pub delay: Duration,
    pub elapsed: Duration,
    pub error: Option<u16>,
    pub account: usize,
    pub round: usize,
}

/// Rang supérieur des observations, y compris les réponses en erreur.
pub(super) fn stats(mut values: Vec<Duration>) -> Value {
    if values.is_empty() {
        return Value::Null;
    }
    values.sort_unstable();
    let percentile = |p: usize| values[(p * values.len()).div_ceil(100) - 1].as_micros();
    json!({"p50":percentile(50),"p95":percentile(95),"p99":percentile(99),"max":percentile(100)})
}

/// Pour chaque cycle je conserve les comptes réellement actifs, les statuts
/// d'échec et le volume par métier. Aucun identifiant de session n'est écrit.
pub(super) fn report(samples: &[Measure], round: usize, expected: usize) {
    let rows = samples
        .iter()
        .filter(|v| v.round == round)
        .collect::<Vec<_>>();
    let mut refusals = 0;
    let mut errors = 0;
    let mut count = [0usize; 50];
    let mut failures = [0usize; 50];
    for sample in &rows {
        count[sample.account] += 1;
        if let Some(status) = sample.error {
            failures[sample.account] += 1;
            if (400..500).contains(&status) {
                refusals += 1;
            } else {
                errors += 1;
            }
        }
    }
    for (i, name) in NAMES.into_iter().enumerate() {
        let subset = rows
            .iter()
            .filter(|v| group(v.account).0 == i)
            .collect::<Vec<_>>();
        println!(
            "DONJ_MIXED {}",
            json!({"cycle":round+1,"metier":name,"taches":subset.len(),
        "duree_us":stats(subset.iter().map(|m|m.elapsed).collect()),
        "retard_depart_us":stats(subset.iter().map(|m|m.delay).collect()),
        "codes_erreur":subset.iter().filter_map(|m|m.error).collect::<Vec<_>>()})
        );
    }
    println!(
        "DONJ_MIXED {}",
        json!({"cycle":round+1,"total":rows.len(),"prevu":expected,
    "refus":refusals,"erreurs":errors,"taches_par_compte":count.as_slice(),"echecs_par_compte":failures.as_slice()})
    );
    assert_eq!(errors + refusals, 0, "Échec d'une tâche métier");
    assert_eq!(rows.len(), expected, "Tâches manquantes");
    assert!(count.iter().all(|n| *n > 0));
}

#[test]
fn percentile_rank() {
    let data = stats((1..=50).map(Duration::from_micros).collect());
    assert_eq!(data, json!({"p50":25,"p95":48,"p99":50,"max":50}));
}
