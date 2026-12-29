//! Je prépare hors navigateur la restitution des stocks volumineux. Seule
//! la commande d'administration utilise ce module, après contrôle de la base.
//! L'écriture et la relecture se font par fragments dans le dossier privé
//! fourni par l'exploitant. Les identifiants de connexion n'en font pas partie.
mod parts;
use super::{ApiError, package};
pub use parts::{administrative_export_parts, reconstruct_export};
use platform::{Failure, Identity, Service};
use serde_json::json;
use sha2::{Digest, Sha256};
use sqlx::PgPool;
use std::{
    fs::{self, OpenOptions},
    io::{BufWriter, Read, Seek, Write},
    path::{Path, PathBuf},
};
use uuid::Uuid;

/// Le chemin doit déjà exister. Une jonction vers un autre partage ne doit
/// pas expédier les données à un endroit différent à l'insu de l'exploitant.
fn directory(path: &Path) -> Result<(), Failure> {
    if !path.is_absolute()
        || path
            .components()
            .any(|c| matches!(c, std::path::Component::ParentDir))
    {
        return Err(Failure::Config);
    }
    for component in path.ancestors() {
        let meta = component.symlink_metadata().map_err(|_| Failure::Config)?;
        if !meta.is_dir() || meta.is_symlink() {
            return Err(Failure::Config);
        }
        #[cfg(windows)]
        {
            use std::os::windows::fs::MetadataExt;
            if meta.file_attributes() & 0x400 != 0 {
                return Err(Failure::Config);
            }
        }
    }
    Ok(())
}

/// Je ne nettoie que le nom aléatoire créé par cette exécution. Le fichier
/// final n'est jamais ouvert en écriture et ne peut pas écraser un autre export.
struct Pending(PathBuf);
impl Drop for Pending {
    fn drop(&mut self) {
        if fs::remove_file(&self.0).is_err() {
            eprintln!(
                "Vérifiez la présence d’un fichier temporaire privé dans le dossier d’export."
            );
        }
    }
}
/// J'indique la famille d'erreur sans jamais divulguer le chemin privé.
fn file_error(error: std::io::Error) -> Failure {
    eprintln!("Cause système de l'erreur d'export {:?}", error.kind());
    eprintln!(
        "Export interrompu. Vérifiez le dossier privé, son espace libre et la gestion des liens physiques."
    );
    Failure::Config
}

/// Le JSON complet, ses parties et leur rapprochement exigent tous le
/// propriétaire de la même installation, dans un répertoire privé explicite.
async fn begin_export(
    owner: &PgPool,
    identity: Identity,
    path: &Path,
) -> Result<sqlx::Transaction<'static, sqlx::Postgres>, Failure> {
    directory(path)?;
    if identity.service != Service::Stock {
        return Err(Failure::Incompatible);
    }
    let mut tx = owner.begin().await?;
    sqlx::query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ")
        .execute(&mut *tx)
        .await?;
    let verified=sqlx::query_scalar::<_,bool>("SELECT installation_id=$1 AND mode=$2 AND service='STOCK'
        AND current_user=pg_get_userbyid(c.relowner) AND runtime_role<>current_user
        FROM public.donj_identity JOIN pg_catalog.pg_class c ON c.oid='public.donj_identity'::regclass
        WHERE singleton").bind(identity.id).bind(identity.mode).fetch_optional(&mut *tx).await?;
    if verified != Some(true) {
        return Err(Failure::Incompatible);
    }
    Ok(tx)
}

/// L'identité de service distingue cette trace d'un export web nominatif.
/// L'administrateur obtient une preuve indépendante de l'emplacement du fichier.
pub async fn administrative_export(
    owner: &PgPool,
    identity: Identity,
    path: &Path,
) -> Result<(Uuid, u64, String), Failure> {
    let mut tx = begin_export(owner, identity, path).await?;
    let id = Uuid::new_v4();
    let part = path.join(format!(".donj-stock-{id}.part"));
    let target = path.join(format!("donj-stock-{id}.json"));
    let mut options = OpenOptions::new();
    options.read(true).write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    let file = options.open(&part).map_err(file_error)?;
    let guard = Pending(part);
    let mut file = BufWriter::with_capacity(256 * 1024, file);
    let mut calculated = Sha256::new();
    let mut size = 0_u64;
    let mut failed = None;
    let counts = package::write_snapshot(&mut tx, identity.id, None, |chunk| {
        file.write_all(chunk.as_bytes()).map_err(|error| {
            failed = Some(error);
            ApiError::Unavailable
        })?;
        size += chunk.len() as u64;
        calculated.update(chunk.as_bytes());
        Ok(())
    })
    .await
    .map_err(|_| failed.map(file_error).unwrap_or(Failure::Database))?;
    file.flush().map_err(file_error)?;
    let mut file = file.into_inner().map_err(|e| file_error(e.into_error()))?;
    file.sync_all().map_err(file_error)?;
    let hash = format!("{:x}", calculated.finalize());
    file.rewind().map_err(file_error)?;
    let mut measured = Sha256::new();
    let mut buffer = vec![0; 256 * 1024];
    loop {
        let used = file.read(&mut buffer).map_err(file_error)?;
        if used == 0 {
            break;
        }
        measured.update(&buffer[..used]);
    }
    if hash != format!("{:x}", measured.finalize())
        || file.metadata().map_err(file_error)?.len() != size
    {
        eprintln!("La relecture du fichier privé ne correspond pas à l’extraction.");
        return Err(Failure::Incompatible);
    }
    // La trace certifie la préparation réussie. Seule la création du lien
    // final confirme en plus la remise locale. Un refus ne laisse pas de JSON.
    sqlx::query("INSERT INTO public.audit_events(actor_id,operation,subject_id,details)
        VALUES($1,'BUSINESS_EXPORT_PREPARED',$2,$3)").bind(identity.id).bind(id)
        .bind(json!({"actorType":"INSTALLATION_ADMINISTRATION","byteLength":size,"sha256":hash,"rowCounts":counts.rows}))
        .execute(&mut *tx).await?;
    tx.commit().await?;
    drop(file);
    publish(&guard.0, &target)?;
    drop(guard);
    Ok((id, size, hash))
}

/// La publication utilise un lien dans le même répertoire. Cette opération
/// est atomique et échoue si un fichier du même nom est déjà présent.
fn publish(source: &Path, target: &Path) -> Result<(), Failure> {
    fs::hard_link(source, target).map_err(file_error)
}

/// Je reproduis le geste final sur deux petits fichiers privés. Un second
/// envoi vers le même nom doit laisser le premier fichier intact.
#[test]
fn publishes_once_without_overwriting() {
    let path = std::env::temp_dir().join(format!("donj-export-test-{}", Uuid::new_v4()));
    fs::create_dir(&path).unwrap();
    directory(&path).unwrap();
    let part = path.join("essai.part");
    let other = path.join("autre.part");
    let target = path.join("essai.json");
    fs::write(&part, b"original").unwrap();
    fs::write(&other, b"autre").unwrap();
    let result = publish(&part, &target);
    if result.is_ok() {
        assert_eq!(publish(&other, &target), Err(Failure::Config));
        assert_eq!(fs::read(&target).unwrap(), b"original");
        fs::remove_file(&target).unwrap();
    }
    fs::remove_file(part).unwrap();
    fs::remove_file(other).unwrap();
    fs::remove_dir(path).unwrap();
    result.unwrap();
}

/// Un nom relatif dépendrait du dossier depuis lequel la console a été
/// ouverte. Il ne doit jamais pouvoir devenir une destination implicite.
#[test]
fn rejects_implicit_directories() {
    for name in [".", "..", "export", ""] {
        assert_eq!(directory(Path::new(name)), Err(Failure::Config));
    }
}
