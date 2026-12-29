/**
 * Je lance les tests Rust sur des bases PostgreSQL 18 jetables. L'essai,
 * l'entreprise et le registre restent séparés. Les copies de restauration du
 * stock et du registre disposent chacune d'une base vide réservée à l'exercice.
 * Aucun fichier .env ou profil PostgreSQL existant ne décide de la cible. Je garde
 * l'identité du serveur lancé pour refuser tout arrêt sur une autre installation.
 *
 * Connexion seule : node scripts/rust-postgres.mjs
 * Avec la suite : node scripts/rust-postgres.mjs -- cargo test --manifest-path backend/Cargo.toml --workspace --locked -- --include-ignored
 * Avec le navigateur : node scripts/rust-postgres.mjs -- node scripts/rust-browser.mjs [--release]
 * Binaires hors dépôt : DONJ_TEST_PG_BIN_DIR doit désigner un dossier absolu.
 */
import { spawn, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import {
  appendFileSync, existsSync, lstatSync, mkdtempSync, readFileSync, realpathSync,
  unlinkSync, writeFileSync,
} from "node:fs";
import { rm } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { pathToFileURL } from "node:url";

const windows = process.platform === "win32";
const loopback = "127.0.0.1";
const prefix = "donj-rust-pg-";

/** Je ne transmets ni l'adresse d'une vraie base, ni les secrets d'une autre application. */
export function testEnvironment(source) {
  const allowed = /^(PATH|PATHEXT|SYSTEMROOT|WINDIR|COMSPEC|TEMP|TMP|TMPDIR|HOME|USERPROFILE|APPDATA|LOCALAPPDATA|PROGRAMFILES(?:\(X86\))?|PROGRAMDATA|INCLUDE|LIB|LIBPATH|SYSTEMDRIVE|HOMEDRIVE|HOMEPATH|LANG|LC_ALL|CARGO_HOME|RUSTUP_HOME|RUSTUP_TOOLCHAIN|CARGO_TARGET_DIR|CARGO_BUILD_JOBS|CARGO_NET_OFFLINE|RUST_BACKTRACE|RUST_TEST_THREADS)$/i;
  // Le scénario mixte choisit uniquement une durée prédéfinie. Le processus
  // ne reçoit aucun accès à la configuration de stock du poste.
  return Object.fromEntries(Object.entries(source).filter(([key]) => allowed.test(key) || key === "DONJ_TEST_MIXED"));
}

/** Les outils de sauvegarde et le serveur doivent provenir du même dossier. */
function locateTools() {
  const local = resolve(import.meta.dirname, "../apps/desktop/.runtime/postgresql/bin");
  const directory = process.env.DONJ_TEST_PG_BIN_DIR ?? (windows ? local : "/usr/lib/postgresql/18/bin");
  if (!isAbsolute(directory)) throw new Error("DONJ_TEST_PG_BIN_DIR doit être un chemin absolu.");
  const tools = {};
  for (const name of ["postgres", "initdb", "pg_ctl", "psql", "pg_dump", "pg_restore"]) {
    const file = join(directory, windows ? name + ".exe" : name);
    if (!existsSync(file)) throw new Error("PostgreSQL 18 incomplet. Vérifiez DONJ_TEST_PG_BIN_DIR.");
    tools[name] = file;
  }
  const version = runTool(tools.postgres, ["--version"]);
  if (!/\b18\./.test(version)) throw new Error("Seul PostgreSQL 18 est prévu pour cette recette.");
  return tools;
}

/** La sortie brute de psql peut contenir du SQL avec secrets. Je limite l'erreur à l'étape. */
function runTool(file, args, extra = {}) {
  if (process.env.DONJ_TEST_PG_TRACE === "1") console.error("Recette PostgreSQL", basename(file), args[0]);
  const result = spawnSync(file, args, {
    encoding: "utf8", windowsHide: true, timeout: 90_000, env: testEnvironment(process.env), ...extra,
  });
  if (result.status !== 0) {
    throw new Error(`Échec de ${basename(file)} (code ${result.error?.code ?? result.status ?? result.signal}).`);
  }
  return result.stdout?.trim() ?? "";
}

/** Le système choisit un port local libre. Si un autre processus le prend ensuite, le démarrage échoue. */
async function localPort() {
  return new Promise((resolvePort, reject) => {
    const socket = createServer();
    socket.once("error", reject);
    socket.listen(0, loopback, () => {
      const { port } = socket.address();
      socket.close(error => error ? reject(error) : resolvePort(port));
    });
  });
}

/** Je vérifie le répertoire privé avant chaque suppression ou arrêt, y compris après un échec. */
export function assertOwnedDirectory(cluster) {
  const { root, parent, marker, data } = cluster;
  if (dirname(root) !== parent || !basename(root).startsWith(prefix) ||
      realpathSync(root) !== root || !lstatSync(root).isDirectory() ||
      data !== join(root, "data") || (existsSync(data) && !lstatSync(data).isDirectory()) ||
      readFileSync(join(root, "owner"), "utf8") !== marker) {
    throw new Error("Propriété du répertoire de test non établie. Arrêt et suppression refusés.");
  }
}

/** Le PID seul peut être réutilisé. Je vérifie aussi le chemin, l'instant de départ et le port. */
export function serverIdentity(cluster) {
  assertOwnedDirectory(cluster);
  const [pid, directory, startedAt, port] = readFileSync(join(cluster.data, "postmaster.pid"), "utf8").split(/\r?\n/);
  if (!/^[1-9]\d*$/.test(pid) || !/^[1-9]\d*$/.test(startedAt) ||
      !isAbsolute(directory) || realpathSync(directory) !== cluster.data || port !== String(cluster.port)) {
    throw new Error("Identité du serveur de test invalide. Arrêt refusé.");
  }
  const identity = [pid, startedAt, port].join("/");
  if (cluster.identity && cluster.identity !== identity) throw new Error("Le serveur de test a changé. Arrêt refusé.");
  return identity;
}

/** Chaque lancement crée une arborescence privée et neuve, même entre deux suites concurrentes. */
function newCluster(port) {
  const parent = realpathSync(tmpdir());
  const root = mkdtempSync(join(parent, prefix));
  const marker = randomBytes(24).toString("hex");
  writeFileSync(join(root, "owner"), marker, { mode: 0o600, flag: "wx" });
  return { parent, root, port, marker, data: join(root, "data"), user: "owner_" + marker,
    password: randomBytes(32).toString("hex") };
}

/** Je limite l'écoute à IPv4 locale et impose un mot de passe même sur cette machine. */
function startCluster(tools, cluster) {
  const file = join(cluster.root, "init-password");
  writeFileSync(file, cluster.password + "\n", { mode: 0o600, flag: "wx" });
  try {
    // La création à vide ne contient aucune donnée à conserver. Les écritures des
    // tests suivants utilisent bien la synchronisation normale de PostgreSQL.
    runTool(tools.initdb, ["-D", cluster.data, "--username=" + cluster.user, "--pwfile=" + file,
      "--auth=scram-sha-256", "--encoding=UTF8", "--no-locale", "--data-checksums", "--no-instructions",
      "--no-sync"], { timeout: 300_000 });
  } finally {
    unlinkSync(file);
  }
  appendFileSync(join(cluster.data, "postgresql.conf"), [
    "", `listen_addresses = '${loopback}'`, `port = ${cluster.port}`, "unix_socket_directories = ''",
    `cluster_name = '${cluster.marker}'`, "password_encryption = 'scram-sha-256'", "",
  ].join("\n"));
  assertOwnedDirectory(cluster);
  cluster.startRequested = true;
  // Sous Windows, le serveur reste vivant après pg_ctl. Il ne doit garder aucun tube de Node ouvert.
  runTool(tools.pg_ctl, ["start", "-w", "-t", "45", "-D", cluster.data, "-l", join(cluster.root, "postgres.log")],
    { stdio: "ignore" });
  cluster.identity = serverIdentity(cluster);
}

/** Les mots de passe passent en mémoire et les commandes SQL sur l'entrée standard, jamais en argument. */
function query(tools, cluster, login, sql) {
  return runTool(tools.psql, ["-X", "-w", "-qAt", "-v", "ON_ERROR_STOP=1",
    "-h", loopback, "-p", String(cluster.port), "-U", login.user, "-d", login.database ?? "postgres"], {
    input: sql + "\n",
    env: { ...testEnvironment(process.env), PGCONNECT_TIMEOUT: "5", PGSSLMODE: "disable", PGPASSWORD: login.password },
  });
}

/** Chaque paire de comptes ne peut ouvrir que les bases de son installation. */
function provision(tools, cluster) {
  const result = query(tools, cluster, cluster, "SELECT current_setting('cluster_name'), inet_server_addr(), current_setting('listen_addresses');");
  if (result !== [cluster.marker, loopback, loopback].join("|")) throw new Error("Serveur de test inattendu.");
  const urls = {};
  const databases = [];
  // Les sorties déplacent les palettes témoins. Leur base distincte permet
  // de rejouer aussi la recette générale sans lui retirer son stock initial.
  for (const component of ["", "CONTROL_", "COMPANY_", "UPGRADE_", "UPGRADE_FRESH_", "EXIT_"]) {
    const user = "donj_test_" + randomBytes(12).toString("hex");
    const app = "donj_app_" + randomBytes(12).toString("hex");
    const password = randomBytes(32).toString("hex");
    const appPassword = randomBytes(32).toString("hex");
    // Les identifiants sont exclusivement produits ci-dessus, sans texte fourni par l'utilisateur.
    query(tools, cluster, cluster, `
      CREATE ROLE ${user} LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE PASSWORD '${password}';
      CREATE ROLE ${app} LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE PASSWORD '${appPassword}';
    `);
    // La restauration doit retrouver les rôles d'origine, y compris les droits par colonne.
    // Cette paire de comptes ne peut ouvrir que la source de recette et sa copie.
    const withCopy = component === "UPGRADE_" || component === "CONTROL_";
    for (const suffix of withCopy ? ["", "COPY_"] : [""]) {
      const database = "donj_test_" + randomBytes(12).toString("hex");
      query(tools, cluster, cluster, `
        CREATE DATABASE ${database} OWNER ${user};
        REVOKE CONNECT ON DATABASE ${database} FROM PUBLIC;
        GRANT CONNECT ON DATABASE ${database} TO ${app};
      `);
      for (const [name, role, secret] of [["", user, password], ["APP_", app, appPassword]]) {
        const ok = query(tools, cluster, { user: role, database, password: secret }, "SELECT 1;");
        if (ok !== "1") throw new Error("La connexion de test n'a pas répondu correctement.");
        urls[`DONJ_TEST_${component}${suffix}${name}DATABASE_URL`] = `postgresql://${role}:${secret}@${loopback}:${cluster.port}/${database}`;
      }
      databases.push({ user, app, database });
    }
  }
  for (const own of databases) {
    for (const other of databases) {
      if (own.user === other.user) continue;
      if (query(tools, cluster, cluster, `SELECT has_database_privilege('${own.user}', '${other.database}', 'CONNECT'),
          has_database_privilege('${own.app}', '${other.database}', 'CONNECT'),
          pg_has_role('${own.app}', '${own.user}', 'MEMBER');`) !== "f|f|f") {
        throw new Error("Les bases et les rôles de test ne sont pas isolés.");
      }
    }
  }
  return urls;
}

/** En cas de doute je laisse le dossier en place. Je n'arrête jamais un serveur retrouvé par son port. */
async function releaseCluster(tools, cluster) {
  assertOwnedDirectory(cluster);
  if (cluster.startRequested) {
    serverIdentity(cluster);
    runTool(tools.pg_ctl, ["stop", "-m", "fast", "-w", "-t", "45", "-D", cluster.data]);
    if (existsSync(join(cluster.data, "postmaster.pid"))) throw new Error("Arrêt PostgreSQL non confirmé.");
  }
  assertOwnedDirectory(cluster);
  // Windows peut conserver un verrou de fichier après la fin confirmée de pg_ctl.
  await rm(cluster.root, { recursive: true, maxRetries: 8, retryDelay: 400 });
}

/** La fermeture est identique après un succès, un échec SQL ou un test Rust en erreur. */
export async function withRustPostgres(action) {
  const tools = locateTools();
  const cluster = newCluster(await localPort());
  try {
    startCluster(tools, cluster);
    const urls = provision(tools, cluster);
    return await action(urls, cluster.marker);
  } finally {
    await releaseCluster(tools, cluster);
  }
}

/** Je limite chaque processus aux bases qu'il utilise. Les mots de passe sont masqués dans les traces. */
async function runChecks(binary, args, urls, marker) {
  const secrets = Object.values(urls).map(value => new URL(value).password);
  if (marker) secrets.push(marker);
  const child = spawn(binary, args, {
    windowsHide: true, stdio: ["ignore", "pipe", "pipe"],
    env: { ...testEnvironment(process.env), ...urls, DONJ_TEST_CLUSTER_MARKER: marker,
      DONJ_TEST_PG_BIN_DIR: dirname(locateTools().psql) },
  });
  for (const [stream, output] of [[child.stdout, process.stdout], [child.stderr, process.stderr]]) {
    createInterface({ input: stream }).on("line", line => {
      for (const password of secrets) line = line.replaceAll(password, "[masqué]");
      output.write(line + "\n");
    });
  }
  const interrupt = () => child.kill();
  process.on("SIGINT", interrupt);
  process.on("SIGTERM", interrupt);
  try {
    return await new Promise((finish, reject) => {
      child.once("error", reject);
      child.once("close", code => finish(code ?? 1));
    });
  } finally {
    process.off("SIGINT", interrupt);
    process.off("SIGTERM", interrupt);
  }
}

/** Sans arguments, je teste la connexion et les deux rôles sans exécuter la suite du dépôt. */
export async function main(args) {
  // Seul le choix du profil est permis. Le chemin des exécutables reste fixé dans la recette.
  const browser = (args.length === 3 || (args.length === 4 && args[3] === "--release")) &&
    args[0] === "--" && args[1] === "node" && args[2] === "scripts/rust-browser.mjs";
  const recovery = (args.length === 3 || (args.length === 4 && args[3] === "--release")) &&
    args[0] === "--" && args[1] === "node" && args[2] === "scripts/rust-recovery.mjs";
  if (args.length && !browser && !recovery && (args[0] !== "--" || args[1] !== "cargo" || args[2] !== "test")) {
    throw new Error("Commande attendue : cargo test, rust-browser.mjs ou rust-recovery.mjs.");
  }
  return withRustPostgres((urls, marker) => {
    console.log("PostgreSQL 18 temporaire sur 127.0.0.1. Huit bases isolées, dont une copie du registre, une restauration historique et une installation neuve.");
    if (browser || recovery) {
      const { DONJ_TEST_DATABASE_URL, DONJ_TEST_APP_DATABASE_URL } = urls;
      const script = recovery ? "rust-recovery.mjs" : "rust-browser.mjs";
      return runChecks(process.execPath, [join(import.meta.dirname, script), ...args.slice(3)],
        { DONJ_TEST_DATABASE_URL, DONJ_TEST_APP_DATABASE_URL }, marker);
    }
    return args.length ? runChecks("cargo", args.slice(2), urls, marker) : 0;
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    process.exitCode = await main(process.argv.slice(2));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
