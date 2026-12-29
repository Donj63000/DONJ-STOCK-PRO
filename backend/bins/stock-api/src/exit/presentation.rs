//! Je fournis à la préparation des quantités lisibles et les obstacles
//! réellement observés. Les temps restent indicatifs et n'autorisent jamais
//! un départ. Les contrôles physiques sont refaits lors de la confirmation.
use super::{
    combinations::{Candidate, State},
    input::{Criteria, amount},
    scoring::{Index, weights},
    source::Pool,
    stale,
};
use crate::ApiError;
use serde_json::{Value, json};
use sqlx::types::chrono::NaiveDate;
use std::collections::{BTreeMap, BTreeSet};

pub(super) fn strategy(c: &Criteria) -> Value {
    let [day, obstacle, missing, low, excess, rack, count] = weights(c);
    json!({"mode":c.mode,"dlcPreference":c.preference,"maxDlcDeltaDays":c.days,
    "maxDlcDeltaYears":c.raw.max_dlc_delta_years.unwrap_or(c.days as f64/365.0),
    "timingModel":{"palletPickSeconds":90,"blockerMoveSeconds":180,"heightBlockerMoveSeconds":210,
       "depthStepSeconds":20,"levelLiftSeconds":35,"rackManeuverSeconds":25,"rackSwitchSeconds":55,"travelMmPerSecond":900},
    "quantityModel":{"unit":"unité du produit","resolution":0.001,"beamWidth":750,"maxSelectedPallets":40,
       "maxOveragePercent":12,"maxOverage":1000},
    "scoringWeights":{"accessMultiplier":1,"dlcDayPenaltySeconds":day,"blockerPenaltySeconds":obstacle,
      "missingDlcPenaltySeconds":missing,"missingQuantityPenaltySeconds":low,"surplusQuantityPenaltySeconds":excess,
      "rackSpreadPenaltySeconds":rack,"palletCountPenaltySeconds":count}})
}

fn day(v: &Value) -> Option<NaiveDate> {
    NaiveDate::parse_from_str(v.as_str()?, "%Y-%m-%d").ok()
}
fn number(v: &Value) -> i64 {
    v.as_i64().unwrap_or_default()
}

/// Un obstacle commun à plusieurs palettes n'est déplacé qu'une fois. Je
/// distingue la même ligne des obstacles sous les niveaux à atteindre.
fn access(selected: &[&Value]) -> Value {
    let own = selected
        .iter()
        .filter_map(|s| s["code"].as_str())
        .collect::<BTreeSet<_>>();
    let mut depth = BTreeSet::new();
    let mut racks = BTreeMap::<&str, i64>::new();
    let mut travel = 0;
    let mut lift = 0;

    for v in selected {
        let approach = number(&v["approach"]);
        racks
            .entry(v["rackKey"].as_str().unwrap_or_default())
            .and_modify(|cost| *cost = (*cost).min(approach))
            .or_insert(approach);
        travel += (number(&v["depth"]) - 1) * 20;
        lift += (number(&v["level"]) - 1) * 35;
        for obstacle in v["obstacles"].as_array().into_iter().flatten() {
            if let Some(code) = obstacle["code"].as_str()
                && !own.contains(code)
            {
                depth.insert(code);
            }
        }
    }
    let approach = racks.values().sum::<i64>();
    let maneuvers = if depth.is_empty() {
        0
    } else {
        25 * racks.len() as i64
    };
    let switches = racks.len().saturating_sub(1) * 55;
    let picking = 90 * selected.len();
    let handling = depth.len() * 180;
    let total = (picking + switches + handling) as i64 + travel + lift + approach + maneuvers;
    let racks = racks.keys().collect::<Vec<_>>();
    json!({"blockedByPalletCodes":depth,"depthBlockedByPalletCodes":depth,"heightBlockedByPalletCodes":[],
    "rackKeys":racks,"accessCost":{"estimatedSeconds":total,"estimatedMinutes":total as f64/60.0,
      "palletPickSeconds":picking,"blockerHandlingSeconds":handling,"depthBlockerHandlingSeconds":depth.len()*180,
      "heightBlockerHandlingSeconds":0,"depthTravelSeconds":travel,"liftSeconds":lift,
      "approachTravelSeconds":approach,"rackManeuverSeconds":maneuvers,"rackSwitchSeconds":switches,
      "fifoPenaltySeconds":0,"score":total}})
}

pub(super) fn candidates(
    pool: &Pool,
    c: &Criteria,
) -> Result<(Vec<Value>, Vec<Candidate>), ApiError> {
    let [daily, obstacle, unknown, _, _, _, _] = weights(c);
    let mut index = Index::default();
    let mut list = Vec::new();
    let mut rows = Vec::new();
    for (i, v) in pool.rows.iter().enumerate() {
        let mut item = v.clone();
        let mut projection = access(&[v]);
        let first = day(&v["dlc"]);
        let delta = first
            .zip(day(&pool.stats["earliestDlc"]))
            .map(|(a, b)| (a - b).num_days());
        let latest = day(&v["latest"])
            .zip(day(&pool.stats["latestDlc"]))
            .map(|(a, b)| (b - a).num_days());
        let wanted = first.zip(c.date).map(|(a, b)| (a - b).num_days().abs());
        let diff = match c.preference.as_str() {
            "TARGET_DATE" => wanted,
            "LONGEST_DLC" => latest,
            "DATE_WINDOW" | "IGNORE_DLC" => Some(0),
            _ => delta,
        };
        let penalty = diff.map_or(unknown, |d| daily * d);
        let barriers = projection["blockedByPalletCodes"]
            .as_array()
            .ok_or_else(stale)?
            .len();
        let seconds = number(&projection["accessCost"]["score"]);
        let cost = seconds + obstacle * barriers as i64;
        let candidate = Candidate::new(v, index.stop(v)?, penalty)?;
        item["fifoRank"] = json!(i + 1);
        item["dlcDeltaDays"] = json!(delta);
        item["latestDlcDeltaDays"] = json!(latest);
        item["dlcTargetDeltaDays"] = json!(wanted);
        item["blockingPalletCount"] = json!(barriers);
        item["selectionScore"] = json!({"total":cost+penalty,"accessScore":seconds,"dlcScore":penalty,
        "blockerScore":cost-seconds,"reasonCode":if diff.is_none(){"MISSING_DLC"}else if c.mode=="BALANCED"{"BALANCED_SCORE"}else{&c.mode}});
        item["selectionReason"] = json!(if barriers == 0 {
            "Accès direct à la palette."
        } else {
            "Dégagez les palettes signalées avant le prélèvement."
        });
        if let Some(obj) = item.as_object_mut() {
            for key in [
                "obstacles",
                "locationId",
                "revision",
                "version",
                "latest",
                "approach",
            ] {
                obj.remove(key);
            }
        }
        for key in [
            "blockedByPalletCodes",
            "depthBlockedByPalletCodes",
            "heightBlockedByPalletCodes",
            "accessCost",
        ] {
            item[key] = projection[key].take();
        }
        rows.push(candidate);
        list.push(item);
    }
    Ok((list, rows))
}

/// Je présente les quantités séparément et n'invente aucune équivalence de
/// masse ou de conditionnement entre les articles de la palette.
pub(super) fn plan(
    c: &Criteria,
    pool: &Pool,
    items: &[Value],
    s: &State,
    n: usize,
) -> (Value, Value) {
    let mut order = s.ids.clone();
    order.sort_by_key(|i| {
        let v = &pool.rows[*i];
        (
            v["rackKey"].as_str(),
            number(&v["depth"]),
            -number(&v["level"]),
        )
    });
    let rows = order.iter().map(|i| &pool.rows[*i]).collect::<Vec<_>>();
    let selected = order.iter().map(|i| &items[*i]).collect::<Vec<_>>();
    let mut plan = access(&rows);
    let access = number(&plan["accessCost"]["estimatedSeconds"]);
    let blockers = plan["blockedByPalletCodes"].as_array().map_or(0, Vec::len);
    let racks = plan["rackKeys"].as_array().map_or(0, Vec::len);
    let deficit = c.target.unwrap_or(s.qty) - s.qty;
    let (miss, extra) = (deficit.max(0), (-deficit).max(0));
    let mut warnings = Vec::new();
    if miss > 0 {
        warnings.push("La demande reste partiellement couverte.");
    }
    if extra > 0 {
        warnings.push(
            "La palette entière entraîne un surplus. Vérifiez la quantité avant de confirmer.",
        );
    }
    if selected.iter().any(|v| {
        v["accompanyingItems"]
            .as_array()
            .is_some_and(|a| !a.is_empty())
    }) {
        warnings.push("Des lignes accompagnantes partiront avec les palettes. Contrôlez les autres articles et lots.");
    }
    if blockers > 0 {
        warnings.push("Des palettes sont à écarter. Une mission guidera leur remise en rack.");
    }
    // Je présente exactement les composantes comparées lors de la recherche.
    let grouped = s.score;
    debug_assert_eq!(grouped.access, access);
    debug_assert_eq!(grouped.racks, racks as i64);
    let reason = if c.target.is_none() {
        "NO_TARGET_SINGLE"
    } else if deficit == 0 {
        "TARGET_REACHED"
    } else if miss > 0 {
        "TARGET_PARTIAL_STOCK"
    } else if c.mode == "FEFO_STRICT" {
        "FEFO_STRICT"
    } else {
        "TARGET_CLOSEST"
    };
    let values = json!({"id":format!("PLAN-{}",n+1),"selectedPallets":selected,"palletCount":order.len(),
    "totalQuantity":amount(s.qty),"unitLabel":selected[0]["unitLabel"],"targetQuantity":c.target.map(amount),
    "quantityGap":c.target.map(|_|amount(-deficit)),"missingQuantity":amount(miss),"surplusQuantity":amount(extra),
    "quantityCoveragePercent":c.target.map(|t|s.qty as f64*100.0/t as f64),
    "uniqueRackCount":racks,"warnings":warnings,
    "selectionScore":{"total":grouped.total(),"accessScore":access,"dlcScore":grouped.dlc,"quantityScore":grouped.quantity,
      "routeScore":grouped.route,"blockerScore":grouped.blockers,"palletCountScore":grouped.count,"reasonCode":reason},
    "selectionReason":format!("{} palette(s) entière(s) sur {} travée(s). {} obstacle(s) à remettre.",order.len(),racks,blockers)});
    if let (Some(a), Some(b)) = (plan.as_object_mut(), values.as_object()) {
        a.extend(b.clone());
    }
    (plan, json!(rows))
}
