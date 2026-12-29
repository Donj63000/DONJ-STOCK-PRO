/**
 * Je compile une vraie interface de connexion pour les postes du réseau.
 * L'interface Electron utilise une session Windows automatique qui ne doit
 * jamais se retrouver sur un autre ordinateur. Le serveur fournit aussi
 * l'API sur la même origine, sans lire les réglages privés du poste de build.
 */
/* global __dirname, process */
"use strict";
const { mkdirSync } = require("node:fs");
const { createRequire } = require("node:module");
const { join, resolve } = require("node:path");
const { pathToFileURL } = require("node:url");

async function build(output) {
  const root = resolve(__dirname, "../..");
  const web = join(root, "apps/web");
  const dependency = createRequire(join(web, "package.json"));
  const vite = await import(pathToFileURL(dependency.resolve("vite")).href);
  const react = await import(pathToFileURL(dependency.resolve("@vitejs/plugin-react")).href);
  // Je refuse toute ancienne sortie, y compris un ancien client Electron.
  mkdirSync(output);
  await vite.build({
    root: web, configFile: false, publicDir: false, envDir: false,
    envPrefix: "DONJ_NO_WEB_ENV_", mode: "production", logLevel: "error",
    plugins: [react.default()],
    define: {
      "import.meta.env.VITE_DESKTOP_MODE": JSON.stringify("false"),
      "import.meta.env.VITE_API_BASE_URL": JSON.stringify("/api"),
    },
    resolve: { alias: {
      "@rack-stock-pro/contracts": join(root,"packages/contracts/src/index.ts"),
      "@rack-stock-pro/domain": join(root,"packages/domain/src/index.ts"),
    } },
    build: { outDir: output, emptyOutDir: false, sourcemap: false },
  });
}
build(resolve(process.argv[2])).catch(error => {
  process.stderr.write(error.message + "\n");
  process.exitCode = 1;
});
