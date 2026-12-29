/**
 * Je conserve les réceptions incertaines dans le dossier transportable, indépendamment du port HTTP.
 * Une seule écriture à la fois, un fichier synchronisé puis remplacé et une validation stricte
 * empêchent une autre fenêtre ou un disque illisible de faire disparaître une réception à reprendre.
 */
import { randomUUID } from "node:crypto";
import { mkdir, open, readFile, readdir, rename, unlink } from "node:fs/promises";
import { basename, dirname, resolve } from "node:path";

export interface ReceptionIntent {
  scope: string;
  request: {
    idempotencyKey: string; grossWeightKg: string|null; heightMm: number|null; palletSupportId: string;
    siteId?:string;zoneId?:string;receiptId?:string;expectedReceiptVersion?:number;
    locationCode: string; storageCategoryId?: string | null; palletCharacteristicIds?: string[];
    items: { productId: string; quantity: string; lotNumber?: string | null; dlc?: string | null; netWeightKg?: string | null }[];
  };
}

const queues = new Map<string, Promise<unknown>>();
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;
const stockUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu;
const decimalId = /^[1-9][0-9]{0,18}$/u;
const maxFileBytes = 8 * 1024 * 1024;

/** Je borne les chaînes et refuse les champs inattendus : aucun chemin ou secret n'entre dans le pont natif. */
function record(value: unknown, keys: readonly string[]): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value) || Object.keys(value).some(key => !keys.includes(key))) {
    throw new Error("Impossible : le format de la réception conservée est invalide.");
  }
  return value as Record<string, unknown>;
}
function text(value: unknown, max = 200): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= max && ![...value].some(character => character.charCodeAt(0) < 32);
}

/** La portée est une identité logique ; elle ne sert jamais à construire un chemin sur le disque. */
export function validateReceptionScope(value: unknown): asserts value is string {
  if (!text(value, 160) || !/^[0-9a-f-]{36}:[a-zA-Z0-9_-]{1,100}$/u.test(value) || !uuid.test(value.slice(0, 36))) {
    throw new Error("Impossible : l'installation ou l'opérateur de cette réception est invalide.");
  }
}
export function validateReceptionKey(value: unknown): asserts value is string {
  if (typeof value !== "string" || !uuid.test(value)) throw new Error("Impossible : l'identifiant de réception est invalide.");
}

/** Je valide toute l'intention sans la normaliser : le rejeu doit garder exactement le corps du premier envoi. */
export function validateReceptionIntent(value: unknown): asserts value is ReceptionIntent {
  const intent = record(value, ["scope", "request"]);
  validateReceptionScope(intent.scope);
  const request = record(intent.request, ["siteId","zoneId","receiptId","expectedReceiptVersion","idempotencyKey", "grossWeightKg", "heightMm", "palletSupportId", "locationCode", "storageCategoryId", "palletCharacteristicIds", "items"]);
  validateReceptionKey(request.idempotencyKey);
  const receiving=request.receiptId!==undefined;
  // Les nouveaux comptes Rust et leurs lieux utilisent des UUID v4. Pour une
  // portée historique je conserve la validation décimale, sans convertir le corps à rejouer.
  const placeId = stockUuid.test(intent.scope.slice(37)) ? stockUuid : decimalId;
  if ([request.siteId,request.zoneId].some(value=>value!==undefined && (typeof value!=="string" || !placeId.test(value)))
      || (receiving && (typeof request.receiptId !== "string" || !decimalId.test(request.receiptId)))
      || (receiving && (!Number.isSafeInteger(request.expectedReceiptVersion)||Number(request.expectedReceiptVersion)<1))
      || (!receiving && request.expectedReceiptVersion!==undefined)
      || (!(receiving&&request.grossWeightKg===null) && !text(request.grossWeightKg,40)) || !text(request.palletSupportId) || !text(request.locationCode) ||
      (!(receiving&&request.heightMm===null) && (!Number.isSafeInteger(request.heightMm) || Number(request.heightMm) <= 0 || Number(request.heightMm) > 100_000)) ||
      (request.storageCategoryId !== undefined && request.storageCategoryId !== null && !text(request.storageCategoryId)) ||
      (request.palletCharacteristicIds !== undefined && (!Array.isArray(request.palletCharacteristicIds) || request.palletCharacteristicIds.length > 100 || !request.palletCharacteristicIds.every(item => text(item)))) ||
      !Array.isArray(request.items) || request.items.length < 1 || request.items.length > 100) {
    throw new Error("Impossible : les données de la réception conservée sont invalides.");
  }
  for (const value of request.items) {
    const item = record(value, ["productId", "quantity", "lotNumber", "dlc", "netWeightKg"]);
    if (!text(item.productId) || !text(item.quantity, 40) || [item.lotNumber, item.dlc, item.netWeightKg].some(field => field !== null && field !== undefined && !text(field))) {
      throw new Error("Impossible : une ligne de la réception conservée est invalide.");
    }
  }
}

/** Je compare les valeurs, pas l'ordre des propriétés JSON, sans changer ce qui sera rejoué. */
function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value && typeof value === "object") return "{" + Object.entries(value).sort(([a], [b]) => a.localeCompare(b)).map(([key, item]) => `${JSON.stringify(key)}:${canonical(item)}`).join(",") + "}";
  return JSON.stringify(value);
}

export class ReceptionIntentStore {
  private readonly file: string;
  constructor(file: string) { this.file = resolve(file); }

  /** La file est partagée même entre deux instances du service ; un échec ne bloque pas les demandes suivantes. */
  private async serial<T>(operation: () => Promise<T>): Promise<T> {
    const previous = queues.get(this.file) ?? Promise.resolve();
    const pending = previous.catch(() => undefined).then(operation);
    queues.set(this.file, pending);
    try { return await pending; }
    finally { if (queues.get(this.file) === pending) queues.delete(this.file); }
  }

  /** Une absence réelle est distincte d'une erreur ou d'un remplacement interrompu. */
  private async read(): Promise<ReceptionIntent[]> {
    let raw: string;
    try { raw = await readFile(this.file, "utf8"); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw new Error("Impossible : le fichier des réceptions ne peut pas être lu. Faites vérifier le dossier de données.", { cause: error });
      const names = await readdir(dirname(this.file)).catch(error => {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
        throw error;
      });
      const prefix = basename(this.file);
      if (names.some(name => name.startsWith(`${prefix}.`))) throw new Error("Impossible : une écriture de réception a été interrompue. Faites rapprocher les réceptions avant de continuer.", { cause: error });
      return [];
    }
    if (Buffer.byteLength(raw) > maxFileBytes) throw new Error("Impossible : le fichier des réceptions dépasse la taille autorisée.");
    let state: Record<string, unknown>;
    try { state = record(JSON.parse(raw), ["formatVersion", "intentions"]); }
    catch (error) { throw new Error("Impossible : le fichier des réceptions est illisible. Ne le supprimez pas ; faites rapprocher les réceptions.", { cause: error }); }
    if (state.formatVersion !== 1 || !Array.isArray(state.intentions) || state.intentions.length > 10_000) throw new Error("Impossible : le format du fichier des réceptions n'est pas reconnu.");
    const scopes = new Set<string>();
    for (const intent of state.intentions) {
      validateReceptionIntent(intent);
      if (scopes.has(intent.scope)) throw new Error("Impossible : plusieurs réceptions sont conservées pour le même opérateur. Un rapprochement est nécessaire.");
      scopes.add(intent.scope);
    }
    return state.intentions as ReceptionIntent[];
  }

  /** Je synchronise le contenu avant et après le remplacement ; sous Unix je synchronise aussi le répertoire. */
  private async write(intentions: ReceptionIntent[]): Promise<void> {
    const bytes = JSON.stringify({ formatVersion: 1, intentions });
    if (Buffer.byteLength(bytes) > maxFileBytes) throw new Error("Impossible : trop de réceptions sont conservées. Faites résoudre les anciennes réceptions.");
    await mkdir(dirname(this.file), { recursive: true });
    const temporary = `${this.file}.${randomUUID()}.pending`;
    const handle = await open(temporary, "wx", 0o600);
    try { await handle.writeFile(bytes, "utf8"); await handle.sync(); }
    finally { await handle.close(); }
    try {
      await rename(temporary, this.file);
      const committed = await open(this.file, "r+");
      try { await committed.sync(); } finally { await committed.close(); }
      // Windows ne permet pas fsync d'un répertoire via Node. Le fichier remplacé est néanmoins vidé sur disque.
      if (process.platform !== "win32") {
        const directory = await open(dirname(this.file), "r");
        try { await directory.sync(); } finally { await directory.close(); }
      }
    } catch (error) {
      await unlink(temporary).catch(() => undefined);
      throw new Error("Impossible : la réception ne peut pas être synchronisée sur le disque. Aucun nouvel envoi n'est autorisé.", { cause: error });
    }
  }

  async load(scope: unknown): Promise<ReceptionIntent | null> {
    validateReceptionScope(scope);
    return this.serial(async () => (await this.read()).find(intent => intent.scope === scope) ?? null);
  }

  /** Même UUID avec un autre contenu reste un conflit : je protège aussi le corps de la réception incertaine. */
  async save(intent: unknown): Promise<void> {
    validateReceptionIntent(intent);
    const snapshot: ReceptionIntent = structuredClone(intent);
    await this.serial(async () => {
      const intentions = await this.read();
      const previous = intentions.find(item => item.scope === snapshot.scope);
      if (previous && canonical(previous) !== canonical(snapshot)) throw new Error("Impossible : une autre fenêtre conserve déjà une réception à résoudre.");
      if (!previous) intentions.push(snapshot);
      await this.write(intentions);
    });
  }

  /** Une réponse ancienne ne peut retirer que son propre UUID, jamais une réception plus récente. */
  async remove(scope: unknown, key: unknown): Promise<void> {
    validateReceptionScope(scope); validateReceptionKey(key);
    await this.serial(async () => {
      const intentions = await this.read();
      const remaining = intentions.filter(intent => intent.scope !== scope || intent.request.idempotencyKey !== key);
      if (remaining.length !== intentions.length) await this.write(remaining);
    });
  }
}
