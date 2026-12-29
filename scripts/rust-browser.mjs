/**
 * Je démarre le serveur Rust de développement ou optimisé sur une base d'essai privée.
 * La commande complète est node scripts/rust-postgres.mjs -- node scripts/rust-browser.mjs [--release]
 * Le parent garde seul la responsabilité d'arrêter son cluster PostgreSQL.
 */
import { spawn, spawnSync } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import { existsSync } from "node:fs";
import { createServer } from "node:net";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { pathToFileURL } from "node:url";
import { testEnvironment } from "./rust-postgres.mjs";
import { exerciseClient, startWeb, stopWeb } from "./rust-browser-flow.mjs";

const root = resolve(import.meta.dirname, "..");
const host = "127.0.0.1";
const windows = process.platform === "win32";
const psql = windows ? join(root, "apps/desktop/.runtime/postgresql/bin/psql.exe") : "/usr/lib/postgresql/18/bin/psql";

/** Un profil absent est un échec. La démonstration ne doit jamais changer de
 * serveur par défaut ni chercher un autre programme dans le PATH du poste.
 */
export function stockBinaries(profile) {
  if (!["debug", "release"].includes(profile)) throw new Error("Profil inconnu.");
  const binaries = join(root, "backend/target", profile);
  const api = join(binaries, windows ? "stock-api.exe" : "stock-api");
  const admin = join(binaries, windows ? "stock-admin.exe" : "stock-admin");
  if (!existsSync(admin) || !existsSync(api)) throw new Error("Binaires absents.");
  return { api, admin };
}

/** Une chaîne exacte écarte les options de connexion, chemins détournés et hôtes alternatifs. */
function endpoint(value, role) {
  const parsed = /^postgresql:\/\/(donj_(?:test|app)_[a-f0-9]{24}):([a-f0-9]{64})@127\.0\.0\.1:([1-9]\d{0,4})\/(donj_test_[a-f0-9]{24})$/u.exec(value);
  if (!parsed || !parsed[1].startsWith(role) || +parsed[3] < 1024 || +parsed[3] > 65535) {
    throw new Error("Connexion de recette refusée.");
  }
  const [url, username, password, port, database] = parsed;
  return { url, username, password, port, database };
}

/** Je ne consulte aucune configuration d'entreprise. Le client SQL ne peut que lire. */
function readOnly(db, query) {
  const sql = spawnSync(psql, ["-X", "-qAt", "-w", "-v", "ON_ERROR_STOP=1",
    "-h", host, "-p", db.port, "-U", db.username, "-d", db.database], {
    windowsHide: true, encoding: "utf8", timeout: 12_000,
    env: { ...testEnvironment(process.env), PGPASSWORD: db.password, PGSSLMODE: "disable", PGCONNECT_TIMEOUT: "4" },
    input: "BEGIN READ ONLY; SET LOCAL search_path TO pg_catalog; " + query + "; ROLLBACK;\n",
  });
  if (sql.status !== 0) throw new Error("Contrôle PostgreSQL impossible.");
  return sql.stdout.trim();
}

/** Les deux rôles doivent désigner la même base vide, sur le serveur que le
 * lanceur vient de créer. La sonde ne reçoit jamais le marqueur attendu.
 */
export function checkCluster(env, probe = readOnly) {
  const marker = env.DONJ_TEST_CLUSTER_MARKER;
  const owner = endpoint(env.DONJ_TEST_DATABASE_URL, "donj_test_");
  const app = endpoint(env.DONJ_TEST_APP_DATABASE_URL, "donj_app_");
  if (!/^[a-f0-9]{48}$/u.test(marker) || owner.database !== app.database ||
      owner.port !== app.port || owner.password === app.password) {
    throw new Error("Identité de recette incomplète.");
  }
  for (const db of [owner, app]) {
    const identity = probe(db, "SELECT current_setting('cluster_name'),current_database(),current_user," +
      "inet_server_addr(),inet_server_port(),current_setting('listen_addresses')," +
      "current_setting('server_version_num')::integer / 10000, " +
      "NOT EXISTS (SELECT FROM pg_class WHERE relnamespace='public'::regnamespace)," +
      "pg_get_userbyid(datdba) FROM pg_database WHERE datname=current_database()");
    if (identity !== [marker, db.database, db.username, host, db.port, host, 18, "t", owner.username].join("|")) {
      throw new Error("Le serveur ou la base ne correspond pas à cette recette.");
    }
  }
  return { owner, app };
}

/** Je vérifie l'état physique et le compte auteur de la trace. Préparer sur
 * l'écran ne doit rien écrire. La confirmation doit écrire une seule fois.
 */
export function checkMovement(db, confirmed) {
  const state = readOnly(db, "SELECT l.code,p.version,(SELECT count(*) FROM public.movements WHERE kind='MOVE')," +
    "(SELECT count(*) FROM public.audit_events WHERE operation='MOVE')," +
    "(SELECT count(*) FROM public.movements m JOIN public.audit_events a ON a.subject_id=m.id AND a.actor_id=m.actor_id " +
    "JOIN public.accounts u ON u.id=a.actor_id JOIN public.locations src ON src.id=m.from_id " +
    "WHERE m.pallet_id=p.id AND m.to_id=l.id AND src.code='DEPOT-RESERVE-A1-01-N1-P01' " +
    "AND u.username='recette.navigateur' AND m.kind='MOVE' AND a.operation='MOVE') " +
    "FROM public.pallets p JOIN public.locations l ON l.id=p.location_id WHERE p.code='PAL-2026-000001'");
  const expected = confirmed ? "DEPOT-RESERVE-A1-01-N1-P03|2|1|1|1" : "DEPOT-RESERVE-A1-01-N1-P01|1|0|0|0";
  if (state !== expected) throw new Error("Le déplacement ou son audit est incohérent.");
}

/** Le premier trajet vers P03 est déjà dans le journal. Le suivant doit être
 * l'unique mouvement vers P04, avec le bon auteur, la même intention que le
 * navigateur et la position inchangée de l'autre palette, même après rejeu.
 */
function checkRace(db, winner, loser) {
  const row = readOnly(db, "SELECT (SELECT count(*) FROM public.movements WHERE kind='MOVE')," +
    "(SELECT count(*) FROM public.audit_events WHERE operation='MOVE'),m.id,m.intention,u.username," +
    "p.code,src.code,p.version,other.code,old.code,other.version " +
    "FROM public.movements m JOIN public.audit_events a ON a.subject_id=m.id AND a.actor_id=m.actor_id " +
    "JOIN public.accounts u ON u.id=a.actor_id JOIN public.locations src ON src.id=m.from_id " +
    "JOIN public.locations dst ON dst.id=m.to_id JOIN public.pallets p ON p.id=m.pallet_id AND p.location_id=dst.id " +
    "JOIN public.pallets other ON other.id<>p.id AND other.code IN ('PAL-2026-000001','PAL-2026-000002') " +
    "JOIN public.locations old ON old.id=other.location_id " +
    "WHERE m.kind='MOVE' AND a.operation='MOVE' AND dst.code='DEPOT-RESERVE-A1-01-N1-P04'");
  const expected = [2, 2, winner.body.movementId, winner.intent.idempotencyKey, winner.user,
    winner.pallet, winner.source, winner.version + 1, loser.pallet, loser.source, loser.version];
  if (row !== expected.join("|")) throw new Error("Arbitrage ou rejeu incohérent.");
}

/** Le compte SQL propriétaire et la saisie secrète restent réservés aux commandes locales. */
function initialize(env, owner, app, admin, user, password, seed) {
  for (const command of seed ? ["init", "bootstrap"] : ["init", "bootstrap", "populate-trial"]) {
    const execution = spawnSync(admin, [command], {
      windowsHide: true, timeout: 30_000, input: command === "bootstrap" ? password + "\n" : "",
      env: { ...env, DONJ_STOCK_ADMIN_DATABASE_URL: owner.url,
        DONJ_STOCK_RUNTIME_ROLE: app.username, DONJ_STOCK_ADMIN_USERNAME: user },
    });
    if (execution.status !== 0) throw new Error("Commande d'administration refusée.");
  }
  // La recette de volume ne peut intervenir qu'après vérification de la base
  // vierge du lanceur. La démo ordinaire conserve ses six palettes.
  if (seed) seed(owner);
}

/** Je réserve un port distinct de la base. Seul le message du processus enfant
 * prouvera ensuite qu'il a effectivement pu en prendre possession.
 */
async function reservePort() {
  const socket = createServer();
  socket.listen(0, host);
  await once(socket, "listening");
  return socket;
}

/** Je ne confonds pas le lancement réussi avec la simple présence d'un autre service sur le port. */
async function ready(server, port) {
  const lines = createInterface({ input: server.stdout });
  const signal = AbortSignal.timeout(30_000);
  const [line] = await Promise.race([
    once(lines, "line", { signal }),
    once(server, "exit", { signal }),
    once(server, "error", { signal }),
  ]);
  if (typeof line !== "string" || !line.startsWith("donj-stock-api ") || !line.endsWith(" disponible sur " + host + ":" + port)) {
    throw new Error("Écoute du serveur Rust non confirmée.");
  }
}

/** J'arrête exclusivement l'enfant que je viens de créer, y compris si une assertion échoue. */
async function stopServer(server) {
  if (!server?.pid || server.exitCode !== null || server.signalCode !== null) return;
  const closed = once(server, "exit", { signal: AbortSignal.timeout(8000) });
  server.kill();
  const force = setTimeout(() => server.kill("SIGKILL"), 5000);
  try { await closed; } finally { clearTimeout(force); }
}

/** Une sortie réussie exige aussi que le serveur HTTP et son relais aient
 * effectivement rendu leurs ports. Les deux arrêts sont toujours demandés.
 */
async function closeTrial(web, server) {
  await Promise.all([stopWeb(web), stopServer(server)]);
  if (web?.vite.httpServer?.listening || (server?.pid && server.exitCode === null && server.signalCode === null)) {
    throw new Error("Arrêt incomplet des services de démonstration.");
  }
}

/** La démonstration et la recette utilisent le même cycle de vie. Le programme
 * appelant reçoit la fenêtre de temps où le stock fictif et son relais sont prêts.
 */
export async function withTrial(env, { profile, user, step, signal, demo = false, seed }, action) {
  let server;
  let web;
  try {
    signal?.throwIfAborted();
    step("identité du cluster éphémère et base vierge");
    const { owner, app } = checkCluster(env);
    step("présence des exécutables " + profile + " stock-admin et stock-api");
    const { api, admin } = stockBinaries(profile);
    const password = randomBytes(32).toString("base64url");
    const childEnv = { ...testEnvironment(env), DONJ_STOCK_MODE: "trial", DONJ_STOCK_INSTALLATION_ID: randomUUID() };
    step("initialisation du stock d'essai");
    initialize(childEnv, owner, app, admin, user, password, seed);
    step("serveur Vite du client React");
    const socket = await reservePort();
    const { port } = socket.address();
    try { web = await startWeb(port, demo); } finally {
      await new Promise((done, fail) => socket.close(error => error ? fail(error) : done()));
    }
    signal?.throwIfAborted();
    step("démarrage du serveur Rust");
    server = spawn(api, [], {
      windowsHide: true, stdio: ["ignore", "pipe", "ignore"],
      env: { ...childEnv, DONJ_STOCK_DATABASE_URL: app.url, DONJ_STOCK_PORT: String(port), DONJ_STOCK_WEB_PORT: String(web.port) },
    });
    await ready(server, port);
    signal?.throwIfAborted();
    return await action({ port: web.port, server, app, user, password });
  } finally {
    await closeTrial(web, server);
  }
}

/** Chaque exécution produit une nouvelle installation d'essai. Aucun service
 * permanent et aucune API historique ne sont sollicités, même en cas d'erreur.
 */
export async function main(env = process.env) {
  const profile = process.argv[2] === "--release" ? "release" : "debug";
  let stage;
  const step = name => { stage = name; };
  const controller = new AbortController();
  const interrupt = () => controller.abort();
  process.on("SIGINT", interrupt);
  process.on("SIGTERM", interrupt);
  try {
    await withTrial(env, { profile, user: "recette.navigateur", step, signal: controller.signal }, async trial => {
      step("ouverture du navigateur local");
      controller.signal.addEventListener("abort", () => trial.server.kill(), { once: true });
      await exerciseClient(trial.port, trial.user, trial.password, {
        checkMovement: confirmed => checkMovement(trial.app, confirmed),
        checkRace: (winner, loser) => checkRace(trial.app, winner, loser),
        step,
      });
    });
  } catch {
    // Les diagnostics bruts de Playwright peuvent reproduire la valeur passée à fill().
    throw new Error("Recette navigateur en échec pendant l'étape " + stage + ".");
  } finally {
    process.off("SIGINT", interrupt);
    process.off("SIGTERM", interrupt);
  }
  console.log("React et Rust vérifiés en profil " + profile + ". Premier déplacement vers P03, deux comptes en concurrence vers P04, refus du perdant, réponse gagnante perdue puis rejouée, un seul mouvement audité vers P04 et deux déconnexions.");
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try { await main(); } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
