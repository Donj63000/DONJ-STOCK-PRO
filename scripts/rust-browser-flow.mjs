/**
 * Je sers les sources React de l'application sans lire les réglages Vite d'une
 * entreprise. Les connexions et les mouvements passent par les gestes à l'écran.
 */
import { once } from "node:events";
import { existsSync, lstatSync, realpathSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { testEnvironment } from "./rust-postgres.mjs";
import { activateDriver, race } from "./rust-browser-race.mjs";

const root = resolve(import.meta.dirname, "..");
const web = join(root, "apps/web");
const requireWeb = createRequire(join(web, "package.json"));
const host = "127.0.0.1";
const pallet = "PAL-2026-000001";
const from = "DEPOT-RESERVE-A1-01-N1-P01";
const to = "DEPOT-RESERVE-A1-01-N1-P03";

/** Une assertion reste volontairement muette sur les cookies et les données de connexion. */
function check(condition) {
  if (!condition) throw new Error("Résultat de recette inattendu.");
}

/** J'utilise les outils du client installé. Le proxy conserve l'origine envoyée
 * par le navigateur et transmet les cookies sans les créer ni les modifier.
 */
export async function startWeb(apiPort, demo = false) {
  const { createServer } = await import(pathToFileURL(requireWeb.resolve("vite")).href);
  const { default: react } = await import(pathToFileURL(requireWeb.resolve("@vitejs/plugin-react")).href);
  const cache = await mkdtemp(join(realpathSync(tmpdir()), "donj-rust-vite-"));
  let vite;
  try {
    vite = await createServer({
      root: web, configFile: false, envFile: false, envDir: false, cacheDir: cache,
      // Seul le lanceur d'essai limite le menu. La recette ordinaire doit
      // continuer de vérifier le client complet, avec les mêmes droits serveur.
      define: {
        "import.meta.env.VITE_DONJ_RUST_DEMO": JSON.stringify(demo ? "1" : "0"),
        // Le témoin de base doit refléter la réponse de /health/db. Le client
        // et le serveur réservent cette lecture au rôle administrateur.
        "import.meta.env.VITE_ENABLE_DETAILED_HEALTH": JSON.stringify(demo ? "1" : "0"),
      },
      plugins: [react()], logLevel: "silent",
      resolve: { alias: {
        "@rack-stock-pro/contracts": join(root, "packages/contracts/src/index.ts"),
        "@rack-stock-pro/domain": join(root, "packages/domain/src/index.ts"),
      } },
      server: {
        host, port: 0, strictPort: true, hmr: false, ws: false, watch: null, cors: false,
        fs: { allow: [web, join(root, "packages"), join(root, "node_modules"), cache] },
        proxy: { "/api": {
          target: "http://" + host + ":" + apiPort, changeOrigin: true,
          rewrite: path => path.replace(/^\/api/u, ""),
        } },
      },
    });
    // L'appel vite.listen() remplace le port zéro par son port de développement
    // habituel. Je laisse la socket HTTP choisir un vrai port local éphémère.
    const listening = once(vite.httpServer, "listening", { signal: AbortSignal.timeout(30_000) });
    vite.httpServer.listen(0, host);
    await listening;
    const { port, address } = vite.httpServer.address();
    check(address === host && port !== apiPort);
    return { vite, port, cache };
  } catch (error) {
    await stopWeb({ vite, cache });
    throw error;
  }
}

/** Je ne supprime que le dossier temporaire que ce processus vient de réserver. */
export async function stopWeb(webServer) {
  if (!webServer) return;
  const { vite, cache } = webServer;
  await vite?.close();
  check(dirname(cache) === realpathSync(tmpdir()) && basename(cache).startsWith("donj-rust-vite-") &&
    realpathSync(cache) === cache && lstatSync(cache).isDirectory());
  await rm(cache, { recursive: true, maxRetries: 6, retryDelay: 300 });
}

/** Je n'installe aucun navigateur. Le contexte est neuf et ne reprend aucune
 * session du profil personnel, y compris si le moteur installé est Edge.
 */
export async function openBrowser({ headless = true, managed = false, testCertificate } = {}) {
  // En recette HTTPS, je limite la confiance du profil éphémère à la clé
  // du seul certificat de ce test. Aucune autorité n’est installée sur le PC.
  if (testCertificate !== undefined) check(/^[A-Za-z0-9+/]{43}=$/u.test(testCertificate));
  const { chromium } = requireWeb("@playwright/test");
  const executablePath = [
    chromium.executablePath(),
    ...(process.platform === "win32" ? [
      "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
      "C:/Program Files/Microsoft/Edge/Application/msedge.exe",
      "C:/Program Files/Google/Chrome/Application/chrome.exe",
    ] : ["/usr/bin/chromium", "/usr/bin/google-chrome"]),
  ].find(path => existsSync(path));
  check(executablePath);
  return chromium.launch({
    executablePath, headless, timeout: 30_000, env: testEnvironment(process.env),
    ...(testCertificate ? {args: [
      "--ignore-certificate-errors-spki-list=" + testCertificate,
      "--host-resolver-rules=MAP stock.example.test 127.0.0.1",
      "--no-proxy-server",
    ]} : {}),
    // Le lanceur interactif doit pouvoir terminer le nettoyage après Ctrl+C.
    ...(managed ? { handleSIGINT: false, handleSIGTERM: false, handleSIGHUP: false } : {}),
  });
}

/** Je vérifie la réponse associée au geste. Aucune réponse simulée ni aucun
 * en-tête ajouté par le test ne peut masquer un problème de session ou de CSRF.
 */
async function request(page, origin, path, status, step, action, method = "POST") {
  const [response] = await Promise.all([
    page.waitForResponse(item => item.url() === origin + "/api" + path && item.request().method() === method),
    action(),
  ]);
  step(method + " " + path + " (HTTP " + response.status() + ")");
  check(response.status() === status && await response.headerValue("x-request-id"));
  if (method === "POST") {
    check(await response.request().headerValue("origin") === origin);
    if (path !== "/auth/login") check(await response.request().headerValue("x-csrf-token"));
  }
  return response;
}

/** Chaque poste possède son propre contexte vierge. Le seul refus de mouvement
 * admissible est celui du perdant, dont le message sera lu à l'écran.
 */
export async function station(browser, origin, step, interactive = false) {
  const context = await browser.newContext({
    viewport: interactive ? null : { width: 1440, height: 900 }, serviceWorkers: "block",
  });
  let failed = false;
  let conflicts = 0;
  await context.route("**/*", route => {
    if (new URL(route.request().url()).origin === origin) return route.continue();
    failed = true;
    return route.abort();
  });
  const page = await context.newPage();
  page.setDefaultTimeout(30_000);
  page.on("pageerror", () => { failed = true; });
  page.on("response", response => {
    if (response.status() < 400) return;
    if (response.status() === 401 && response.url() === origin + "/api/auth/session") return;
    if (response.status() === 409 && response.url().endsWith("/move")) conflicts++;
    else failed = true;
  });
  const input = label => page.getByLabel(label, { exact: true });
  const click = name => page.getByRole("button", { name, exact: true }).click();
  const submit = (path, status, name) => request(page, origin, path, status, step, () => click(name));
  const address = code => input("Palette chargee").getByText(code, { exact: true }).waitFor();

  /** Je vérifie les protections des cookies de la session réellement créée. */
  async function login(user, password, home = false) {
    step("chargement du formulaire de connexion React");
    await page.goto(origin + (home ? "/" : "/?view=pallet-movement"));
    await input("Utilisateur").fill(user);
    await input("Mot de passe").fill(password);
    step("connexion");
    const response = await submit("/auth/login", 200, "Se connecter");
    step("protection des deux cookies");
    const cookies = await context.cookies(origin);
    for (const name of ["donj_stock_session", "donj_stock_csrf"]) {
      check(cookies.some(cookie => cookie.name === name && cookie.httpOnly && cookie.sameSite === "Strict"));
    }
    const session = await response.json();
    check(session.user.username === user && session.csrfToken);
    return session;
  }

  /** La saisie et la destination ne doivent encore déclencher aucune écriture. */
  async function prepare(code, source, destination) {
    step("saisie du code de la palette d'essai");
    await click("Nouvelle palette");
    await input("Code palette a deplacer").fill(code);
    await submit("/scan/resolve", 200, "Charger palette");
    step("lecture de l'emplacement initial");
    await address(source);
    await input("Emplacement destination mouvement").fill(destination);
    await click("Préparer le mouvement");
    await input("Confirmation mouvement").getByText(destination, { exact: true }).waitFor();
  }

  /** Le POST réussi doit être suivi d'une véritable relecture serveur et de
   * l'affichage de la nouvelle adresse sur la fiche de la palette.
   */
  async function confirm(code, destination, version, retry = false) {
    let move;
    const path = "/pallets/" + code;
    const details = await request(page, origin, path, 200, step, async () => {
      move = await submit(path + "/move", 201, retry ? "Réessayer la même demande" : "Confirmer le mouvement");
    }, "GET");
    const result = await details.json();
    check(result.currentLocationCode === destination && result.version === version);
    await address(destination);
    return move;
  }

  /** Les deux sessions doivent pouvoir être révoquées indépendamment. */
  async function logout() {
    step("déconnexion du poste");
    await submit("/auth/logout", 204, "Déconnexion");
    await input("Utilisateur").waitFor();
    check(!(await context.cookies(origin)).some(cookie => cookie.name.startsWith("donj_stock_")));
    step("absence d'erreur de page ou de réponse HTTP inattendue");
    check(!failed);
    return conflicts;
  }
  return { page, context, origin, login, prepare, click, confirm, logout };
}

/** Le cariste laisse P01 ouverte sur un second poste. Je vérifie la vraie sonde
 * et la nouvelle carte, sans accélérer l'horloge ni actualiser manuellement.
 * La fiche à l'écran et la position en base doivent raconter le même trajet.
 */
async function observeMovement(admin, observer, checkMovement, step) {
  const { page, context, origin } = observer;
  const nav = page.getByRole("navigation", { name: "Navigation principale" });
  const select = name => nav.getByRole("button", { name }).click();
  const location = page.getByLabel("Emplacement à consulter", { exact: true });
  const detail = page.getByRole("region", { name: "Detail emplacement carte" });
  const map = origin + "/api/storage-locations/rack-map";
  const zone = map + "?siteCode=DEPOT&zoneCode=RESERVE";
  // La période de contrôle est de trente secondes. La marge couvre le rendu
  // graphique et les temps de réponse sans masquer une sonde qui ne part jamais.
  const nextRead = url => page.waitForResponse(response =>
    response.url() === url && response.request().method() === "GET", { timeout: 50_000 });
  let writeAttempted = false;
  const audit = event => {
    if (event.url().startsWith(origin + "/api/") && !["GET", "HEAD"].includes(event.method())) {
      writeAttempted = true;
    }
  };
  context.on("request", audit);
  try {
    step("carte initiale du second poste et palette en P01");
    const [opening] = await Promise.all([nextRead(zone), select(/^Carte racks/u)]);
    check(opening.status() === 200 && await opening.headerValue("x-request-id"));
    const before = await opening.json();
    const source = before.locations.find(slot => slot.code === from);
    const destination = before.locations.find(slot => slot.code === to);
    check(before.cursor && source?.pallet?.code === pallet && destination?.pallet === null);
    await location.selectOption(source.id);
    await detail.getByRole("heading", { name: from }).waitFor();
    await detail.getByText(pallet, { exact: true }).waitFor();
    step("contrôle du stock avant confirmation");
    checkMovement(false);

    // Seul le premier compte effectue un geste pendant cette attente.
    const started = Date.now();
    const [probe, updated] = await Promise.all([
      nextRead(map + "/cursor"), nextRead(zone),
      (async () => {
        await admin.confirm(pallet, to, 2);
        step("actualisation automatique de la carte du second poste");
      })(),
    ]);
    for (const response of [probe, updated]) {
      check(response.status() === 200 && await response.headerValue("x-request-id"));
      check(await response.headerValue("cache-control") === "no-store");
    }
    const change = await probe.json();
    const after = await updated.json();
    check(change.cursor && change.cursor !== before.cursor && change.cursor === after.cursor);
    check(after.locations.find(slot => slot.code === from)?.pallet === null);
    check(after.locations.find(slot => slot.code === to)?.pallet?.code === pallet);
    step("P01 libérée et palette en P03 visibles sur le second poste");
    await detail.getByText("Aucune palette", { exact: true }).waitFor();
    const elapsed = Date.now() - started;
    check(await location.inputValue() === source.id);
    check(await page.locator(".map-refresh time").getAttribute("datetime") === after.generatedAt);
    await location.selectOption(destination.id);
    await detail.getByRole("heading", { name: to }).waitFor();
    await detail.getByText(pallet, { exact: true }).waitFor();
    step("absence d'écriture du poste observateur et audit unique en base");
    check(!writeAttempted);
    checkMovement(true);
    console.log("Carte du second poste actualisée automatiquement en " + elapsed +
      " ms depuis la confirmation. P01 libre et palette en P03, sans écriture sur ce poste.");
  } finally {
    context.off("request", audit);
  }
  await select(/^Mouvement de palette/u);
}

/** Je conserve le premier trajet validé. Les deux opérateurs repartent alors
 * d'adresses différentes pour convoiter ensemble la dernière place de N1.
 */
export async function exerciseClient(port, user, password, { checkMovement, checkRace, step }) {
  const origin = "http://" + host + ":" + port;
  const browser = await openBrowser();
  try {
    const admin = await station(browser, origin, step);
    const session = await admin.login(user, password);
    const second = await station(browser, origin, step);
    const driver = await activateDriver(admin, second, session, password, step);
    await admin.prepare(pallet, from, to);
    await observeMovement(admin, second, checkMovement, step);
    await race([
      { station: admin, user, pallet, source: to, version: 2 },
      { station: second, user: driver, pallet: "PAL-2026-000002", source: "DEPOT-RESERVE-A1-01-N1-P02", version: 1 },
    ], checkRace, step);
    check((await admin.logout()) + (await second.logout()) === 1);
  } finally {
    await browser.close();
  }
}
