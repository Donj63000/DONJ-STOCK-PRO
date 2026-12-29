/**
 * Je donne à React uniquement charger, enregistrer et retirer une réception.
 * Ce preload reste autonome pour le sandbox Electron : aucun require local, chemin disque,
 * canal libre ou ipcRenderer n'est exposé à la page métier.
 */
import { contextBridge, ipcRenderer } from "electron";

/** Le résultat IPC contient seulement des données ; les erreurs du disque doivent rester visibles. */
async function invoke(channel: string, ...args: unknown[]): Promise<unknown> {
  const response: unknown = await ipcRenderer.invoke(channel, ...args);
  if (!response || typeof response !== "object" || !("ok" in response)) throw new Error("Impossible : réponse du stockage Windows invalide.");
  if (response.ok !== true) throw new Error("error" in response && typeof response.error === "string" ? response.error : "Impossible : stockage Windows indisponible.");
  return "value" in response ? response.value : undefined;
}

contextBridge.exposeInMainWorld("rackProReceptionIntents", Object.freeze({
  load: (scope: string) => invoke("rackpro:reception:load", scope),
  save: (intent: unknown) => invoke("rackpro:reception:save", intent),
  remove: (scope: string, key: string) => invoke("rackpro:reception:remove", scope, key),
}));

// Chaque méthode reste liée à un canal fixe ; les pages ne reçoivent ni ipcRenderer ni accès au système de fichiers.
contextBridge.exposeInMainWorld("rackProStockMutations", Object.freeze({
  load: (scope: string, kind: string) => invoke("rackpro:mutation:load", scope, kind),
  save: (intent: unknown) => invoke("rackpro:mutation:save", intent),
  remove: (scope: string, kind: string, key: string) => invoke("rackpro:mutation:remove", scope, kind, key),
}));
contextBridge.exposeInMainWorld("rackProPalletDrafts", Object.freeze({
  load: (scope: string) => invoke("rackpro:draft:load", scope),
  save: (scope: string, revision: number, data: unknown) => invoke("rackpro:draft:save", scope, revision, data),
  remove: (scope: string, revision: number) => invoke("rackpro:draft:remove", scope, revision),
  importLegacy: (draft: unknown) => invoke("rackpro:draft:import", draft),
}));
