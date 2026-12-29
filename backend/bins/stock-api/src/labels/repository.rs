//! Je fixe les cibles sous verrou avant d'écrire une préparation ou un résultat.
//! Une planche est traitée par requêtes groupées. Chaque étiquette garde son
//! identité, son état final et sa propre ligne d'audit au sein de la transaction.

use super::{Error, Result, input::Format, render};
use crate::ApiError;
use serde_json::{Value, json};
use sqlx::{PgConnection, Row};
use std::collections::HashMap;
use uuid::Uuid;

pub(super) struct Target {
    pub id: Uuid,
    pub code: String,
    pub status: String,
    pub printed: bool,
    pub owner: Option<Uuid>,
}
impl Target {
    /// Je vérifie les blocages à la préparation et à nouveau au contrôle. Une
    /// réimpression de palette demande toujours un motif, même des mois après.
    pub fn printable(&self, kind: &str, reason: Option<&str>) -> Result<()> {
        if self.status == "DISABLED" {
            return Err(Error::conflict(
                "LABEL_TARGET_STATUS_FORBIDDEN",
                "Cette cible est désactivée.",
            ));
        }
        if kind == "PALLET" {
            if !matches!(
                self.status.as_str(),
                "IN_STOCK" | "BLOCKED" | "QUARANTINE" | "DAMAGED"
            ) {
                return Err(Error::conflict(
                    "LABEL_TARGET_STATUS_FORBIDDEN",
                    "Le statut de la palette interdit cette impression.",
                ));
            }
            if (self.printed || self.status != "IN_STOCK") && reason.is_none() {
                return Err(Error::reason());
            }
        } else if matches!(self.status.as_str(), "BLOCKED" | "MAINTENANCE") && reason.is_none() {
            return Err(Error::invalid());
        }
        Ok(())
    }
}

/// Les palettes sont verrouillées avant les racks comme lors d'un mouvement.
/// Je ne mélange pas deux allées homonymes. Une case n'est reconnue que si son
/// adresse correspond au site, à la zone et à sa position dans le rack.
pub(super) async fn targets(
    db: &mut PgConnection,
    kind: &str,
    codes: &[String],
) -> Result<Vec<Target>> {
    let (sql,missing)=match kind{
        "PALLET"=>("SELECT p.id,p.code,p.status,
            EXISTS(SELECT FROM public.label_print_jobs j WHERE j.pallet_id=p.id AND j.status='PRINTED') AS printed,
            (SELECT actor_id FROM public.movements m WHERE m.pallet_id=p.id AND m.kind='CREATE' ORDER BY happened_at LIMIT 1) AS owner
            FROM public.pallets p WHERE p.code=ANY($1::text[]) ORDER BY p.id FOR UPDATE OF p","PALLET_NOT_FOUND"),
        "RACK"=>("SELECT r.public_id AS id,r.code,CASE WHEN r.available THEN 'AVAILABLE' ELSE 'DISABLED' END AS status,
            false AS printed,NULL::uuid AS owner
            FROM public.racks r JOIN public.sites s ON s.id=r.site_id
            JOIN public.zones z ON z.id=r.zone_id AND z.site_id=r.site_id
            WHERE r.archived_at IS NULL AND r.code=ANY($1::text[]) AND split_part(r.code,'-',1)=s.code AND split_part(r.code,'-',2)=z.code
            ORDER BY r.id FOR UPDATE OF r","RACK_NOT_FOUND"),
        "LOCATION"=>("SELECT l.id,l.code,CASE WHEN r.available THEN l.status ELSE 'DISABLED' END AS status,
            false AS printed,NULL::uuid AS owner FROM public.locations l JOIN public.racks r ON r.id=l.rack_id
            JOIN public.sites s ON s.id=r.site_id JOIN public.zones z ON z.id=r.zone_id AND z.site_id=r.site_id
            WHERE l.archived_at IS NULL AND r.archived_at IS NULL AND l.code=ANY($1::text[]) AND split_part(r.code,'-',1)=s.code AND split_part(r.code,'-',2)=z.code
              AND l.code=(r.code||'-N'||l.level_no||'-P'||lpad(l.depth_no::text,2,'0'))
            ORDER BY r.id,l.id FOR UPDATE OF r,l","LOCATION_NOT_FOUND"),
        _=>return Err(Error::invalid())
    };
    let rows = sqlx::query(sql).bind(codes).fetch_all(&mut *db).await?;
    let mut found = HashMap::new();
    for row in rows {
        let code: String = row.try_get("code")?;
        found.insert(
            code.clone(),
            Target {
                id: row.try_get("id")?,
                code,
                status: row.try_get("status")?,
                printed: row.try_get("printed")?,
                owner: row.try_get("owner")?,
            },
        );
    }
    // Une confirmation concurrente peut avoir fini pendant l'attente du verrou.
    // Je relis ce point après l'acquisition pour ne jamais omettre le motif requis.
    if kind == "PALLET" {
        let printed = sqlx::query_scalar::<_, String>(
            "SELECT DISTINCT target_code FROM public.label_print_jobs
          WHERE label_type='PALLET' AND target_code=ANY($1::text[]) AND status='PRINTED'",
        )
        .bind(codes)
        .fetch_all(&mut *db)
        .await?;
        for code in printed {
            if let Some(target) = found.get_mut(&code) {
                target.printed = true;
            }
        }
    }
    codes
        .iter()
        .map(|code| {
            found
                .remove(code)
                .ok_or_else(|| ApiError::Missing(missing).into())
        })
        .collect()
}

pub(super) struct Job {
    pub id: i64,
    pub kind: String,
    pub code: String,
    pub target: Uuid,
    pub batch: Option<Uuid>,
    pub status: String,
    pub reason: Option<String>,
    summary: Value,
}
impl Job {
    /// Les identifiants internes d'emplacement et d'opérateur restent côté serveur.
    pub fn response(self) -> Result<Value> {
        render::response(self.summary)
    }
}

/// Le verrou est demandé uniquement après celui des cibles. Le tri numérique
/// stabilise les accès concurrents sans modifier l'ordre choisi dans l'interface.
pub(super) async fn jobs(db: &mut PgConnection, ids: &[i64], lock: bool) -> Result<Vec<Job>> {
    let sql = format!(
        r#"SELECT j.*,jsonb_build_object('id',id::text,'labelType',label_type,'template',template,
        'codeFormat',code_format,'sizePreset',size_preset,'widthMm',width_100::numeric/100,
        'heightMm',height_100::numeric/100,'targetCode',target_code,'status',status,'printerName',printer_name,
        'reason',reason,'createdAt',to_char(created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
        'completedAt',to_char(completed_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')) AS summary
        FROM public.label_print_jobs j WHERE id=ANY($1::bigint[]) ORDER BY id {}"#,
        if lock { "FOR UPDATE OF j" } else { "" }
    );
    let rows = sqlx::query(&sql).bind(ids).fetch_all(db).await?;
    let mut loaded = HashMap::new();
    for row in rows {
        let id: i64 = row.try_get("id")?;
        loaded.insert(
            id,
            Job {
                id,
                kind: row.try_get("label_type")?,
                code: row.try_get("target_code")?,
                target: row.try_get("target_id")?,
                batch: row.try_get("batch_id")?,
                status: row.try_get("status")?,
                reason: row.try_get("reason")?,
                summary: row.try_get("summary")?,
            },
        );
    }
    ids.iter()
        .map(|id| loaded.remove(id).ok_or_else(Error::missing))
        .collect()
}

/// Je consulte au plus les cinquante dernières demandes sans verrouiller la cible.
pub(super) async fn history(db: &mut PgConnection, kind: &str, code: &str) -> Result<Vec<Job>> {
    let (sql, missing) = match kind {
        "PALLET" => (
            "SELECT id FROM public.pallets WHERE code=$1",
            "PALLET_NOT_FOUND",
        ),
        "RACK" => (
            "SELECT public_id FROM public.racks WHERE code=$1",
            "RACK_NOT_FOUND",
        ),
        "LOCATION" => (
            "SELECT id FROM public.locations WHERE code=$1",
            "LOCATION_NOT_FOUND",
        ),
        _ => return Err(Error::invalid()),
    };
    let target = sqlx::query_scalar::<_, Uuid>(sql)
        .bind(code)
        .fetch_optional(&mut *db)
        .await?
        .ok_or(ApiError::Missing(missing))?;
    let ids = sqlx::query_scalar::<_, i64>(
        "SELECT id FROM public.label_print_jobs
        WHERE label_type=$1 AND target_id=$2 ORDER BY id DESC LIMIT 50",
    )
    .bind(kind)
    .bind(target)
    .fetch_all(&mut *db)
    .await?;
    jobs(db, &ids, false).await
}

/// Je journalise uniquement les codes normalisés et validés, jamais une lecture
/// brute de douchette. Chaque preuve pointe vers sa cible et son numéro de demande.
pub(super) async fn audit(
    db: &mut PgConnection,
    actor: Uuid,
    ids: &[i64],
    event: &str,
    reason: Option<&str>,
) -> Result<()> {
    let result = sqlx::query(
        "INSERT INTO public.audit_events(actor_id,operation,subject_id,details,happened_at)
      SELECT $1,$2,target_id,jsonb_build_object('jobId',id::text,'labelType',label_type,
        'targetCode',target_code,'status',status,'scannedCode',verified_code,
        'requestReason',reason,'confirmationReason',COALESCE($4::text,completion_reason),
        'printerName',printer_name,'batchId',batch_id),clock_timestamp()
      FROM public.label_print_jobs WHERE id=ANY($3::bigint[])",
    )
    .bind(actor)
    .bind(event)
    .bind(ids)
    .bind(reason)
    .execute(db)
    .await?;
    if result.rows_affected() != ids.len() as u64 {
        return Err(Error::concurrent());
    }
    Ok(())
}

/// Le responsable peut remplacer une préparation. L'ancienne est alors annulée
/// et auditée dans la même transaction, sans effacer l'historique.
pub(super) async fn prepare(
    db: &mut PgConnection,
    actor: Uuid,
    kind: &str,
    targets: &[Target],
    format: &Format,
    batch: bool,
) -> Result<Vec<Job>> {
    for target in targets {
        target.printable(kind, format.reason.as_deref())?;
    }
    let ids: Vec<_> = targets.iter().map(|t| t.id).collect();
    let codes: Vec<_> = targets.iter().map(|t| t.code.as_str()).collect();
    let replaced=sqlx::query_scalar::<_,i64>("UPDATE public.label_print_jobs SET status='CANCELLED',
        completed_by=$1,completed_at=clock_timestamp(),completion_reason='Remplacée par une nouvelle demande'
        WHERE label_type=$2 AND target_id=ANY($3::uuid[]) AND status='REQUESTED' RETURNING id")
        .bind(actor).bind(kind).bind(&ids).fetch_all(&mut *db).await?;
    if !replaced.is_empty() {
        audit(db, actor, &replaced, "LABEL_PRINT_SUPERSEDED", None).await?;
    }
    let created=sqlx::query_scalar::<_,i64>("INSERT INTO public.label_print_jobs
         (label_type,pallet_id,rack_id,location_id,target_code,batch_id,template,code_format,
          size_preset,width_100,height_100,printer_name,reason,requested_by)
         SELECT $1,CASE WHEN $1::text='PALLET' THEN t.id END,CASE WHEN $1='RACK' THEN t.id END,
           CASE WHEN $1='LOCATION' THEN t.id END,t.code,$4,$5,$6,$7,$8,$9,$10,$11,$12
         FROM unnest($2::uuid[],$3::text[]) WITH ORDINALITY AS t(id,code,ord) ORDER BY t.ord RETURNING id")
       .bind(kind).bind(&ids).bind(&codes).bind(batch.then(Uuid::new_v4))
       .bind(&format.template).bind(&format.format).bind(&format.preset)
       .bind(format.width).bind(format.height).bind(&format.printer).bind(&format.reason).bind(actor)
       .fetch_all(&mut *db).await?;
    if created.len() != ids.len() {
        return Err(Error::concurrent());
    }
    audit(db, actor, &created, "LABEL_PRINT_REQUESTED", None).await?;
    jobs(db, &created, false).await
}

/// La même forme de réponse sert à l'historique et à la planche d'impression.
pub(super) fn collection(jobs: Vec<Job>) -> Result<Value> {
    let entries = jobs
        .into_iter()
        .map(Job::response)
        .collect::<Result<Vec<Value>>>()?;
    Ok(json!({"total":entries.len(),"jobs":entries}))
}
