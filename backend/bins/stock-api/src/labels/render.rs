//! Je rends des images vectorielles imprimables à partir du code figé par le serveur.
//! Les formes SVG ne contiennent ni texte du formulaire ni données variables du stock.
//! Une réimpression imprime donc toujours le même identifiant stable.

use super::{Error, Result};
use base64::{Engine, engine::general_purpose::STANDARD};
use qrcode::{Color, QrCode};
use serde_json::{Value, json};
use std::fmt::Write;

/// Le fond blanc et les marges font partie de l'image, y compris sur une page sombre.
fn svg(width: usize, height: usize, path: &str, scale: usize) -> String {
    let image = format!(
        r#"<svg xmlns="http://www.w3.org/2000/svg" width="{}" height="{}" viewBox="0 0 {width} {height}" shape-rendering="crispEdges"><rect width="100%" height="100%" fill="white"/><path d="{path}" fill="black"/></svg>"#,
        width * scale,
        height * scale
    );
    format!("data:image/svg+xml;base64,{}", STANDARD.encode(image))
}

/// Je regroupe les points noirs contigus d'une ligne et garde quatre modules
/// de blanc de chaque côté pour que le lecteur retrouve les limites du QR.
fn qr(code: &str) -> Result<String> {
    let symbol = QrCode::new(code.as_bytes()).map_err(|_| Error::invalid())?;
    let size = symbol.width();
    let mut path = String::new();
    for y in 0..size {
        let mut x = 0;
        while x < size {
            if symbol[(x, y)] == Color::Light {
                x += 1;
                continue;
            }
            let start = x;
            while x < size && symbol[(x, y)] == Color::Dark {
                x += 1;
            }
            write!(
                path,
                "M{} {}h{}v1H{}z",
                start + 4,
                y + 4,
                x - start,
                start + 4
            )
            .expect("Écriture en mémoire");
        }
    }
    Ok(svg(size + 8, size + 8, &path, 6))
}

/// Chaque chiffre du Code 128 décrit la largeur d'une barre ou d'un espace
/// en modules. Le dernier symbole contient également la barre de terminaison.
const PATTERNS: [&str; 107] = [
    "212222", "222122", "222221", "121223", "121322", "131222", "122213", "122312", "132212",
    "221213", "221312", "231212", "112232", "122132", "122231", "113222", "123122", "123221",
    "223211", "221132", "221231", "213212", "223112", "312131", "311222", "321122", "321221",
    "312212", "322112", "322211", "212123", "212321", "232121", "111323", "131123", "131321",
    "112313", "132113", "132311", "211313", "231113", "231311", "112133", "112331", "132131",
    "113123", "113321", "133121", "313121", "211331", "231131", "213113", "213311", "213131",
    "311123", "311321", "331121", "312113", "312311", "332111", "314111", "221411", "431111",
    "111224", "111422", "121124", "121421", "141122", "141221", "112214", "112412", "122114",
    "122411", "142112", "142211", "241211", "221114", "413111", "241112", "134111", "111242",
    "121142", "121241", "114212", "124112", "124211", "411212", "421112", "421211", "212141",
    "214121", "412121", "111143", "111341", "131141", "114113", "114311", "411113", "411311",
    "113141", "114131", "311141", "411131", "211412", "211214", "211232", "2331112",
];

/// Le jeu B couvre les lettres, chiffres et tirets. Pour les nouvelles palettes,
/// le jeu C code les chiffres finaux par paires. Une étiquette à neuf chiffres
/// ne demande donc pas plus de barres que le modèle à six chiffres.
fn code128_symbols(code: &str) -> Result<Vec<usize>> {
    if code.is_empty()
        || code.len() > 150
        || !code
            .bytes()
            .all(|c| c.is_ascii_uppercase() || c.is_ascii_digit() || c == b'-')
    {
        return Err(Error::invalid());
    }
    let pairs = if code.len() > 15
        && stock_domain::parse_scan(code)
            .is_ok_and(|scan| scan.kind == stock_domain::ScanKind::Pallet && scan.code == code)
    {
        (code.len() - 9) / 2
    } else {
        0
    };
    let (text, digits) = code.as_bytes().split_at(code.len() - pairs * 2);
    let mut symbols = vec![104usize];
    symbols.extend(text.iter().map(|c| usize::from(c - 32)));
    if pairs > 0 {
        symbols.push(99); // Changement de jeu B vers C, inclus dans le contrôle.
        symbols.extend(
            digits
                .chunks_exact(2)
                .map(|p| usize::from((p[0] - b'0') * 10 + p[1] - b'0')),
        );
    }
    let check = symbols
        .iter()
        .enumerate()
        .skip(1)
        .fold(104, |sum, (i, n)| sum + i * n);
    symbols.extend([check % 103, 106]);
    Ok(symbols)
}

/// Les deux marges blanches de dix modules restent visibles quel que soit le numéro.
fn barcode(code: &str) -> Result<String> {
    let symbols = code128_symbols(code)?;
    let mut path = String::new();
    let mut x = 10;
    for symbol in symbols {
        for (index, width) in PATTERNS[symbol].bytes().enumerate() {
            let width = usize::from(width - b'0');
            if index % 2 == 0 {
                write!(path, "M{x} 0h{width}v64H{x}z").expect("Écriture en mémoire");
            }
            x += width;
        }
    }
    Ok(svg(x + 10, 64, &path, 3))
}

/// Le même objet est livré à la préparation et à la consultation de l'historique.
pub(super) fn response(job: Value) -> Result<Value> {
    let code = job["targetCode"].as_str().ok_or_else(Error::invalid)?;
    let (kind, description) = match job["labelType"].as_str() {
        Some("PALLET") => ("Palette", "Code stable indépendant de l’emplacement"),
        Some("RACK") => ("Rack / travée", "Scannez pour voir le contenu complet"),
        Some("LOCATION") => (
            "Emplacement complet",
            "Scannez pour identifier la position exacte",
        ),
        _ => return Err(Error::invalid()),
    };
    let (title, details) = if job["template"] == "GENERAL" {
        ("Étiquette générale", "Code issu de la base stock")
    } else {
        (
            match job["labelType"].as_str() {
                Some("PALLET") => "Étiquette palette",
                Some("RACK") => "Étiquette rack",
                _ => "Étiquette emplacement",
            },
            description,
        )
    };
    let qr_image = (job["codeFormat"] != "BARCODE_ONLY")
        .then(|| qr(code))
        .transpose()?;
    let bars = (job["codeFormat"] != "QR_ONLY")
        .then(|| barcode(code))
        .transpose()?;
    Ok(
        json!({"job":job,"label":{"title":title,"code":code,"template":job["template"],
        "widthMm":job["widthMm"],"heightMm":job["heightMm"],"codeFormat":job["codeFormat"],
        "qrDataUri":qr_image,"barcodeDataUri":bars,"textLines":[code,kind,details]}}),
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    /// Je décode les paires et vérifie leur checksum pour éviter un code court mais illisible.
    #[test]
    fn extended_numbers_fit_the_original_label() {
        let old =
            code128_symbols("PAL-2026-999999").unwrap_or_else(|_| panic!("Ancien numéro refusé"));
        assert_eq!(old.len(), 18);
        for number in ["1000000", "12030405", "999999999"] {
            let code = format!("PAL-2027-{number}");
            let symbols = code128_symbols(&code).unwrap_or_else(|_| panic!("Numéro étendu refusé"));
            assert!(symbols.len() <= old.len());
            let data = &symbols[1..symbols.len() - 2];
            let split = data.iter().position(|v| *v == 99).unwrap();
            let mut raw = data[..split]
                .iter()
                .map(|v| char::from((v + 32) as u8))
                .collect::<String>();
            for value in &data[split + 1..] {
                write!(raw, "{value:02}").unwrap();
            }
            assert_eq!(raw, code);
            let sum = data
                .iter()
                .zip(1..)
                .map(|(value, index)| value * index)
                .sum::<usize>()
                + 104;
            assert_eq!(symbols[symbols.len() - 2..], [sum % 103, 106]);
        }
    }
    /// Les 106 caractères ordinaires font onze modules chacun, le dernier en fait treize.
    #[test]
    fn symbols_and_termination_have_the_expected_width() {
        for (id, pattern) in PATTERNS.iter().enumerate() {
            let width: usize = pattern.bytes().map(|b| usize::from(b - b'0')).sum();
            assert_eq!(width, if id == 106 { 13 } else { 11 });
        }
        assert!(barcode("CODE<INJECTE>").is_err());
    }
}
