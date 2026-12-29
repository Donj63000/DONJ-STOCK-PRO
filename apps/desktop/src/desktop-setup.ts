/**
 * J'initialise une installation neuve via les mêmes contrôles Rust que le serveur web.
 * Un arrêt au milieu peut être repris tant que le témoin de première installation existe.
 * Après ce premier démarrage, seule une vérification en lecture est autorisée.
 */
import { existsSync, readFileSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { runCommand } from "./process-runner";
import { buildDatabaseUrl, createDesktopIdentity, nativeEnvironment, type RuntimeConfig } from "./runtime-config";
import type { RuntimePaths } from "./runtime-paths";

export const OWNER_ROLE = "donjdev_rack_owner";
const APPLICATION_ROLE = "donjdev_rack_app";
export const DATABASE_NAME = "donjdev_rack_pro";

export async function prepareDatabase(paths: RuntimePaths, config: RuntimeConfig, port: number, signal: AbortSignal): Promise<boolean> {
  const pending = join(paths.postgresDataDirectory, "setup.pending");
  const admin = join(paths.apiDirectory, "stock-admin.exe");
  const env = {
    ...nativeEnvironment(), DONJ_STOCK_MODE: config.edition, DONJ_STOCK_INSTALLATION_ID: config.installationId,
  };
  const runtime = { ...env, DONJ_STOCK_DATABASE_URL: buildDatabaseUrl(config.applicationPassword, port) };
  // Le serveur HTTP n'a jamais besoin du propriétaire, même pour vérifier la version du schéma.
  if (!existsSync(pending)) {
    await runCommand(admin, ["verify"], { env: runtime, signal });
    return false;
  }
  if (readFileSync(pending, "utf8") !== config.installationId) throw new Error("Initialisation étrangère au poste.");

  const owner = { ...nativeEnvironment(), PGPASSWORD: config.postgresOwnerPassword, PGCONNECT_TIMEOUT: "10" };
  const maintenance = {
    ...env, DONJ_STOCK_RUNTIME_ROLE: APPLICATION_ROLE,
    DONJ_STOCK_ADMIN_DATABASE_URL: `postgresql://${OWNER_ROLE}:${encodeURIComponent(config.postgresOwnerPassword)}@127.0.0.1:${port}/${DATABASE_NAME}`,
  };
  const args = ["--host=127.0.0.1", `--port=${port}`, `--username=${OWNER_ROLE}`, "--no-password"];
  const psql = join(paths.postgresBinDirectory, "psql.exe");
  const sql = [...args, "-X", "--set=ON_ERROR_STOP=1", "--tuples-only", "--no-align"];
  const check = await runCommand(psql, [...sql, "--dbname=postgres",
    `--command=SELECT 1 FROM pg_database WHERE datname = '${DATABASE_NAME}'`], { env: owner, signal });
  const exists = check.stdout.trim() === "1";
  if (!exists) {
    if (check.stdout.trim()) throw new Error("Impossible de confirmer la disponibilité de la base.");
    // Le secret est aléatoire, de taille fixe et sans caractère SQL. Je ne réinitialise aucun rôle existant.
    if (!/^[A-Za-z0-9_-]{43}$/u.test(config.applicationPassword)) throw new Error("Secret d'exploitation invalide.");
    const stdin = `DO $$ BEGIN
      IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = '${APPLICATION_ROLE}') THEN
        CREATE ROLE ${APPLICATION_ROLE} LOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION PASSWORD '${config.applicationPassword}';
      END IF;
    END $$;`;
    await runCommand(psql, [...sql, "--dbname=postgres", "--file=-"], { env: owner, stdin, signal });
    await runCommand(join(paths.postgresBinDirectory, "createdb.exe"),
      [...args, `--owner=${OWNER_ROLE}`, "--encoding=UTF8", DATABASE_NAME], { env: owner, signal });
  }

  // Rust refuse un schéma inconnu, une autre installation ou un rôle trop puissant avant toute écriture.
  await runCommand(admin, ["init"], { env: maintenance, signal });
  const users = await runCommand(psql, [...sql, `--dbname=${DATABASE_NAME}`,
    "--command=SELECT 1 FROM public.accounts LIMIT 1"], { env: owner, signal });
  if (!users.stdout.trim()) {
    await runCommand(admin, ["bootstrap"], {
      env: { ...maintenance, DONJ_STOCK_ADMIN_USERNAME: createDesktopIdentity().username },
      stdin: config.desktopPassword, signal,
    });
  }
  if (config.edition === "trial") await runCommand(admin, ["populate-persistent-trial"], { env: maintenance, signal });
  await runCommand(admin, ["verify"], { env: runtime, signal });
  signal.throwIfAborted();
  unlinkSync(pending);
  return !exists;
}
