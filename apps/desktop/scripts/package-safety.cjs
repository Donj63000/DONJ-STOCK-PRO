/**
 * Je réserve un dossier neuf pour chaque fabrication Windows. Une ancienne
 * application peut contenir un stock réel, même si son nom évoque un build.
 * Aucune fonction de ce module ne nettoie un dossier pour le rendre disponible.
 */
/* global __dirname */
const fs = require("node:fs");
const path = require("node:path");
const process = require("node:process");
const { randomUUID } = require("node:crypto");

const generation = /^windows-[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/u;
const localName = /^(?:DonJDevRackPro-data|DonJStockPro-data|StockPro-data|\.?DONJ-STOCK-PRO-(?:company|trial)-data|donj-owner|(?:cluster|setup)\.pending|.*\.(?:key|der|pfx|dsp|partial|jsonl)|control-(?:api|admin|web|contracts)(?:\.exe)?|protection\.json|\.donjdev-desktop-data|\.desktop-data|electron-profile|postgres-data(?:-v\d+)?|PG_VERSION|pg_wal|runtime-config\.json|\.env(?:\..*)?|.*\.(?:backup|dump)(?:\..*)?|postmaster\.pid)$/iu;

/** Je contrôle aussi le chemin réel. Une jonction parente peut changer la destination de tout son contenu. */
function assertDirectory(folder) {
  const stat = fs.lstatSync(folder);
  if (!stat.isDirectory() || stat.isSymbolicLink() || path.relative(folder, fs.realpathSync.native(folder)) !== "") {
    throw new Error("Dossier détourné ou lien interdit : " + folder);
  }
}

/** Je refuse les données locales et les liens avant la copie ou le chargement du premier module. */
function inspectDirectory(folder) {
  assertDirectory(folder);
  let count = 0;
  for (const entry of fs.readdirSync(folder, { withFileTypes: true })) {
    const file = path.join(folder, entry.name);
    if (entry.isSymbolicLink() || !(entry.isDirectory() || entry.isFile())) throw new Error("Lien interdit : " + file);
    if (localName.test(entry.name)) throw new Error("Donnée locale interdite : " + file);
    count += entry.isDirectory() ? inspectDirectory(file) : 1;
  }
  return count;
}

/** Je vérifie les seuls emplacements de travail que les scripts remplacent ou recopient. */
function checkPreparation(desktop) {
  assertDirectory(desktop);
  for (const folder of [".runtime", ".cache"]) {
    const location = path.join(desktop, folder);
    if (fs.lstatSync(location, { throwIfNoEntry: false })) assertDirectory(location);
  }
  for (const folder of ["dist", ".runtime/api", ".runtime/web", ".runtime/postgresql"]) {
    const location = path.join(desktop, folder);
    if (fs.lstatSync(location, { throwIfNoEntry: false })) inspectDirectory(location);
  }
}

/** Je refuse un lien ou un dossier avant qu'Electron ne copie son contenu à la place du texte attendu. */
function licenseSource(desktop) {
  const source = path.resolve(desktop, "../../LICENSE");
  const stat = fs.lstatSync(source, { throwIfNoEntry: false });
  if (!stat?.isFile() || !stat.size) throw new Error("Licence source absente, vide ou invalide.");
  return source;
}

/** Je compare les octets pour repérer aussi une troncature ou une conversion d'encodage. */
function checkLicense(desktop, target) {
  const source = licenseSource(desktop);
  const copy = path.join(target, "LICENCE-DONJ-STOCK-PRO.txt");
  if (!fs.lstatSync(copy, { throwIfNoEntry: false })?.isFile()) throw new Error("Licence Windows absente ou invalide.");
  if (!fs.readFileSync(source).equals(fs.readFileSync(copy))) throw new Error("Licence Windows différente du fichier LICENSE.");
}

/** La vérification finale n'accepte qu'une sortie explicite de la chaîne de fabrication. */
function checkTarget(desktop, target) {
  if (!target || !path.isAbsolute(target)) throw new Error("Chemin absolu du paquet Windows obligatoire.");
  const root = path.join(desktop, ".temp");
  const parent = path.dirname(target);
  if (!generation.test(path.basename(parent)) || target !== path.join(root, path.basename(parent), "win-unpacked")) {
    throw new Error("Cible Windows non réservée ou chemin détourné.");
  }
  for (const folder of [desktop, root, parent]) assertDirectory(folder);
}

/** mkdir non récursif arbitre deux réservations concurrentes, même si le dossier existant semble vide. */
function reserveOutput(desktop, id = randomUUID()) {
  const name = "windows-" + id;
  if (!generation.test(name)) throw new Error("Identifiant de fabrication invalide.");
  assertDirectory(desktop);
  const root = path.join(desktop, ".temp");
  try { fs.mkdirSync(root); } catch (error) { if (error.code !== "EEXIST") throw error; }
  assertDirectory(root);
  const output = path.join(root, name);
  fs.mkdirSync(output);
  const target = path.join(output, "win-unpacked");
  const owner = fs.lstatSync(output, { bigint: true });
  let used = false;
  // Je revérifie juste avant l'extraction Electron. Entre-temps la compilation peut avoir pris plusieurs minutes.
  function beforePack({ appOutDir, outDir }) {
    if (used || outDir !== output || appOutDir !== target) throw new Error("La cible Windows réservée a changé.");
    checkTarget(desktop, target);
    licenseSource(desktop);
    const current = fs.lstatSync(output, { bigint: true });
    if (owner.ino !== current.ino || owner.dev !== current.dev || fs.lstatSync(target, { throwIfNoEntry: false })) {
      throw new Error("La sortie Windows existe déjà ou a été remplacée. Aucun écrasement autorisé.");
    }
    used = true;
  }
  return { target, output, beforePack };
}

module.exports = { checkLicense, checkPreparation, checkTarget, inspectDirectory, reserveOutput };

// Les scripts PowerShell peuvent être appelés seuls. Ils ont les mêmes contrôles que la fabrication complète.
if (require.main === module) {
  const desktop = path.resolve(__dirname, "..");
  const destination = process.argv[2];
  if (!destination || path.basename(destination) !== "postgresql") throw new Error("Destination PostgreSQL non autorisée.");
  const output = path.dirname(path.dirname(destination));
  checkTarget(desktop, path.join(output, "win-unpacked"));
  if (destination !== path.join(output, "runtime", "postgresql") || fs.lstatSync(destination, { throwIfNoEntry: false })) {
    throw new Error("Destination PostgreSQL non autorisée.");
  }
  assertDirectory(path.dirname(destination));
  assertDirectory(path.join(desktop, ".cache"));
}
