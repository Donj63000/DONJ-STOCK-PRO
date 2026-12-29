//! Je vérifie les vrais exécutables du stock, de l'administration à la sonde HTTP.
//! Les tests n'utilisent que les comptes temporaires validés par le parcours de
//! recette. Un refus ou une panique ne doit laisser aucun serveur de test actif.

use platform::{Failure, Identity, Service};
use std::{
    env,
    io::{BufRead, BufReader, Read, Write},
    net::{Ipv4Addr, SocketAddr, TcpListener, TcpStream},
    process::{Child, Command, ExitStatus, Stdio},
    sync::mpsc,
    thread,
    time::{Duration, Instant},
};
use uuid::Uuid;

const API: &str = env!("CARGO_BIN_EXE_stock-api");
const ADMIN: &str = env!("CARGO_BIN_EXE_stock-admin");
const START_LIMIT: Duration = Duration::from_secs(30);

/// Le profil des tests ne doit pas hériter d'une connexion fournie par le poste.
/// Je conserve seulement les variables système nécessaires au chargement du binaire.
fn command(binary: &str) -> Command {
    let mut cmd = Command::new(binary);
    cmd.env_clear()
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::piped());
    for key in ["SystemRoot", "WINDIR", "PATH", "TEMP", "TMP", "TMPDIR"] {
        if let Some(value) = env::var_os(key) {
            cmd.env(key, value);
        }
    }
    cmd
}

/// Je conserve le handle de l'enfant créé ici, sans chercher de processus par
/// nom ou par port. Un autre logiciel peut utiliser le même nom sur ce poste.
struct TestProcess(Child);

impl TestProcess {
    /// La construction de la garde suit directement le démarrage du programme.
    fn start(cmd: &mut Command) -> Self {
        Self(cmd.spawn().expect("Lancement du binaire de recette"))
    }

    /// Je borne aussi l'attente des commandes censées échouer immédiatement.
    fn poll_exit(&mut self, limit: Duration) -> Option<ExitStatus> {
        let deadline = Instant::now() + limit;
        loop {
            if let Some(status) = self.0.try_wait().ok()? {
                return Some(status);
            }
            if Instant::now() >= deadline {
                return None;
            }
            thread::sleep(Duration::from_millis(25));
        }
    }
}

impl Drop for TestProcess {
    /// Même si une assertion échoue, je ferme uniquement cet enfant et je le
    /// récupère avec un délai borné. Aucun signal n'est envoyé à PostgreSQL.
    fn drop(&mut self) {
        if matches!(self.0.try_wait(), Ok(None)) {
            let _ = self.0.kill();
            let _ = self.poll_exit(Duration::from_secs(5));
        }
    }
}

/// Je vérifie aussi la famille de l'erreur. Un problème de base ou un plantage
/// ne doit pas passer pour le refus attendu d'un port ou d'une identité.
fn check_exit(cmd: &mut Command, expected: Option<Failure>) {
    let mut child = TestProcess::start(cmd);
    let status = child.poll_exit(START_LIMIT).expect("Commande sans réponse");
    if let Some(failure) = expected {
        assert_eq!(status.code(), Some(1));
        let mut diagnostic = String::new();
        child
            .0
            .stderr
            .take()
            .unwrap()
            .take(4096)
            .read_to_string(&mut diagnostic)
            .unwrap();
        assert!(
            diagnostic.contains(&failure.to_string()),
            "Refus attendu de type {failure:?}"
        );
    } else {
        assert!(status.success(), "La commande de recette a échoué");
    }
}

/// Cette preuve reste active dans cargo test sans serveur PostgreSQL ni secret.
#[test]
fn missing_configuration_stops_the_binaries() {
    check_exit(&mut command(API), Some(Failure::Config));
    check_exit(command(ADMIN).arg("verify"), Some(Failure::Config));
}

/// Le message provient du processus que je viens de lancer. Je ne sonde pas un
/// service étranger qui aurait repris le port entre son choix et l'ouverture.
fn wait_for_listener(server: &mut TestProcess, address: SocketAddr) {
    let stdout = server.0.stdout.take().unwrap();
    let (sender, receiver) = mpsc::channel();
    thread::spawn(move || {
        let mut line = String::new();
        if BufReader::new(stdout).read_line(&mut line).is_ok() {
            let _ = sender.send(line);
        }
    });
    let line = receiver
        .recv_timeout(START_LIMIT)
        .expect("Démarrage du serveur non confirmé");
    assert!(line.starts_with(Service::Stock.name()));
    assert!(line.trim_end().ends_with(&format!("sur {address}")));
}

/// Cette requête passe par la vraie socket locale. Le délai et la taille bornés
/// empêchent une sonde défectueuse de bloquer la suite ou de remplir sa mémoire.
fn check_health(address: SocketAddr, path: &str) {
    let limit = Duration::from_secs(5);
    let mut socket = TcpStream::connect_timeout(&address, limit).unwrap();
    socket.set_write_timeout(Some(limit)).unwrap();
    write!(
        socket,
        "GET {path} HTTP/1.1\r\nHost: {address}\r\nConnection: close\r\n\r\n"
    )
    .unwrap();
    let deadline = Instant::now() + limit;
    let mut response = Vec::new();
    let mut buffer = [0; 1024];
    loop {
        let remaining = deadline
            .checked_duration_since(Instant::now())
            .expect("Sonde trop lente");
        socket.set_read_timeout(Some(remaining)).unwrap();
        let size = socket.read(&mut buffer).unwrap();
        if size == 0 {
            break;
        }
        response.extend_from_slice(&buffer[..size]);
        assert!(
            response.len() <= 8192,
            "Réponse de santé anormalement longue"
        );
    }
    let text = std::str::from_utf8(&response).unwrap();
    let (headers, body) = text.split_once("\r\n\r\n").unwrap();
    assert!(headers.starts_with("HTTP/1.1 200 "));
    assert!(headers.to_ascii_lowercase().contains("\r\nx-request-id:"));
    let data: serde_json::Value = serde_json::from_str(body).unwrap();
    assert_eq!(data["service"], Service::Stock.name());
    assert_eq!(data["status"], "ok");
}

/// Le parcours parent a déjà contrôlé les URL et le marqueur du cluster jetable.
/// Je relance init avec le seul propriétaire, puis la vérification et le service
/// avec le rôle restreint. Aucun mot de passe n'est placé dans les arguments.
pub fn check_lifecycle(id: Identity) {
    assert_eq!(id.service, Service::Stock);
    let owner = env::var("DONJ_TEST_DATABASE_URL").unwrap();
    let runtime = env::var("DONJ_TEST_APP_DATABASE_URL").unwrap();
    let role = runtime
        .strip_prefix("postgresql://")
        .unwrap()
        .split_once(':')
        .unwrap()
        .0;
    let configured = |binary| {
        let mut cmd = command(binary);
        cmd.env("DONJ_STOCK_INSTALLATION_ID", id.id.to_string())
            .env("DONJ_STOCK_MODE", id.mode);
        cmd
    };
    check_exit(
        configured(ADMIN)
            .arg("init")
            .env("DONJ_STOCK_ADMIN_DATABASE_URL", owner)
            .env("DONJ_STOCK_RUNTIME_ROLE", role),
        None,
    );
    check_exit(
        configured(ADMIN)
            .arg("verify")
            .env("DONJ_STOCK_DATABASE_URL", &runtime),
        None,
    );

    // Le port réservé par ce test doit rester inaccessible au second serveur.
    // Une identité différente doit être refusée avant même la tentative d'écoute.
    let reserved = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).unwrap();
    let address = reserved.local_addr().unwrap();
    let mut api = configured(API);
    api.env("DONJ_STOCK_DATABASE_URL", &runtime)
        .env("DONJ_STOCK_PORT", address.port().to_string());
    // La configuration invalide doit échouer avant d'atteindre le port occupé.
    check_exit(
        api.env("DONJ_STOCK_LOGIN_LIMIT_PER_MINUTE", "0"),
        Some(Failure::Config),
    );
    api.env("DONJ_STOCK_LOGIN_LIMIT_PER_MINUTE", "60");
    check_exit(
        api.env("DONJ_STOCK_INSTALLATION_ID", Uuid::new_v4().to_string()),
        Some(Failure::Incompatible),
    );
    check_exit(
        api.env("DONJ_STOCK_INSTALLATION_ID", id.id.to_string()),
        Some(Failure::Bind),
    );
    drop(reserved);

    let mut server = TestProcess::start(api.stdout(Stdio::piped()));
    wait_for_listener(&mut server, address);
    check_health(address, "/health/ready");
    check_health(address, "/api/health");
    assert!(server.0.try_wait().unwrap().is_none());
    server.0.kill().unwrap();
    server
        .poll_exit(Duration::from_secs(5))
        .expect("Arrêt du seul serveur de test non confirmé");
}
