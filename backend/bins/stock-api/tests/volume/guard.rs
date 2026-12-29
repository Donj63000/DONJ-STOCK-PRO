//! Je vérifie les deux connexions avant la première migration. Le marqueur
//! aléatoire du lanceur doit correspondre au serveur PostgreSQL neuf, sur le
//! port de boucle locale attendu. Le test ne reçoit aucune URL d'entreprise.
use sqlx::PgPool;

struct Endpoint<'a> {
    user: &'a str,
    password: &'a str,
    port: u16,
    database: &'a str,
}

/// Le lanceur écrit exactement deux chiffres hexadécimaux minuscules par octet.
fn hex(value: &str, size: usize) -> bool {
    value.len() == size
        && value
            .bytes()
            .all(|c| c.is_ascii_digit() || (b'a'..=b'f').contains(&c))
}

/// Je rejette les adresses distantes, les options de connexion, les rôles
/// inattendus et les valeurs incomplètes avant de transmettre une URL à SQLx.
fn endpoint<'a>(url: &'a str, prefix: &str) -> Option<Endpoint<'a>> {
    let (auth, tail) = url
        .strip_prefix("postgresql://")?
        .split_once("@127.0.0.1:")?;
    let (user, password) = auth.split_once(':')?;
    let (raw_port, database) = tail.split_once('/')?;
    let port = raw_port.parse::<u16>().ok()?;
    if port == 0
        || raw_port != port.to_string()
        || !hex(user.strip_prefix(prefix)?, 24)
        || !hex(password, 64)
        || !hex(database.strip_prefix("donj_test_")?, 24)
    {
        return None;
    }
    Some(Endpoint {
        user,
        password,
        port,
        database,
    })
}

/// Les deux comptes confirment séparément l'identité de la base vide. Le
/// superutilisateur aléatoire créé par initdb doit aussi porter le marqueur.
async fn verified_pool(url: &str, target: &Endpoint<'_>, owner: &str, marker: &str) -> PgPool {
    let pool = platform::connect(url)
        .await
        .expect("Connexion de recette indisponible");
    let verified = sqlx::query_scalar::<_, bool>(
        "SELECT current_setting('cluster_name')=$1 AND current_setting('listen_addresses')='127.0.0.1'
           AND inet_server_addr()='127.0.0.1'::inet AND inet_client_addr()='127.0.0.1'::inet
           AND inet_server_port()=$2 AND current_setting('server_version_num')::integer/10000=18
           AND current_database()::text=$3 AND pg_get_userbyid(datdba)::text=$4 AND current_user::text=$5
           AND EXISTS (SELECT FROM pg_roles WHERE rolname::text='owner_'||$1 AND rolsuper)
           AND NOT EXISTS (SELECT FROM pg_class WHERE relnamespace='public'::regnamespace)
         FROM pg_database WHERE datname=current_database()"
    )
    .bind(marker)
    .bind(i32::from(target.port))
    .bind(target.database)
    .bind(owner)
    .bind(target.user)
    .fetch_one(&pool)
    .await
    .expect("Impossible de contrôler le serveur de recette");
    assert!(
        verified,
        "Serveur temporaire non reconnu ou base déjà utilisée"
    );
    pool
}

/// Les deux rôles sont différents, mais visent la même base. Aucune
/// configuration de secours ne doit permettre d'atteindre une installation.
pub(super) async fn pools() -> (PgPool, PgPool, String) {
    let marker =
        std::env::var("DONJ_TEST_CLUSTER_MARKER").expect("Utiliser scripts/rust-postgres.mjs");
    assert!(hex(&marker, 48), "Marqueur de recette absent ou incomplet");
    let admin = std::env::var("DONJ_TEST_DATABASE_URL").expect("Base de recette absente");
    let runtime = std::env::var("DONJ_TEST_APP_DATABASE_URL").expect("Rôle applicatif absent");
    let owner = endpoint(&admin, "donj_test_").expect("Connexion propriétaire refusée");
    let app = endpoint(&runtime, "donj_app_").expect("Connexion applicative refusée");
    assert!(
        owner.database == app.database && owner.port == app.port && owner.password != app.password
    );
    let first = verified_pool(&admin, &owner, owner.user, &marker).await;
    let second = verified_pool(&runtime, &app, owner.user, &marker).await;
    (first, second, app.user.to_owned())
}

/// Aucun de ces refus ne doit atteindre le réseau, même si le serveur indiqué
/// dans une configuration fournie par erreur serait accessible.
#[test]
fn only_launcher_addresses() {
    let url = format!(
        "postgresql://donj_test_{}:{}@127.0.0.1:54901/donj_test_{}",
        "a".repeat(24),
        "b".repeat(64),
        "c".repeat(24)
    );
    assert!(endpoint(&url, "donj_test_").is_some());
    assert!(endpoint(&url, "donj_app_").is_none());
    for bad in [
        url.replace("127.0.0.1", "localhost"),
        url.replace("54901", "0"),
        url.replace("54901", "70000"),
        format!("{url}?host=example.invalid"),
        url.replace("donj_test_", "installation_"),
        url.replace(&"b".repeat(64), ""),
    ] {
        assert!(endpoint(&bad, "donj_test_").is_none());
    }
}
