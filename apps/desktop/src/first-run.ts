/**
 * Je limite la fiche de l’installateur à la création du poste. Elle n’est
 * jamais une commande de modification pour une entreprise déjà en service.
 * Si le PC s’arrête, je reprends la même fiche liée à la même installation.
 */
import { createHash, createHmac, randomUUID } from "node:crypto";
import { existsSync, lstatSync, readFileSync, realpathSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import type { Edition, RuntimeConfig } from "./runtime-config";
import type { RuntimePaths } from "./runtime-paths";

export interface FirstRun {
  version: 1;
  edition: Edition;
  companyName: string;
  siteCode: string;
  siteName: string;
  zoneCode: string;
  zoneName: string;
  unit: string;
}

export interface PendingFirstRun {
  plan: FirstRun;
  digest: string;
}

const fields = ["version", "edition", "companyName", "siteCode", "siteName", "zoneCode", "zoneName", "unit"];
const invalid = () => new Error("Fiche first-run.json invalide. Vérifiez l’édition, le nom et les groupes site, zone et unité de l’installateur.");

/** Je contrôle la longueur en unités UTF-16 comme le serveur. Les codes
 * n’acceptent que des lettres ASCII et des chiffres, même avant passage en majuscules. */
export function parseFirstRun(value: unknown, edition: Edition): FirstRun {
  if (!value || typeof value !== "object" || Array.isArray(value) || Object.keys(value).some(key => !fields.includes(key))) throw invalid();
  const data = value as Record<string, unknown>;
  if (data.version !== 1 || data.edition !== edition) throw invalid();
  const field = (name: string, max = 160): string => {
    const raw = Object.hasOwn(data, name) ? data[name] : "";
    if (typeof raw !== "string" || /[\p{Cc}\p{Cs}\u202a-\u202e\u2066-\u2069]/u.test(raw) || raw.trim().length > max) throw invalid();
    return raw.trim();
  };
  const code = (name: string): string => {
    const raw = field(name, 20);
    if (!/^[a-zA-Z0-9]*$/u.test(raw)) throw invalid();
    return raw.toUpperCase();
  };
  const companyName = field("companyName");
  const siteCode = code("siteCode"), siteName = field("siteName");
  const zoneCode = code("zoneCode"), zoneName = field("zoneName");
  const unit = field("unit", 64);
  if (!!siteCode !== !!siteName || !!zoneCode !== !!zoneName || (zoneCode && !siteCode)
    || (edition === "trial" && (siteCode || zoneCode || unit))) throw invalid();
  return { version: 1, edition, companyName, siteCode, siteName, zoneCode, zoneName, unit };
}

/** Je ne lis ni lien, ni fichier partagé, ni autre format que de l’UTF-8
 * strict sans BOM. Une fiche ne peut pas contenir deux choix pour le même champ. */
function readLocal(file: string): { data: unknown; digest: string } {
  const stat = lstatSync(file);
  if (!stat.isFile() || stat.nlink !== 1 || stat.size > 8192 || relative(file, realpathSync.native(file))) throw invalid();
  const raw = readFileSync(file);
  if (raw.length > 8192 || raw.subarray(0, 3).equals(Buffer.from([239, 187, 191]))) throw invalid();
  const text = new TextDecoder("utf-8", { fatal: true }).decode(raw);
  const keys = new Set<string>();
  for (const match of text.matchAll(/("(?:[^"\\]|\\.)*")(\s*:)?/gu)) {
    if (!match[2]) continue;
    const key = JSON.parse(match[1]!) as string;
    if (keys.has(key)) throw invalid();
    keys.add(key);
  }
  return { data: JSON.parse(text), digest: createHash("sha256").update(raw).digest("hex") };
}

/** Un état copié depuis une autre édition, ou modifié entre deux ouvertures,
 * ne pourra pas lancer des écritures avec le compte du poste courant. */
function stamp(config: RuntimeConfig, state: PendingFirstRun): string {
  return createHmac("sha256", config.desktopPassword)
    .update(JSON.stringify([config.installationId, state.plan, state.digest])).digest("hex");
}

export function prepareFirstRun(paths: RuntimePaths, config: RuntimeConfig): PendingFirstRun | null {
  const file = join(paths.applicationDirectory, "first-run.json");
  const saved = join(paths.dataDirectory, "first-run.pending.json");
  const cluster = join(paths.dataDirectory, "cluster.pending");
  if (existsSync(join(paths.dataDirectory, "first-run.done"))) return null;
  try {
    if (existsSync(saved)) {
      const copy = readLocal(saved).data as Record<string, unknown>;
      if (typeof copy.digest !== "string" || !/^[a-f0-9]{64}$/u.test(copy.digest)) throw invalid();
      const pending = { plan: parseFirstRun(copy.plan, config.edition), digest: copy.digest };
      if (copy.stamp !== stamp(config, pending)) throw invalid();
      return pending;
    }
    // Ce témoin est créé par le lanceur local et disparaît dès l’initialisation
    // de PostgreSQL. Une fiche déposée plus tard reste sans effet, même invalide.
    if (!existsSync(cluster) || existsSync(paths.postgresDataDirectory)
      || readFileSync(cluster, "utf8") !== config.installationId || !existsSync(file)) return null;
    const source = readLocal(file);
    const pending = { plan: parseFirstRun(source.data, config.edition), digest: source.digest };
    const temporary = join(paths.dataDirectory, "first-run-" + randomUUID() + ".tmp");
    writeFileSync(temporary, JSON.stringify({ ...pending, stamp: stamp(config, pending) }), { flag: "wx", mode: 0o600, flush: true });
    renameSync(temporary, saved);
    return pending;
  } catch {
    throw invalid();
  }
}

/** La relecture des données via Rust précède obligatoirement cette clôture.
 * En cas de remplacement de fiche, je garde le nouveau fichier sans l’exécuter. */
export function completeFirstRun(paths: RuntimePaths, pending: PendingFirstRun): boolean {
  const file = join(paths.applicationDirectory, "first-run.json");
  const done = join(paths.dataDirectory, "first-run.done");
  writeFileSync(done, pending.digest, { flag: "wx", mode: 0o600, flush: true });
  try {
    unlinkSync(join(paths.dataDirectory, "first-run.pending.json"));
    if (!existsSync(file)) return true;
    if (readLocal(file).digest !== pending.digest) return false;
    unlinkSync(file);
    return true;
  } catch {
    return false;
  }
}
