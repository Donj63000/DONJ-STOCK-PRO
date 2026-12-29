/**
 * Je lance une démonstration locale de DONJ STOCK PRO. La base, le navigateur
 * et les mots de passe appartiennent uniquement à cette exécution. Le mode
 * --check vérifie la chaîne HTTP sans devoir ouvrir une fenêtre.
 */
import { createInterface } from "node:readline";
import { pathToFileURL } from "node:url";
import { stockBinaries, withTrial } from "./rust-browser.mjs";
import { openBrowser, station } from "./rust-browser-flow.mjs";
import { testEnvironment, withRustPostgres } from "./rust-postgres.mjs";

const stock = "/api/pallets?scopeMode=ALL_SITES&page=1&pageSize=10";

/** Une erreur ne doit jamais reproduire une réponse de connexion ou un secret. */
function check(condition) {
  if (!condition) throw new Error("Démonstration locale non vérifiée.");
}

/** Aucun argument ne peut sélectionner une installation, un autre serveur
 * ou une adresse d'écoute extérieure au poste.
 */
export function demoMode(args) {
  if (args.length === 0) return "interactive";
  if (args.length === 1 && args[0] === "--check") return "http";
  if (args.length === 1 && args[0] === "--check-browser") return "browser";
  throw new Error("Utilisez le lanceur sans argument, avec --check ou avec --check-browser.");
}

/** Le compte administrateur n'a accès qu'à cette nouvelle base d'essai.
 * Les deux autres bases vides du lanceur restent hors du programme.
 */
export function trialEnvironment(source, urls, marker) {
  const { DONJ_TEST_DATABASE_URL, DONJ_TEST_APP_DATABASE_URL } = urls;
  return { ...testEnvironment(source), DONJ_TEST_DATABASE_URL, DONJ_TEST_APP_DATABASE_URL,
    DONJ_TEST_CLUSTER_MARKER: marker };
}

/** Je vérifie les six identités et les deux racks. Une liste tronquée ou des
 * doublons ne doivent pas passer pour une démonstration prête.
 */
export function checkStock({ items, total }) {
  check(total === 6 && Array.isArray(items) && items.length === 6);
  const positions = ["A1-01-N1-P01", "A1-01-N1-P02", "A1-01-N2-P02",
    "B1-01-N1-P04", "B1-01-N2-P04", "B1-01-N1-P03"];
  positions.forEach((suffix, index) => {
    const row = items.find(item => item.code === "PAL-2026-00000" + (index + 1));
    check(row?.currentLocationCode === "DEPOT-RESERVE-" + suffix);
  });
}

/** Aucun saut vers un hôte externe. Le contrôle utilise le même relais Vite
 * et les mêmes protections de session que le navigateur.
 */
async function checkHttp(origin, { user, password }, step) {
  async function local(path, expected, options = {}) {
    const response = await fetch(origin + path, {
      ...options, redirect: "error", signal: AbortSignal.timeout(20_000),
    });
    check(response.status === expected);
    return response;
  }
  step("chargement du client React");
  check((await (await local("/", 200)).text()).includes("/src/main.tsx"));
  check((await (await local("/src/main.tsx", 200)).text()).includes("createRoot"));
  step("disponibilité de l'API Rust et protection des lectures");
  const ready = await (await local("/api/health/ready", 200)).json();
  check(ready.service === "donj-stock-api" && ready.status === "ok");
  await local(stock, 401);
  await local("/api/health", 403, { headers: { origin: "https://example.invalid" } });
  step("connexion de l'administrateur temporaire");
  const login = await local("/api/auth/login", 200, {
    method: "POST", headers: { origin, "content-type": "application/json", "x-rackpro-login": "1" },
    body: JSON.stringify({ username: user, password }),
  });
  const session = await login.json();
  check(session.user.username === user && session.user.roles.includes("ADMIN") && session.csrfToken);
  const cookies = login.headers.getSetCookie();
  check(cookies.length === 2 && cookies.every(header => header.includes("HttpOnly") && header.includes("SameSite=Strict")));
  const cookie = cookies.map(header => header.split(";", 1)[0]).join("; ");
  step("contrôle des six palettes et des deux racks");
  checkStock(await (await local(stock, 200, { headers: { cookie } })).json());
  step("contrôle du jeton et révocation de la session");
  await local("/api/auth/logout", 403, { method: "POST", headers: { origin, cookie } });
  await local("/api/auth/logout", 204, { method: "POST", headers: { origin, cookie, "x-csrf-token": session.csrfToken } });
  await local(stock, 401, { headers: { cookie } });
}

/** Je ne relance une connexion qu'à la demande et depuis le formulaire. Une
 * commande accidentelle ne doit pas abandonner une opération de stock en cours.
 */
export async function consoleCommands(controller, reconnect, input = process.stdin, output = process.stdout) {
  if (controller.signal.aborted) return;
  output.write("La démonstration est prête. Utilisez uniquement des données fictives.\n");
  output.write("Après déconnexion, appuyez sur Entrée dans cette fenêtre pour revenir à l’accueil.\n");
  output.write("Pour terminer, fermez la fenêtre de démonstration ou tapez Q puis Entrée ici.\n");
  const lines = createInterface({ input, output });
  const stop = () => controller.abort("console");
  const closed = () => lines.close();
  lines.once("SIGINT", stop);
  controller.signal.addEventListener("abort", closed, { once: true });
  try {
    for await (const line of lines) {
      if (controller.signal.aborted || line.trim().toLowerCase() === "q") break;
      if (!line.trim()) await reconnect();
    }
  } finally {
    controller.signal.removeEventListener("abort", closed);
    lines.close();
    input.pause();
  }
}

/** Le formulaire React normal reste le seul moyen de créer la session. Le mot
 * de passe aléatoire n'apparaît ni dans la console, ni dans l'adresse du site.
 */
async function showWindow(origin, trial, mode, controller, step) {
  const interactive = mode === "interactive";
  step("ouverture d'un navigateur Chromium ou Edge installé");
  const browser = await openBrowser({ headless: !interactive, managed: true });
  const closed = () => controller.abort("window");
  try {
    const seat = await station(browser, origin, step, interactive);
    seat.page.once("close", closed);
    browser.once("disconnected", closed);
    const login = async () => {
      controller.signal.throwIfAborted();
      const session = await seat.login(trial.user, trial.password, true);
      check(session.user.roles.includes("ADMIN") && !session.user.mfaRequired);
      step("affichage de l'accueil opérationnel");
      await seat.page.getByRole("heading", { name: "Accueil", exact: true, level: 1 }).waitFor();
      await seat.page.getByRole("region", { name: "Accueil opérationnel" }).waitFor();
      await seat.page.getByText("Démo locale · données temporaires", { exact: true }).waitFor();
      step("contrôle de la base par le compte administrateur de démonstration");
      await seat.page.getByLabel("DB OK", { exact: true }).waitFor();
    };
    const reconnect = async () => {
      if (await seat.page.getByLabel("Utilisateur", { exact: true }).isVisible()) await login();
      else console.log("Déconnectez-vous dans l'application avant de rouvrir une session.");
    };
    await login();
    step("lecture des six palettes avec la session du navigateur");
    const response = await seat.context.request.get(origin + stock, { maxRedirects: 0 });
    check(response.status() === 200);
    checkStock(await response.json());
    if (interactive) {
      controller.signal.throwIfAborted();
      await consoleCommands(controller, reconnect);
    } else {
      // J'emprunte le menu affiché aux visiteurs. Un chargement direct par URL
      // ne détecterait pas un lien manquant ou une rubrique vide.
      const nav = seat.page.getByRole("navigation", { name: "Navigation principale" });
      const select = name => nav.getByRole("button", { name }).click();
      step("lecture de la synthèse des produits");
      await select(/^Synthèse et alertes/u);
      await seat.page.getByRole("heading", { name: /^CARTON-40 /u }).first().waitFor();
      step("chargement des travées de la carte");
      const [map] = await Promise.all([
        seat.page.waitForResponse(item => new URL(item.url()).pathname === "/api/storage-locations/rack-map"),
        select(/^Carte racks/u),
      ]);
      check(map.status() === 200 && (await map.json()).stats.palletCount === 6);
      await seat.page.getByRole("region", { name: "Carte 3D des racks" }).waitFor();
      step("accès au formulaire de mouvement de la démo");
      await select(/^Mouvement de palette/u);
      await seat.prepare("PAL-2026-000001", "DEPOT-RESERVE-A1-01-N1-P01", "DEPOT-RESERVE-A1-01-N1-P03");
      await seat.confirm("PAL-2026-000001", "DEPOT-RESERVE-A1-01-N1-P03", 2);
      check(await seat.logout() === 0);
      await reconnect();
      await seat.page.getByRole("region", { name: "Accueil opérationnel" }).waitFor();
      step("arrêt à la fermeture de la fenêtre");
      await seat.page.close();
      check(controller.signal.reason === "window");
    }
  } catch (error) {
    if (!interactive || !["window", "console"].includes(controller.signal.reason)) throw error;
  } finally {
    browser.off("disconnected", closed);
    await browser.close();
  }
}

/** Le nettoyage reste sous le contrôle du processus qui a créé la base. Je
 * ne reprends jamais un ancien répertoire, même après un arrêt brutal.
 */
async function main(mode) {
  const controller = new AbortController();
  const stop = () => controller.abort("console");
  const signals = ["SIGINT", "SIGTERM", "SIGHUP"];
  for (const name of signals) process.on(name, stop);
  let stage = "présence des exécutables release stock-admin et stock-api";
  const step = name => { stage = name; };
  try {
    stockBinaries("release");
    if (mode === "interactive") {
      step("ouverture d'une console interactive");
      check(process.stdin.isTTY && process.stdout.isTTY);
    }
    console.log("DONJ STOCK PRO — Essai local temporaire");
    console.log("Les modifications seront perdues à la fermeture. Préparation du dépôt fictif…");
    step("création d'un nouveau PostgreSQL 18 local");
    await withRustPostgres(async (urls, marker) => {
      const env = trialEnvironment(process.env, urls, marker);
      const options = { profile: "release", user: "demo.local", step, signal: controller.signal, demo: true };
      await withTrial(env, options, async trial => {
        const origin = "http://127.0.0.1:" + trial.port;
        const interrupted = () => controller.abort("server");
        trial.server.once("exit", interrupted);
        try {
          if (mode === "http") await checkHttp(origin, trial, step);
          else await showWindow(origin, trial, mode, controller, step);
          check(controller.signal.reason !== "server");
        } finally {
          trial.server.off("exit", interrupted);
        }
        step("fermeture des services et retrait des données temporaires");
      });
    });
    if (mode !== "interactive") console.log("Connexion, six palettes et déconnexion vérifiées.");
    console.log("Démonstration terminée. Serveurs arrêtés et base temporaire supprimée.");
  } catch {
    // Playwright peut inclure les valeurs saisies dans ses diagnostics bruts.
    console.error("Échec pendant l'étape " + stage + ". Consultez docs/rust/demo.md.");
    process.exitCode = 1;
  } finally {
    for (const name of signals) process.off(name, stop);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  // Ce processus indépendant n'hérite d'aucune URL, option de trace ou configuration Vite.
  const clean = testEnvironment(process.env);
  for (const key of Object.keys(process.env)) if (!(key in clean)) delete process.env[key];
  try { await main(demoMode(process.argv.slice(2))); } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
