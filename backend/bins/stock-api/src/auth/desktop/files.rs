//! Je fixe le contenu public à l'ouverture du paquet. Aucune adresse saisie
//! dans le navigateur ne devient un chemin de fichier sur le poste.
use axum::{
    body::Bytes,
    http::header,
    response::{IntoResponse, Response},
};
use platform::Failure;
use std::{collections::HashMap, fs, path::Path};

pub(super) struct Assets(HashMap<String, (&'static str, Bytes)>);

impl Assets {
    /// Je n'accepte que le HTML principal et les ressources statiques du build
    /// React. Les bases, les journaux et les outils ne sont pas servis en HTTP.
    pub fn open(root: &Path) -> Result<Self, Failure> {
        let dir = root.join("assets");
        if !root.is_absolute() || !plain(root, true) || !plain(&dir, true) {
            return Err(Failure::Config);
        }
        let index = root.join("index.html");
        if !plain(&index, false) {
            return Err(Failure::Config);
        }
        let html = fs::read_to_string(index).map_err(|_| Failure::Config)?;
        let mut files = HashMap::new();
        let mut script = false;
        for entry in fs::read_dir(dir).map_err(|_| Failure::Config)? {
            let entry = entry.map_err(|_| Failure::Config)?;
            if !plain(&entry.path(), false) {
                return Err(Failure::Config);
            }
            let name = entry
                .file_name()
                .into_string()
                .map_err(|_| Failure::Config)?;
            if name.starts_with('.')
                || !name
                    .bytes()
                    .all(|c| c.is_ascii_alphanumeric() || matches!(c, b'.' | b'-' | b'_'))
            {
                return Err(Failure::Config);
            }
            let path = format!("/assets/{name}");
            let mime = match name.rsplit('.').next() {
                Some("js") => {
                    script |= html.contains(&format!("src=\"{path}\""));
                    "text/javascript; charset=utf-8"
                }
                Some("css") => "text/css; charset=utf-8",
                Some("svg") => "image/svg+xml",
                Some("png") => "image/png",
                Some("jpg" | "jpeg") => "image/jpeg",
                Some("webp") => "image/webp",
                Some("woff2") => "font/woff2",
                Some("wasm") => "application/wasm",
                _ => return Err(Failure::Config),
            };
            files.insert(
                path,
                (
                    mime,
                    Bytes::from(fs::read(entry.path()).map_err(|_| Failure::Config)?),
                ),
            );
        }
        if !script
            || html
                .split('"')
                .filter(|v| v.starts_with("/assets/"))
                .any(|v| !files.contains_key(v))
        {
            return Err(Failure::Config);
        }
        files.insert(
            "/".to_string(),
            ("text/html; charset=utf-8", Bytes::from(html)),
        );
        Ok(Self(files))
    }

    /// La carte 3D et les codes scannés utilisent les ressources locales.
    /// Je n'autorise aucun navigateur distant à embarquer cette application.
    pub fn get(&self, path: &str) -> Option<Response> {
        let (mime, bytes) = self.0.get(path)?;
        Some(([(header::CONTENT_TYPE,*mime),(header::CACHE_CONTROL,"no-store"),(header::X_CONTENT_TYPE_OPTIONS,"nosniff"),
            (header::CONTENT_SECURITY_POLICY,"default-src 'self'; base-uri 'none'; frame-ancestors 'none'; object-src 'none'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; worker-src 'self' blob:; media-src 'self' blob:")],bytes.clone()).into_response())
    }
}

/// Les liens symboliques ne doivent jamais rendre une ressource externe accessible.
fn plain(path: &Path, dir: bool) -> bool {
    fs::symlink_metadata(path).is_ok_and(|info| if dir { info.is_dir() } else { info.is_file() })
}
