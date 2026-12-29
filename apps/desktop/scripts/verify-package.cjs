/**
 * Je contrôle le contenu effectivement livré, depuis le paquet et sa copie de préparation.
 * Aucune donnée privée, archive de test ou ancienne API ne doit suivre le logiciel.
 * Les empreintes restent hors du paquet pour comparer ensuite le dossier remis à l'entreprise.
 */
/* global __dirname, console */
const fs = require("node:fs");
const path = require("node:path");
const process = require("node:process");
const { createRequire } = require("node:module");
const { createHash } = require("node:crypto");
const { checkLicense, checkTarget, inspectDirectory } = require("./package-safety.cjs");

const desktop = path.resolve(__dirname, "..");
const directory = process.argv[2];
checkTarget(desktop, directory);
const output = path.dirname(directory);
const edition = process.argv[3];
const count = inspectDirectory(directory);
checkLicense(desktop, directory);
const resources = path.join(directory, "resources");
const source = path.join(output, "runtime");
inspectDirectory(source);
const digest = file => createHash("sha256").update(fs.readFileSync(file)).digest("hex");
if (!["company","trial"].includes(edition) || fs.readFileSync(path.join(resources, "edition.txt"), "utf8").trim() !== edition) {
  throw new Error("Édition absente ou inattendue.");
}
for (const relative of ["DonjStockPro.exe", "README-TRANSPORT.txt", "resources/app.asar", "resources/web/index.html",
  "resources/api/stock-api.exe", "resources/api/stock-admin.exe", "resources/decrypt-backup.cjs",
  "resources/postgresql/server_license.txt", "resources/postgresql/commandlinetools_3rd_party_licenses.txt",
  ...["postgres", "createdb", "initdb", "pg_ctl", "psql", "pg_dump", "pg_restore"].map(name => "resources/postgresql/bin/" + name + ".exe")]) {
  const stat = fs.lstatSync(path.join(directory, relative), { throwIfNoEntry: false });
  if (!stat?.isFile() || !stat.size) throw new Error("Composant absent : " + relative);
}
if (fs.readdirSync(path.join(resources, "api")).sort().join(",") !== "stock-admin.exe,stock-api.exe") {
  throw new Error("Présence de composants imprévus dans l'API du paquet.");
}
const requireDesktop = createRequire(path.join(desktop, "package.json"));
const requireBuilder = createRequire(requireDesktop.resolve("electron-builder/package.json"));
const requireBuilderLib = createRequire(requireBuilder.resolve("app-builder-lib/package.json"));
const asar = requireBuilderLib("@electron/asar");
const archive = path.join(resources, "app.asar");
for (const file of ["main", "preload", "reception-intent-store", "recovery-ipc", "desktop-setup", "api-process", "protection", "external-backup"]) {
  const name = "dist/" + file + ".js";
  if (!asar.extractFile(archive, name).equals(fs.readFileSync(path.join(output, "app", name)))) {
    throw new Error("Composant de reprise Windows absent ou différent : " + name);
  }
}
if (asar.listPackage(archive).some(name => /legacy-reception-migration|control-(?:api|admin|web|contracts)|\.spec\.|node_modules|\.env$/iu.test(name))) {
  throw new Error("Dépendance de développement imprévue dans l'archive Electron.");
}

/** Je compare chaque fichier déposé avec sa source préparée, jusqu'aux bibliothèques PostgreSQL. */
function manifest(folder) {
  return fs.readdirSync(folder, { recursive: true, withFileTypes: true })
    .filter(entry => entry.isFile())
    .map(entry => path.relative(folder, path.join(entry.parentPath, entry.name))).sort()
    .map(name => ({ name: name.replaceAll("\\", "/"), sha256: digest(path.join(folder, name)) }));
}
const files = manifest(directory);
const delivered = new Map(files.map(file => [file.name, file.sha256]));
for (const file of manifest(source)) {
  if (delivered.get("resources/" + file.name) !== file.sha256) throw new Error("Copie du composant non conforme : " + file.name);
}
const metadata = { edition, files, count, electron: require("electron/package.json").version, postgres: "18.4-2",
  packageVersion: require("../package.json").version, signed: false };
const report = path.join(output, "verification.json");
const serialized = JSON.stringify(metadata, null, 2) + "\n";
if (fs.existsSync(report)) {
  if (fs.readFileSync(report, "utf8") !== serialized) throw new Error("Le paquet a changé depuis le contrôle initial.");
} else fs.writeFileSync(report, serialized, { flag: "wx" });
console.log(`Paquet Windows ${edition} vérifié : ${count} fichiers, licence, interface et binaires Rust. Empreintes dans verification.json.`);
