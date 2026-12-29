/**
 * Je conserve les preuves dans un fichier dédié du dossier transportable, sans dépendre du port.
 * Les opérations sont sérialisées entre instances ; chaque remplacement est synchronisé sur disque.
 * Un fichier tronqué ou une première écriture interrompue bloque la suite au lieu de simuler du vide.
 */
import { randomUUID } from "node:crypto";
import { mkdir, open, readFile, readdir, rename, unlink } from "node:fs/promises";
import { basename, dirname, resolve } from "node:path";
const queues = new Map<string, Promise<unknown>>();
const maximumBytes = 8 * 1024 * 1024;

/** L'ordre des propriétés ne change pas la preuve ; aucune valeur n'est normalisée. */
export function canonicalRecovery(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalRecovery).join(",")}]`;
  if (value && typeof value === "object") return `{${Object.entries(value).sort(([a], [b]) => a.localeCompare(b)).map(([key, child]) => `${JSON.stringify(key)}:${canonicalRecovery(child)}`).join(",")}}`;
  return JSON.stringify(value);
}
export class RecoveryJsonFile<T> {
  private readonly file: string;
  constructor(file: string, private readonly validate: (value: unknown) => asserts value is T, private readonly identity: (value: T) => string) { this.file = resolve(file); }

  /** Je verrouille lecture, comparaison et remplacement ensemble, même entre deux services du même fichier. */
  async transaction<R>(operation: (entries: T[], commit: () => Promise<void>) => Promise<R> | R): Promise<R> {
    const previous = queues.get(this.file) ?? Promise.resolve();
    const pending = previous.catch(() => undefined).then(async () => {
      const entries = await this.read();
      return operation(entries, () => this.write(entries));
    });
    queues.set(this.file, pending);
    try { return await pending; } finally { if (queues.get(this.file) === pending) queues.delete(this.file); }
  }

  /** Une absence ne vaut vide que si aucune trace de remplacement interrompu n'existe. */
  private async read(): Promise<T[]> {
    let raw: string;
    try { raw = await readFile(this.file, "utf8"); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw new Error("Impossible : le fichier de reprise ne peut pas être lu.", { cause: error });
      const names = await readdir(dirname(this.file)).catch(error => { if ((error as NodeJS.ErrnoException).code === "ENOENT") return []; throw error; });
      if (names.some(name => name.startsWith(`${basename(this.file)}.`))) throw new Error("Impossible : une écriture de reprise a été interrompue. Faites vérifier les preuves conservées.", { cause: error });
      return [];
    }
    if (Buffer.byteLength(raw) > maximumBytes) throw new Error("Impossible : le fichier de reprise dépasse la taille autorisée.");
    let state: { formatVersion?: unknown; entries?: unknown };
    try { state = JSON.parse(raw) as typeof state; }
    catch (error) { throw new Error("Impossible : le fichier de reprise est illisible. Ne le supprimez pas.", { cause: error }); }
    if (!state || typeof state !== "object" || Object.keys(state).some(key => !["formatVersion", "entries"].includes(key)) || state.formatVersion !== 1 || !Array.isArray(state.entries) || state.entries.length > 10_000) throw new Error("Impossible : le format du fichier de reprise est invalide.");
    const keys = new Set<string>();
    for (const entry of state.entries) {
      this.validate(entry); const key = this.identity(entry);
      if (keys.has(key)) throw new Error("Impossible : plusieurs preuves de reprise occupent la même portée."); keys.add(key);
    }
    return state.entries as T[];
  }

  /** Je synchronise le candidat, son remplacement, puis son fichier ; aucun acquittement ne précède ce point. */
  private async write(entries: T[]): Promise<void> {
    const bytes = JSON.stringify({ formatVersion: 1, entries });
    if (Buffer.byteLength(bytes) > maximumBytes || entries.length > 10_000) throw new Error("Impossible : trop de preuves sont conservées. Faites résoudre les anciennes confirmations.");
    await mkdir(dirname(this.file), { recursive: true });
    const temporary = `${this.file}.${randomUUID()}.pending`; const file = await open(temporary, "wx", 0o600);
    try { await file.writeFile(bytes, "utf8"); await file.sync(); } finally { await file.close(); }
    try {
      await rename(temporary, this.file); const committed = await open(this.file, "r+");
      try { await committed.sync(); } finally { await committed.close(); }
      if (process.platform !== "win32") { const directory = await open(dirname(this.file), "r"); try { await directory.sync(); } finally { await directory.close(); } }
    } catch (error) { await unlink(temporary).catch(() => undefined); throw new Error("Impossible : la preuve de reprise ne peut pas être synchronisée sur disque.", { cause: error }); }
  }
}
