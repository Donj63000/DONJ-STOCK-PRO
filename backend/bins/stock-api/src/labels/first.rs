//! Je réserve une seule première étiquette par réception. Une panne de papier
//! ou une réponse perdue permet la reprise du même numéro. Seul un responsable
//! peut reprendre l'impression d'un autre opérateur ou demander un duplicata.

use super::{
    Error, Result,
    input::Format,
    repository::{self, Job, Target},
};
use sqlx::PgConnection;
use uuid::Uuid;

/// L'auteur d'origine vient du mouvement de création, indépendant des déplacements ultérieurs.
pub(super) async fn target(
    db: &mut PgConnection,
    code: String,
    actor: Uuid,
    manager: bool,
) -> Result<Target> {
    let target = repository::targets(db, "PALLET", &[code])
        .await?
        .pop()
        .ok_or_else(Error::missing)?;
    if !manager && target.owner != Some(actor) {
        return Err(Error::permission());
    }
    Ok(target)
}

/// La relation est immuable dès sa création. Le verrou de palette sérialise les reprises.
pub(super) async fn assigned(db: &mut PgConnection, pallet: Uuid) -> Result<Option<i64>> {
    Ok(sqlx::query_scalar(
        "SELECT print_job_id FROM public.pallet_first_label_requests WHERE pallet_id=$1",
    )
    .bind(pallet)
    .fetch_optional(db)
    .await?)
}

/// Je recherche une demande sur tout l'historique, y compris au-delà des cinquante
/// lignes visibles à l'écran. Un duplicata contrôlé par un responsable fait foi.
async fn latest(db: &mut PgConnection, pallet: Uuid, status: &str) -> Result<Option<Job>> {
    let id = sqlx::query_scalar::<_, i64>(
        "SELECT id FROM public.label_print_jobs
        WHERE pallet_id=$1 AND status=$2 ORDER BY id DESC LIMIT 1",
    )
    .bind(pallet)
    .bind(status)
    .fetch_optional(&mut *db)
    .await?;
    if let Some(id) = id {
        return Ok(repository::jobs(db, &[id], true).await?.pop());
    }
    Ok(None)
}

/// Deux agents en concurrence retrouvent le même travail. Une préparation existante
/// est rattachée à la réception sans réinitialiser ses choix d'impression.
pub(super) async fn prepare(
    db: &mut PgConnection,
    actor: Uuid,
    target: Target,
    format: Format,
) -> Result<Job> {
    if let Some(id) = assigned(db, target.id).await? {
        let first = repository::jobs(db, &[id], true)
            .await?
            .pop()
            .ok_or_else(Error::missing)?;
        if first.status == "PRINTED" {
            return Ok(first);
        }
        if target.printed
            && let Some(printed) = latest(db, target.id, "PRINTED").await?
        {
            return Ok(printed);
        }
        if first.status != "REQUESTED" || target.printed {
            return Err(Error::conflict(
                "LABEL_FIRST_SUPERVISOR_REQUIRED",
                "Un responsable doit terminer cette impression.",
            ));
        }
        target.printable("PALLET", first.reason.as_deref())?;
        return Ok(first);
    }
    if target.printed {
        return Err(Error::conflict(
            "LABEL_FIRST_ALREADY_PRINTED",
            "Une réimpression nécessite un responsable et un motif.",
        ));
    }
    target.printable("PALLET", format.reason.as_deref())?;
    let pallet = target.id;
    let job = match latest(db, pallet, "REQUESTED").await? {
        Some(pending) => pending,
        None => repository::prepare(db, actor, "PALLET", &[target], &format, false)
            .await?
            .pop()
            .ok_or_else(Error::missing)?,
    };
    sqlx::query("INSERT INTO public.pallet_first_label_requests(pallet_id,print_job_id,created_by) VALUES($1,$2,$3)")
        .bind(pallet).bind(job.id).bind(actor).execute(&mut *db).await?;
    repository::audit(db, actor, &[job.id], "LABEL_FIRST_PRINT_ASSIGNED", None).await?;
    Ok(job)
}
