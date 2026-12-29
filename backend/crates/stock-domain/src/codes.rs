//! Je classe les lectures de la douchette, de la caméra et du clavier.
//! Un résultat identifie un format, sans choisir une entreprise ni autoriser un mouvement.

use crate::{DomainError, Position};

/// Une référence SSCC désigne une palette, un GTIN désigne un produit.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ScanKind {
    Pallet,
    Rack,
    Location(Position),
    Dock,
    Alias,
    Sscc,
    Gtin,
}

/// Je conserve les zéros de début des identifiants, qui sont des chaînes de caractères.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Scan {
    pub kind: ScanKind,
    pub code: String,
}

/// Je reconnais les segments alphanumériques sans accepter de séparateur supplémentaire.
fn segment(value: &str, max: usize) -> bool {
    (1..=max).contains(&value.len()) && value.bytes().all(|c| c.is_ascii_alphanumeric())
}

/// Le format fixe des numéros évite deux écritures possibles de la même travée.
fn digits(value: &str, length: usize) -> bool {
    value.len() == length && value.bytes().all(|c| c.is_ascii_digit())
}

/// Je valide les adresses complètes et les limites physiques prises en charge.
fn internal_kind(code: &str) -> Option<ScanKind> {
    let fields = code.split('-').collect::<Vec<_>>();
    match fields.as_slice() {
        // Les six chiffres d'origine restent valables. Au-delà du million,
        // la longueur augmente sans autoriser plusieurs écritures du même numéro.
        ["PAL", year, number]
            if digits(year, 4)
                && (digits(number, 6)
                    || ((7..=9).contains(&number.len())
                        && !number.starts_with('0')
                        && number.bytes().all(|c| c.is_ascii_digit()))) =>
        {
            Some(ScanKind::Pallet)
        }
        ["POS", site, zone, position]
            if segment(site, 32)
                && segment(zone, 32)
                && segment(position, 12)
                && position.as_bytes()[0].is_ascii_uppercase() =>
        {
            Some(ScanKind::Dock)
        }
        [site, zone, aisle, bay, rest @ ..]
            if segment(site, 32)
                && segment(zone, 32)
                && segment(aisle, 12)
                && digits(bay, 2)
                && *bay != "00" =>
        {
            if rest.is_empty() {
                return Some(ScanKind::Rack);
            }
            let [level, depth] = rest else { return None };
            let level = level.strip_prefix('N')?;
            let depth = depth.strip_prefix('P')?;
            if level.starts_with('0')
                || !level.bytes().all(|c| c.is_ascii_digit())
                || !digits(depth, 2)
            {
                return None;
            }
            let position = Position {
                level: level.parse().ok()?,
                depth: depth.parse().ok()?,
            };
            position.validate().ok()?;
            Some(ScanKind::Location(position))
        }
        _ => None,
    }
}

/// Je vérifie le chiffre de contrôle GS1, sans présumer du propriétaire de l'étiquette.
fn verify_gs1(kind: ScanKind, text: &str) -> Result<Scan, DomainError> {
    let sum: u32 = text
        .bytes()
        .rev()
        .enumerate()
        .map(|(index, b)| u32::from(b - b'0') * if index % 2 == 0 { 1 } else { 3 })
        .sum();
    if !sum.is_multiple_of(10) {
        return Err(DomainError::InvalidCheckDigit);
    }
    Ok(Scan {
        kind,
        code: text.to_owned(),
    })
}

/// Je ne décode qu'un élément complet. Un séparateur de groupe ou une suite d'éléments
/// reste une erreur explicite pour éviter d'attribuer la mauvaise palette.
fn external(raw: &str) -> Result<Scan, DomainError> {
    let payload = raw
        .strip_prefix("]C1")
        .or_else(|| raw.strip_prefix("]d2"))
        .unwrap_or(raw);
    for (kind, len, prefixes) in [
        (ScanKind::Sscc, 18, ["(00)", "00", "SSCC:", ""]),
        (ScanKind::Gtin, 14, ["(01)", "01", "GTIN:", ""]),
    ] {
        for prefix in prefixes {
            if let Some(value) = payload.strip_prefix(prefix)
                && digits(value, len)
            {
                return verify_gs1(kind, value);
            }
        }
    }
    let code = raw.to_ascii_uppercase();
    if raw.starts_with([']', '('])
        || raw.contains('\u{1d}')
        || ((raw.starts_with("00") || raw.starts_with("01"))
            && raw.as_bytes().get(2).is_some_and(u8::is_ascii_digit))
        || code.starts_with("SSCC:")
        || code.starts_with("GTIN:")
    {
        return Err(DomainError::UnsupportedGs1);
    }
    if raw.len() > 80
        || !raw
            .as_bytes()
            .first()
            .is_some_and(u8::is_ascii_alphanumeric)
        || !raw
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || b"_.:-".contains(&c))
        || code.contains("..")
        || code.starts_with("JAVASCRIPT:")
        || code.starts_with("DATA:")
    {
        return Err(DomainError::InvalidCode);
    }
    Ok(Scan {
        kind: ScanKind::Alias,
        code,
    })
}

/// Je privilégie les identités internes. Les préfixes réservés mal formés ne deviennent
/// jamais des alias et les espaces ne sont retirés que pour les formats internes.
pub fn parse_scan(value: &str) -> Result<Scan, DomainError> {
    let raw = value.trim();
    if raw.is_empty() || raw.len() > 96 || !raw.is_ascii() {
        return Err(DomainError::InvalidCode);
    }
    if raw.contains('\u{1d}') {
        return Err(DomainError::UnsupportedGs1);
    }
    let compact: String = raw
        .chars()
        .filter(|ch| ch.is_ascii_graphic())
        .map(|ch| ch.to_ascii_uppercase())
        .collect();
    let prefixed = ["PALLET:", "LOCATION:", "EMPLACEMENT:", "RACK:"]
        .into_iter()
        .find_map(|prefix| compact.strip_prefix(prefix));
    let code = prefixed.unwrap_or(&compact);
    if let Some(kind) = internal_kind(code) {
        return Ok(Scan {
            kind,
            code: code.to_owned(),
        });
    }
    if prefixed.is_some()
        || code.starts_with("PAL:")
        || code.starts_with("LOC:")
        || code.starts_with("PAL-")
        || code.starts_with("POS-")
        || (code.contains("-N") && code.contains("-P") && code.split('-').count() == 6)
    {
        return Err(DomainError::InvalidCode);
    }
    external(raw)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// La caméra et la douchette doivent conserver le même numéro, sans le convertir en entier.
    #[test]
    fn pallet_numbers_keep_their_canonical_width() {
        for suffix in ["000001", "999999", "1000000", "10000000", "999999999"] {
            let code = format!("PAL-2027-{suffix}");
            let scan = parse_scan(&format!("PALLET:{code}")).unwrap();
            assert_eq!(scan.kind, ScanKind::Pallet);
            assert_eq!(scan.code, code);
        }
        for suffix in [
            "12345",
            "0000001",
            "09999999",
            "012345678",
            "1000000000",
            "123456A",
        ] {
            assert!(parse_scan(&format!("PAL-2027-{suffix}")).is_err());
        }
    }
}
