//! Je fractionne le JSON métier en parties de taille bornée. Le manifeste
//! est publié en dernier et son empreinte reste dans l'audit de l'installation.
//! Le rapprochement relit les octets, sans modifier la base ni le JSON source.
use super::{ApiError, Failure, Identity, Pending, begin_export, file_error, package, publish};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use sqlx::PgPool;
use std::{
    fs::{self, File, OpenOptions},
    io::{Read, Write},
    path::{Path, PathBuf},
};
use uuid::Uuid;

const PART_BYTES: usize = 16 * 1024 * 1024;
const MANIFEST_LIMIT: usize = 8 * 1024 * 1024;
const FORMAT: &str = "DONJ_STOCK_PARTS_V1";

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Part {
    index: usize,
    byte_length: usize,
    sha256: String,
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Manifest {
    format: String,
    export_id: Uuid,
    byte_length: u64,
    sha256: String,
    snapshot: Value,
    row_counts: Value,
    dictionary: Value,
    omissions: Value,
    parts: Vec<Part>,
}

/// Les noms sont calculés localement. Un manifeste ne peut jamais fournir
/// un chemin absolu ni demander la lecture d'un fichier d'un autre export.
fn part_path(root: &Path, id: Uuid, index: usize) -> PathBuf {
    root.join(format!("donj-stock-{id}.{index:06}.part"))
}

/// Aucun fichier existant, même vide, n'est réouvert pour écriture.
fn create(path: &Path) -> Result<File, Failure> {
    let mut options = OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    options.open(path).map_err(file_error)
}

/// Je borne la mémoire et je refuse les liens et jonctions avant la lecture.
fn read(path: &Path, limit: usize) -> Result<Vec<u8>, Failure> {
    let meta = path.symlink_metadata().map_err(file_error)?;
    if !meta.is_file() || meta.is_symlink() || meta.len() > limit as u64 {
        return Err(Failure::Incompatible);
    }
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        if meta.file_attributes() & 0x400 != 0 {
            return Err(Failure::Config);
        }
    }
    let mut data = Vec::with_capacity(meta.len() as usize);
    File::open(path)
        .map_err(file_error)?
        .take(limit as u64 + 1)
        .read_to_end(&mut data)
        .map_err(file_error)?;
    if data.len() as u64 != meta.len() {
        return Err(Failure::Incompatible);
    }
    Ok(data)
}

/// Le retrait en cas d'erreur concerne exclusivement les noms créés par
/// cette exécution. Le répertoire partagé et les fichiers voisins restent intacts.
#[derive(Default)]
struct Unpublished(Vec<PathBuf>);
impl Drop for Unpublished {
    fn drop(&mut self) {
        for path in &self.0 {
            if fs::remove_file(path).is_err() {
                eprintln!("Une partie temporaire reste à contrôler dans le répertoire privé.");
            }
        }
    }
}

struct Writer<'a> {
    root: &'a Path,
    id: Uuid,
    created: Unpublished,
    buffer: Vec<u8>,
    parts: Vec<Part>,
    digest: Sha256,
    size: u64,
}

impl Writer<'_> {
    /// Les frontières des parties sont en octets, y compris au milieu d'un
    /// caractère UTF-8. On ne décode le JSON qu'après le réassemblage.
    fn append(&mut self, mut bytes: &[u8]) -> Result<(), Failure> {
        self.digest.update(bytes);
        self.size += bytes.len() as u64;
        while !bytes.is_empty() {
            let n = bytes.len().min(PART_BYTES - self.buffer.len());
            self.buffer.extend_from_slice(&bytes[..n]);
            bytes = &bytes[n..];
            if self.buffer.len() == PART_BYTES {
                self.flush()?;
            }
        }
        Ok(())
    }

    /// Une partie n'entre dans le manifeste qu'après écriture durable et
    /// comparaison indépendante des octets relus sur le support.
    fn flush(&mut self) -> Result<(), Failure> {
        if self.buffer.is_empty() {
            return Ok(());
        }
        let index = self.parts.len() + 1;
        let path = part_path(self.root, self.id, index);
        let mut file = create(&path)?;
        self.created.0.push(path.clone());
        file.write_all(&self.buffer).map_err(file_error)?;
        file.sync_all().map_err(file_error)?;
        drop(file);
        if read(&path, PART_BYTES)? != self.buffer {
            return Err(Failure::Incompatible);
        }
        self.parts.push(Part {
            index,
            byte_length: self.buffer.len(),
            sha256: hash(&self.buffer),
        });
        self.buffer.clear();
        Ok(())
    }
}

/// Les opérateurs comparent des empreintes hexadécimales de même format
/// pour un fichier web, une partie, un manifeste ou le fichier complet.
fn hash(bytes: &[u8]) -> String {
    format!("{:x}", Sha256::digest(bytes))
}

/// Les parties et le dictionnaire décrivent exactement le même instantané
/// PostgreSQL. Un déplacement ultérieur ne peut pas modifier la dernière partie.
pub async fn administrative_export_parts(
    owner: &PgPool,
    identity: Identity,
    path: &Path,
) -> Result<(Uuid, u64, String), Failure> {
    let mut tx = begin_export(owner, identity, path).await?;
    let id = Uuid::new_v4();
    let mut writer = Writer {
        root: path,
        id,
        created: Unpublished::default(),
        buffer: Vec::with_capacity(PART_BYTES),
        parts: Vec::new(),
        digest: Sha256::new(),
        size: 0,
    };
    let mut failure = None;
    let metadata = package::write_snapshot(&mut tx, identity.id, None, |chunk| {
        writer.append(chunk.as_bytes()).map_err(|error| {
            failure = Some(error);
            ApiError::Unavailable
        })
    })
    .await
    .map_err(|_| failure.unwrap_or(Failure::Database))?;
    writer.flush()?;
    let manifest = Manifest {
        format: FORMAT.into(),
        export_id: id,
        snapshot: metadata.snapshot,
        byte_length: writer.size,
        sha256: format!("{:x}", writer.digest.finalize()),
        row_counts: metadata.rows,
        dictionary: metadata.dictionary,
        omissions: metadata.omissions,
        parts: writer.parts,
    };
    let data = serde_json::to_vec_pretty(&manifest).map_err(|_| Failure::Incompatible)?;
    if data.len() > MANIFEST_LIMIT {
        return Err(Failure::Config);
    }
    let pending = path.join(format!(".donj-stock-{id}.manifest.part"));
    let mut file = create(&pending)?;
    let guard = Pending(pending);
    file.write_all(&data).map_err(file_error)?;
    file.sync_all().map_err(file_error)?;
    drop(file);
    if read(&guard.0, MANIFEST_LIMIT)? != data {
        return Err(Failure::Incompatible);
    }
    let digest = hash(&data);
    sqlx::query("INSERT INTO public.audit_events(actor_id,operation,subject_id,details,happened_at)
        VALUES($1,'BUSINESS_EXPORT_PARTS_PREPARED',$2,$3,clock_timestamp())").bind(identity.id).bind(id)
        .bind(json!({"actorType":"INSTALLATION_ADMINISTRATION","manifestSha256":digest,"sha256":manifest.sha256,
             "byteLength":manifest.byte_length,"partCount":manifest.parts.len(),"rowCounts":manifest.row_counts}))
        .execute(&mut *tx).await?;
    tx.commit().await?;
    publish(
        &guard.0,
        &path.join(format!("donj-stock-{id}.manifest.json")),
    )?;
    writer.created.0.clear();
    Ok((id, manifest.byte_length, digest))
}

/// Je vérifie d'abord le manifeste contre l'audit immuable de l'installation,
/// puis chaque élément et enfin la somme globale. Un échec ne publie aucun
/// JSON. La reconstitution est un fichier privé, jamais une restauration SQL.
pub async fn reconstruct_export(
    owner: &PgPool,
    identity: Identity,
    path: &Path,
    id: Uuid,
) -> Result<(u64, String), Failure> {
    let mut tx = begin_export(owner, identity, path).await?;
    let proof: Value = sqlx::query_scalar(
        "SELECT details FROM public.audit_events
        WHERE subject_id=$1 AND actor_id=$2 AND operation='BUSINESS_EXPORT_PARTS_PREPARED'",
    )
    .bind(id)
    .bind(identity.id)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or(Failure::Incompatible)?;
    tx.commit().await?;
    let data = read(
        &path.join(format!("donj-stock-{id}.manifest.json")),
        MANIFEST_LIMIT,
    )?;
    if proof["manifestSha256"] != hash(&data) {
        return Err(Failure::Incompatible);
    }
    let manifest: Manifest = serde_json::from_slice(&data).map_err(|_| Failure::Incompatible)?;
    if manifest.format != FORMAT
        || manifest.export_id != id
        || manifest.parts.is_empty()
        || manifest.snapshot["installationId"] != identity.id.to_string()
        || manifest.snapshot["isolation"] != "REPEATABLE READ"
        || proof["rowCounts"] != manifest.row_counts
        || proof["partCount"] != manifest.parts.len()
        || proof["byteLength"] != manifest.byte_length
        || proof["sha256"] != manifest.sha256
    {
        return Err(Failure::Incompatible);
    }
    let temp = path.join(format!(".donj-reconstruction-{}.part", Uuid::new_v4()));
    let mut file = create(&temp)?;
    let guard = Pending(temp);
    let mut digest = Sha256::new();
    let mut total = 0_u64;
    for (n, item) in manifest.parts.iter().enumerate() {
        if item.index != n + 1
            || item.byte_length == 0
            || item.byte_length > PART_BYTES
            || (item.index < manifest.parts.len() && item.byte_length != PART_BYTES)
        {
            return Err(Failure::Incompatible);
        }
        let bytes = read(&part_path(path, id, item.index), PART_BYTES)?;
        if bytes.len() != item.byte_length || hash(&bytes) != item.sha256 {
            return Err(Failure::Incompatible);
        }
        file.write_all(&bytes).map_err(file_error)?;
        digest.update(&bytes);
        total += bytes.len() as u64;
    }
    file.sync_all().map_err(file_error)?;
    drop(file);
    if total != manifest.byte_length || format!("{:x}", digest.finalize()) != manifest.sha256 {
        return Err(Failure::Incompatible);
    }
    let mut measured = Sha256::new();
    std::io::copy(
        &mut File::open(&guard.0).map_err(file_error)?,
        &mut measured,
    )
    .map_err(file_error)?;
    if format!("{:x}", measured.finalize()) != manifest.sha256 {
        return Err(Failure::Incompatible);
    }
    publish(&guard.0, &path.join(format!("donj-stock-{id}.json")))?;
    Ok((total, manifest.sha256))
}
