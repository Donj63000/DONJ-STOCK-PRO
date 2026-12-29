//! Je prépare les lignes de catalogue du stock initial sans changer une
//! référence existante. Les mêmes fonctions que les formulaires valident
//! ensuite chaque création dans la transaction de l'import tout entier.
use super::{ApiError, Entry, Product, insert_entry, insert_product, records, valid_label};
use crate::{
    imports::{
        csv::{Cells, dimension},
        invalid,
    },
    operations,
};
use serde_json::{Value, json};
use sqlx::PgConnection;
use uuid::Uuid;

/// Un rapprochement par libellé conserve l'identité et la version examinées.
/// L'empreinte du contexte permettra de refuser un aperçu devenu ancien.
pub(crate) async fn lookup(
    db: &mut PgConnection,
    kind: &str,
    label: &str,
    context: &mut Vec<Value>,
) -> Result<Option<Value>, ApiError> {
    // On verrouille uniquement l'entrée relue. PostgreSQL ne peut pas faire
    // de FOR SHARE sur l'union des catalogues affichée par le formulaire.
    let (table, dimensions, kind_column) = match kind {
        "UNIT" => (
            "quantity_units",
            "NULL::int width_mm,NULL::int depth_mm,NULL::int height_mm",
            "'UNIT'::text",
        ),
        "SUPPORT" => (
            "pallet_supports",
            "width_mm,depth_mm,height_mm",
            "'SUPPORT'::text",
        ),
        _ => (
            "catalogue_entries",
            "NULL::int width_mm,NULL::int depth_mm,NULL::int height_mm",
            "kind",
        ),
    };
    let sql=format!("SELECT {} FROM (SELECT id,{kind_column} kind,label,{dimensions},version,archived_at
          FROM public.{table} WHERE {kind_column}=$1 AND public.catalogue_key(label)=public.catalogue_key($2)
          ORDER BY (archived_at IS NULL) DESC,id LIMIT 1 FOR SHARE) e",records::ENTRY);
    let entry: Option<Value> = sqlx::query_scalar(&sql)
        .bind(kind)
        .bind(label)
        .fetch_optional(db)
        .await?;
    if let Some(row) = &entry
        && !row["archivedAt"].is_null()
    {
        return Err(invalid(
            "Cette entrée du catalogue a été archivée. Vérifiez le référentiel.",
        ));
    }
    context.push(json!([kind, label, entry]));
    Ok(entry)
}

/// Un libellé facultatif absent est permis. Un libellé fourni et inconnu
/// n'est jamais converti en absence de restriction.
pub(crate) async fn link(
    db: &mut PgConnection,
    kind: &str,
    label: &str,
    context: &mut Vec<Value>,
) -> Result<Option<Uuid>, ApiError> {
    if label.is_empty() {
        return Ok(None);
    }
    let row=lookup(db,kind,label,context).await?.ok_or_else(||invalid("Cette référence est inconnue. Importez d’abord les unités, supports ou catégories nécessaires."))?;
    serde_json::from_value(row["id"].clone())
        .map(Some)
        .map_err(|_| ApiError::Unavailable)
}

/// Je garde le catalogue en lecture jusqu'à la confirmation explicite.
pub(crate) struct New(Definition);
enum Definition {
    Entry(Entry),
    Product(Product),
}
pub(crate) enum Prepared {
    New(New),
    Existing(String),
}

/// Le statut, l'unité et les associations d'un article participent au contrôle
/// d'ancienneté, même si sa référence saisie n'a pas changé entre-temps.
pub(crate) async fn product(
    db: &mut PgConnection,
    reference: &str,
    context: &mut Vec<Value>,
) -> Result<Option<Value>, ApiError> {
    let row: Option<Value> = sqlx::query_scalar(
        "SELECT jsonb_build_object('id',id,'name',name,'unitId',unit_id,
        'familyId',family_id,'formatId',format_id,'version',version,'archivedAt',archived_at)
        FROM public.products WHERE reference=$1 FOR SHARE",
    )
    .bind(reference.to_uppercase())
    .fetch_optional(db)
    .await?;
    if let Some(item) = &row
        && !item["archivedAt"].is_null()
    {
        return Err(invalid("Ce produit est archivé."));
    }
    context.push(json!([reference, row]));
    Ok(row)
}

/// Je reconnais les doublons stricts. Une seule dimension différente suffit
/// à bloquer la reprise d'un support déjà utilisé dans un rack.
pub(crate) async fn prepare(
    db: &mut PgConnection,
    kind: &str,
    cells: &Cells,
    context: &mut Vec<Value>,
) -> Result<Prepared, ApiError> {
    let old = if kind == "PRODUCT" {
        let unit_id = link(db, "UNIT", &cells["unit"], context)
            .await?
            .ok_or_else(|| invalid("L’unité du produit est obligatoire."))?;
        let family_id = link(db, "FAMILY", &cells["family"], context).await?;
        let format_id = link(db, "FORMAT", &cells["format"], context).await?;
        let input = records::validate_product(
            db,
            Product {
                reference: cells["reference"].clone(),
                name: cells["name"].clone(),
                unit_id,
                family_id,
                format_id,
            },
            None,
        )
        .await?;
        let Some(old) = product(db, &input.reference, context).await? else {
            return Ok(Prepared::New(New(Definition::Product(input))));
        };
        if old["name"] != input.name
            || old["unitId"] != json!(unit_id)
            || old["familyId"] != json!(family_id)
            || old["formatId"] != json!(format_id)
        {
            return Err(invalid(
                "Cette référence désigne déjà un autre produit. Corrigez sa fiche séparément.",
            ));
        }
        old
    } else {
        let size = |name: &str| dimension(cells.get(name).map(String::as_str).unwrap_or_default());
        let input = Entry {
            kind: kind.into(),
            label: cells["label"].clone(),
            width_mm: size("widthMm")?,
            depth_mm: size("depthMm")?,
            height_mm: size("heightMm")?,
        };
        let label = valid_label(db, &input).await?;
        let Some(old) = lookup(db, kind, label, context).await? else {
            return Ok(Prepared::New(New(Definition::Entry(input))));
        };
        if old["label"] != label
            || old["widthMm"] != json!(input.width_mm)
            || old["depthMm"] != json!(input.depth_mm)
            || old["heightMm"] != json!(input.height_mm)
        {
            return Err(invalid(
                "Le catalogue contient une définition différente pour ce libellé.",
            ));
        }
        old
    };
    Ok(Prepared::Existing(
        old["id"].as_str().ok_or(ApiError::Unavailable)?.to_owned(),
    ))
}

impl New {
    /// L'historique de la fiche enregistre le lot qui a déclenché sa création.
    pub(crate) async fn save(
        self,
        db: &mut PgConnection,
        actor: Uuid,
        job: Uuid,
    ) -> Result<String, ApiError> {
        let (id, kind, after) = match self.0 {
            Definition::Product(product) => {
                let id = insert_product(db, product).await?;
                (id, "PRODUCT_CREATED", records::product(db, id).await?)
            }
            Definition::Entry(entry) => {
                let id = insert_entry(db, &entry).await?;
                (id, "CATALOGUE_ENTRY_CREATED", records::entry(db, id).await?)
            }
        };
        operations::audit(db, actor, kind, id, json!({"after":after,"importId":job})).await?;
        Ok(id.to_string())
    }
}
