/**
 * Je fabrique chaque édition dans un répertoire neuf et privé de la chaîne de construction.
 * L'assembleur ne peut recevoir ni un ancien paquet ni un chemin choisi par l'utilisateur.
 */
/* global __dirname, console */
const fs = require("node:fs");
const path = require("node:path");
const process = require("node:process");
const { execFileSync } = require("node:child_process");
const { createRequire } = require("node:module");
const { pathToFileURL } = require("node:url");
const { reserveOutput, inspectDirectory } = require("./package-safety.cjs");

module.exports = function refuseDirectBuild() {
  throw new Error("Fabrication Windows sans réservation interdite. Utilisez la commande package:win.");
};

/** Je construis React sans lire la configuration web du site, ni ses variables de connexion.
 * Les deux éditions ne partagent que le code. Leur contenu vient toujours de leur propre base. */
async function buildWeb(root, output) {
  const web = path.join(root, "apps/web");
  const dependency = createRequire(path.join(web, "package.json"));
  const vite = await import(pathToFileURL(dependency.resolve("vite")).href);
  const react = await import(pathToFileURL(dependency.resolve("@vitejs/plugin-react")).href);
  await vite.build({
    root: web, configFile: false, publicDir: false, envDir: false, envPrefix: "DONJ_NO_WEB_ENV_",
    plugins: [react.default()],
    define: { "import.meta.env.VITE_DESKTOP_MODE": JSON.stringify("true") },
    resolve: { alias: {
      "@rack-stock-pro/contracts": path.join(root, "packages/contracts/src/index.ts"),
      "@rack-stock-pro/domain": path.join(root, "packages/domain/src/index.ts"),
    } },
    build: { outDir: output, emptyOutDir: false, sourcemap: false },
  });
}

/** Je ne copie que les deux exécutables de production issus de la compilation verrouillée.
 * Les chemins du dépôt et du cache utilisateur ne doivent pas apparaître dans les diagnostics compilés. */
function buildRust(root, desktop, runtime) {
  const target = path.join(desktop, ".temp", "stock-native-v2");
  const stat = fs.lstatSync(target, { throwIfNoEntry: false });
  if (stat && (!stat.isDirectory() || path.relative(target, fs.realpathSync.native(target)))) throw new Error("Cache Rust invalide.");
  const flags = ["--remap-path-prefix=" + process.env.USERPROFILE + "=user", "--remap-path-prefix=" + root + "=stock"];
  execFileSync("cargo", ["build", "--manifest-path", "backend/Cargo.toml", "-p", "stock-api", "--locked", "--offline",
    "--release", "--bin", "stock-api", "--bin", "stock-admin", "-j", "3"], {
    cwd: root, stdio: "inherit", windowsHide: true,
    env: { ...process.env, CARGO_ENCODED_RUSTFLAGS: flags.join("\x1f"), CARGO_TARGET_DIR: target },
  });
  fs.mkdirSync(path.join(runtime, "api"));
  for (const file of ["stock-api.exe", "stock-admin.exe"]) {
    const source = path.join(target, "release", file);
    if (!fs.lstatSync(source).isFile()) throw new Error("Exécutable Rust non conforme.");
    fs.copyFileSync(source, path.join(runtime, "api", file), fs.constants.COPYFILE_EXCL);
  }
}

/** Le paquet Electron utilise sa propre copie compilée, sans anciens scripts, tests ou dépendances serveur Node. */
async function assemble() {
  const [edition, option] = process.argv.slice(2);
  if (!["trial", "company"].includes(edition) || (option !== undefined && option !== "--prepare-only") || process.argv.length > 4) {
    throw new Error("Indiquez trial ou company. Aucun chemin personnalisé n'est accepté.");
  }
  const desktop = path.resolve(__dirname, "..");
  const root = path.resolve(desktop, "../..");
  const opts = { cwd: desktop, stdio: "inherit", windowsHide: true };
  const reservation = reserveOutput(desktop);
  console.log("Fabrication isolée " + edition + " dans " + reservation.output);
  const runtime = path.join(reservation.output, "runtime");
  const app = path.join(reservation.output, "app");
  fs.mkdirSync(runtime);
  fs.mkdirSync(app);
  fs.writeFileSync(path.join(runtime, "edition.txt"), edition + "\n", { flag: "wx" });
  const { version, main } = require("../package.json");
  const name = "donj-stock-pro-" + edition;
  fs.writeFileSync(path.join(app, "package.json"), JSON.stringify({ name, version, main, private: true }), { flag: "wx" });
  const dist = path.join(app, "dist");
  execFileSync(process.execPath, ["node_modules/typescript/bin/tsc", "-p", "tsconfig.build.json", "--outDir", dist], opts);
  fs.copyFileSync(path.join(dist, "external-backup.js"), path.join(runtime, "decrypt-backup.cjs"), fs.constants.COPYFILE_EXCL);
  await buildWeb(root, path.join(runtime, "web"));
  execFileSync("powershell.exe", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", path.join(__dirname, "prepare-postgresql.ps1"),
    "-DestinationDirectory", path.join(runtime, "postgresql")], opts);
  buildRust(root, desktop, runtime);
  inspectDirectory(runtime);
  inspectDirectory(app);
  if (option === "--prepare-only") return;

  const { build, Platform, Arch } = require("electron-builder");
  await build({
    projectDir: desktop,
    targets: Platform.WINDOWS.createTarget("dir", Arch.x64),
    publish: "never",
    config: {
      appId: "fr.donjdev.stockpro." + edition, productName: "DONJ STOCK PRO " + (edition === "trial" ? "Essai" : "Entreprise"),
      directories: { output: reservation.output, app }, beforePack: reservation.beforePack,
      npmRebuild: false, electronVersion: require("electron/package.json").version,
      electronDist: path.dirname(require("electron")),
      files: ["dist/**/*.js", "!dist/legacy-reception-migration.js", "package.json"],
      extraResources: [{ from: runtime, to: "." }],
    },
  });
  execFileSync(process.execPath, [path.join(__dirname, "verify-package.cjs"), reservation.target, edition], opts);
  console.log("Paquet Windows contrôlé dans " + reservation.target);
}

if (require.main === module) {
  assemble().catch(error => { console.error(error.message); process.exitCode = 1; });
}
