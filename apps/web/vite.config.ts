/**
 * Commentaire pedagogique :
 * Ce fichier concerne l interface utilisateur React utilisee sur PC et mobile.
 * Le fichier garde une responsabilite limitee pour que le projet reste maintenable.
 * Je commente ce code pour rendre l intention lisible et eviter les modifications futures dangereuses.
 * Les commentaires expliquent l intention metier sans changer le comportement du code.
 */
/// <reference types="vitest/config" />
import { existsSync, readFileSync } from "node:fs";
import type { ServerOptions as HttpsServerOptions } from "node:https";
import { isAbsolute, resolve } from "node:path";
import react from "@vitejs/plugin-react";
import { defineConfig, loadEnv } from "vite";

const workspaceRoot = resolve(__dirname, "../..");

export default defineConfig(({ mode }) => {
  const env = { ...loadEnv(mode, workspaceRoot, ""), ...process.env };
  const apiProxyTarget = env.VITE_API_PROXY_TARGET ?? "http://127.0.0.1:3001";
  const httpsOptions = readDevHttpsOptions(env);

  return {
    plugins: [react()],
    envDir: workspaceRoot,
    resolve: {
      alias: {
        "@rack-stock-pro/contracts": resolve(__dirname, "../../packages/contracts/src/index.ts"),
        "@rack-stock-pro/domain": resolve(__dirname, "../../packages/domain/src/index.ts"),
      },
    },
    server: {
      host: env.WEB_HOST ?? "0.0.0.0",
      port: Number(env.WEB_PORT ?? 5173),
      ...(httpsOptions ? { https: httpsOptions } : {}),
      proxy: {
        "/api": {
          target: apiProxyTarget,
          changeOrigin: true,
          rewrite: (path) => path.replace(/^\/api/u, ""),
        },
      },
    },
    preview: {
      host: env.WEB_HOST ?? "0.0.0.0",
      port: Number(env.WEB_PORT ?? 5173),
      ...(httpsOptions ? { https: httpsOptions } : {}),
    },
    test: {
      environment: "jsdom",
      include: ["src/**/*.spec.ts", "src/**/*.spec.tsx"],
    },
  };
});

function readDevHttpsOptions(env: Record<string, string | undefined>): HttpsServerOptions | undefined {
  const certPath = env.WEB_HTTPS_CERT_PATH?.trim();
  const keyPath = env.WEB_HTTPS_KEY_PATH?.trim();

  if (!certPath && !keyPath) {
    return undefined;
  }

  if (!certPath || !keyPath) {
    throw new Error("WEB_HTTPS_CERT_PATH et WEB_HTTPS_KEY_PATH doivent etre fournis ensemble pour le mode HTTPS local.");
  }

  const resolvedCertPath = resolveWorkspacePath(certPath);
  const resolvedKeyPath = resolveWorkspacePath(keyPath);

  if (!existsSync(resolvedCertPath)) {
    throw new Error(`Certificat HTTPS introuvable : ${resolvedCertPath}`);
  }

  if (!existsSync(resolvedKeyPath)) {
    throw new Error(`Cle HTTPS introuvable : ${resolvedKeyPath}`);
  }

  return {
    cert: readFileSync(resolvedCertPath),
    key: readFileSync(resolvedKeyPath),
  };
}

function resolveWorkspacePath(path: string): string {
  return isAbsolute(path) ? path : resolve(workspaceRoot, path);
}
