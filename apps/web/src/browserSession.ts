/**
 * Je mémorise uniquement l'intention de déconnexion du poste partagé, jamais un utilisateur ou un jeton.
 * Une panne réseau doit laisser le poste verrouillé après rechargement, jusqu'à une connexion explicite.
 */
import type { AuthSessionResponse, LoginRequest } from "@rack-stock-pro/contracts";
import { ApiClientError, clearSessionCredentials, getCurrentSession, login, logout } from "./apiClient";

export const browserLogoutStorageKey = "rsp.browser-logout.v1";
export interface BrowserLogoutIntent {
  readonly operationId: string;
  readonly status: "REVOCATION_PENDING" | "SIGNED_OUT";
}
let volatileIntent: BrowserLogoutIntent | null = null;
let volatileOnly = false;
let authQueue: Promise<unknown> = Promise.resolve();

/** Je relis l'intention à chaque action pour respecter également la déconnexion d'un autre onglet. */
export function readBrowserLogoutIntent(): BrowserLogoutIntent | null {
  try {
    const raw = window.localStorage.getItem(browserLogoutStorageKey);
    if (!raw) return volatileOnly ? volatileIntent : null;
    const value: unknown = JSON.parse(raw);
    if (typeof value === "object" && value !== null && "operationId" in value && "status" in value &&
      typeof value.operationId === "string" && (value.status === "REVOCATION_PENDING" || value.status === "SIGNED_OUT")) {
      return value as BrowserLogoutIntent;
    }
  } catch { /* Le verrou en mémoire reste actif si le navigateur refuse le stockage. */ }
  return volatileIntent;
}

/** Je verrouille avant le réseau et indique au composant si ce verrou peut survivre à un rechargement. */
export function lockBrowserSession(): { intent: BrowserLogoutIntent; durable: boolean } {
  clearSessionCredentials();
  const intent: BrowserLogoutIntent = { operationId: crypto.randomUUID(), status: "REVOCATION_PENDING" };
  volatileIntent = intent;
  try {
    window.localStorage.setItem(browserLogoutStorageKey, JSON.stringify(intent));
    volatileOnly = false;
    return { intent, durable: true };
  } catch {
    volatileOnly = true;
    return { intent, durable: false };
  }
}

/** Je sérialise connexion et révocation pour qu'une tentative retardée ne ferme jamais la nouvelle session. */
function withAuthLock<T>(action: () => Promise<T>): Promise<T> {
  const run = (): Promise<T> => navigator.locks
    ? navigator.locks.request("rsp-browser-auth", action)
    : action();
  const result = authQueue.then(run, run);
  authQueue = result.catch(() => undefined);
  return result;
}

/** Je révoque sans publier l'utilisateur relu ; le GET sert seulement à obtenir le CSRF du cookie HttpOnly. */
async function revokePendingIntent(): Promise<void> {
  const intent = readBrowserLogoutIntent();
  if (intent?.status !== "REVOCATION_PENDING") return;
  try {
    await getCurrentSession();
    await logout();
  } catch (error) {
    if (!(error instanceof ApiClientError) || error.status !== 401) {
      clearSessionCredentials();
      throw error;
    }
  }
  clearSessionCredentials();
  if (readBrowserLogoutIntent()?.operationId !== intent.operationId) return;
  volatileIntent = { ...intent, status: "SIGNED_OUT" };
  try { window.localStorage.setItem(browserLogoutStorageKey, JSON.stringify(volatileIntent)); }
  catch { /* Le composant a déjà signalé l'absence de stockage durable lors du verrouillage. */ }
}

/** Je retente uniquement au démarrage, au retour du réseau ou sur demande, sans boucle de polling. */
export function retryBrowserLogout(): Promise<void> {
  return withAuthLock(revokePendingIntent);
}

/** Je lève le verrou uniquement après une connexion explicite réussie et une ancienne révocation terminée. */
export function loginBrowserSession(request: LoginRequest): Promise<AuthSessionResponse> {
  return withAuthLock(async () => {
    await revokePendingIntent();
    // Je vérifie que l'ancien verrou peut être retiré avant de créer une nouvelle session serveur.
    // Sinon un ancien marqueur pourrait révoquer par erreur le nouvel utilisateur au retour du réseau.
    const previousIntent = readBrowserLogoutIntent();
    try {
      window.localStorage.removeItem(browserLogoutStorageKey);
      if (previousIntent) window.localStorage.setItem(browserLogoutStorageKey, JSON.stringify(previousIntent));
    } catch {
      throw new Error("Impossible : le navigateur refuse de mettre à jour le verrou de session. Débloquez le stockage de ce site avant de vous connecter.");
    }
    const session = await login(request);
    if (readBrowserLogoutIntent()?.operationId !== previousIntent?.operationId) {
      await logout();
      throw new Error("Poste verrouillé depuis un autre onglet pendant la connexion. La nouvelle session a été fermée.");
    }
    try {
      window.localStorage.removeItem(browserLogoutStorageKey);
    } catch {
      // Une modification des droits de stockage pendant le réseau ne doit pas publier une session non maîtrisée.
      await logout();
      throw new Error("Impossible : le verrou de session n'a pas pu être levé. La nouvelle session a été fermée.");
    }
    volatileIntent = null;
    volatileOnly = false;
    return session;
  });
}
