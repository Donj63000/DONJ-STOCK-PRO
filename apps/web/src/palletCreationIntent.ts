/**
 * Je garde une seule réception non résolue par installation et opérateur.
 * Le stockage ne contient aucun jeton : une session valide est toujours nécessaire pour consulter ou rejouer.
 * J'attends le commit du stockage avant le réseau afin qu'un rechargement ne fasse pas perdre l'UUID.
 * Sous Windows, le pont limité du preload conserve les intentions hors de l'origine HTTP changeante.
 */
import type { CreatePalletRequest } from "@rack-stock-pro/contracts";

export interface PalletCreationIntent { scope: string; request: CreatePalletRequest; }
export interface DesktopReceptionIntentBridge {
  load(scope: string): Promise<PalletCreationIntent | null>;
  save(intent: PalletCreationIntent): Promise<void>;
  remove(scope: string, key: string): Promise<void>;
}
declare global { interface Window { rackProReceptionIntents?: DesktopReceptionIntentBridge; } }
const databaseName = "rsp-pallet-receptions-v1";
const storeName = "intentions";

/** Je refuse une réception non durable si le navigateur interdit le stockage local. */
function openIntentDatabase(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === "undefined") { reject(new Error("Impossible : le stockage des réceptions est indisponible dans ce navigateur.")); return; }
    const request = indexedDB.open(databaseName, 1);
    request.onupgradeneeded = () => request.result.createObjectStore(storeName, { keyPath: "scope" });
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(new Error("Impossible : la réception ne peut pas être conservée. Vérifiez le stockage du navigateur."));
    request.onblocked = () => reject(new Error("Impossible : fermez les anciennes fenêtres pour ouvrir le stockage des réceptions."));
  });
}

/** La lecture sert uniquement à retrouver une intention ; elle ne déclenche aucune écriture réseau. */
async function loadBrowserIntent(scope: string): Promise<PalletCreationIntent | null> {
  const db = await openIntentDatabase();
  try {
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(storeName, "readonly");
      const read = tx.objectStore(storeName).get(scope);
      tx.oncomplete = () => resolve((read.result as PalletCreationIntent | undefined) ?? null);
      tx.onerror = () => reject(new Error("Impossible : la réception conservée ne peut pas être relue."));
      tx.onabort = tx.onerror;
    });
  } finally { db.close(); }
}

/** Une deuxième fenêtre ne peut pas remplacer une réception encore incertaine par une nouvelle. */
async function saveBrowserIntent(intent: PalletCreationIntent): Promise<void> {
  const db = await openIntentDatabase();
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(storeName, "readwrite");
      const store = tx.objectStore(storeName);
      let conflict = false;
      const previous = store.get(intent.scope);
      previous.onsuccess = () => {
        const record = previous.result as PalletCreationIntent | undefined;
        if (record && JSON.stringify(record.request) !== JSON.stringify(intent.request)) { conflict = true; tx.abort(); }
        else store.put(intent);
      };
      tx.oncomplete = () => resolve();
      tx.onabort = () => reject(new Error(conflict ? "Impossible : une autre fenêtre conserve déjà une réception à résoudre." : "Impossible : la réception n'a pas pu être conservée."));
      tx.onerror = () => reject(new Error("Impossible : la réception n'a pas pu être conservée."));
    });
  } finally { db.close(); }
}

/** Je retire uniquement l'intention résolue, jamais une nouvelle intention enregistrée dans un autre onglet. */
async function removeBrowserIntent(scope: string, key: string): Promise<void> {
  const db = await openIntentDatabase();
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(storeName, "readwrite");
      const store = tx.objectStore(storeName);
      const record = store.get(scope);
      record.onsuccess = () => { if ((record.result as PalletCreationIntent | undefined)?.request.idempotencyKey === key) store.delete(scope); };
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(new Error("La réception est résolue mais son marqueur local ne peut pas être retiré. Reprenez la même réception."));
      tx.onabort = tx.onerror;
    });
  } finally { db.close(); }
}

/** Un preload absent ou cassé sous Electron est une panne visible, jamais un retour au stockage dépendant du port. */
function desktopBridge(): DesktopReceptionIntentBridge | null {
  const bridge = typeof window === "undefined" ? undefined : window.rackProReceptionIntents;
  if (bridge) {
    if (typeof bridge.load !== "function" || typeof bridge.save !== "function" || typeof bridge.remove !== "function") throw new Error("Impossible : le pont Windows des réceptions est invalide.");
    return bridge;
  }
  if (typeof navigator !== "undefined" && /Electron\//u.test(navigator.userAgent)) throw new Error("Impossible : le stockage Windows des réceptions n'a pas été chargé. Redémarrez ou faites vérifier le logiciel.");
  return null;
}

/** Une intention de l'origine actuelle est migrée avant son retrait ; les autres anciens ports sont traités au démarrage Windows. */
export async function loadPalletCreationIntent(scope: string): Promise<PalletCreationIntent | null> {
  const bridge = desktopBridge();
  if (!bridge) return loadBrowserIntent(scope);
  // Je ne crée pas de nouvelle IndexedDB vide dans chaque port desktop, mais je relis une base déjà présente.
  const legacyExists = typeof indexedDB !== "undefined" && (typeof indexedDB.databases !== "function" || (await indexedDB.databases()).some(database => database.name === databaseName));
  const legacy = legacyExists ? await loadBrowserIntent(scope) : null;
  if (legacy) {
    await bridge.save(legacy);
    await removeBrowserIntent(scope, legacy.request.idempotencyKey);
  }
  return bridge.load(scope);
}

/** L'appelant attend le disque natif ou le commit IndexedDB avant de commencer l'envoi réseau. */
export async function savePalletCreationIntent(intent: PalletCreationIntent): Promise<void> {
  const bridge = desktopBridge();
  if (bridge) await bridge.save(intent); else await saveBrowserIntent(intent);
}

/** Le même contrat de retrait conditionnel s'applique aux deux supports de stockage. */
export async function removePalletCreationIntent(scope: string, key: string): Promise<void> {
  const bridge = desktopBridge();
  if (bridge) await bridge.remove(scope, key); else await removeBrowserIntent(scope, key);
}
