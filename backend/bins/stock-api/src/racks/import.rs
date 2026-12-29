//! L'administrateur contrôle le fichier et les adresses avant de confirmer.
//! Je relis toutes les versions et les intersections avec le stock. La même
//! confirmation retrouve sa réponse sans ajouter une seconde grille.
use super::{ApiError, change, csv, layout::Layout, repository};
use crate::{
    imports::{csv::Cells, invalid},
    operations::{self, Body, Created},
};
use axum::{
    Extension, Json,
    http::{HeaderMap, StatusCode},
};
use platform::Context;
use serde::Deserialize;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use sqlx::PgConnection;
use std::collections::BTreeSet;
use uuid::Uuid;

const STALE: ApiError = ApiError::Conflict(
    "RACK_CSV_PREVIEW_STALE",
    "Le fichier ou les travées ont changé, ou votre aperçu a expiré. Vérifiez le fichier à nouveau.",
);
#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub(super) struct Input {
    csv: String,
    dry_run: bool,
    preview_token: Option<Uuid>,
    reason: Option<String>,
}
struct Entry {
    layout: Layout,
    action: Option<&'static str>,
    version: Value,
    needs_check: bool,
}
struct Batch {
    report: Value,
    entries: Vec<Entry>,
    versions: Value,
}

fn digest(raw: &[u8]) -> String {
    format!("{:x}", Sha256::digest(raw))
}

/// Je ne conserve en mémoire que les paramètres des grilles. Les cases
/// individuelles sont calculées puis libérées une travée après l'autre.
async fn line(
    db: &mut PgConnection,
    row: &Cells,
    code: &str,
    reason: &str,
    apply: bool,
) -> Result<Entry, ApiError> {
    let current = change::current(db, code, apply).await?;
    let layout = csv::layout(row, code, current.as_ref(), reason)?;
    if let Some(old) = current {
        let plan = change::plan(db, &old, &layout, apply, true).await?;
        let action = if old.archived {
            Some("restore")
        } else if plan.edited {
            Some("update")
        } else {
            None
        };
        let version = json!([
            old.uuid,
            old.revision,
            old.data["activePalletCount"],
            plan.labels,
            action
        ]);
        Ok(Entry {
            layout,
            action,
            version,
            needs_check: !plan.attested,
        })
    } else {
        crate::catalogue::storage_category(db, layout.input.storage_category_id, apply).await?;
        let zone = repository::zone(db, &layout, apply)
            .await
            .map_err(|error| match error {
                ApiError::Invalid => invalid("Créez d’abord ce site et cette zone."),
                e => e,
            })?;
        if let Some(problem) = repository::conflict(db, &zone, &layout).await? {
            return Err(problem.into());
        }
        Ok(Entry {
            layout,
            action: Some("create"),
            version: json!([zone.id, 0]),
            needs_check: true,
        })
    }
}

/// Je distingue les erreurs que l'utilisateur peut rectifier dans sa feuille
/// d'une interruption technique, qui doit empêcher toute remise de rapport.
async fn check(
    db: &mut PgConnection,
    raw: &str,
    reason: &str,
    apply: bool,
) -> Result<Batch, ApiError> {
    let mut entries: Vec<Entry> = Vec::new();
    let mut versions = json!({});
    let mut rows = vec![];
    let mut seen = BTreeSet::new();
    for (number, record) in csv::parse(raw)?.into_iter().enumerate() {
        let mut code = None;
        let result = async {
            let row = record
                .as_ref()
                .ok_or_else(|| invalid("Le nombre de cellules diffère de l’en-tête."))?;
            let address = csv::address(row)?;
            code = Some(address.clone());
            if !seen.insert(address.clone()) {
                return Err(invalid("Cette adresse est répétée dans le fichier."));
            }
            let entry = line(db, row, &address, reason, apply).await?;
            let layout = &entry.layout;
            if entries.iter().any(|other| {
                other.layout.input.site_code == layout.input.site_code
                    && other.layout.input.zone_code == layout.input.zone_code
                    && other.layout.bounds.overlaps(layout.bounds)
            }) {
                return Err(invalid(
                    "Le volume empiète sur une autre ligne du fichier dans cette zone.",
                ));
            }
            Ok(entry)
        }
        .await;
        match result {
            Ok(entry) => {
                let r = &entry.layout.input;
                versions[&entry.layout.code] = entry.version.clone();
                rows.push(json!({"rowNumber":number+2,"rackCode":code,"action":entry.action,"valid":true,"errors":[],
                    "locationCount":u32::from(r.levels)*u32::from(r.depths),"measurementsRequired":entry.needs_check,
                    "automaticCoordinates":entry.layout.automatic_coordinates}));
                entries.push(entry);
            }
            Err(error) => {
                let message = match error {
                    ApiError::Access(StatusCode::BAD_REQUEST, _, message)
                    | ApiError::Conflict(_, message) => message,
                    ApiError::Invalid => {
                        "Vérifiez la mécanique, les dimensions, le motif et les charges limite."
                    }
                    e => return Err(e),
                };
                rows.push(
                    json!({"rowNumber":number+2,"rackCode":code,"action":null,"valid":false,
                    "locationCount":0,"errors":[message]}),
                );
            }
        }
    }
    let count = |action| entries.iter().filter(|e| e.action == action).count();
    let can_commit = rows.len() == entries.len() && count(None) < entries.len();
    let report = json!({"canCommit":can_commit,"applied":false,"dryRun":!apply,
        "summary":{"rows":rows.len(),"validRows":entries.len(),"invalidRows":rows.len()-entries.len(),
        "created":count(Some("create")),"updated":count(Some("update")),"restored":count(Some("restore"))},
        "rows":rows});
    Ok(Batch {
        entries,
        report,
        versions,
    })
}

/// Je n'autorise aucune création partielle. Même l'échec du dernier audit
/// annule les écritures des lignes précédentes grâce à la transaction unique.
async fn save(db: &mut PgConnection, actor: Uuid, batch: Batch) -> Result<Value, ApiError> {
    let mut report = batch.report;
    for entry in batch.entries {
        let layout = entry.layout;
        match entry.action {
            Some("create") => {
                let zone = repository::zone(db, &layout, true).await?;
                if let Some(problem) = repository::conflict(db, &zone, &layout).await? {
                    return Err(problem.into());
                }
                let rack = repository::insert(db, &zone, &layout, actor).await?;
                repository::locations(db, &rack, &layout, &layout.locations(false)?).await?;
                repository::audit(db, actor, &rack, &layout, &Value::Null).await?;
            }
            Some("restore" | "update") => {
                let old = change::current(db, &layout.code, true)
                    .await?
                    .ok_or(STALE)?;
                let plan = change::plan(db, &old, &layout, true, false).await?;
                change::apply(db, actor, &old, &layout, plan).await?;
            }
            None => {}
            _ => return Err(STALE),
        }
    }
    report["applied"] = json!(true);
    report["canCommit"] = json!(false);
    Ok(report)
}

/// Un jeton valable 15 minutes lie le fichier, le motif et les versions
/// au compte qui a vu le rapport. Une réponse perdue reste consultable par
/// rejeu identique pendant 24 heures, sans réexécuter les changements.
pub(super) async fn submit(
    Extension(ctx): Extension<Context>,
    headers: HeaderMap,
    body: Body<Input>,
) -> Created {
    let actor = operations::operator(&ctx, &headers, &["ADMIN"]).await?;
    let input = body
        .map_err(|_| invalid("Vérifiez la taille et la structure du fichier de racks."))?
        .0;
    let reason = operations::text(
        input.reason.as_deref().unwrap_or("Import CSV racks"),
        3,
        240,
    )?;
    let hash = digest(&serde_json::to_vec(&(&input.csv, reason)).map_err(|_| ApiError::Invalid)?);
    let mut tx = change::transaction(&ctx, actor, !input.dry_run).await?;
    let report = if input.dry_run {
        if input.preview_token.is_some() {
            return Err(ApiError::Invalid);
        }
        let batch = check(&mut tx, &input.csv, reason, false).await?;
        let mut report = batch.report;
        if report["canCommit"] == true {
            let id = Uuid::new_v4();
            sqlx::query("DELETE FROM public.rack_import_previews WHERE created_at<clock_timestamp()-interval '24 hours'")
                .execute(&mut *tx).await?;
            let end:String=sqlx::query_scalar(r#"INSERT INTO public.rack_import_previews(proof,actor_id,fingerprint,versions)
                VALUES($1,$2,$3,$4) RETURNING to_char((created_at+interval '15 minutes') AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')"#)
                .bind(digest(id.as_bytes())).bind(actor).bind(hash).bind(batch.versions).fetch_one(&mut *tx).await?;
            report["previewToken"] = json!(id);
            report["previewExpiresAt"] = json!(end);
        }
        report
    } else {
        let id = digest(input.preview_token.ok_or(STALE)?.as_bytes());
        let (versions,previous,expired)=sqlx::query_as::<_,(Value,Option<Value>,bool)>("SELECT versions,result,
            created_at<=clock_timestamp()-interval '15 minutes' FROM public.rack_import_previews
            WHERE proof=$1 AND actor_id=$2 AND fingerprint=$3 AND created_at>clock_timestamp()-interval '24 hours'
            FOR UPDATE").bind(&id).bind(actor).bind(hash).fetch_optional(&mut *tx).await?.ok_or(STALE)?;
        if let Some(done) = previous {
            done
        } else {
            if expired {
                return Err(STALE);
            }
            let batch = check(&mut tx, &input.csv, reason, true).await?;
            if versions != batch.versions || batch.report["canCommit"] != true {
                return Err(STALE);
            }
            let result = save(&mut tx, actor, batch).await?;
            sqlx::query("UPDATE public.rack_import_previews SET result=$2 WHERE proof=$1 AND result IS NULL")
                .bind(id).bind(&result).execute(&mut *tx).await?;
            result
        }
    };
    tx.commit().await?;
    Ok((StatusCode::CREATED, Json(report)))
}
