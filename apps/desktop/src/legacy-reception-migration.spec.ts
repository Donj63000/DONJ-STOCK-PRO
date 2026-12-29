/**
 * Je vérifie le rapprochement des anciens ports avec un vrai serveur local et un faux renderer.
 * Les intentions doivent être sur disque avant toute suppression IndexedDB ; un port occupé reste un blocage explicite.
 */
import { EventEmitter } from "node:events";
import { mkdtemp, mkdir, open, readFile, rm, stat, utimes, writeFile } from "node:fs/promises";
import type * as Filesystem from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve, sep } from "node:path";
import type { BrowserWindow, IpcMain, IpcMainInvokeEvent, WebContents } from "electron";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { discoverLegacyReceptionPorts, migrateLegacyReceptionOrigins } from "./legacy-reception-migration";
import { ReceptionIntentStore, type ReceptionIntent } from "./reception-intent-store";
import { receptionChannels, registerReceptionIntentIpc } from "./reception-intent-ipc";
import { fingerprintLegacyOrigin, readLegacyCheckpoints } from "./legacy-reception-checkpoints";

vi.mock("node:fs/promises", async importOriginal => {
  const filesystem = await importOriginal<typeof Filesystem>();
  return { ...filesystem, open: vi.fn(filesystem.open) };
});

/** Je borne tous les fichiers au dossier temporaire créé par le test. */
async function testDirectory(): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), "rackpro-legacy-"));
  onTestFinished(async () => {
    if (!resolve(directory).startsWith(resolve(tmpdir()) + sep)) throw new Error("Dossier de recette inattendu.");
    await rm(directory, { recursive: true, force: true });
  });
  return directory;
}

/** Je réserve un vrai port libre puis crée uniquement le stockage hérité synthétique de cette recette. */
async function testOrigin(): Promise<{ directory: string; port: number; origin: string }> {
  const directory = await testDirectory(); const reservation = createServer();
  await new Promise<void>(resolve => reservation.listen({ host: "127.0.0.1", port: 0 }, resolve));
  const address = reservation.address(); if (!address || typeof address === "string") throw new Error("Port absent.");
  await new Promise<void>((resolve, reject) => reservation.close(error => error ? reject(error) : resolve()));
  const origin = join(directory, "IndexedDB", `http_127.0.0.1_${address.port}.indexeddb.leveldb`);
  await mkdir(origin, { recursive: true });
  await writeFile(join(origin, "000001.log"), "empty-v1");
  return { directory, port: address.port, origin };
}

/** Ce renderer simulé garde le vrai serveur et les fichiers natifs ; seul le moteur Chromium est remplacé. */
function migrationWindow(intentions: ReceptionIntent[], onDelete: () => void | Promise<void> = () => undefined): typeof BrowserWindow {
  return class MigrationWindow extends EventEmitter {
    private destroyed = false;
    webContents = { setWindowOpenHandler: () => undefined, on: () => undefined,
      executeJavaScript: async (script: string): Promise<unknown> => {
        if (script.includes("getAll()")) return intentions;
        expect(script).toContain('deleteDatabase("rsp-pallet-receptions-v1")');
        await onDelete(); return true;
      } };
    async loadURL(url: string): Promise<void> { expect((await fetch(url)).status).toBe(200); }
    destroy(): void { this.destroyed = true; this.emit("closed"); }
    isDestroyed(): boolean { return this.destroyed; }
  } as unknown as typeof BrowserWindow;
}

/** Une réception synthétique valide permet de vérifier la reprise et ses contrôles IPC, sans toucher au stock. */
function nativeIntent(operator = "1"): ReceptionIntent {
  return { scope: `12345678-1234-4123-8123-123456789012:${operator}`, request: {
    idempotencyKey: "12345678-1234-4123-8123-123456789011", grossWeightKg: "20", heightMm: 900,
    palletSupportId: "support", locationCode: "TEST-STOCK-A1-01-N1-P01", items: [{ productId: "p", quantity: "12" }] } };
}

describe("rapprochement des réceptions des anciens ports", () => {
  it("ignore les stockages étrangers et découvre seulement les anciens ports loopback valides", async () => {
    const profile = await testDirectory();
    await expect(discoverLegacyReceptionPorts(profile)).resolves.toEqual([]);
    for (const name of ["http_127.0.0.1_4444.indexeddb.leveldb", "http_127.0.0.1_5555.indexeddb.leveldb", "http_127.0.0.1_99999.indexeddb.leveldb", "https_example.com_0.indexeddb.leveldb"]) {
      await mkdir(join(profile, "IndexedDB", name), { recursive: true });
    }
    expect(await discoverLegacyReceptionPorts(profile)).toEqual([4444, 5555]);
  });

  it("lie lui-même l'ancien port et synchronise toutes les intentions avant de retirer IndexedDB", async () => {
    const directory = await testDirectory();
    const reservation = createServer();
    await new Promise<void>(resolve => reservation.listen({ host: "127.0.0.1", port: 0 }, resolve));
    const address = reservation.address(); if (!address || typeof address === "string") throw new Error("Port absent.");
    const port = address.port;
    await new Promise<void>((resolve, reject) => reservation.close(error => error ? reject(error) : resolve()));
    await mkdir(join(directory, "IndexedDB", `http_127.0.0.1_${port}.indexeddb.leveldb`), { recursive: true });
    const intent: ReceptionIntent = { scope: "12345678-1234-4123-8123-123456789012:1", request: {
      idempotencyKey: "12345678-1234-4123-8123-123456789011", grossWeightKg: "20", heightMm: 900,
      palletSupportId: "support", locationCode: "TEST-STOCK-A1-01-N1-P01", items: [{ productId: "p", quantity: "12" }] } };
    const store = new ReceptionIntentStore(join(directory, "reception-intents.json"));
    let removed = false; let destroyed = false;
    class TestWindow extends EventEmitter {
      constructor(options: unknown) { super(); expect(options).toMatchObject({ show: false, webPreferences: { nodeIntegration: false, contextIsolation: true, sandbox: true, webSecurity: true } }); }
      webContents = { setWindowOpenHandler: () => undefined, on: () => undefined,
        executeJavaScript: async (script: string): Promise<unknown> => {
          if (script.includes("getAll()")) return [intent];
          expect(await store.load(intent.scope)).toEqual(intent); removed = true; return true;
        } };
      async loadURL(url: string): Promise<void> {
        const response = await fetch(url); expect(response.status).toBe(200);
        expect(response.headers.get("content-security-policy")).toContain("default-src 'none'");
      }
      destroy(): void { destroyed = true; this.emit("closed"); }
      isDestroyed(): boolean { return destroyed; }
    }
    await migrateLegacyReceptionOrigins(directory, store, TestWindow as unknown as typeof BrowserWindow);
    expect(removed).toBe(true); expect(destroyed).toBe(true);
    expect(await new ReceptionIntentStore(join(directory, "reception-intents.json")).load(intent.scope)).toEqual(intent);
  });

  it("refuse de charger une page si un autre serveur possède déjà l'ancien port", async () => {
    const directory = await testDirectory(); const occupied = createServer();
    await new Promise<void>(resolve => occupied.listen({ host: "127.0.0.1", port: 0 }, resolve));
    onTestFinished(() => new Promise<void>((resolve, reject) => occupied.close(error => error ? reject(error) : resolve())));
    const address = occupied.address(); if (!address || typeof address === "string") throw new Error("Port absent.");
    await mkdir(join(directory, "IndexedDB", `http_127.0.0.1_${address.port}.indexeddb.leveldb`), { recursive: true });
    class ForbiddenWindow { constructor() { throw new Error("Cette fenêtre ne doit jamais être créée."); } }
    await expect(migrateLegacyReceptionOrigins(directory, new ReceptionIntentStore(join(directory, "reception-intents.json")), ForbiddenWindow as unknown as typeof BrowserWindow)).rejects.toThrow(`port ${address.port}`);
  });

  it("clôture une origine vide et garde le pont natif accessible après réutilisation de l'ancien port", async () => {
    const { directory, port, origin } = await testOrigin(); const intent = nativeIntent();
    const store = new ReceptionIntentStore(join(directory, "reception-intents.json"));
    await store.save(intent);
    let deleted = false;
    await migrateLegacyReceptionOrigins(directory, store, migrationWindow([], () => { deleted = true; }));
    expect(deleted).toBe(true);
    const checkpoint = JSON.parse(await readFile(join(directory, "reception-migration-checkpoints.json"), "utf8")) as unknown;
    expect(checkpoint).toMatchObject({ formatVersion: 1, origins: [{ port, fingerprint: expect.stringMatching(/^[a-f0-9]{64}$/u) as unknown }] });
    // Les diagnostics et le verrou LevelDB ne contiennent aucune intention et ne rouvrent pas une migration terminée.
    await writeFile(join(origin, "LOG"), "Diagnostic de fermeture Chromium.");
    await writeFile(join(origin, "LOCK"), "");
    let requests = 0; const occupied = createServer((_request, response) => { requests++; response.end("étranger"); });
    await new Promise<void>(resolve => occupied.listen({ host: "127.0.0.1", port }, resolve));
    onTestFinished(() => new Promise<void>((resolve, reject) => occupied.close(error => error ? reject(error) : resolve())));
    class ForbiddenWindow { constructor() { throw new Error("Une origine déjà rapprochée ne doit pas charger le serveur étranger."); } }
    const reopened = new ReceptionIntentStore(join(directory, "reception-intents.json"));
    await expect(migrateLegacyReceptionOrigins(directory, reopened, ForbiddenWindow as unknown as typeof BrowserWindow)).resolves.toBeUndefined();
    const mainFrame = { url: "http://127.0.0.1:4455/stock" };
    const contents = { mainFrame, getURL: () => mainFrame.url } as unknown as WebContents;
    const event = { sender: contents, senderFrame: mainFrame } as unknown as IpcMainInvokeEvent;
    const handlers = new Map<string, (event: IpcMainInvokeEvent, ...args: unknown[]) => Promise<unknown>>();
    const ipc = { handle: (channel: string, handler: (event: IpcMainInvokeEvent, ...args: unknown[]) => Promise<unknown>) => handlers.set(channel, handler) } as unknown as IpcMain;
    registerReceptionIntentIpc(ipc, contents, "http://127.0.0.1:4455", reopened, null);
    expect(await handlers.get(receptionChannels.load)!(event, intent.scope)).toEqual({ ok: true, value: intent });
    expect(await handlers.get(receptionChannels.save)!(event, intent)).toMatchObject({ ok: true });
    expect(await handlers.get(receptionChannels.remove)!(event, intent.scope, intent.request.idempotencyKey)).toMatchObject({ ok: true });
    expect(await reopened.load(intent.scope)).toBeNull(); expect(requests).toBe(0);
  });

  it.each(["restauration d'un ancien profil", "réutilisation d'une ancienne version"])("réinspecte les fichiers changés après %s, même avec une taille et une date identiques", async () => {
    const { directory, port, origin } = await testOrigin();
    const store = new ReceptionIntentStore(join(directory, "reception-intents.json"));
    await migrateLegacyReceptionOrigins(directory, store, migrationWindow([]));
    const log = join(origin, "000001.log"); const previous = await stat(log);
    await writeFile(log, "new-v001"); await utimes(log, previous.atime, previous.mtime);
    const occupied = createServer();
    await new Promise<void>(resolve => occupied.listen({ host: "127.0.0.1", port }, resolve));
    class ForbiddenWindow { constructor() { throw new Error("Le port étranger ne doit pas être chargé."); } }
    try {
      await expect(migrateLegacyReceptionOrigins(directory, store, ForbiddenWindow as unknown as typeof BrowserWindow)).rejects.toThrow(`port ${port}`);
    } finally { await new Promise<void>((resolve, reject) => occupied.close(error => error ? reject(error) : resolve())); }
    const intent = nativeIntent("restored");
    await migrateLegacyReceptionOrigins(directory, store, migrationWindow([intent]));
    expect(await store.load(intent.scope)).toEqual(intent);
  });

  it("ne clôture pas une origine si la fermeture interrompt le retrait après la sauvegarde native", async () => {
    const { directory, port } = await testOrigin(); const controller = new AbortController();
    const store = new ReceptionIntentStore(join(directory, "reception-intents.json")); const intent = nativeIntent();
    await expect(migrateLegacyReceptionOrigins(directory, store, migrationWindow([intent], async () => {
      expect(await store.load(intent.scope)).toEqual(intent); controller.abort();
    }), controller.signal)).rejects.toThrow(`port ${port}`);
    expect(await store.load(intent.scope)).toEqual(intent);
    await expect(readFile(join(directory, "reception-migration-checkpoints.json"))).rejects.toMatchObject({ code: "ENOENT" });
    await migrateLegacyReceptionOrigins(directory, store, migrationWindow([intent]));
    expect(await store.load(intent.scope)).toEqual(intent);
  });

  it("ne considère jamais un registre corrompu comme une origine rapprochée", async () => {
    const { directory } = await testOrigin();
    await writeFile(join(directory, "reception-migration-checkpoints.json"), "{interrompu");
    await expect(migrateLegacyReceptionOrigins(directory, new ReceptionIntentStore(join(directory, "reception-intents.json")), migrationWindow([]))).rejects.toThrow("registre de rapprochement");
  });

  it("attend la dernière écriture IndexedDB différée avant de clôturer son origine", async () => {
    const { directory, port, origin } = await testOrigin();
    let flushed: Promise<void> = Promise.resolve();
    await migrateLegacyReceptionOrigins(directory, new ReceptionIntentStore(join(directory, "reception-intents.json")), migrationWindow([], () => {
      // Chromium peut encore vider son journal après la fermeture du renderer ; la première empreinte est alors provisoire.
      flushed = new Promise<void>((resolve, reject) => {
        setTimeout(() => { void writeFile(join(origin, "000001.log"), "final-WAL-after-close").then(() => resolve(), reject); }, 100);
      });
    }));
    await flushed;
    expect((await readLegacyCheckpoints(directory)).get(port)).toBe(await fingerprintLegacyOrigin(directory, port));
  });

  it("ne clôture pas l'origine si la fermeture est demandée pendant l'attente de stabilisation", async () => {
    const { directory, port } = await testOrigin(); const controller = new AbortController();
    const store = new ReceptionIntentStore(join(directory, "reception-intents.json")); const intent = nativeIntent();
    await expect(migrateLegacyReceptionOrigins(directory, store, migrationWindow([intent], () => {
      setTimeout(() => controller.abort(), 100);
    }), controller.signal)).rejects.toThrow(`port ${port}`);
    expect(await store.load(intent.scope)).toEqual(intent);
    await expect(readFile(join(directory, "reception-migration-checkpoints.json"))).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("refuse toute clôture si les écritures IndexedDB ne se stabilisent pas dans le délai", async () => {
    const { directory, origin } = await testOrigin();
    const filesystem = await vi.importActual<typeof Filesystem>("node:fs/promises");
    let changing = false; let revision = 0;
    // Je change réellement le journal avant chaque lecture : le refus ne dépend pas du débit d'un timer ou du disque.
    vi.mocked(open).mockImplementation(async (file, flags, mode) => {
      if (changing && file === join(origin, "000001.log")) await filesystem.writeFile(file, `revision-${revision++}`);
      return filesystem.open(file, flags, mode);
    });
    try {
      await expect(migrateLegacyReceptionOrigins(directory, new ReceptionIntentStore(join(directory, "reception-intents.json")), migrationWindow([], () => {
        changing = true;
      }))).rejects.toMatchObject({ cause: { message: "Ancien stockage Chromium non stabilisé après sa fermeture." } });
      await expect(readFile(join(directory, "reception-migration-checkpoints.json"))).rejects.toMatchObject({ code: "ENOENT" });
    } finally { vi.mocked(open).mockImplementation(filesystem.open); }
  }, 10_000);

  it("interrompt une lecture héritée bloquée lors de la fermeture et libère son ancien port", async () => {
    const directory = await testDirectory(); const reservation = createServer();
    await new Promise<void>(resolve => reservation.listen({ host: "127.0.0.1", port: 0 }, resolve));
    const address = reservation.address(); if (!address || typeof address === "string") throw new Error("Port absent.");
    await new Promise<void>((resolve, reject) => reservation.close(error => error ? reject(error) : resolve()));
    await mkdir(join(directory, "IndexedDB", `http_127.0.0.1_${address.port}.indexeddb.leveldb`), { recursive: true });
    const controller = new AbortController(); let destroyed = false;
    class BlockedWindow extends EventEmitter {
      webContents = { setWindowOpenHandler: () => undefined, on: () => undefined,
        executeJavaScript: (): Promise<unknown> => new Promise(() => undefined) };
      loadURL(): Promise<void> { setImmediate(() => controller.abort()); return Promise.resolve(); }
      destroy(): void { destroyed = true; this.emit("closed"); }
      isDestroyed(): boolean { return destroyed; }
    }
    await expect(migrateLegacyReceptionOrigins(directory, new ReceptionIntentStore(join(directory, "reception-intents.json")), BlockedWindow as unknown as typeof BrowserWindow, controller.signal)).rejects.toThrow(`port ${address.port}`);
    expect(destroyed).toBe(true);
    await new Promise<void>((resolve, reject) => { reservation.once("error", reject); reservation.listen({ host: "127.0.0.1", port: address.port, exclusive: true }, resolve); });
    await new Promise<void>((resolve, reject) => reservation.close(error => error ? reject(error) : resolve()));
  });
});
