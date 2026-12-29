/**
 * Je lance les paquets vérifiés dans des copies de recette neuves. L'original n'est jamais exécuté.
 * Le scénario vérifie l'ouverture du bureau, l'identité, le contenu SQL, l'arrêt et la réouverture.
 */
/* global __dirname, console, fetch */
const fs = require("node:fs");
const { createHash } = require("node:crypto");
const path = require("node:path");
const process = require("node:process");
const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const { _electron } = require("../../web/node_modules/@playwright/test");
const { checkTarget } = require("./package-safety.cjs");

const desktop = path.resolve(__dirname, "..");

/** Je vérifie d'abord les empreintes avant de copier dans un répertoire indépendant. */
function stage(target, folder) {
  checkTarget(desktop, target);
  const proof = JSON.parse(fs.readFileSync(path.join(path.dirname(target), "verification.json"), "utf8"));
  execFileSync(process.execPath, [path.join(__dirname, "verify-package.cjs"), target, proof.edition], { windowsHide: true });
  const dir = path.join(folder, proof.edition);
  fs.cpSync(target, dir, { recursive: true, errorOnExist: true, force: false });
  const manifest = fs.readFileSync(path.join(path.dirname(target), "verification.json"));
  return { dir, edition: proof.edition, manifestHash: createHash("sha256").update(manifest).digest("hex"), checks: [] };
}

/** Dans la copie fictive seulement, je déplace la palette libre à l’écran, puis
 * le responsable libère le lot distinct du quai. À la réouverture, je relis les
 * deux décisions par les mêmes écrans. La base entreprise doit rester vide. */
async function exerciseTrial(page, folder, round) {
  const navigation = page.getByRole("navigation", { name: "Navigation principale" });
  const click = name => page.getByRole("button", { name, exact: true }).click();
  const field = label => page.getByLabel(label, { exact: true });
  const capture = name => page.screenshot({path: path.join(folder, "trial-" + name + "-" + round + ".png")});
  const first = round === 1;
  const destination = "DEPOT-RESERVE-A1-01-N1-P03";
  const address = value => field("Palette chargee").getByText(value, { exact: true }).waitFor();
  await navigation.getByRole("button", { name: /^Mouvement de palette/u }).click();
  await click("Nouvelle palette");
  await field("Code palette a deplacer").fill("PAL-2026-000001");
  await click("Charger palette");
  if (first) {
    await address("DEPOT-RESERVE-A1-01-N1-P01");
    await field("Emplacement destination mouvement").fill(destination);
    await click("Préparer le mouvement");
    await field("Confirmation mouvement").getByText(destination, { exact: true }).waitFor();
    await click("Confirmer le mouvement");
  }
  await address(destination);
  await capture("mouvement");
  await navigation.getByRole("button", { name: /^Qualité des lots/u }).click();
  await field("Lot qualité").selectOption({ label: "CARTON-40 · ESSAI-CONTROLE-Q01 · " + (first ? "Quarantaine" : "Conforme") });
  const impact = field("Palettes concernées par le lot");
  await impact.getByText(/^1 palette concernée/u).waitFor();
  const expected = "POS-DEPOT-RESERVE-Q01" + (first ? " · contenu encore non conforme" : "");
  await impact.getByText(expected, { exact: true }).waitFor();
  await capture("qualite");
  if (first) {
    await field("Nouvelle qualité du lot").selectOption("OK");
    await field("Motif qualité du lot").fill("Contrôle fictif sur le poste de recette");
    await click("Confirmer la décision sur tous les sites");
    await page.getByText(/^Lot ESSAI-CONTROLE-Q01 · Conforme\. 1 palette concernée/u).waitFor();
  }
}

/** L'interface et les requêtes partagent la session normale du navigateur, sans lire les secrets du poste. */
async function openWindow(copy, round) {
  const { dir, edition } = copy;
  const executablePath = path.join(dir, "DonjStockPro.exe");
  const user = path.join(dir, "DONJ-STOCK-PRO-" + edition + "-data");
  const app = await _electron.launch({ executablePath, cwd: dir, args: ["--disable-background-networking", "--disable-gpu"],
    env: { ...process.env, APPDATA: dir, LOCALAPPDATA: dir, TEMP: dir, TMP: dir }, timeout: 45_000 });
  const close = async () => {
    await app.close();
    assert.match(fs.readFileSync(path.join(user, "logs/donj-stock-pro.log"), "utf8").trim().split("\n").at(-1), /Arrêt des services confirmé/u);
    assert.ok(!fs.existsSync(path.join(user, "postgres-data-v18/postmaster.pid")));
  };
  try {
    const page = await app.firstWindow({ timeout: 30_000 });
    const faults = [];
    page.on("pageerror", () => faults.push("erreur interface"));
    page.on("response", response => { if (response.status() >= 500) faults.push("erreur serveur " + response.status()); });
    await page.waitForURL(/^http:\/\/127\.0\.0\.1:\d+\//u, { timeout: 75_000 });
    const screenshot = () => page.screenshot({path: path.join(path.dirname(dir), edition + "-" + round + ".png")});
    try {
      await page.getByText("Accueil", { exact: true }).first().waitFor({ state: "attached", timeout: 25_000 });
    } finally { await screenshot(); }
    const read = () => page.evaluate(async () => {
      const session = await fetch("/auth/session");
      const installation = await (await fetch("/installation")).json();
      // Une installation sans site ne fournit aucun périmètre implicite.
      // La vue globale est nécessaire pour prouver un stock réellement vide.
      const response = await fetch("/pallets?scopeMode=ALL_SITES&page=1&pageSize=10");
      if (!response.ok) throw new Error("Lecture du stock impossible, statut " + response.status);
      const list = await response.json();
      return { logged: session.ok, instance: installation.instanceId, count: list.total, sites: installation.sites.length };
    });
    const result = await read();
    assert.equal(result.logged, true);
    assert.ok(result.instance);
    assert.equal(result.count, edition === "trial" ? 7 : 0);
    assert.equal(result.sites, edition === "trial" ? 1 : 0);
    if (edition === "trial") {
      page.setDefaultTimeout(25_000);
      try { await exerciseTrial(page, path.dirname(dir), round); }
      catch (error) {
        await page.screenshot({ path: path.join(path.dirname(dir), "trial-echec-" + round + ".png") });
        throw error;
      }
    }
    assert.deepEqual(faults, []);
    if (copy.instance) assert.equal(result.instance, copy.instance);
    copy.instance = result.instance;
    // L'autre édition est maintenant ouverte. Je relis les cookies et les quantités
    // du premier poste au moyen de sa session, sans consigner son identifiant.
    copy.verify = async () => {
      assert.deepEqual(await read(), result);
      assert.deepEqual(faults, []);
      copy.checks.push({ round, session: result.logged, pallets: result.count, sites: result.sites,
        ...(edition === "trial" ? { location: "DEPOT-RESERVE-A1-01-N1-P03",
          quality: round === 1 ? "QUARANTINE_RELEASED" : "RELEASE_CONFIRMED" } : {}) });
    };
    console.log("Fenêtre " + edition + " • ouverture " + round + " • " + result.count + " palettes et session opérationnelle.");
    return close;
  } catch (error) {
    await close();
    throw error;
  }
}

/** En présence des deux éditions, je laisse la première ouverte pour détecter les collisions et les échanges de session. */
async function exercise() {
  const targets = process.argv.slice(2);
  if (!targets.length || targets.length > 2) throw new Error("Un ou deux dossiers contrôlés obligatoires.");
  for (const target of targets) checkTarget(desktop, target);
  const folder = fs.mkdtempSync(path.join(desktop, ".temp", "window-smoke-"));
  console.log("Recette Windows dans " + folder);
  const copies = targets.map(target => stage(target, folder));
  for (const round of [1, 2]) {
    const running = [];
    try {
      for (const copy of copies) running.push(await openWindow(copy, round));
      if (copies.length === 2) assert.notEqual(copies[0].instance, copies[1].instance);
      await Promise.all(copies.map(copy => copy.verify()));
    } finally {
      await Promise.all(running.map(close => close()));
    }
  }
  // Le rapport ne paraît qu'après les quatre fermetures contrôlées. Ni le profil
  // Windows, ni les traces des opérateurs, ni des informations de session n'y figurent.
  const result = {
    completedAt: new Date().toISOString(), simultaneous: copies.length === 2, cleanShutdown: true,
    packages: copies.map(({ edition, manifestHash, checks }) => ({ edition, manifestHash, checks })),
    screenshots: fs.readdirSync(folder).filter(file => file.endsWith(".png")).sort(),
  };
  fs.writeFileSync(path.join(folder, "recette.json"), JSON.stringify(result, null, 2) + "\n", { flag: "wx" });
  console.log("Fermetures et redémarrages confirmés.");
}

exercise().catch(error => { console.error(error.message); process.exitCode = 1; });
