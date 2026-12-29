/**
 * Je reconstruis un paquet sans conserver d'anciens fichiers compilés supprimés des sources.
 * La liste fermée de dossiers protège le code et les données : seul leur dossier dist est nettoyé.
 */
/* global __dirname */
const { rmSync } = require("node:fs");
const { resolve, relative } = require("node:path");
const process = require("node:process");
const workspace = resolve(__dirname, "..");
const packageDirectory = resolve(process.cwd());
const packageName = relative(workspace, packageDirectory).replaceAll("\\", "/");
if (!["apps/desktop", "packages/domain", "packages/contracts"].includes(packageName)) {
  throw new Error("Nettoyage refusé : le dossier courant n'est pas un paquet compilé du projet.");
}
const output = resolve(packageDirectory, "dist");
if (relative(packageDirectory, output) !== "dist") throw new Error("Dossier de build invalide.");
rmSync(output, { recursive: true, force: true });
