/**
 * Commentaire pedagogique :
 * Ce fichier concerne l interface utilisateur React utilisee sur PC et mobile.
 * Le fichier garde une responsabilite limitee pour que le projet reste maintenable.
 * Je commente ce code pour rendre l intention lisible et eviter les modifications futures dangereuses.
 * Les commentaires expliquent l intention metier sans changer le comportement du code.
 */
import { defineConfig, devices } from "@playwright/test";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

const workspaceRoot = resolve(__dirname, "../..");
const localEnv = readLocalEnv([".env", ".env.local", ".env.development", ".env.development.local"]);
const webPort = process.env.WEB_PORT ?? localEnv.WEB_PORT ?? "5173";
const configuredHost = process.env.WEB_HOST ?? localEnv.WEB_HOST ?? "127.0.0.1";
const webHost = configuredHost === "0.0.0.0" || configuredHost === "::" ? "127.0.0.1" : configuredHost;
const hasHttpsCert =
  Boolean(process.env.WEB_HTTPS_CERT_PATH ?? localEnv.WEB_HTTPS_CERT_PATH) &&
  Boolean(process.env.WEB_HTTPS_KEY_PATH ?? localEnv.WEB_HTTPS_KEY_PATH);
const webProtocol = process.env.PLAYWRIGHT_WEB_PROTOCOL ?? (hasHttpsCert ? "https" : "http");
const baseURL = process.env.PLAYWRIGHT_BASE_URL ?? `${webProtocol}://${webHost}:${webPort}`;

export default defineConfig({
  testDir: "./tests",
  // La recette avec vraie API utilise sa configuration HTTPS dédiée et ses comptes temporaires.
  testMatch: ["responsive.spec.ts", "label-print.spec.ts"],
  timeout: 30000,
  expect: {
    timeout: 5000,
  },
  use: {
    baseURL,
    ignoreHTTPSErrors: baseURL.startsWith("https://"),
    trace: "on-first-retry",
  },
  webServer: {
    command: `corepack pnpm exec vite --host ${webHost} --port ${webPort}`,
    ignoreHTTPSErrors: baseURL.startsWith("https://"),
    reuseExistingServer: !process.env.CI,
    timeout: 120000,
    url: baseURL,
  },
  projects: [
    {
      name: "chromium",
      use: {
        ...devices["Desktop Chrome"],
        // Je peux employer le navigateur installé du poste de validation sans télécharger une autre dépendance.
        ...(process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE
          ? { launchOptions: { executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE } }
          : {}),
      },
    },
  ],
});

function readLocalEnv(fileNames: readonly string[]): Record<string, string> {
  return fileNames.reduce<Record<string, string>>((result, fileName) => {
    const path = resolve(workspaceRoot, fileName);

    if (!existsSync(path)) {
      return result;
    }

    const content = readFileSync(path, "utf8");

    for (const line of content.split(/\r?\n/u)) {
      const match = /^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/u.exec(line);

      if (!match) {
        continue;
      }

      const [, key, rawValue] = match;

      if (!key) {
        continue;
      }

      result[key] = rawValue?.replace(/^["']|["']$/gu, "") ?? "";
    }

    return result;
  }, {});
}
