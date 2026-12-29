/**
 * Je conserve uniquement la confirmation de correction/reclassement en attente, par installation et opérateur.
 * Aucun secret de session n'est stocké ; après rechargement, seule une action explicite consulte ou rejoue l'UUID.
 */
import type { CorrectPalletRequest, ReclassifyPalletRequest, DecideBatchQualityRequest,CreateReceiptRequest,CheckReceivedPalletRequest,CloseReceiptRequest } from "@rack-stock-pro/contracts";

interface StockMutationRequests {
    // Pour un déplacement, seul le serveur peut prouver l'opération. Aucun motif ni code scanné brut à conserver.
    MOVE: { idempotencyKey: string };
    WORKFLOW: { idempotencyKey: string; path: string; body: Record<string, unknown> }; CORRECTION: CorrectPalletRequest; RECLASSIFICATION: ReclassifyPalletRequest; BATCH_QUALITY: DecideBatchQualityRequest;
    RECEIPT_CREATE:CreateReceiptRequest;RECEIPT_CHECK:CheckReceivedPalletRequest;RECEIPT_CLOSE:CloseReceiptRequest; }
export type StockMutationKind = keyof StockMutationRequests;
export interface StoredStockMutationIntent<K extends StockMutationKind> {
    scope: string;
    kind: K;
    entityCode: string;
    request: StockMutationRequests[K] & { idempotencyKey: string };
}
export interface DesktopStockMutationBridge {
    load<K extends StockMutationKind>(scope: string, kind: K): Promise<StoredStockMutationIntent<K> | null>;
    save<K extends StockMutationKind>(intent: StoredStockMutationIntent<K>): Promise<void>;
    remove(scope: string, kind: StockMutationKind, key: string): Promise<void>;
}
declare global { interface Window { rackProStockMutations?: DesktopStockMutationBridge; } }
const databaseName = "rsp-stock-mutations-v1";

/** Un stockage interdit ou cassé empêche l'envoi, afin de ne jamais perdre l'identité d'une confirmation. */
async function openDatabase(): Promise<IDBDatabase> {
    if (typeof indexedDB === "undefined") throw new Error("Impossible : le stockage des confirmations est indisponible.");
    return new Promise((resolve, reject) => {
        const request = indexedDB.open(databaseName, 1);
        request.onupgradeneeded = () => request.result.createObjectStore("intentions", { keyPath: "storageKey" });
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(new Error("Impossible : le stockage de la confirmation ne peut pas être ouvert."));
        request.onblocked = () => reject(new Error("Impossible : fermez les anciennes fenêtres de correction avant de continuer."));
    });
}

/** Cette lecture reste locale et ne soumet jamais la confirmation à l'ouverture de l'écran. */
async function loadBrowserIntent<K extends StockMutationKind>(scope: string, kind: K): Promise<StoredStockMutationIntent<K> | null> {
    const db = await openDatabase();
    try {
        return await new Promise((resolve, reject) => {
            const tx = db.transaction("intentions", "readonly");
            const request = tx.objectStore("intentions").get(`${scope}:${kind}`);
            tx.oncomplete = () => {
                if (!request.result) { resolve(null); return; }
                const value = request.result as StoredStockMutationIntent<K> & { storageKey: string };
                if (value.storageKey !== `${scope}:${kind}` || value.scope !== scope || value.kind !== kind || Object.keys(value).some(key => !["scope", "kind", "entityCode", "request", "storageKey"].includes(key))) { reject(new Error("Impossible : la confirmation locale doit être rapprochée sans effacer sa preuve.")); return; }
                // Je retire uniquement la clé technique connue, jamais un champ du corps envoyé.
                const { storageKey: _storageKey, ...intent } = value; void _storageKey;
                resolve(intent);
            };
            tx.onabort = tx.onerror = () => reject(new Error("Impossible : la confirmation conservée ne peut pas être relue."));
        });
    } finally { db.close(); }
}

/** Deux fenêtres ne peuvent remplacer la confirmation encore non résolue de cet opérateur. */
async function saveBrowserIntent<K extends StockMutationKind>(intent: StoredStockMutationIntent<K>): Promise<void> {
    const db = await openDatabase();
    try {
        await new Promise<void>((resolve, reject) => {
            // Je demande au navigateur de synchroniser le marqueur de mouvement avant d'autoriser le POST.
            const tx = intent.kind === "MOVE"
                ? db.transaction("intentions", "readwrite", { durability: "strict" })
                : db.transaction("intentions", "readwrite");
            const store = tx.objectStore("intentions");
            const storageKey = `${intent.scope}:${intent.kind}`;
            const existing = store.get(storageKey); let conflict = false;
            existing.onsuccess = () => {
                const previous = existing.result as StoredStockMutationIntent<K> | undefined;
                if (previous && (previous.entityCode !== intent.entityCode || JSON.stringify(previous.request) !== JSON.stringify(intent.request))) {
                    conflict = true; tx.abort();
                } else store.put({ ...intent, storageKey });
            };
            tx.oncomplete = () => resolve();
            tx.onabort = tx.onerror = () => reject(new Error(conflict ? "Une autre confirmation attend sa résolution dans une fenêtre de ce poste." : "Impossible : la confirmation ne peut pas être conservée."));
        });
    } finally { db.close(); }
}

/** Je retire uniquement l'UUID résolu ; une autre intention ne peut pas être effacée par une réponse tardive. */
async function removeBrowserIntent(scope: string, kind: StockMutationKind, key: string): Promise<void> {
    const db = await openDatabase();
    try {
        await new Promise<void>((resolve, reject) => {
            const tx = db.transaction("intentions", "readwrite"), store = tx.objectStore("intentions"), storageKey = `${scope}:${kind}`;
            const read = store.get(storageKey);
            read.onsuccess = () => { if ((read.result as { request?: { idempotencyKey?: string } } | undefined)?.request?.idempotencyKey === key) store.delete(storageKey); };
            tx.oncomplete = () => resolve();
            tx.onabort = tx.onerror = () => reject(new Error("La confirmation est résolue mais sa preuve locale ne peut pas être retirée. Conservez le même UUID."));
        });
    } finally { db.close(); }
}

/** Sous Electron, un preload absent reste une panne visible ; aucun retour silencieux au port courant n'est permis. */
function desktopBridge(): DesktopStockMutationBridge | null {
    const bridge = typeof window === "undefined" ? undefined : window.rackProStockMutations;
    if (bridge) { if (typeof bridge.load !== "function" || typeof bridge.save !== "function" || typeof bridge.remove !== "function") throw new Error("Impossible : le pont Windows des confirmations est invalide."); return bridge; }
    if (typeof navigator !== "undefined" && /Electron\//u.test(navigator.userAgent)) throw new Error("Impossible : le stockage Windows des confirmations n'a pas été chargé. Redémarrez ou faites vérifier le logiciel.");
    return null;
}
/** La copie native est acquittée avant le retrait IndexedDB ; une panne ou un conflit laisse l'ancienne preuve intacte. */
export async function loadStockMutationIntent<K extends StockMutationKind>(scope: string, kind: K): Promise<StoredStockMutationIntent<K> | null> {
    const bridge = desktopBridge(); if (!bridge) return loadBrowserIntent(scope, kind);
    const exists = typeof indexedDB !== "undefined" && (typeof indexedDB.databases !== "function" || (await indexedDB.databases()).some(database => database.name === databaseName));
    const legacy = exists ? await loadBrowserIntent(scope, kind) : null;
    if (legacy) { await bridge.save(legacy); await removeBrowserIntent(scope, kind, legacy.request.idempotencyKey); }
    return bridge.load(scope, kind);
}
/** Le disque natif est confirmé avant que l'écran puisse commencer son POST explicite. */
export async function saveStockMutationIntent<K extends StockMutationKind>(intent: StoredStockMutationIntent<K>): Promise<void> {
    const bridge = desktopBridge(); if (bridge) await bridge.save(intent); else await saveBrowserIntent(intent);
}
export async function removeStockMutationIntent(scope: string, kind: StockMutationKind, key: string): Promise<void> {
    const bridge = desktopBridge(); if (bridge) await bridge.remove(scope, kind, key); else await removeBrowserIntent(scope, kind, key);
}
