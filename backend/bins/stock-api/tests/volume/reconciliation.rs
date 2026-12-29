//! Je relis le fichier livré sans le charger en mémoire. Pour chaque palette
//! je rapproche l'emplacement, les neuf corrections, la ligne et la masse.
//! Les autres tables sont comptées et rapprochées du dictionnaire du manifeste.
use serde::{
    Deserialize, Deserializer,
    de::{Error, IgnoredAny, MapAccess, SeqAccess, Visitor},
};
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::{
    collections::{BTreeMap, HashMap},
    fmt,
    fs::{self, File},
    io::BufReader,
    path::Path,
};
use uuid::Uuid;

#[derive(Default)]
struct Ledger {
    location: Option<Uuid>,
    creation: bool,
    steps: u16,
    version: Option<i32>,
    line: bool,
}
#[derive(Default)]
struct Tables {
    counts: BTreeMap<String, usize>,
    stock: HashMap<Uuid, Ledger>,
    moved: BTreeMap<String, Uuid>,
}
#[derive(Deserialize)]
struct Report {
    tables: Tables,
    dictionary: Value,
    snapshot: Value,
}
#[derive(Deserialize)]
struct Pallet {
    id: Uuid,
    code: String,
    version: i32,
    height_mm: i32,
    location_id: Uuid,
}
#[derive(Deserialize)]
struct Line {
    pallet_id: Uuid,
    quantity_milli: String,
    net_g: String,
}
#[derive(Deserialize)]
struct Outcome {
    version: Option<i32>,
}
#[derive(Deserialize)]
struct Movement {
    pallet_id: Uuid,
    kind: String,
    from_id: Option<Uuid>,
    to_id: Uuid,
    result: Outcome,
}

/// La première occurrence pose l'adresse de référence, les suivantes doivent
/// toutes la confirmer, quel que soit l'ordre physique des tables ou lignes.
fn place(ledger: &mut Ledger, address: Uuid) {
    assert!(ledger.location.is_none_or(|old| old == address));
    ledger.location = Some(address);
}

struct Rows<'a> {
    table: &'a str,
    result: &'a mut Tables,
}
impl<'de> serde::de::DeserializeSeed<'de> for Rows<'_> {
    type Value = usize;
    fn deserialize<D: Deserializer<'de>>(self, input: D) -> Result<Self::Value, D::Error> {
        input.deserialize_seq(self)
    }
}
impl<'de> Visitor<'de> for Rows<'_> {
    type Value = usize;
    fn expecting(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("les lignes du stock exporté")
    }

    /// Je traite les événements un par un et je ne conserve qu'une petite
    /// fiche de contrôle par palette. Une mesure répétée ou absente est détectée.
    fn visit_seq<S: SeqAccess<'de>>(self, mut input: S) -> Result<usize, S::Error> {
        let mut count = 0;
        match self.table {
            "pallets" => {
                while let Some(row) = input.next_element::<Pallet>()? {
                    let ledger = self.result.stock.entry(row.id).or_default();
                    assert!(ledger.version.replace(row.version).is_none());
                    assert_eq!(row.height_mm, 1209);
                    place(ledger, row.location_id);
                    if matches!(row.code.as_str(), "PAL-2026-000001" | "PAL-2026-000002") {
                        self.result.moved.insert(row.code, row.location_id);
                    }
                    count += 1;
                }
            }
            "pallet_lines" => {
                while let Some(row) = input.next_element::<Line>()? {
                    let ledger = self.result.stock.entry(row.pallet_id).or_default();
                    assert!(!ledger.line);
                    assert_eq!(
                        (row.quantity_milli.as_str(), row.net_g.as_str()),
                        ("50000", "200000")
                    );
                    ledger.line = true;
                    count += 1;
                }
            }
            "movements" => {
                while let Some(row) = input.next_element::<Movement>()? {
                    let ledger = self.result.stock.entry(row.pallet_id).or_default();
                    place(ledger, row.to_id);
                    match row.kind.as_str() {
                        "CREATE" => {
                            assert!(!ledger.creation && row.from_id.is_none());
                            ledger.creation = true;
                        }
                        "CORRECTION" => {
                            assert_eq!(row.from_id, Some(row.to_id));
                            let version = row.result.version.unwrap();
                            assert!((2..=10).contains(&version));
                            let flag = 1 << (version - 2);
                            assert_eq!(ledger.steps & flag, 0);
                            ledger.steps |= flag;
                        }
                        _ => return Err(Error::custom("Mouvement postérieur à la capture")),
                    }
                    count += 1;
                }
            }
            _ => {
                while input.next_element::<IgnoredAny>()?.is_some() {
                    count += 1;
                }
            }
        }
        Ok(count)
    }
}

struct ReadTables;
impl<'de> Visitor<'de> for ReadTables {
    type Value = Tables;
    fn expecting(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("les tables de restitution")
    }

    /// Un nom répété est une erreur, même lorsque son dernier compteur est bon.
    fn visit_map<M: MapAccess<'de>>(self, mut input: M) -> Result<Tables, M::Error> {
        let mut result = Tables::default();
        while let Some(name) = input.next_key::<String>()? {
            let count = input.next_value_seed(Rows {
                table: &name,
                result: &mut result,
            })?;
            assert!(result.counts.insert(name, count).is_none());
        }
        Ok(result)
    }
}
impl<'de> Deserialize<'de> for Tables {
    fn deserialize<D: Deserializer<'de>>(input: D) -> Result<Self, D::Error> {
        input.deserialize_map(ReadTables)
    }
}

/// Je compare séparément les nombres lus, les preuves immuables, le manifeste,
/// le JSON reconstitué et les positions initiales des deux palettes déplacées.
pub(super) fn check(
    root: &Path,
    id: Uuid,
    proof: &Value,
    initial: &[(String, Uuid)],
    expected: i64,
) {
    let data = fs::read(root.join(format!("donj-stock-{id}.manifest.json"))).unwrap();
    let manifest: Value = serde_json::from_slice(&data).unwrap();
    assert_eq!(
        proof["manifestSha256"],
        format!("{:x}", Sha256::digest(&data))
    );
    assert!(manifest["parts"].as_array().unwrap().len() > 1);
    let path = root.join(format!("donj-stock-{id}.json"));
    let mut digest = Sha256::new();
    let size = std::io::copy(&mut File::open(&path).unwrap(), &mut digest).unwrap();
    assert_eq!(proof["byteLength"], size);
    assert_eq!(proof["sha256"], format!("{:x}", digest.finalize()));
    let file = BufReader::with_capacity(256 * 1024, File::open(path).unwrap());
    let report: Report = serde_json::from_reader(file).unwrap();
    assert_eq!(report.snapshot, manifest["snapshot"]);
    assert_eq!(report.dictionary, manifest["dictionary"]);
    let tables = report.tables;
    assert_eq!(
        tables.counts.len(),
        report.dictionary.as_object().unwrap().len()
    );
    assert_eq!(
        serde_json::to_value(&tables.counts).unwrap(),
        proof["rowCounts"]
    );
    assert_eq!(tables.counts["movements"], expected as usize * 10);
    assert_eq!(tables.counts["audit_events"], expected as usize * 10);
    assert_eq!(tables.counts["pallets"], expected as usize);
    assert_eq!(tables.counts["pallet_lines"], expected as usize);
    assert_eq!(tables.stock.len(), expected as usize);
    assert!(tables.stock.values().all(|l| l.creation
        && l.line
        && l.version == Some(10)
        && l.steps == 511
        && l.location.is_some()));
    for (code, address) in initial {
        assert_eq!(tables.moved.get(code), Some(address));
    }
    println!(
        "{} tables relues, {} palettes et {} mouvements rapprochés. Masse nette {} kg, quantité {} pièces.",
        tables.counts.len(),
        expected,
        expected * 10,
        expected * 200,
        expected * 50
    );
}
