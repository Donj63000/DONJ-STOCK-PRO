/**
 * Je coupe uniquement le retour d'un déplacement réellement validé par Rust.
 * Deux onglets d'un même profil et le scanner doivent retrouver la preuve sans
 * nouvel envoi. Le lanceur impose une base PostgreSQL vide, locale et jetable.
 * Exécution après compilation : node scripts/rust-postgres.mjs -- node scripts/rust-recovery.mjs
 */
import { pathToFileURL } from "node:url";
import { checkMovement, withTrial } from "./rust-browser.mjs";
import { openBrowser, station } from "./rust-browser-flow.mjs";

const pallet = "PAL-2026-000001";
const from = "DEPOT-RESERVE-A1-01-N1-P01";
const occupied = "DEPOT-RESERVE-A1-01-N1-P02";
const to = "DEPOT-RESERVE-A1-01-N1-P03";
const confirm = "Confirmer le mouvement";
const verify = "Vérifier le déplacement";
const button = (page, name) => page.getByRole("button", { name, exact: true });

/** Une assertion reste volontairement muette sur les cookies et les identifiants. */
function check(valid) {
  if (!valid) throw new Error("Résultat de rapprochement inattendu.");
}

/** Le second onglet travaille avec la même session et les mêmes données IndexedDB.
 * Je refuse tout incident de rendu, y compris si le reste du parcours peut continuer.
 */
async function openTab(seat, view, errors, withoutStorage = false) {
  const page = await seat.context.newPage();
  page.setDefaultTimeout(20_000);
  page.on("pageerror", () => { errors.count++; });
  if (withoutStorage) {
    // Je prive cette seule fenêtre du stockage, sans effacer les informations des autres onglets.
    await page.addInitScript(() => { Object.defineProperty(globalThis, "indexedDB", { value: undefined }); });
  }
  await page.goto(seat.origin + "/?view=" + view);
  return page;
}

/** Une adresse affichée dans le résumé ne prouve encore aucune écriture du stock. */
async function prepare(page, source, destination) {
  await page.getByLabel("Code palette a deplacer", { exact: true }).fill(pallet);
  await button(page, "Charger palette").click();
  await page.getByLabel("Palette chargee", { exact: true }).getByText(source, { exact: true }).waitFor();
  await page.getByLabel("Emplacement destination mouvement", { exact: true }).fill(destination);
  await button(page, "Préparer le mouvement").click();
  await page.getByLabel("Confirmation mouvement", { exact: true }).getByText(destination, { exact: true }).waitFor();
}

/** Le navigateur envoie la vraie commande avec son jeton CSRF. Je lis d'abord la réponse
 * de Rust, puis coupe le retour à l'écran pour ne jamais fabriquer un faux succès.
 */
async function loseResponse(seat, url) {
  let evidence;
  await seat.page.route(url, async route => {
    try {
      const request = route.request();
      const intent = request.postDataJSON();
      check(request.method() === "POST" && await request.headerValue("origin") === seat.origin);
      check(await request.headerValue("x-csrf-token") && intent.idempotencyKey);
      check(intent.expectedSourceLocationCode === from && intent.expectedVersion === 1 && intent.toLocationCode === to);
      const response = await route.fetch({ timeout: 8000, maxRedirects: 0, maxRetries: 0 });
      check(response.status() === 201 && response.headers()["x-request-id"]);
      const result = await response.json();
      check(result.movementId && result.palletCode === pallet && result.fromLocationCode === from && result.toLocationCode === to);
      evidence = { movementId: result.movementId, key: intent.idempotencyKey };
    } finally { await route.abort("connectionreset"); }
  }, { times: 1 });
  await seat.click(confirm);
  await seat.page.getByRole("alert").filter({ hasText: "Résultat serveur non confirmé" }).waitFor();
  check(evidence);
  return evidence;
}

/** L'écran doit montrer l'adresse constatée aujourd'hui et la destination historique.
 * La preuve doit correspondre à la clé et au mouvement dont le retour a été perdu.
 */
async function verifyFrom(page, origin, evidence) {
  const url = origin + "/api/pallets/move-intents/" + evidence.key;
  const [response] = await Promise.all([
    page.waitForResponse(item => item.url() === url && item.request().method() === "GET"),
    button(page, verify).click(),
  ]);
  check(response.status() === 200 && await response.headerValue("x-request-id"));
  const proof = await response.json();
  check(proof.result.movementId === evidence.movementId && proof.currentVersion === 2 && proof.currentLocationCode === to);
  const notice = page.getByRole("region", { name: "Vérification du déplacement" });
  await notice.getByText("Déplacement confirmé pour " + pallet + " vers " + to, { exact: false }).waitFor();
  check((await notice.textContent()).includes("Position actuelle : " + to + " (version 2)"));
  check(!await button(page, verify).count());
}

/** Je compare les requêtes observées dans tous les onglets aux mouvements et audits PostgreSQL.
 * Le seul refus admis est celui de P02, déjà occupée avant le début de l'essai.
 */
async function exercise(trial, step) {
  const browser = await openBrowser();
  try {
    step("création de la session Chromium de reprise");
    const origin = "http://127.0.0.1:" + trial.port;
    const seat = await station(browser, origin, step);
    const url = origin + "/api/pallets/" + pallet + "/move";
    let writes = 0;
    let readings = 0;
    const errors = { count: 0 };
    seat.context.on("request", request => {
      if (request.url().endsWith("/move") && request.method() === "POST") writes++;
      if (request.url().includes("/api/pallets/move-intents/")) readings++;
    });
    await seat.login(trial.user, trial.password);

    step("stockage indisponible sur un poste de consultation");
    const restricted = await openTab(seat, "pallet-movement", errors, true);
    await restricted.getByRole("alert").filter({ hasText: "Stockage des déplacements indisponible" }).waitFor();
    await prepare(restricted, from, to);
    check(await button(restricted, confirm).isDisabled() && writes === 0);
    await restricted.close();

    step("P02 est occupée, la préparation relit la destination sans proposer de mouvement");
    await button(seat.page, "Nouvelle palette").click();
    await seat.page.getByLabel("Code palette a deplacer", { exact: true }).fill(pallet);
    await button(seat.page, "Charger palette").click();
    await seat.page.getByLabel("Palette chargee", { exact: true }).getByText(from, { exact: true }).waitFor();
    await seat.page.getByLabel("Emplacement destination mouvement", { exact: true }).fill(occupied);
    await button(seat.page, "Préparer le mouvement").click();
    await seat.page.getByRole("alert").filter({ hasText: "Emplacement occupé en " + occupied }).waitFor();
    check(await button(seat.page, confirm).isDisabled() && writes === 0);
    checkMovement(trial.app, false);

    step("préparation de P03 dans deux onglets avant le premier envoi");
    const second = await openTab(seat, "pallet-movement", errors);
    await prepare(second, from, to);
    check(await button(second, confirm).isEnabled());
    await seat.prepare(pallet, from, to);
    step("perte du retour HTTP après validation du mouvement P01 vers P03");
    const evidence = await loseResponse(seat, url);
    checkMovement(trial.app, true);
    step("refus local du second onglet avant tout nouvel envoi");
    await button(second, confirm).click();
    await second.getByRole("alert").filter({ hasText: "Envoi suspendu" }).waitFor();
    await button(second, "Relire les confirmations").click();
    await button(second, verify).waitFor();
    check(await button(second, confirm).isDisabled());

    step("fermeture forcée et réouverture depuis le scanner du même profil");
    await seat.page.close({ runBeforeUnload: false });
    const scanner = await openTab(seat, "scan", errors);
    await button(scanner, verify).waitFor();
    check(writes === 1 && readings === 0);
    step("preuve serveur sur demande depuis le scanner puis rapprochement du second onglet");
    await verifyFrom(scanner, origin, evidence);
    await verifyFrom(second, origin, evidence);

    step("disparition du repère résolu et unicité de la trace de stock");
    await second.reload();
    await prepare(second, to, from);
    check(await button(second, confirm).isEnabled() && !await button(second, verify).count());
    check(writes === 1 && readings === 2 && errors.count === 0);
    checkMovement(trial.app, true);
  } finally { await browser.close(); }
}

/** Le lanceur PostgreSQL valide le cluster et en conserve la responsabilité jusqu'à la fin. */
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
      controller.signal.addEventListener("abort", () => trial.server.kill(), { once: true });
      step("ouverture du navigateur de recette");
      await exercise(trial, step);
    });
  } catch {
    // Le diagnostic Playwright complet peut contenir des identifiants saisis dans le formulaire.
    throw new Error("Recette de reprise en échec pendant l'étape " + stage + ".");
  } finally {
    process.off("SIGINT", interrupt);
    process.off("SIGTERM", interrupt);
  }
  console.log("Reprise vérifiée avec Rust et PostgreSQL en profil " + profile + ". Stockage bloqué, refus de P02, perte du retour de P03, fermeture, deux onglets et scanner. Un seul mouvement et un seul audit.");
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try { await main(); } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
