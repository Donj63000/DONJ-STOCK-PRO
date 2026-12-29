/**
 * Je rapproche les intentions IndexedDB laissées par les anciennes versions sur d'autres ports.
 * Je prends moi-même possession du port avant d'y ouvrir une page vide isolée : aucun serveur
 * inconnu n'est chargé. Je ne retire une ancienne intention qu'après sa conservation native.
 */
import { randomUUID } from "node:crypto";
import { readdir } from "node:fs/promises";
import { createServer } from "node:http";
import { join } from "node:path";
import type { BrowserWindow as ElectronBrowserWindow } from "electron";
import { validateReceptionIntent, type ReceptionIntentStore } from "./reception-intent-store";
import { fingerprintLegacyOrigin, readLegacyCheckpoints, waitForStableLegacyOrigin, writeLegacyCheckpoints, type LegacyCheckpointKind } from "./legacy-reception-checkpoints";
import { mutationFromLegacy, validateNativeDraft } from "./recovery-validation";
import type { StockMutationIntentStore, PalletDraftStore } from "./stock-recovery-store";

interface LegacyMigration {
  database: "rsp-pallet-receptions-v1" | "rsp-stock-mutations-v1" | "rsp-unsent-pallet-drafts-v1";
  objectStore: "intentions" | "drafts";
  checkpoint: LegacyCheckpointKind;
  validate: (value: unknown) => unknown;
  save: (value: unknown) => Promise<void>;
}

/** Les noms de Chromium servent à retrouver une origine, jamais à lire ou modifier ses fichiers LevelDB. */
export async function discoverLegacyReceptionPorts(profile: string): Promise<number[]> {
  const entries = await readdir(join(profile, "IndexedDB"), { withFileTypes: true }).catch(error => {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  });
  return [...new Set(entries.filter(entry => entry.isDirectory()).flatMap(entry => {
    const match = /^http_127\.0\.0\.1_(\d+)\.indexeddb\.leveldb$/u.exec(entry.name);
    const port = Number(match?.[1]);
    return Number.isSafeInteger(port) && port > 0 && port <= 65535 ? [port] : [];
  }))].sort((a, b) => a - b);
}

/** Ce script est fixe, exécuté dans notre page vide sans Node ni preload ; il ne lit que notre ancien object store. */
function readLegacyScript(migration: LegacyMigration): string { return `(async () => {
  const databases = await indexedDB.databases();
  if (!databases.some(database => database.name === ${JSON.stringify(migration.database)})) return [];
  const db = await new Promise((resolve, reject) => {
    const request = indexedDB.open(${JSON.stringify(migration.database)}, 1);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(new Error("Ancien stockage IndexedDB illisible."));
    request.onblocked = () => reject(new Error("Ancien stockage IndexedDB bloqué."));
  });
  try {
    if (!db.objectStoreNames.contains(${JSON.stringify(migration.objectStore)})) throw new Error("Ancien stockage IndexedDB invalide.");
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(${JSON.stringify(migration.objectStore)}, "readonly");
      const request = tx.objectStore(${JSON.stringify(migration.objectStore)}).getAll();
      tx.oncomplete = () => resolve(request.result);
      tx.onerror = tx.onabort = () => reject(new Error("Anciennes réceptions illisibles."));
    });
  } finally { db.close(); }
})()`; }

/** Une erreur sur une origine empêche toute nouvelle réception ; consulter le stock reste possible. */
export async function migrateLegacyReceptionOrigins(profile: string, store: ReceptionIntentStore,
  BrowserWindow: typeof ElectronBrowserWindow, signal?: AbortSignal): Promise<void> {
  return migrateLegacyOrigins(profile, { database: "rsp-pallet-receptions-v1", objectStore: "intentions", checkpoint: "reception", validate: value => { validateReceptionIntent(value); return value; }, save: value => store.save(value) }, BrowserWindow, signal);
}

/** Chaque famille possède son registre : une ancienne migration réception ne dispense jamais de relire les corrections ou brouillons. */
export async function migrateLegacyStockRecoveryOrigins(profile: string, mutations: StockMutationIntentStore, drafts: PalletDraftStore,
  BrowserWindow: typeof ElectronBrowserWindow, signal?: AbortSignal): Promise<void> {
  await migrateLegacyOrigins(profile, { database: "rsp-stock-mutations-v1", objectStore: "intentions", checkpoint: "stock-mutations", validate: mutationFromLegacy, save: value => mutations.save(value) }, BrowserWindow, signal);
  await migrateLegacyOrigins(profile, { database: "rsp-unsent-pallet-drafts-v1", objectStore: "drafts", checkpoint: "pallet-drafts", validate: value => { validateNativeDraft(value); return value; }, save: value => drafts.importLegacy(value) }, BrowserWindow, signal);
}

/** Le même protocole de prise du port, validation et commit natif protège les trois familles. */
async function migrateLegacyOrigins(profile: string, migration: LegacyMigration,
  BrowserWindow: typeof ElectronBrowserWindow, signal?: AbortSignal): Promise<void> {
  signal?.throwIfAborted();
  const ports = await discoverLegacyReceptionPorts(profile);
  let checkpoints: Map<number, string>;
  try { checkpoints = await readLegacyCheckpoints(profile, migration.checkpoint); }
  catch (error) {
    throw new Error("Impossible : le registre de rapprochement des anciennes réceptions est illisible. Conservez electron-profile et suivez la procédure de reprise Windows.", { cause: error });
  }
  for (const port of ports) {
    signal?.throwIfAborted();
    try {
      const currentFingerprint = await fingerprintLegacyOrigin(profile, port);
      // Je ne dispense du port qu'une origine dont les données sont exactement celles déjà rapprochées.
      if (checkpoints.get(port) === currentFingerprint) continue;
      await migrateOrigin(port, migration, BrowserWindow, signal);
      signal?.throwIfAborted();
      // La fenêtre est fermée ; je laisse aussi finir les écritures différées du moteur IndexedDB.
      const fingerprint = await waitForStableLegacyOrigin(profile, port, signal);
      signal?.throwIfAborted();
      checkpoints.set(port, fingerprint);
      await writeLegacyCheckpoints(profile, checkpoints, migration.checkpoint);
    }
    catch (error) {
      throw new Error(`Impossible : les anciennes réceptions du port ${port} doivent être rapprochées avant une nouvelle réception. Fermez le service qui occupe ce port puis redémarrez. Si le problème persiste, conservez electron-profile et suivez la procédure de reprise Windows.`, { cause: error });
    }
  }
}

/** Je lie le port en exclusivité et borne la durée de la lecture, y compris quand Chromium ne répond plus. */
async function migrateOrigin(port: number, migration: LegacyMigration, BrowserWindow: typeof ElectronBrowserWindow, signal?: AbortSignal): Promise<void> {
  const route = `/reception-migration-${randomUUID()}`;
  const server = createServer((request, response) => {
    if (request.method !== "GET" || request.url !== route || request.headers.host !== `127.0.0.1:${port}`) {
      response.writeHead(404); response.end(); return;
    }
    response.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Content-Security-Policy": "default-src 'none'; frame-ancestors 'none'", "Cache-Control": "no-store" });
    response.end("<!doctype html><html lang=fr><title>Rapprochement des réceptions</title></html>");
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen({ host: "127.0.0.1", port, exclusive: true }, () => { server.removeListener("error", reject); resolve(); });
  });
  let window: ElectronBrowserWindow | null = null;
  let timeout: ReturnType<typeof setTimeout> | undefined;
  let abortMigration: (() => void) | undefined;
  let interrupted = false;
  /** J'attends l'événement de fermeture avant de constater les fichiers de l'origine. */
  const destroyWindow = async (): Promise<void> => {
    const activeWindow = window;
    if (!activeWindow || activeWindow.isDestroyed()) return;
    await new Promise<void>(resolve => { activeWindow.once("closed", () => resolve()); activeWindow.destroy(); });
  };
  /** Un renderer qui répond après l'arrêt ne peut plus retirer l'ancienne base ni clôturer la migration. */
  const checkActive = (): void => {
    signal?.throwIfAborted();
    if (interrupted) throw new Error("Rapprochement des anciennes réceptions interrompu.");
  };
  try {
    signal?.throwIfAborted();
    await new Promise<void>((resolve, reject) => {
      timeout = setTimeout(() => {
        interrupted = true;
        void destroyWindow().then(() => reject(new Error("Lecture des anciennes réceptions trop longue.")), reject);
      }, 10_000);
      // Fermer le logiciel interrompt aussi la lecture héritée ; je ne parcours pas les autres ports après cette demande.
      abortMigration = () => {
        interrupted = true;
        void destroyWindow().then(() => reject(new Error("Rapprochement interrompu par la fermeture du logiciel.")), reject);
      };
      signal?.addEventListener("abort", abortMigration, { once: true });
      void (async () => {
        window = new BrowserWindow({ show: false, webPreferences: { nodeIntegration: false, contextIsolation: true, sandbox: true, devTools: false, webSecurity: true } });
        window.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
        window.webContents.on("will-navigate", event => event.preventDefault());
        await window.loadURL(`http://127.0.0.1:${port}${route}`);
        checkActive();
        const intentions: unknown = await window.webContents.executeJavaScript(readLegacyScript(migration));
        checkActive();
        if (!Array.isArray(intentions) || intentions.length > 10_000) throw new Error("Anciennes réceptions invalides.");
        const validated = intentions.map(migration.validate);
        for (const intent of validated) { checkActive(); await migration.save(intent); }
        checkActive();
        // Je retire aussi notre base vide ; aucune autre base de l'origine n'est concernée.
        const removed: unknown = await window.webContents.executeJavaScript(`new Promise((resolve, reject) => {
          const request = indexedDB.deleteDatabase(${JSON.stringify(migration.database)});
          request.onsuccess = () => resolve(true);
          request.onerror = request.onblocked = () => reject(new Error("Retrait des anciennes réceptions impossible."));
        })`);
        checkActive();
        if (removed !== true) throw new Error("Retrait des anciennes réceptions non confirmé.");
      })().then(resolve, reject);
    });
  } finally {
    if (timeout) clearTimeout(timeout);
    if (abortMigration) signal?.removeEventListener("abort", abortMigration);
    await destroyWindow();
    await new Promise<void>((resolve, reject) => { server.closeAllConnections(); server.close(error => error ? reject(error) : resolve()); });
  }
}
