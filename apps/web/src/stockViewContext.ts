/** Je garde seulement les critères et la position de lecture en mémoire, séparés par installation et opérateur. */
const contexts = new Map<string, unknown>();

/** Aucun stock ni droit n'est conservé ici ; le retour à la liste déclenche toujours sa lecture serveur. */
export function readStockViewContext<T>(key: string | undefined): T | null {
  return key ? (contexts.get(key) as T | undefined) ?? null : null;
}
export function saveStockViewContext<T>(key: string | undefined, value: T): void {
  if (!key) return;
  if (!contexts.has(key) && contexts.size >= 10) contexts.delete(contexts.keys().next().value!);
  contexts.set(key, value);
}

/** La déconnexion retire les préférences de travail pour ne pas les montrer au compte suivant. */
export function clearStockViewContexts(): void { contexts.clear(); }
