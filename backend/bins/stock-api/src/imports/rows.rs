//! Je prépare les sept types de fichier avant toute écriture métier.
//! Le rapport contient une ligne pour chaque entrée examinée, y compris les
//! doublons, les mesures invalides et les références déjà traitées.
use super::{
    csv::{Cells, Record, decimal, dimension},
    *,
};
use crate::{catalogue::opening, receipts, receive};
use std::collections::{BTreeMap, BTreeSet};
use stock_application::movement::Refusal;

enum Ready {
    Existing(String, bool),
    Catalogue(opening::New),
    Pallet(Value),
}
struct Row {
    reference: String,
    fingerprint: String,
    action: Ready,
}
#[derive(Default)]
pub(super) struct Batch {
    source: String,
    site: String,
    pub report: Vec<Value>,
    rows: Vec<Row>,
    references: BTreeSet<String>,
    names: BTreeSet<String>,
    lots: BTreeMap<(String, String), Value>,
    context: Vec<Value>,
}

/// Les messages techniques ne doivent jamais reprendre le SQL ou les données
/// d'un autre opérateur. Les refus métier donnent en revanche la cause au quai.
fn diagnostic(error: ApiError) -> Result<&'static str, ApiError> {
    match error {
        ApiError::Conflict(_, why)
        | ApiError::Access(_, _, why)
        | ApiError::Movement(Refusal::Conflict(_, why)) => Ok(why),
        ApiError::Movement(Refusal::Physical(reason)) => {
            Ok(crate::error::physical_message(&reason))
        }
        ApiError::Invalid => {
            Ok("Vérifiez les libellés, dimensions, quantités, dates et numéros de lot.")
        }
        ApiError::Missing(_) => {
            Ok("Référence absente ou archivée. Vérifiez le catalogue et le site.")
        }
        other => Err(other),
    }
}

/// Les noms métier utilisent la même normalisation que la contrainte SQL
/// d'unicité. Deux libellés qui ne diffèrent que par l'accent sont signalés.
async fn normalize(db: &mut PgConnection, value: &str) -> Result<String, ApiError> {
    let key: String = sqlx::query_scalar("SELECT public.catalogue_key($1)")
        .bind(value)
        .fetch_one(db)
        .await?;
    if key.is_empty() {
        return Err(invalid("Un libellé obligatoire est vide."));
    }
    Ok(key)
}

impl Batch {
    /// Je conserve un ordre déterministe entre le premier aperçu et le contrôle
    /// de confirmation. Une ligne en erreur empêche la validation du lot entier.
    pub(super) async fn prepare(
        db: &mut PgConnection,
        actor: Uuid,
        input: &Input,
    ) -> Result<Self, ApiError> {
        let records = csv::parse(input)?;
        let mut batch = Self {
            source: normalize(db, &input.source_name).await?,
            site: if input.kind == "OPENING_STOCK" {
                input.site_id.ok_or(ApiError::Invalid)?.to_string()
            } else {
                String::new()
            },
            ..Default::default()
        };
        for record in records {
            let reference = record.cells["sourceReference"].clone();
            let fingerprint = digest(&json!(record.cells));
            let result = batch.one(db, actor, input, &record, &fingerprint).await;
            let (status, result_code, errors, linked) = match result {
                Ok(action) => {
                    let (code, linked) = if let Ready::Existing(id, linked) = &action {
                        (Some(id.clone()), *linked)
                    } else {
                        (None, false)
                    };
                    let state = if code.is_some() { "EXISTING" } else { "READY" };
                    batch.rows.push(Row {
                        reference: reference.clone(),
                        fingerprint,
                        action,
                    });
                    (state, code, vec![], linked)
                }
                Err(error) => ("ERROR", None, vec![diagnostic(error)?], false),
            };
            batch.report.push(
                json!({"line":record.line,"sourceReference":reference,"values":record.cells,
                "status":status,"errors":errors,"resultCode":result_code,"alreadyLinked":linked}),
            );
        }
        Ok(batch)
    }
    pub(super) fn ready(&self) -> bool {
        !self.rows.is_empty() && self.rows.len() == self.report.len()
    }
    pub(super) fn fingerprint(&self) -> String {
        digest(&json!([self.context, self.report]))
    }

    /// Je traite une source déjà connue avant l'état actuel du quai. Après
    /// rangement, une seconde transmission du fichier reste un simple doublon.
    async fn one(
        &mut self,
        db: &mut PgConnection,
        actor: Uuid,
        input: &Input,
        record: &Record,
        hash: &str,
    ) -> Result<Ready, ApiError> {
        if !record.complete {
            return Err(invalid("Le nombre de cellules diffère de l’en-tête."));
        }
        let cells = &record.cells;
        let reference = operations::text(&cells["sourceReference"], 1, 120)
            .map_err(|_| invalid("Indiquez une référence source de 1 à 120 caractères."))?;
        if !self.references.insert(reference.to_owned()) {
            return Err(invalid("La référence source est répétée dans le fichier."));
        }
        let previous = sqlx::query_as::<_, (String, String)>(
            "SELECT payload_hash,result_code FROM public.import_sources
            WHERE kind=$1 AND source_key=$2 AND site_scope=$3 AND reference=$4",
        )
        .bind(&input.kind)
        .bind(&self.source)
        .bind(&self.site)
        .bind(reference)
        .fetch_optional(&mut *db)
        .await?;
        self.context.push(json!([record.line, previous]));
        if let Some((before, result)) = previous {
            if before != hash {
                return Err(invalid(
                    "Cette référence source existe avec un autre contenu. Utilisez une correction explicite.",
                ));
            }
            return Ok(Ready::Existing(result, true));
        }
        let name = match input.kind.as_str() {
            "PRODUCT" => cells["reference"].to_uppercase(),
            "OPENING_STOCK" => cells["locationCode"].to_uppercase(),
            _ => normalize(db, &cells["label"]).await?,
        };
        if !self.names.insert(name) {
            return Err(invalid(
                "Ce libellé, cette référence produit ou ce quai apparaît plusieurs fois.",
            ));
        }
        if input.kind == "OPENING_STOCK" {
            return self
                .stock(db, actor, input.site_id.ok_or(ApiError::Invalid)?, cells)
                .await;
        }
        Ok(
            match opening::prepare(db, &input.kind, cells, &mut self.context).await? {
                opening::Prepared::Existing(id) => Ready::Existing(id, false),
                opening::Prepared::New(data) => Ready::Catalogue(data),
            },
        )
    }

    /// Une reprise passe exclusivement par une position de quai. L'identité
    /// du produit, l'unité, le support, le lot et les limites physiques font
    /// partie de la preuve. L'aperçu ne consomme aucun numéro de palette.
    async fn stock(
        &mut self,
        db: &mut PgConnection,
        actor: Uuid,
        site: Uuid,
        cells: &Cells,
    ) -> Result<Ready, ApiError> {
        let support = opening::link(db, "SUPPORT", &cells["support"], &mut self.context)
            .await?
            .ok_or_else(|| invalid("Précisez le support utilisé."))?;
        let category = opening::link(
            db,
            "STORAGE_CATEGORY",
            &cells["storageCategory"],
            &mut self.context,
        )
        .await?;
        let product = opening::product(db, &cells["productReference"], &mut self.context)
            .await?
            .ok_or_else(|| invalid("Produit inconnu. Importez d’abord le catalogue."))?;
        let address = cells["locationCode"].to_uppercase();
        let position=sqlx::query_scalar::<_,Value>("SELECT to_jsonb(q) FROM public.receiving_positions q
            WHERE q.code=$1 AND q.site_id=$2 FOR UPDATE").bind(&address).bind(site).fetch_optional(&mut *db).await?
            .ok_or_else(||invalid("Choisissez une position de quai du site indiqué. Le rangement en rack se fait ensuite avec un mouvement contrôlé."))?;
        self.context.push(position);
        let optional = |field: &str| (!cells[field].is_empty()).then_some(&cells[field]);
        let quantity = decimal(&cells["quantity"])?
            .ok_or_else(|| invalid("Une quantité commerciale est obligatoire."))?;
        // Le bon ne sera ouvert qu'après confirmation de la totalité du lot.
        let data = json!({"idempotencyKey":Uuid::new_v4(),"siteId":site,
            "palletSupportId":support,"storageCategoryId":category,"locationCode":address,
            "grossWeightKg":decimal(&cells["grossWeightKg"])?,"heightMm":dimension(&cells["heightMm"])?,
            "items":[{"productId":product["id"],"quantity":quantity,"lotNumber":optional("lotNumber"),
                "dlc":optional("expirationDate"),"netWeightKg":decimal(&cells["netWeightKg"])?}]});
        let preview = receive::opening_stock(db, actor, data.clone(), true).await?;
        self.context.push(preview.clone());
        let line = &preview["items"][0];
        if let Some(lot) = line["batchLotNumber"].as_str() {
            let key = (cells["productReference"].to_uppercase(), lot.to_owned());
            let date = self.lots.entry(key).or_insert_with(|| line["dlc"].clone());
            if date != &line["dlc"] {
                return Err(invalid(
                    "Le même lot porte des dates différentes dans le fichier.",
                ));
            }
        }

        Ok(Ready::Pallet(data))
    }

    /// Toutes les lignes sont validées dans la transaction du lot. Une erreur
    /// tardive annule aussi le document, les mouvements, les fiches et l'audit.
    pub(super) async fn apply(
        mut self,
        db: &mut PgConnection,
        actor: Uuid,
        job: Uuid,
        input: &Input,
    ) -> Result<Value, ApiError> {
        if !self.ready() {
            return Err(stale());
        }
        let mut receipt = None;
        let mut version = 1_i64;
        for (row, report) in self.rows.into_iter().zip(&mut self.report) {
            let existing = matches!(row.action, Ready::Existing(..));
            let code = match row.action {
                Ready::Existing(id, _) => id,
                Ready::Catalogue(data) => data.save(db, actor, job).await?,
                Ready::Pallet(mut data) => {
                    let document = match receipt {
                        Some(id) => id,
                        None => {
                            let site = input.site_id.ok_or(ApiError::Invalid)?;
                            let id =
                                receipts::opening_document(db, actor, site, job, &input.reason)
                                    .await?;
                            receipt = Some(id);
                            id
                        }
                    };
                    data["receiptId"] = json!(document.to_string());
                    data["expectedReceiptVersion"] = json!(version);
                    let result = receive::opening_stock(db, actor, data, false).await?;
                    version += 1;
                    result["pallet"]["code"]
                        .as_str()
                        .ok_or(ApiError::Unavailable)?
                        .to_owned()
                }
            };
            if !existing {
                report["status"] = json!("APPLIED");
            }
            report["resultCode"] = json!(code);
            sqlx::query("INSERT INTO public.import_sources(kind,source_key,site_scope,reference,payload_hash,job_id,result_code)
                VALUES($1,$2,$3,$4,$5,$6,$7) ON CONFLICT DO NOTHING")
                .bind(&input.kind).bind(&self.source).bind(&self.site).bind(&row.reference)
                .bind(row.fingerprint).bind(job).bind(code).execute(&mut *db).await?;
        }
        Ok(Value::Array(self.report))
    }
}
