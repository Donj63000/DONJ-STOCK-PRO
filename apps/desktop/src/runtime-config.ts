/**
 * Ce fichier cree les secrets techniques locaux et l'identite d'audit du poste.
 * Aucun de ces secrets n'est demande a l'operateur ni place dans Git ; ils sont generes
 * une fois dans le dossier de donnees puis reutilises uniquement pour la base privee.
 */
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { hostname, userInfo } from "node:os";
import { dirname, join } from "node:path";

export type Edition = "company" | "trial";
export interface RuntimeConfig {
  version: 2;
  edition: Edition;
  installationId: string;
  desktopPassword: string;
  postgresOwnerPassword: string;
  applicationPassword: string;
  createdAt: string;
}

export interface DesktopIdentity {
  username: string;
  displayName: string;
  deviceCode: string;
  deviceLabel: string;
}

/** Je lie les trois secrets à une identité unique. Une perte du fichier ne doit pas créer un second stock. */
export function loadOrCreateRuntimeConfig(configPath: string, edition: Edition): RuntimeConfig {
  if (existsSync(configPath)) {
    let value: unknown;
    try { value = JSON.parse(readFileSync(configPath, "utf8")); }
    catch { throw new Error("Configuration de l’installation illisible. Conservez le dossier pour contrôle."); }
    return validateRuntimeConfig(value, edition);
  }
  if (existsSync(join(dirname(configPath), "postgres-data-v18"))) {
    throw new Error("Configuration de l’installation absente. Ne réinitialisez pas la base.");
  }

  const config: RuntimeConfig = {
    version: 2,
    edition,
    installationId: randomUUID(),
    desktopPassword: createSecret(),
    postgresOwnerPassword: createSecret(),
    applicationPassword: createSecret(),
    createdAt: new Date().toISOString(),
  };
  const temporaryPath = join(dirname(configPath), `runtime-config-${process.pid}.tmp`);

  // L'ecriture temporaire puis le renommage evitent un JSON partiel en cas de coupure du PC.
  writeFileSync(temporaryPath, `${JSON.stringify(config, null, 2)}\n`, { encoding: "utf8", flag: "wx", mode: 0o600 });
  writeFileSync(join(dirname(configPath), "cluster.pending"), config.installationId, { flag: "wx" });
  renameSync(temporaryPath, configPath);
  return config;
}

/** L'identité Windows reste stable au redémarrage, sans transmettre le nom de la personne à l'API. */
export function createDesktopIdentity(
  windowsUser = `${process.env.USERDOMAIN ?? "local"}\\${userInfo().username}`,
  computerName = hostname(),
): DesktopIdentity {
  const normalizedUser = normalizeText(windowsUser, "Utilisateur Windows");
  const normalizedComputer = normalizeText(computerName, "Poste Windows");
  const userHash = shortHash(normalizedUser.toLowerCase());
  const deviceHash = shortHash(normalizedComputer.toLowerCase());

  return {
    username: `desktop.${userHash}`,
    displayName: truncate(`Utilisateur local - ${normalizedUser}`, 120),
    deviceCode: `STOCKPRO-DESKTOP-${deviceHash}`.toUpperCase(),
    deviceLabel: truncate(`DONJ STOCK PRO sur ${normalizedComputer}`, 160),
  };
}

/** Je sélectionne les seules variables système utiles. Un ancien .env, une URL distante ou
 * un profil de l'éditeur ne doivent jamais influencer les processus d'un client. */
export function nativeEnvironment(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const name of ["SystemRoot", "SystemDrive", "WINDIR", "TEMP", "TMP", "USERPROFILE", "APPDATA", "LOCALAPPDATA", "COMSPEC"]) {
    const value = process.env[name];
    if (value) env[name] = value;
  }
  if (env.SystemRoot) env.PATH = join(env.SystemRoot, "System32");
  return env;
}

/** Le service HTTP reçoit uniquement les droits du compte d'exploitation. */
export function buildDatabaseUrl(password: string, port: number): string {
  return `postgresql://donjdev_rack_app:${encodeURIComponent(password)}@127.0.0.1:${port}/donjdev_rack_pro`;
}

function validateRuntimeConfig(value: unknown, edition: Edition): RuntimeConfig {
  if (!isObject(value) || value.version !== 2 || value.edition !== edition
    || typeof value.installationId !== "string" || !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u.test(value.installationId)) {
    throw new Error("Le fichier runtime-config.json est incompatible ou endommage.");
  }

  if (!isSecret(value.postgresOwnerPassword) || !isSecret(value.applicationPassword) || !isSecret(value.desktopPassword)
    || new Set([value.postgresOwnerPassword, value.applicationPassword, value.desktopPassword]).size !== 3) {
    throw new Error("Le fichier runtime-config.json ne contient pas des secrets valides.");
  }

  if (typeof value.createdAt !== "string" || !Number.isFinite(Date.parse(value.createdAt))) {
    throw new Error("Le fichier runtime-config.json contient une date invalide.");
  }

  return {
    version: 2,
    edition,
    installationId: value.installationId,
    desktopPassword: value.desktopPassword,
    postgresOwnerPassword: value.postgresOwnerPassword,
    applicationPassword: value.applicationPassword,
    createdAt: value.createdAt,
  };
}

function createSecret(): string {
  return randomBytes(32).toString("base64url");
}

function isSecret(value: unknown): value is string {
  return typeof value === "string" && /^[A-Za-z0-9_-]{43}$/u.test(value);
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function normalizeText(value: string, fallback: string): string {
  const normalized = value.replace(/\p{Cc}/gu, " ").replace(/\s+/gu, " ").trim();
  return normalized || fallback;
}

function shortHash(value: string): string {
  return createHash("sha256").update(value).digest("hex").slice(0, 16);
}

function truncate(value: string, maxLength: number): string {
  return value.length <= maxLength ? value : value.slice(0, maxLength);
}
