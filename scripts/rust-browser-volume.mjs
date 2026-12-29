/**
 * Je vérifie la première action utile sur une vraie carte de 125 000 cases.
 * La recette ne lit que le jeu SQL synthétique de R18 et ouvre une base
 * éphémère. Le moindre doute sur l'identité de cette base empêche le chargement.
 */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { lstatSync, mkdirSync, mkdtempSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { inspectVolumeTimes } from "./rust-browser-volume-times.mjs";
import { withTrial } from "./rust-browser.mjs";
import { openBrowser, station } from "./rust-browser-flow.mjs";
import { trialEnvironment } from "./rust-demo.mjs";
import { testEnvironment, withRustPostgres } from "./rust-postgres.mjs";

let stage = "initialisation";
function step(name) { stage = name; }

/** Une capture ne peut contenir que les palettes du générateur de test.
 * La destination est neuve et reste hors des dossiers distribuables. */
function captureDirectory() {
  if (!process.argv.includes("--capture") && !process.argv.includes("--3d-times")) return null;
  const root = join(import.meta.dirname, "../.temp");
  mkdirSync(root, { recursive: true });
  assert.ok(!lstatSync(root).isSymbolicLink());
  const directory = mkdtempSync(join(root, "carte-volume-"));
  console.log("Captures du stock fictif dans " + directory);
  return directory;
}

/** Une transaction complète ou rien. Je transmets le mot de passe temporaire
 * au seul processus PostgreSQL, sans argument ni fichier de configuration. */
function seed(owner) {
  step("chargement du stock synthétique");
  const bin = process.env.DONJ_TEST_PG_BIN_DIR ?? (process.platform === "win32"
    ? join(import.meta.dirname, "../apps/desktop/.runtime/postgresql/bin") : "/usr/lib/postgresql/18/bin");
  const sql = readFileSync(join(import.meta.dirname, "../backend/bins/stock-api/tests/volume/seed.sql"), "utf8");
  const run = spawnSync(join(bin, process.platform === "win32" ? "psql.exe" : "psql"),
    ["-X", "-qAt", "-w", "-v", "ON_ERROR_STOP=1", "-h", "127.0.0.1",
      "-p", owner.port, "-U", owner.username, "-d", owner.database], {
      windowsHide: true, timeout: 150_000, encoding: "utf8",
      env: { ...testEnvironment(process.env), PGPASSWORD: owner.password, PGSSLMODE: "disable", PGCONNECT_TIMEOUT: "4" },
      input: "BEGIN;\n" + sql + "\nSELECT (SELECT count(*) FROM public.pallets), count(*) FROM public.locations; COMMIT;\n",
    });
  assert.equal(run.status, 0);
  assert.equal(run.stdout.trim(), "100000|125000");
}

/** Je mesure jusqu'à l'apparition de la bonne fiche à la suite d'une sélection.
 * Une requête terminée ou un canevas vide ne suffisent pas à réussir ce test. */
async function checkMap({ port, user, password }) {
  step("démarrage du navigateur isolé");
  const browser = await openBrowser();
  try {
    const origin = "http://127.0.0.1:" + port;
    const seat = await station(browser, origin, step);
    const { page } = seat;
    await seat.login(user, password, true);
    // Le témoin détaillé de la base est réservé aux installations qui l’activent.
    // La barre opérationnelle atteste la connexion, la réponse de carte valide ensuite les données.
    step("ouverture de la session");
    await page.getByLabel("Contexte opérationnel", { exact: true }).waitFor();
    // Le scénario facultatif mesure la vue et le zoom sans sélectionner de case.
    if (process.argv.includes("--3d-times")) {
      await inspectVolumeTimes(seat, step, captureDirectory());
      await seat.logout();
      return;
    }
    const maps = [];
    page.on("response", response => {
      if (new URL(response.url()).pathname === "/api/storage-locations/rack-map") maps.push(response);
    });
    step("ouverture de la carte");
    const start = performance.now();
    await page.goto(origin + "/?view=rack-map");
    await page.getByText("Secteur 1 sur 50", { exact: true }).waitFor();
    const selection = page.getByLabel("Emplacement à consulter", { exact: true });
    const detail = page.getByLabel("Detail emplacement carte", { exact: true });
    step("sélection de la deuxième case");
    assert.equal(await selection.locator("option").count(), 2501);
    await selection.selectOption({ index: 2 });
    await detail.getByText("PAL-2026-000002", { exact: true }).waitFor();
    const elapsed = Math.round(performance.now() - start);
    step("sommaire du premier secteur");
    const directory = captureDirectory();
    const index = page.getByText("Sommaire des secteurs", { exact: true });
    await index.click();
    assert.equal(await page.locator(".rack-sector-list button").count(), 6);
    if (directory) {
      await page.screenshot({path: join(directory, "secteurs.png"), fullPage: true});
      await page.setViewportSize({width: 390, height: 844});
      assert.ok(await page.evaluate(() => globalThis.document.documentElement.scrollWidth <= globalThis.innerWidth));
      await index.evaluate(element => element.scrollIntoView({block: "start"}));
      await page.screenshot({path: join(directory, "sommaire-mobile.png")});
      await page.setViewportSize({width: 1440, height: 900});
    }
    await index.click();
    step("recherche de la palette hors secteur");
    const lookup = performance.now();
    await page.getByLabel("Recherche carte racks", { exact: true }).fill("PAL-2026-100000");
    await seat.click("Localiser dans toute la zone");
    await detail.getByText("TEST-VOL-A50-50-N5-P08", { exact: true }).waitFor();
    await detail.getByText("PAL-2026-100000", { exact: true }).waitFor();
    const found = Math.round(performance.now() - lookup);
    step("vérification des limites de transfert et de la travée");
    assert.equal(maps.length, 2);
    const sizes = [];
    for (const [index, response] of maps.entries()) {
      assert.equal(response.status(), 200);
      const bytes = await response.body();
      assert.ok(bytes.length <= 8 * 1024 * 1024);
      const body = JSON.parse(bytes.toString("utf8"));
      assert.equal(body.locations.length, index === 0 ? 2500 : 50);
      if (index === 0) assert.equal(body.options.scopeLocations, 125000);
      sizes.push(bytes.length);
    }
    await page.locator(".rack-map-canvas-shell canvas").first().waitFor();
    if (directory) {
      step("captures de la travée ciblée");
      await page.screenshot({path: join(directory, "travee.png"), fullPage: true});
      await page.setViewportSize({width: 390, height: 844});
      // Une capture mobile conserve la barre du bas à sa place dans l'écran.
      // Je vérifie aussi qu'au défilement les commandes restent utilisables.
      await page.locator(".rack-map-canvas-panel").evaluate(element => element.scrollIntoView({block: "start"}));
      await page.getByRole("button", {name: "Plein écran", exact: true}).click({trial: true});
      await page.screenshot({path: join(directory, "mobile.png")});
      assert.ok(await page.evaluate(() => globalThis.document.documentElement.scrollWidth <= globalThis.innerWidth));
    }
    console.log("Carte locale, serveur optimisé, client Vite. Première sélection en " + elapsed +
      " ms, recherche hors secteur en " + found + " ms. Octets JSON décompressés " + sizes.join(" puis ") + ".");
  } finally { await browser.close(); }
}

try {
  await withRustPostgres((urls, marker) => withTrial(trialEnvironment(process.env, urls, marker),
    { profile: "release", user: "volume", demo: true, step, seed }, checkMap));
} catch {
  // Les erreurs brutes du navigateur ou de la base pourraient contenir une valeur de formulaire.
  console.error("Échec du test de volume pendant l’étape " + stage + ".");
  process.exitCode = 1;
}
