//! Je compare les choix du moteur aux sous-ensembles possibles et vérifie
//! que les limites de calcul ne font pas disparaître le volume de secours.
use super::{
    combinations::{Candidate, select},
    *,
};

fn criteria(target: i64, strict: bool) -> input::Criteria {
    let mut value = json!({"productId":Uuid::new_v4(),"targetQuantity":target});
    if strict {
        value["optimizationMode"] = json!("FEFO_STRICT");
    }
    serde_json::from_value::<Input>(value)
        .unwrap()
        .checked(Uuid::new_v4())
        .unwrap_or_else(|_| panic!("critères"))
}

fn row(qty: i64, date: i32) -> Candidate {
    Candidate {
        qty: qty * 1000,
        days: vec![(date, qty * 1000)],
        stop: scoring::Stop {
            pick: 90,
            ..Default::default()
        },
        penalty: 0,
    }
}

#[test]
fn exhaustive_reference() {
    let sizes = [13, 21, 34, 8, 2, 2, 6, 9, 10];
    let items = sizes.map(|q| row(q, 3));
    for target in 1..=110 {
        let expected = (1..1usize << items.len())
            .map(|mask| {
                let ids = (0..items.len())
                    .filter(|i| mask & (1 << i) != 0)
                    .collect::<Vec<_>>();
                let quantity = ids.iter().map(|&i| sizes[i]).sum::<i64>();
                // Même travée, aucun obstacle. Je calcule directement le prix
                // des prises, des supports supplémentaires et de l'écart arrondi.
                let short = (target - quantity).max(0);
                let extra = (quantity - target).max(0);
                let score = 90 * ids.len() as i64
                    + 45 * (ids.len() as i64 - 1)
                    + ((short * 9000 + extra * 3500) + target / 2) / target;
                (short, score, extra, ids.len(), ids)
            })
            .min()
            .unwrap();
        let selected = select(
            &items,
            &criteria(target, false),
            Instant::now() + Duration::from_secs(2),
        )
        .unwrap_or_else(|_| panic!("calcul"));
        assert_eq!(selected[0].ids, expected.4);
    }
}

/// Je vérifie le désaccord volontaire entre un trajet plus court et la
/// priorité de date. Un petit surplus peut éviter deux manutentions.
#[test]
fn same_rack_obstacle_and_rotation() {
    let mut rows = [row(100, 1), row(1, 2), row(101, 2)];
    for (i, item) in rows.iter_mut().enumerate() {
        item.stop.pallet = i;
    }
    rows[0].stop.approach = 8;
    rows[0].stop.blockers = vec![1];
    rows[1].stop.approach = 4;
    rows[2].stop.rack = 1;
    rows[2].stop.approach = 200;
    let run = |strict| {
        select(
            &rows,
            &criteria(100, strict),
            Instant::now() + Duration::from_secs(2),
        )
        .unwrap_or_else(|_| panic!("calcul"))
    };
    let balanced = run(false);
    assert_eq!(balanced[0].ids, [0, 1]);
    // Deux prises, une approche de 4, aucun obstacle externe, un pourcent
    // de surplus et une seule pénalité de palette supplémentaire.
    assert_eq!(balanced[0].score.access, 184);
    assert_eq!(balanced[0].score.blockers, 0);
    assert_eq!(balanced[0].score.total(), 264);
    let fefo = run(true);
    assert_eq!(fefo[0].ids, [0]);
    assert_eq!(fefo[0].score.access, 303);
}

/// L'obstacle commun, l'approche et le changement de travée ne doivent
/// jamais être facturés pour chacune des palettes d'un groupe.
#[test]
fn common_obstacle_and_rack_change() {
    let mut rows = [row(10, 1), row(10, 1), row(10, 1)];
    for (i, item) in rows.iter_mut().enumerate() {
        item.stop.pallet = i;
    }
    rows[0].stop.blockers = vec![3];
    rows[1].stop.blockers = vec![3];
    rows[2].stop.rack = 1;
    let result = select(
        &rows,
        &criteria(30, false),
        Instant::now() + Duration::from_secs(2),
    )
    .unwrap_or_else(|_| panic!("calcul"));
    let score = result[0].score;
    assert_eq!(score.racks, 2);
    assert_eq!(score.access, 270 + 180 + 50 + 55);
    assert_eq!(score.route, 160);
    assert_eq!(score.count, 90);
    assert_eq!(score.blockers, 20);
}

#[test]
fn strict_date_then_surplus_and_deadline() {
    let items = [row(10, i32::MAX), row(7, 3), row(5, 1), row(10, 4)];
    let c = criteria(10, true);
    assert!(matches!(
        select(&items, &c, Instant::now()),
        Err(ApiError::Busy)
    ));
    let selected = select(&items, &c, Instant::now() + Duration::from_secs(2))
        .unwrap_or_else(|_| panic!("calcul"));
    assert_eq!(selected[0].ids, [1, 2]);
    assert_eq!(input::milli("0.001").ok(), Some(1));
    assert!(input::milli("0.0001").is_err());
    assert!(input::query("productId=x&productId=y").is_err());
}

#[test]
fn bounds_and_largest_fallback() {
    for n in [18, 19, 40, 41, 260, 261] {
        let mut items = vec![row(1, 3); n];
        items[n - 1] = row(500, 3);
        let selected = select(
            &items,
            &criteria(600, false),
            Instant::now() + Duration::from_secs(4),
        )
        .unwrap_or_else(|_| panic!("calcul {n}"));
        assert_eq!(selected[0].qty, (499 + n.min(40) as i64) * 1000);
        assert!(selected[0].ids.contains(&(n - 1)));
    }
}
