//! Je ne valide qu'une préparation encore ouverte et liée à la bonne cible.
//! Pour une planche de cases, le premier, le milieu et le dernier exemplaire
//! suivent l'ordre de l'écran. Seules les demandes réellement scannées ont une preuve.

use super::{
    Error, Result,
    input::Decision,
    repository::{self, Job, Target},
};
use sqlx::PgConnection;
use std::collections::HashMap;
use stock_domain::parse_scan;
use uuid::Uuid;

/// Les cibles sont verrouillées avant les demandes, dans le même ordre que lors
/// d'une préparation. Une annulation concurrente ne pourra pas être écrasée.
async fn lock(db: &mut PgConnection, ids: &[i64]) -> Result<(Vec<Job>, HashMap<Uuid, Target>)> {
    let discovered = repository::jobs(db, ids, false).await?;
    let mut targets = HashMap::new();
    for kind in ["PALLET", "RACK", "LOCATION"] {
        let codes: Vec<_> = discovered
            .iter()
            .filter(|j| j.kind == kind)
            .map(|j| j.code.clone())
            .collect();
        if !codes.is_empty() {
            for target in repository::targets(db, kind, &codes).await? {
                targets.insert(target.id, target);
            }
        }
    }
    Ok((repository::jobs(db, ids, true).await?, targets))
}

/// Aucun échantillonnage sur plusieurs palettes, ni sur des préparations disparates.
/// Seule une planche d'emplacements issue de la même demande peut être échantillonnée.
fn required(jobs: &[Job], printed: bool) -> Vec<i64> {
    if !printed {
        return Vec::new();
    }
    if jobs.len() > 3
        && jobs[0].batch.is_some()
        && jobs
            .iter()
            .all(|job| job.kind == "LOCATION" && job.batch == jobs[0].batch)
    {
        return vec![jobs[0].id, jobs[jobs.len() / 2].id, jobs[jobs.len() - 1].id];
    }
    jobs.iter().map(|j| j.id).collect()
}

/// Je compare la lecture normalisée au code figé de ce travail, jamais à un
/// identifiant fourni séparément. Une tentative incorrecte n'est pas archivée.
fn check(job: &Job, scan: Option<&String>, required: bool) -> Result<Option<String>> {
    if let Some(raw) = scan {
        if !parse_scan(raw).is_ok_and(|parsed| parsed.code == job.code) {
            return Err(Error::conflict(
                "LABEL_SCAN_MISMATCH",
                "Le code scanné ne correspond pas à cette étiquette.",
            ));
        }
        Ok(Some(job.code.clone()))
    } else if required {
        Err(Error::invalid())
    } else {
        Ok(None)
    }
}

/// La première impression tolère une panne de papier et la perte d'une réponse.
/// Une réimpression classique reste une nouvelle demande contrôlée par le responsable.
pub(super) async fn finish(
    db: &mut PgConnection,
    actor: Uuid,
    input: Decision,
    first: bool,
) -> Result<(Vec<Job>, Vec<i64>)> {
    let (jobs, targets) = lock(db, &input.ids).await?;
    let printed = input.status == "PRINTED";
    let needed = required(&jobs, printed);
    let mut scans = Vec::new();
    for job in &jobs {
        if job.status != "REQUESTED" && !(first && job.status == input.status) {
            return Err(Error::conflict(
                "PRINT_JOB_ALREADY_COMPLETED",
                "Cette demande est déjà terminée.",
            ));
        }
        let scan = if printed {
            check(
                job,
                input.single.as_ref().or_else(|| input.scans.get(&job.id)),
                needed.contains(&job.id),
            )?
        } else {
            None
        };
        if printed && job.status == "REQUESTED" {
            let target = targets.get(&job.target).ok_or_else(Error::concurrent)?;
            if target.code != job.code {
                return Err(Error::concurrent());
            }
            target.printable(&job.kind, job.reason.as_deref())?;
        }
        scans.push(scan);
    }
    if first {
        let job = jobs.first().ok_or_else(Error::missing)?;
        if job.status == input.status {
            return Ok((jobs, needed));
        }
        if input.status == "FAILED" {
            repository::audit(
                db,
                actor,
                &input.ids,
                "LABEL_FIRST_PRINT_ATTEMPT_FAILED",
                input.reason.as_deref(),
            )
            .await?;
            return Ok((jobs, needed));
        }
    }
    let changed = sqlx::query(
        "UPDATE public.label_print_jobs j SET status=$1,completed_by=$2,
        completed_at=clock_timestamp(),completion_reason=$3,verified_code=controls.scan
        FROM unnest($4::bigint[],$5::text[]) AS controls(id,scan)
        WHERE j.id=controls.id AND j.status='REQUESTED'",
    )
    .bind(&input.status)
    .bind(actor)
    .bind(&input.reason)
    .bind(&input.ids)
    .bind(&scans)
    .execute(&mut *db)
    .await?;
    if changed.rows_affected() != input.ids.len() as u64 {
        return Err(Error::concurrent());
    }
    let event = match input.status.as_str() {
        "PRINTED" => "LABEL_PRINTED",
        "FAILED" => "LABEL_PRINT_FAILED",
        "CANCELLED" => "LABEL_PRINT_CANCELLED",
        _ => return Err(Error::invalid()),
    };
    repository::audit(db, actor, &input.ids, event, None).await?;
    Ok((repository::jobs(db, &input.ids, false).await?, needed))
}
