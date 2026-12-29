/**
 * Je teste le garde-fou de fabrication sur un faux projet temporaire.
 * Aucun assemblage Electron ni lecture d'une installation réelle ne sont nécessaires.
 */
/* global __dirname */
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const process = require("node:process");
const { tmpdir } = require("node:os");
const { spawnSync } = require("node:child_process");
const { checkLicense, checkPreparation, checkTarget, inspectDirectory, reserveOutput } = require("./package-safety.cjs");

// Chaque scénario possède un répertoire privé. Les jonctions pointent aussi à l'intérieur de ce répertoire.
function fixture(t) {
  const root = fs.mkdtempSync(path.join(tmpdir(), "donj-package-"));
  const desktop = path.join(root, "apps", "desktop");
  fs.mkdirSync(desktop, { recursive: true });
  fs.writeFileSync(path.join(root, "LICENSE"), "Texte témoin A\n");
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return desktop;
}

// Je reproduis la copie indiquée par le manifeste, sans lancer Electron ni ouvrir une sortie existante.
test("la licence Windows doit être une copie exacte de la licence du dépôt", t => {
  const desktop = fixture(t);
  const { target } = reserveOutput(desktop);
  const name = "LICENCE-DONJ-STOCK-PRO.txt";
  const rules = require("../package.json").build.extraFiles.filter(entry => entry.to === name);
  assert.deepEqual(rules, [{ from: "../../LICENSE", to: name }]);
  const source = path.resolve(desktop, rules[0].from);
  const copy = path.join(target, rules[0].to);
  fs.mkdirSync(target);
  assert.throws(() => checkLicense(desktop, target), /Licence Windows absente/u);
  fs.copyFileSync(source, copy);
  assert.equal(inspectDirectory(target), 1);
  checkLicense(desktop, target);
  fs.writeFileSync(copy, "Texte témoin B\n");
  assert.throws(() => checkLicense(desktop, target), /Licence Windows différente/u);
});

// L'assembleur sait copier un dossier entier. Je bloque donc une source inattendue avant son intervention.
test("la licence source absente, vide ou remplacée par un dossier empêche la copie", t => {
  const desktop = fixture(t);
  const source = path.resolve(desktop, "../../LICENSE");
  const { target, output, beforePack } = reserveOutput(desktop);
  const prepare = () => beforePack({ appOutDir: target, outDir: output });
  fs.unlinkSync(source);
  assert.throws(prepare, /Licence source/u);
  fs.writeFileSync(source, "");
  assert.throws(prepare, /Licence source/u);
  fs.unlinkSync(source);
  fs.mkdirSync(source);
  assert.throws(prepare, /Licence source/u);
  assert.equal(fs.existsSync(target), false);
});

test("deux fabrications réservent deux cibles vierges et une collision est refusée", t => {
  const desktop = fixture(t);
  const id = "77777777-7777-4777-8777-777777777777";
  const first = reserveOutput(desktop, id);
  const second = reserveOutput(desktop);
  assert.notEqual(first.target, second.target);
  assert.throws(() => reserveOutput(desktop, id), { code: "EEXIST" });
  assert.throws(() => reserveOutput(desktop, "../ancienne"));
  assert.equal(fs.existsSync(first.target), false);
  const context = { outDir: first.output, appOutDir: first.target };
  first.beforePack(context);
  assert.throws(() => first.beforePack(context));
  fs.mkdirSync(first.target);
  checkTarget(desktop, first.target);
  assert.equal(inspectDirectory(first.target), 0);
});

test("une ancienne cible, même vide, et une cible occupée pendant la compilation ne sont jamais remplacées", t => {
  const desktop = fixture(t);
  const reservation = reserveOutput(desktop);
  const old = path.join(desktop, "ancienne", "win-unpacked");
  fs.mkdirSync(old, { recursive: true });
  assert.throws(() => reservation.beforePack({ outDir: path.dirname(old), appOutDir: old }));
  assert.throws(() => checkTarget(desktop, old));
  assert.throws(() => checkTarget(desktop, path.join(desktop, ".temp") + path.sep + ".." + path.sep + reservation.target));
  const context = { outDir: reservation.output, appOutDir: reservation.target };
  fs.mkdirSync(reservation.target);
  assert.throws(() => reservation.beforePack(context), /existe déjà/u);
  const local = path.join(reservation.target, "DonJDevRackPro-data");
  fs.mkdirSync(local);
  const witness = path.join(local, "temoin.txt");
  fs.writeFileSync(witness, "stock à préserver");
  assert.throws(() => reservation.beforePack(context));
  assert.throws(() => inspectDirectory(reservation.target), /Donnée locale/u);
  assert.equal(fs.readFileSync(witness, "utf8"), "stock à préserver");
});

test("les jonctions de destination, du runtime et du paquet sont refusées sans les suivre", t => {
  const desktop = fixture(t);
  const elsewhere = path.join(desktop, "autre");
  fs.mkdirSync(elsewhere);
  const link = path.join(desktop, ".temp");
  fs.symlinkSync(elsewhere, link, "junction");
  assert.throws(() => reserveOutput(desktop), /lien/u);
  fs.unlinkSync(link);
  const { target } = reserveOutput(desktop);
  fs.symlinkSync(elsewhere, target, "junction");
  assert.throws(() => inspectDirectory(target), /lien/u);
  fs.mkdirSync(path.join(desktop, ".runtime"));
  fs.symlinkSync(elsewhere, path.join(desktop, ".runtime", "postgresql"), "junction");
  assert.throws(() => checkPreparation(desktop), /lien/u);
  assert.deepEqual(fs.readdirSync(elsewhere), []);
});

test("un paquet contenant une base, un secret ou une sauvegarde dans ses ressources est rejeté", t => {
  const desktop = fixture(t);
  const tree = path.join(desktop, "resources");
  fs.mkdirSync(tree);
  for (const name of ["PG_VERSION", "DONJ-STOCK-PRO-trial-data", "DONJ-STOCK-PRO-company-data", "coffre.key", "signing.der", "control-api.exe", "control-admin.exe", "control-web", "protection.json", "copie.dsp", ".env.local", "archive.backup", "archive.backup.a-verifier-123", "runtime-config.json", "Postgres-data-v18"]) {
    const file = path.join(tree, name);
    fs.writeFileSync(file, "exemple");
    assert.throws(() => inspectDirectory(desktop), /Donnée locale/u);
    fs.unlinkSync(file);
  }
});

test("les points d'entrée sans réservation s'arrêtent avant compilation et inspection", t => {
  const desktop = fixture(t);
  const manifest = require("../package.json");
  assert.equal(manifest.scripts["package:win"], "node scripts/package-win.cjs");
  assert.equal(manifest.build.beforePack, "./scripts/package-win.cjs");
  assert.throws(() => require("./package-win.cjs")(), /sans réservation/u);
  for (const [file, args, reason] of [
    ["package-win.cjs", [desktop], /personnalisé/u],
    ["verify-package.cjs", [], /obligatoire/u],
    ["verify-package.cjs", [desktop], /non réservée/u],
    ["package-safety.cjs", [desktop], /non autorisée/u],
  ]) {
    const result = spawnSync(process.execPath, [path.join(__dirname, file), ...args], { encoding: "utf8" });
    assert.equal(result.status, 1);
    assert.match(result.stderr, reason);
  }
  assert.deepEqual(fs.readdirSync(desktop), []);
});
