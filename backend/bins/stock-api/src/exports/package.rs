//! Je prépare un instantané en mémoire bornée. Un curseur PostgreSQL limite
//! le nombre de lignes lues en même temps. Le fichier final contient ses
//! définitions de colonnes et les relations utiles à la reprise des données.
use super::{ApiError, selection};
use serde_json::{Value, json};
use sqlx::{PgConnection, Row};
use uuid::Uuid;

const MAX_BYTES: usize = 25 * 1024 * 1024;
const MAX_ROWS: usize = 100_000;

/// J'arrête immédiatement l'export si le fichier ne peut pas être complet.
fn too_large() -> ApiError {
    ApiError::Conflict(
        "EXPORT_TOO_LARGE",
        "L’export dépasse 100 000 lignes ou 25 Mio. Demandez une extraction accompagnée. Aucun fichier partiel n’a été produit.",
    )
}

pub(super) struct Snapshot {
    pub payload: String,
    pub counts: Value,
}

/// Les noms sont ceux de la sélection fixée dans le code. Une colonne
/// absente invalide le fichier entier. Un identifiant ou un poids ne doit
/// jamais être arrondi par la précision du navigateur.
async fn projection(
    db: &mut PgConnection,
    table: &str,
    fields: &str,
) -> Result<(String, Value), ApiError> {
    let columns: Vec<&str> = fields.split_ascii_whitespace().collect();
    let data = sqlx::query(
        "SELECT a.attname::text AS name,format_type(a.atttypid,a.atttypmod) AS type,
        NOT a.attnotnull AS nullable,t.relname::text AS target,d.attname::text AS field
        FROM pg_catalog.pg_attribute a JOIN pg_catalog.pg_class c ON c.oid=a.attrelid
        JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace
        LEFT JOIN pg_catalog.pg_constraint fk ON fk.conrelid=c.oid AND fk.contype='f'
          AND cardinality(fk.conkey)=1 AND a.attnum=fk.conkey[1]
        LEFT JOIN pg_catalog.pg_class t ON t.oid=fk.confrelid
        LEFT JOIN pg_catalog.pg_attribute d ON d.attrelid=fk.confrelid AND d.attnum=fk.confkey[1]
        WHERE n.nspname='public' AND c.relname=$1 AND a.attnum>0 AND NOT a.attisdropped
          AND a.attname::text=ANY($2) ORDER BY a.attnum",
    )
    .bind(table)
    .bind(&columns)
    .fetch_all(db)
    .await?;
    if data.len() != columns.len() {
        return Err(ApiError::Conflict(
            "EXPORT_SCHEMA_INCOMPLETE",
            "Le dictionnaire de l’export ne correspond pas à cette installation. Faites vérifier sa version.",
        ));
    }
    let mut dictionary = vec![];
    let mut projection = vec![];
    for row in data {
        let name = row.try_get::<&str, _>("name")?;
        let kind = row.try_get::<&str, _>("type")?;
        let mut field =
            json!({"name":name,"type":kind,"nullable":row.try_get::<bool,_>("nullable")?});
        if let (Some(target), Some(key)) = (
            row.try_get::<Option<&str>, _>("target")?,
            row.try_get::<Option<&str>, _>("field")?,
        ) {
            field["reference"] = json!({"table":target,"column":key});
        }
        let cast = if kind == "bigint" || kind.starts_with("numeric") {
            "::text"
        } else {
            ""
        };
        projection.push(format!(r#""{name}"{cast} AS "{name}""#));
        dictionary.push(field);
    }
    Ok((projection.join(","), Value::Array(dictionary)))
}

/// Toutes les tables sont lues dans la même transaction, y compris si un
/// mouvement intervient pendant la préparation de cet export. Je conserve
/// les octets JSON tels que PostgreSQL les rend, y compris les décimales.
pub(super) async fn snapshot(
    db: &mut PgConnection,
    installation: Uuid,
) -> Result<Snapshot, ApiError> {
    // Une entreprise industrielle peut dépasser le plafond avec les seules
    // positions. Cette lecture bornée évite alors de sérialiser tout le stock.
    // Le contrôle cumulatif reste obligatoire pour les autres configurations.
    let large: bool = sqlx::query_scalar(
        "SELECT EXISTS(SELECT FROM public.locations OFFSET $1 LIMIT 1)
        OR EXISTS(SELECT FROM public.movements OFFSET $1 LIMIT 1)",
    )
    .bind(MAX_ROWS as i64)
    .fetch_one(&mut *db)
    .await?;
    if large {
        return Err(too_large());
    }
    let mut payload = String::new();
    let counts = write_snapshot(db, installation, Some(MAX_ROWS), |part| {
        if payload.len() + part.len() > MAX_BYTES {
            return Err(too_large());
        }
        payload.push_str(part);
        Ok(())
    })
    .await?;
    Ok(Snapshot {
        payload,
        counts: counts.rows,
    })
}

/// Le manifeste découpé reprend les métadonnées du même instantané.
/// Je ne relis jamais le catalogue après le dernier mouvement exporté.
pub(super) struct Metadata {
    pub rows: Value,
    pub snapshot: Value,
    pub dictionary: Value,
    pub omissions: Value,
}

/// Le navigateur et la commande d'administration partagent le même schéma
/// et les mêmes exclusions. Pour les gros stocks j'écris par fragments
/// directement sur disque, sans garder une deuxième copie en mémoire.
pub(super) async fn write_snapshot(
    db: &mut PgConnection,
    installation: Uuid,
    limit: Option<usize>,
    mut emit: impl FnMut(&str) -> Result<(), ApiError> + Send,
) -> Result<Metadata, ApiError> {
    let header = sqlx::query_scalar::<_, Value>(
        "SELECT jsonb_build_object(
        'capturedAt',transaction_timestamp(),'transactionSnapshot',pg_current_snapshot()::text,
        'isolation','REPEATABLE READ','installationId',$1::uuid,
        'migrations',(SELECT jsonb_agg(jsonb_build_object('id',revision::text,'checksum',checksum)
            ORDER BY revision) FROM public.donj_migrations))",
    )
    .bind(installation)
    .fetch_one(&mut *db)
    .await?;
    emit(&format!(
        r#"{{"format":"RACKPRO_BUSINESS_JSON_V2","snapshot":{header},"tables":{{"#
    ))?;
    let mut counts = json!({});
    let mut dictionary = json!({});
    let mut remaining = limit.unwrap_or(usize::MAX);
    for (index, &(table, fields)) in selection::TABLES.iter().enumerate() {
        let (columns, definition) = projection(db, table, fields).await?;
        dictionary[table] = definition;
        let filter = selection::condition(table);
        // Le fichier n'impose pas de tri global. On évite ainsi de trier
        // l'intégralité de l'historique pour ensuite en refuser le volume.
        let query = format!(
            "DECLARE stock_export NO SCROLL CURSOR FOR SELECT to_jsonb(e)::text
            FROM (SELECT {columns} FROM public.{table}{filter}) e"
        );
        sqlx::query(&query).execute(&mut *db).await?;
        if index > 0 {
            emit(",")?;
        }
        emit(&format!(r#""{table}":["#))?;
        let mut count = 0_u64;
        loop {
            let rows = sqlx::query_scalar::<_, String>("FETCH FORWARD 64 FROM stock_export")
                .fetch_all(&mut *db)
                .await?;
            let last = rows.len() < 64;
            for row in rows {
                remaining = remaining.checked_sub(1).ok_or_else(too_large)?;
                if count > 0 {
                    emit(",")?;
                }
                emit(&row)?;
                count += 1;
            }
            if last {
                break;
            }
        }
        sqlx::query("CLOSE stock_export").execute(&mut *db).await?;
        emit("]")?;
        counts[table] = json!(count);
    }
    let omissions = json!([
        "Aucun mot de passe, facteur de connexion, lien d’accès, rôle technique ou contenu de session.",
        "Seuls les événements métier et les comptes historiques nécessaires à leur lecture sont inclus.",
        "Les données de reprise excluent les fichiers bruts, aperçus et lots refusés. Les caches, confirmations techniques et exports précédents sont exclus.",
        "Entiers longs et décimaux SQL sous forme de chaînes. Les quantités sont en millièmes de leur unité et les masses en grammes."
    ]);
    emit(&format!(
        r#"}},"dictionary":{dictionary},"omissions":{omissions}}}"#
    ))?;
    Ok(Metadata {
        rows: counts,
        snapshot: header,
        dictionary,
        omissions,
    })
}
