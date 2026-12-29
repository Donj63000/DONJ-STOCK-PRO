//! Je fixe l’adresse publique à l’installation pour que le navigateur ne puisse
//! jamais choisir le site, la politique de connexion ou la base d’une autre société.
use crate::{Failure, MfaRequirement, Service};
use axum::http::{HeaderMap, Method};
use std::{env, net::SocketAddr};

/// Les programmes du poste et le registre conservent leur liaison locale.
/// Le frontal termine HTTPS sur la même machine que l’unique API d’écriture.
pub(super) fn origin(
    service: Service,
    address: SocketAddr,
    mfa: MfaRequirement,
) -> Result<String, Failure> {
    if service != Service::Stock {
        return service.local_origin(address);
    }
    let setting = |name| {
        env::var_os(name)
            .map(|s| s.into_string().map_err(|_| Failure::Config))
            .transpose()
    };
    let mode = setting("DONJ_STOCK_WEB_PROFILE")?;
    let origin = setting("DONJ_STOCK_WEB_ORIGIN")?;
    match profile(
        mode.as_deref().unwrap_or("local"),
        origin.as_deref(),
        env::var_os("DONJ_STOCK_WEB_PORT").is_some(),
        mfa,
    )? {
        None => service.local_origin(address),
        Some(value) => Ok(value.to_owned()),
    }
}

/// J’exige un nom DNS canonique et un port explicite seulement s’il diffère de 443.
/// Je refuse notamment les identifiants, les chemins et les jokers.
fn profile<'a>(
    mode: &str,
    origin: Option<&'a str>,
    dev_port: bool,
    mfa: MfaRequirement,
) -> Result<Option<&'a str>, Failure> {
    match mode {
        "local" if origin.is_none() => return Ok(None),
        "hosted" if !dev_port && mfa == MfaRequirement::All => (),
        "intranet" if !dev_port => (),
        _ => return Err(Failure::Config),
    }
    let value = origin.ok_or(Failure::Config)?;
    let address = value.strip_prefix("https://").ok_or(Failure::Config)?;
    let host = match address.split_once(':') {
        None => address,
        Some((host, raw)) => {
            let port = raw.parse::<u16>().map_err(|_| Failure::Config)?;
            if port == 0 || port == 443 || raw != port.to_string() {
                return Err(Failure::Config);
            }
            host
        }
    };
    if host.len() > 253
        || !host.contains('.')
        || !host
            .rsplit('.')
            .next()
            .is_some_and(|suffix| suffix.bytes().any(|b| b.is_ascii_lowercase()))
        || host.split('.').any(|label| {
            label.is_empty()
                || label.len() > 63
                || label.starts_with('-')
                || label.ends_with('-')
                || !label
                    .bytes()
                    .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
        })
    {
        return Err(Failure::Config);
    }
    Ok(Some(value))
}

/// Je refuse les valeurs ambiguës même si l’une des deux est valide.
/// Les automates sans navigateur ont une route distincte et une clé contrôlée par le stock.
pub(super) fn accepts(origin: &str, headers: &HeaderMap, method: &Method, path: &str) -> bool {
    let single = |key: &str, expected: &str| {
        let mut values = headers.get_all(key).iter();
        values
            .next()
            .is_some_and(|h| h.as_bytes() == expected.as_bytes())
            && values.next().is_none()
    };
    let sent = headers.contains_key("origin");
    if sent && !single("origin", origin) {
        return false;
    }
    let Some(host) = origin.strip_prefix("https://") else {
        return true;
    };
    single("host", host)
        && single("x-forwarded-proto", "https")
        && (sent
            || matches!(*method, Method::GET | Method::HEAD | Method::OPTIONS)
            || path
                .strip_prefix("/api/")
                .unwrap_or_else(|| path.trim_start_matches('/'))
                .starts_with("integrations/v1/"))
}

#[cfg(test)]
mod tests {
    use super::*;
    const URL: &str = "https://stock.example.test:8443";
    /// Un changement de profil ne doit jamais lever silencieusement le deuxième facteur.
    #[test]
    fn public_configuration_fails_closed() {
        use MfaRequirement::*;
        assert_eq!(profile("local", None, true, Optional), Ok(None));
        assert_eq!(
            profile("intranet", Some(URL), false, Administrators),
            Ok(Some(URL))
        );
        assert_eq!(profile("hosted", Some(URL), false, All), Ok(Some(URL)));
        for (mode, origin, dev, mfa) in [
            ("local", Some(URL), false, All),
            ("hosted", None, false, All),
            ("hosted", Some(URL), false, Administrators),
            ("hosted", Some(URL), true, All),
            ("other", None, false, All),
        ] {
            assert!(profile(mode, origin, dev, mfa).is_err());
        }
        for bad in [
            "http://stock.test",
            "https://stock.test/",
            "https://stock.test?x",
            "https://*.test",
            "https://a@stock.test",
            "https://stock..test",
            "https://stock.test:0443",
            "https://stock.test:443",
            "https://stock.test:0",
            "https://x.test:65536",
            "https://127.0.0.1",
            "https://stock.Test",
        ] {
            assert!(profile("hosted", Some(bad), false, All).is_err());
        }
    }

    /// Une requête issue d'une autre page ne doit pas confirmer un mouvement.
    #[test]
    fn requires_trusted_relay_and_matching_browser() {
        let mut h = HeaderMap::new();
        let post = |h: &HeaderMap, path: &str| accepts(URL, h, &Method::POST, path);
        assert!(!accepts(URL, &h, &Method::GET, "/health"));
        h.insert("host", "stock.example.test:8443".parse().unwrap());
        h.insert("x-forwarded-proto", "https".parse().unwrap());
        assert!(accepts(URL, &h, &Method::GET, "/health"));
        assert!(!post(&h, "/auth/login"));
        assert!(post(&h, "/api/integrations/v1/pallets"));
        assert!(!post(&h, "/api/integrations/admin/clients"));
        h.insert("origin", URL.parse().unwrap());
        assert!(post(&h, "/api/auth/login"));
        h.append("origin", URL.parse().unwrap());
        assert!(!post(&h, "/api/auth/login"));
        h.insert("origin", "https://elsewhere.test".parse().unwrap());
        assert!(!post(&h, "/api/integrations/v1/pallets"));
        h.insert("origin", URL.parse().unwrap());
        h.insert("x-forwarded-proto", "http".parse().unwrap());
        assert!(!post(&h, "/api/auth/login"));
    }
}
