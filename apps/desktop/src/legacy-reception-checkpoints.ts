/**
 * Je mémorise les origines réellement rapprochées sans faire confiance à leur seul numéro de port.
 * L'empreinte du stockage Chromium oblige à relire un profil restauré ou réutilisé par une ancienne
 * version ; seul un stockage resté identique permet de ne plus reprendre son ancien port HTTP.
 */
import { createHash, randomUUID } from "node:crypto";
import { lstat, mkdir, open, readFile, readdir, rename, unlink } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as pause } from "node:timers/promises";

interface OriginCheckpoint { port: number; fingerprint: string }
export type LegacyCheckpointKind = "reception" | "stock-mutations" | "pallet-drafts";
const stateFilenames: Record<LegacyCheckpointKind, string> = { reception: "reception-migration-checkpoints.json", "stock-mutations": "stock-mutation-migration-checkpoints.json", "pallet-drafts": "pallet-draft-migration-checkpoints.json" };
const maximumBytes = 256 * 1024 * 1024;

/** Une écriture Chromium encore active est transitoire ; une erreur de droits reste une vraie panne. */
class LegacyOriginChangedError extends Error {}

/** Je désigne seulement le répertoire d'une origine loopback déjà validée par la découverte. */
function originDirectory(profile: string, port: number): string {
  return join(profile, "IndexedDB", `http_127.0.0.1_${port}.indexeddb.leveldb`);
}

/**
 * Je lis les octets utiles, pas seulement les dates : restaurer un fichier avec son ancienne date
 * ou réécrire une intention de même longueur doit aussi invalider le rapprochement précédent.
 * LOCK et LOG sont le verrou et les diagnostics LevelDB ; les journaux de données numérotés restent inclus.
 */
export async function fingerprintLegacyOrigin(profile: string, port: number): Promise<string> {
  const root = originDirectory(profile, port);
  const hash = createHash("sha256");
  try { await lstat(root); }
  catch (error) {
    // Chromium peut retirer le répertoire de la dernière base supprimée ; sa réapparition invalidera cette empreinte.
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return hash.update("absent-origin").digest("hex");
    throw error;
  }
  let bytes = 0; let files = 0;
  const visit = async (directory: string, relative: string): Promise<void> => {
    const metadata = await lstat(directory);
    if (!metadata.isDirectory() || metadata.isSymbolicLink()) throw new Error("Ancien stockage Chromium non régulier.");
    const entries = await readdir(directory, { withFileTypes: true });
    entries.sort((a, b) => a.name.localeCompare(b.name, "en"));
    for (const entry of entries) {
      if (!relative && ["LOCK", "LOG", "LOG.old"].includes(entry.name)) continue;
      if (++files > 10_000 || entry.isSymbolicLink()) throw new Error("Ancien stockage Chromium invalide ou trop volumineux.");
      const name = relative ? `${relative}/${entry.name}` : entry.name;
      hash.update(JSON.stringify(name));
      if (entry.isDirectory()) { hash.update("directory"); await visit(join(directory, entry.name), name); }
      else {
        const file = await open(join(directory, entry.name), "r");
        try {
          const before = await file.stat();
          if (!before.isFile() || bytes + before.size > maximumBytes) throw new Error("Ancien stockage Chromium invalide ou trop volumineux.");
          hash.update(`file:${before.size}:`);
          const buffer = Buffer.alloc(64 * 1024);
          let offset = 0;
          for (;;) {
            const result = await file.read(buffer, 0, buffer.length, offset);
            if (!result.bytesRead) break;
            bytes += result.bytesRead; offset += result.bytesRead;
            if (bytes > maximumBytes) throw new Error("Ancien stockage Chromium trop volumineux.");
            hash.update(buffer.subarray(0, result.bytesRead));
          }
          const after = await file.stat();
          if (offset !== before.size || before.size !== after.size || before.mtimeMs !== after.mtimeMs || before.ctimeMs !== after.ctimeMs) {
            throw new LegacyOriginChangedError("Ancien stockage Chromium modifié pendant sa vérification.");
          }
        } finally { await file.close(); }
      }
    }
  };
  await visit(root, "");
  return hash.digest("hex");
}

/**
 * Fermer la fenêtre ne ferme pas immédiatement le moteur IndexedDB de sa session Electron.
 * J'attends donc 500 ms d'empreintes identiques, avec une limite totale de cinq secondes :
 * une dernière écriture ou compaction n'empêche pas la reprise, et une activité persistante
 * n'est jamais considérée comme un rapprochement terminé.
 */
export async function waitForStableLegacyOrigin(profile: string, port: number, signal?: AbortSignal): Promise<string> {
  const deadline = performance.now() + 5_000;
  let previous: string | undefined;
  let stableSince = 0;
  for (;;) {
    signal?.throwIfAborted();
    let fingerprint: string | undefined;
    try { fingerprint = await fingerprintLegacyOrigin(profile, port); }
    catch (error) {
      // Un fichier renommé pendant la compaction peut disparaître ; un refus d'accès n'est pas ignoré.
      if (!(error instanceof LegacyOriginChangedError) && (error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
    signal?.throwIfAborted();
    const now = performance.now();
    if (now >= deadline) throw new Error("Ancien stockage Chromium non stabilisé après sa fermeture.");
    if (fingerprint !== undefined && fingerprint === previous) {
      if (now - stableSince >= 500) return fingerprint;
    } else {
      previous = fingerprint;
      stableSince = now;
    }
    await pause(50, undefined, { signal });
  }
}

/** Un registre absent impose une inspection ; un registre illisible ne vaut jamais une réussite. */
export async function readLegacyCheckpoints(profile: string, kind: LegacyCheckpointKind = "reception"): Promise<Map<number, string>> {
  let raw: string;
  try { raw = await readFile(join(profile, stateFilenames[kind]), "utf8"); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return new Map();
    throw error;
  }
  if (Buffer.byteLength(raw) > 1024 * 1024) throw new Error("Registre de rapprochement trop volumineux.");
  const state: unknown = JSON.parse(raw);
  if (!state || typeof state !== "object" || Array.isArray(state) || Object.keys(state).some(key => !["formatVersion", "origins"].includes(key))) throw new Error("Registre de rapprochement invalide.");
  const value = state as { formatVersion?: unknown; origins?: unknown };
  if (value.formatVersion !== 1 || !Array.isArray(value.origins) || value.origins.length > 10_000) throw new Error("Registre de rapprochement invalide.");
  const checkpoints = new Map<number, string>();
  for (const origin of value.origins as unknown[]) {
    if (!origin || typeof origin !== "object" || Array.isArray(origin) || Object.keys(origin).some(key => !["port", "fingerprint"].includes(key))) throw new Error("Origine rapprochée invalide.");
    const entry = origin as Partial<OriginCheckpoint>;
    if (!Number.isSafeInteger(entry.port) || Number(entry.port) < 1 || Number(entry.port) > 65535 ||
        typeof entry.fingerprint !== "string" || !/^[a-f0-9]{64}$/u.test(entry.fingerprint) || checkpoints.has(Number(entry.port))) throw new Error("Origine rapprochée invalide.");
    checkpoints.set(Number(entry.port), entry.fingerprint);
  }
  return checkpoints;
}

/** Je synchronise un fichier remplacé atomiquement ; une interruption n'invente aucun rapprochement. */
export async function writeLegacyCheckpoints(profile: string, checkpoints: Map<number, string>, kind: LegacyCheckpointKind = "reception"): Promise<void> {
  const path = join(profile, stateFilenames[kind]);
  const temporary = `${path}.${randomUUID()}.pending`;
  await mkdir(profile, { recursive: true });
  try {
    const file = await open(temporary, "wx", 0o600);
    try {
      await file.writeFile(JSON.stringify({ formatVersion: 1, origins: [...checkpoints].sort(([a], [b]) => a - b).map(([port, fingerprint]) => ({ port, fingerprint })) }), "utf8");
      await file.sync();
    } finally { await file.close(); }
    await rename(temporary, path);
    const committed = await open(path, "r+");
    try { await committed.sync(); } finally { await committed.close(); }
    if (process.platform !== "win32") {
      const directory = await open(profile, "r");
      try { await directory.sync(); } finally { await directory.close(); }
    }
  } finally { await unlink(temporary).catch(() => undefined); }
}
