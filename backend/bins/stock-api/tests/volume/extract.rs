//! Je traverse le vrai programme d'administration dans un répertoire neuf.
//! En relisant chaque tableau sans le charger en mémoire, je vérifie qu'un
//! grand fichier JSON est exploitable jusqu'à la dernière ligne.
use platform::Identity;
use serde::{
    Deserialize, Deserializer,
    de::{IgnoredAny, SeqAccess, Visitor},
};
use serde_json::Value;
use sha2::{Digest, Sha256};
use sqlx::PgPool;
use std::{
    collections::BTreeMap,
    env, fmt, fs,
    io::{BufReader, Read},
    process::Command,
    time::Instant,
};
use uuid::Uuid;

struct Lines(u64);
struct Count;
impl<'de> Visitor<'de> for Count {
    type Value = Lines;
    fn expecting(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("une liste de lignes métier")
    }
    fn visit_seq<S: SeqAccess<'de>>(self, mut input: S) -> Result<Self::Value, S::Error> {
        let mut count = 0;
        while input.next_element::<IgnoredAny>()?.is_some() {
            count += 1;
        }
        Ok(Lines(count))
    }
}
impl<'de> Deserialize<'de> for Lines {
    fn deserialize<D: Deserializer<'de>>(input: D) -> Result<Self, D::Error> {
        input.deserialize_seq(Count)
    }
}
#[derive(Deserialize)]
struct Report {
    tables: BTreeMap<String, Lines>,
    snapshot: Value,
}

/// Les identifiants sont ceux du banc contrôlé par guard::pools. L'enfant
/// n'hérite d'aucune variable d'une entreprise ou d'un autre service.
pub(super) async fn verify(db: &PgPool, identity: Identity, role: &str) {
    let directory = env::temp_dir().join(format!("donj-check-export-{}", Uuid::new_v4()));
    fs::create_dir(&directory).unwrap();
    let mut cmd = Command::new(env!("CARGO_BIN_EXE_stock-admin"));
    cmd.env_clear().arg("export-business");
    for name in ["SystemRoot", "WINDIR", "TEMP", "TMP", "PATH"] {
        if let Some(value) = env::var_os(name) {
            cmd.env(name, value);
        }
    }
    cmd.env(
        "DONJ_STOCK_ADMIN_DATABASE_URL",
        env::var("DONJ_TEST_DATABASE_URL").unwrap(),
    )
    .env("DONJ_STOCK_RUNTIME_ROLE", role)
    .env("DONJ_STOCK_INSTALLATION_ID", identity.id.to_string())
    .env("DONJ_STOCK_MODE", identity.mode)
    .env("DONJ_STOCK_EXPORT_DIRECTORY", &directory);
    let start = Instant::now();
    let output = cmd.output().unwrap();
    assert!(
        output.status.success(),
        "{}",
        String::from_utf8_lossy(&output.stderr)
    );
    let elapsed = start.elapsed();
    let (id, proof) = sqlx::query_as::<_, (Uuid, Value)>(
        "SELECT subject_id,details FROM public.audit_events
         WHERE operation='BUSINESS_EXPORT_PREPARED' AND actor_id=$1",
    )
    .bind(identity.id)
    .fetch_one(db)
    .await
    .unwrap();
    let path = directory.join(format!("donj-stock-{id}.json"));
    assert_eq!(fs::read_dir(&directory).unwrap().count(), 1);
    let mut file = fs::File::open(&path).unwrap();
    let size = file.metadata().unwrap().len();
    assert!(size > 25 * 1024 * 1024);
    assert_eq!(size, proof["byteLength"]);
    let mut digest = Sha256::new();
    let mut buffer = vec![0; 128 * 1024];
    loop {
        let n = file.read(&mut buffer).unwrap();
        if n == 0 {
            break;
        }
        digest.update(&buffer[..n]);
    }
    drop(file);
    let hash = format!("{:x}", digest.finalize());
    assert_eq!(proof["sha256"], hash);
    assert!(String::from_utf8_lossy(&output.stdout).contains(&hash));
    let data: Report =
        serde_json::from_reader(BufReader::new(fs::File::open(&path).unwrap())).unwrap();
    assert_eq!(data.snapshot["installationId"], identity.id.to_string());
    assert_eq!(data.tables["pallets"].0, 100_000);
    assert_eq!(data.tables["locations"].0, 125_000);
    assert_eq!(data.tables["pallet_lines"].0, 100_000);
    assert_eq!(data.tables["movements"].0, 100_000);
    assert!(!data.tables.contains_key("sessions"));
    for (name, rows) in &data.tables {
        assert_eq!(proof["rowCounts"][name], rows.0);
    }
    let total: u64 = data.tables.values().map(|t| t.0).sum();
    println!(
        "Export par stock-admin en {elapsed:?}, {size} octets. Relecture de {total} lignes sur {} tables, empreinte et volumes identiques.",
        data.tables.len()
    );
    fs::remove_file(&path).unwrap();
    fs::remove_dir(&directory).unwrap();
}
