//! Je lis un petit lot CSV comme du texte, sans exécuter les valeurs.
//! Les noms de colonnes autorisés sont fixés par le métier. Une erreur de
//! structure interrompt la lecture avant tout rapprochement avec le stock.
use super::{ApiError, Input, invalid};
use std::collections::{BTreeMap, BTreeSet};

pub(crate) type Cells = BTreeMap<String, String>;
pub(super) struct Record {
    pub line: usize,
    pub cells: Cells,
    pub complete: bool,
}

fn columns(kind: &str) -> Result<&'static [&'static str], ApiError> {
    match kind {
        "UNIT" | "FAMILY" | "FORMAT" | "STORAGE_CATEGORY" => Ok(&["sourceReference", "label"]),
        "SUPPORT" => Ok(&["sourceReference", "label", "widthMm", "depthMm", "heightMm"]),
        "PRODUCT" => Ok(&[
            "sourceReference",
            "reference",
            "name",
            "unit",
            "family",
            "format",
        ]),
        "OPENING_STOCK" => Ok(&[
            "sourceReference",
            "locationCode",
            "support",
            "productReference",
            "quantity",
            "lotNumber",
            "expirationDate",
            "netWeightKg",
            "grossWeightKg",
            "heightMm",
            "storageCategory",
        ]),
        _ => Err(invalid("Choisissez une nature de données reconnue.")),
    }
}

/// Les guillemets doublés conservent un guillemet littéral. Les retours de
/// ligne internes ne doivent pas fragmenter une référence ou une désignation.
pub(crate) fn records(raw: &str) -> Result<Vec<Vec<String>>, ApiError> {
    if raw.len() > 250_000 || raw.contains('\0') {
        return Err(invalid(
            "Le fichier UTF-8 doit tenir dans 250 000 octets et ne pas contenir de caractère nul.",
        ));
    }
    let raw = raw.trim_start_matches('\u{feff}');
    let delimiter = if raw.lines().next().unwrap_or("").contains(';') {
        ';'
    } else {
        ','
    };
    let mut result = Vec::new();
    let mut row = Vec::new();
    let mut cell = String::new();
    let mut chars = raw.chars().chain(std::iter::once('\n')).peekable();
    let (mut quoted, mut closed) = (false, false);
    while let Some(c) = chars.next() {
        if quoted {
            if c == '"' {
                if chars.peek() == Some(&'"') {
                    chars.next();
                    cell.push('"');
                } else {
                    quoted = false;
                    closed = true;
                }
            } else {
                cell.push(c);
            }
        } else if c == delimiter || c == '\n' || c == '\r' {
            row.push(cell.trim().to_owned());
            cell.clear();
            closed = false;
            if row.len() > 256 {
                return Err(invalid("Réduisez le fichier à 256 colonnes au maximum."));
            }
            if c != delimiter {
                if c == '\r' && chars.peek() == Some(&'\n') {
                    chars.next();
                }
                if row.iter().any(|v| !v.is_empty()) {
                    result.push(std::mem::take(&mut row));
                } else {
                    row.clear();
                }
                if result.len() > 201 {
                    return Err(invalid(
                        "Découpez le fichier en lots de 200 lignes au maximum.",
                    ));
                }
            }
        } else if closed {
            if !matches!(c, ' ' | '\t') {
                return Err(invalid("Caractère inattendu après le guillemet fermant."));
            }
        } else if c == '"' {
            if !cell.is_empty() {
                return Err(invalid("Un guillemet doit commencer la cellule."));
            }
            quoted = true;
        } else {
            cell.push(c);
        }
    }
    if quoted {
        return Err(invalid("Une cellule entre guillemets n’est pas fermée."));
    }
    if result.len() < 2 {
        return Err(invalid(
            "Fournissez un en-tête et au moins une ligne de données.",
        ));
    }
    Ok(result)
}

/// Les numéros suivent les enregistrements logiques, comme dans le rapport
/// du client web. Une ligne irrégulière reste visible parmi les autres.
pub(super) fn parse(input: &Input) -> Result<Vec<Record>, ApiError> {
    let columns = columns(&input.kind)?;
    if input.kind == "OPENING_STOCK" && input.site_id.is_none() {
        return Err(invalid("Choisissez le site de reprise."));
    }
    let mut rows = records(&input.csv)?.into_iter();
    let headers = rows.next().ok_or(ApiError::Invalid)?;
    if headers.iter().any(String::is_empty)
        || headers.iter().collect::<BTreeSet<_>>().len() != headers.len()
    {
        return Err(invalid("Un en-tête est vide ou présent plusieurs fois."));
    }
    if input
        .mapping
        .as_ref()
        .is_some_and(|m| m.keys().any(|k| !columns.contains(&k.as_str())))
        || input.mapping.is_none() && columns.len() != headers.len()
    {
        return Err(invalid(
            "Vérifiez les colonnes du modèle ou précisez leur correspondance.",
        ));
    }
    let mut assigned = BTreeMap::new();
    for &column in columns {
        let name = input
            .mapping
            .as_ref()
            .and_then(|v| v.get(column))
            .map(String::as_str)
            .unwrap_or(column);
        let index=headers.iter().position(|v|v==name).ok_or_else(||invalid("Une colonne obligatoire manque. Vérifiez le modèle et la correspondance des en-têtes."))?;
        if assigned.insert(index, column).is_some() {
            return Err(invalid("Deux champs ne peuvent pas lire la même colonne."));
        }
    }
    Ok(rows
        .enumerate()
        .map(|(index, cells)| Record {
            line: index + 2,
            complete: cells.len() == headers.len(),
            cells: assigned
                .iter()
                .map(|(&i, &name)| (name.to_owned(), cells.get(i).cloned().unwrap_or_default()))
                .collect(),
        })
        .collect())
}

/// Les dimensions sont exprimées en millimètres entiers. La limite physique
/// du quai et du support sera vérifiée par le circuit habituel de réception.
pub(crate) fn dimension(s: &str) -> Result<Option<i32>, ApiError> {
    if s.is_empty() {
        return Ok(None);
    }
    if s.len() > 6 || s.starts_with('0') || !s.bytes().all(|c| c.is_ascii_digit()) {
        return Err(invalid(
            "Indiquez les dimensions en millimètres entiers positifs.",
        ));
    }
    s.parse().map(Some).map_err(|_| ApiError::Invalid)
}

/// Je garde le texte décimal exact et refuse tout arrondi implicite.
pub(super) fn decimal(s: &str) -> Result<Option<String>, ApiError> {
    if s.is_empty() {
        return Ok(None);
    }
    let value = s.replace(',', ".");
    let (a, b) = value.split_once('.').unwrap_or((&value, ""));
    if !(1..=9).contains(&a.len())
        || b.len() > 3
        || value.ends_with('.')
        || !a.bytes().chain(b.bytes()).all(|c| c.is_ascii_digit())
        || a.bytes().chain(b.bytes()).all(|c| c == b'0')
    {
        return Err(invalid(
            "La quantité ou la masse doit être positive avec trois décimales au maximum.",
        ));
    }
    Ok(Some(value))
}

#[cfg(test)]
mod tests {
    use super::*;
    /// Une colonne qui contient le séparateur et un nom avec accents doivent
    /// rester intacts. Un guillemet oublié ne produit aucune ligne à confirmer.
    #[test]
    fn quotes_and_limits() {
        let parsed =
            records("\u{feff}clé;nom\r\nA;\"Clé;\"\"bleue\"\"\"\r\nB;\"sur\ndeux lignes\"");
        assert!(
            matches!(parsed,Ok(rows) if rows.len()==3 && rows[1][1]=="Clé;\"bleue\"" && rows[2][1]=="sur\ndeux lignes")
        );
        for bad in [
            "clé;valeur\n1;\"test",
            "col\n\"abc\"d",
            "col\nv\0",
            "vide\n",
            "clé\nva\"leur",
        ] {
            assert!(records(bad).is_err());
        }
        assert!(records(&format!("entête\n{}", "a\n".repeat(200))).is_ok());
        assert!(records(&format!("entête\n{}", "a\n".repeat(201))).is_err());
    }
    /// Une virgule n'est pas un séparateur de milliers. Une absence de poids
    /// est distincte de zéro, et un quatrième chiffre décimal reste refusé.
    #[test]
    fn decimal_precision() {
        assert_eq!(decimal("12,375").ok().flatten().as_deref(), Some("12.375"));
        assert!(matches!(decimal(""), Ok(None)));
        for bad in ["0", "0,000", "-1", "1.0001", "2.", "1e2", ".3", "1,0,1"] {
            assert!(decimal(bad).is_err());
        }
        assert!(dimension("0").is_err() && dimension("2.1").is_err());
    }
}
