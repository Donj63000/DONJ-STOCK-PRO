/**
 * Je conserve un brouillon non envoyé, séparément d'une réception au résultat incertain.
 * IndexedDB arbitre deux onglets avec une révision ; aucune lecture de ce fichier n'envoie de stock.
 * Le scope appartient à l'installation et à l'opérateur, sans cookie ni secret.
 */
import type { OperationScopeInput } from "@rack-stock-pro/contracts";
import type { PalletComposition } from "./palletComposition";

export interface PalletDraftData {
  form: PalletComposition;
  characteristicIds: string[];
  operationScope: OperationScopeInput;
  rackCode: string;
  level: number;
  depth: number;
}
export interface PalletDraft { scope: string; revision: number; updatedAt: string; data: PalletDraftData; }
export interface DesktopPalletDraftBridge {
  load(scope: string): Promise<PalletDraft | null>;
  save(scope: string, revision: number, data: PalletDraftData): Promise<number>;
  remove(scope: string, revision: number): Promise<void>;
  importLegacy(draft: PalletDraft): Promise<void>;
}
declare global { interface Window { rackProPalletDrafts?: DesktopPalletDraftBridge; } }
const databaseName = "rsp-unsent-pallet-drafts-v1";
const storeName = "drafts";

/** Je signale un disque indisponible au lieu de prétendre que la saisie est sauvegardée. */
function openDraftDatabase(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === "undefined") { reject(new Error("Brouillon non conservé : le stockage local est indisponible.")); return; }
    const request = indexedDB.open(databaseName, 1);
    request.onupgradeneeded = () => request.result.createObjectStore(storeName, { keyPath: "scope" });
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(new Error("Brouillon non conservé : vérifiez l'espace et les autorisations du navigateur."));
    request.onblocked = () => reject(new Error("Brouillon indisponible : fermez les anciennes fenêtres de l'application."));
  });
}

/** Une donnée locale reste non fiable : je borne et vérifie sa forme avant de la remettre dans le formulaire. */
export function validateDraftData(value: unknown): asserts value is PalletDraftData {
  if (!value || typeof value !== "object" || Array.isArray(value) || !("form" in value) || !("operationScope" in value)
    || !("characteristicIds" in value) || !("rackCode" in value) || !("level" in value) || !("depth" in value)) throw invalidDraft();
  const form = value.form;
  if (!form || typeof form !== "object" || Array.isArray(form) || !("items" in form) || !Array.isArray(form.items)
    || form.items.length < 1 || form.items.length > 20) throw invalidDraft();
  const text = (candidate: unknown, length = 240): boolean => typeof candidate === "string" && candidate.length <= length;
  for (const key of ["palletSupportId", "storageCategoryId", "grossWeightKg", "heightMm"] as const) {
    if (!(key in form) || !text(form[key as keyof typeof form])) throw invalidDraft();
  }
  for (const line of form.items) {
    if (!line || typeof line !== "object" || Array.isArray(line)) throw invalidDraft();
    for (const key of ["productId", "productLabel", "unitLabel", "quantity", "lotNumber", "dlc", "netWeightKg", "qualityStatus"]) {
      if (!text((line as Record<string, unknown>)[key])) throw invalidDraft();
    }
    if (!["OK", "QUARANTINE", "DAMAGED", "BLOCKED"].includes((line as Record<string, string>).qualityStatus!)) throw invalidDraft();
  }
  const scope = value.operationScope;
  if (!scope || typeof scope !== "object" || Array.isArray(scope) || Object.keys(scope).some(key => !["siteId", "zoneId"].includes(key))) throw invalidDraft();
  if (Object.values(scope).some(id => !text(id, 80)) || !text(value.rackCode, 120)
    || !Array.isArray(value.characteristicIds) || value.characteristicIds.length > 10 || value.characteristicIds.some(id => !text(id, 80))
    || !Number.isInteger(value.level) || Number(value.level) < 1 || Number(value.level) > 20
    || !Number.isInteger(value.depth) || Number(value.depth) < 1 || Number(value.depth) > 30
    || JSON.stringify(value).length > 32_000) throw invalidDraft();
}
function invalidDraft(): Error { return new Error("Brouillon illisible : conservez cette fenêtre et faites vérifier le stockage avant de le remplacer."); }

/** Je relis un brouillon sans toucher aux intentions déjà envoyées. */
async function loadBrowserDraft(scope: string): Promise<PalletDraft | null> {
  const db = await openDraftDatabase();
  try {
    const draft = await new Promise<PalletDraft | null>((resolve, reject) => {
      const tx = db.transaction(storeName, "readonly"); const read = tx.objectStore(storeName).get(scope);
      tx.oncomplete = () => resolve((read.result as PalletDraft | undefined) ?? null);
      tx.onerror = () => reject(invalidDraft()); tx.onabort = tx.onerror;
    });
    if (draft) {
      if (draft.scope !== scope || !Number.isSafeInteger(draft.revision) || draft.revision < 1) throw invalidDraft();
      validateDraftData(draft.data);
    }
    return draft;
  } finally { db.close(); }
}

/** La révision est vérifiée dans la même transaction que l'écriture : un second onglet ne remplace pas la saisie récente. */
export async function savePalletDraft(scope: string, revision: number, data: PalletDraftData): Promise<number> {
  validateDraftData(data);
  const bridge = desktopBridge();
  return bridge ? bridge.save(scope, revision, data) : mutateDraft(scope, revision, data);
}

/** Je retire seulement le brouillon résolu que cette fenêtre connaît, jamais celui d'un autre onglet. */
export async function removePalletDraft(scope: string, revision: number): Promise<void> {
  const bridge = desktopBridge(); if (bridge) await bridge.remove(scope, revision); else await mutateDraft(scope, revision, null);
}

/** Un brouillon Windows doit suivre le dossier transportable ; une panne de preload ne recrée pas un stockage éphémère. */
function desktopBridge(): DesktopPalletDraftBridge | null {
  const bridge = typeof window === "undefined" ? undefined : window.rackProPalletDrafts;
  if (bridge) { if (typeof bridge.load !== "function" || typeof bridge.save !== "function" || typeof bridge.remove !== "function" || typeof bridge.importLegacy !== "function") throw new Error("Impossible : le pont Windows des brouillons est invalide."); return bridge; }
  if (typeof navigator !== "undefined" && /Electron\//u.test(navigator.userAgent)) throw new Error("Impossible : le stockage Windows des brouillons n'a pas été chargé. Redémarrez ou faites vérifier le logiciel.");
  return null;
}

/** La migration préserve la date et la révision ; le CAS IndexedDB protège une modification concurrente pendant la copie. */
export async function loadPalletDraft(scope: string): Promise<PalletDraft | null> {
  const bridge = desktopBridge(); if (!bridge) return loadBrowserDraft(scope);
  const exists = typeof indexedDB !== "undefined" && (typeof indexedDB.databases !== "function" || (await indexedDB.databases()).some(database => database.name === databaseName));
  const legacy = exists ? await loadBrowserDraft(scope) : null;
  if (legacy) { await bridge.importLegacy(legacy); await mutateDraft(scope, legacy.revision, null); }
  const draft = await bridge.load(scope);
  if (draft) { if (draft.scope !== scope || !Number.isSafeInteger(draft.revision) || draft.revision < 1) throw invalidDraft(); validateDraftData(draft.data); }
  return draft;
}

/** Je garde un seul protocole atomique pour sauvegarde et retrait conditionnel. */
async function mutateDraft(scope: string, revision: number, data: PalletDraftData | null): Promise<number> {
  const db = await openDraftDatabase();
  try {
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(storeName, "readwrite"); const store = tx.objectStore(storeName); const previous = store.get(scope);
      let conflict = false;
      previous.onsuccess = () => {
        const current = previous.result as PalletDraft | undefined;
        if ((current?.revision ?? 0) !== revision) { conflict = true; tx.abort(); return; }
        if (data === null) store.delete(scope);
        else store.put({ scope, revision: revision + 1, updatedAt: new Date().toISOString(), data: structuredClone(data) } satisfies PalletDraft);
      };
      tx.oncomplete = () => resolve(data === null ? 0 : revision + 1);
      tx.onabort = () => reject(new Error(conflict
        ? "Une autre fenêtre a modifié ce brouillon. Rechargez-le avant de remplacer sa saisie."
        : "Brouillon non conservé : la transaction locale a échoué."));
      tx.onerror = () => reject(new Error("Brouillon non conservé : vérifiez le stockage local."));
    });
  } finally { db.close(); }
}
