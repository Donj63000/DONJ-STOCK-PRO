/**
 * Je limite le pont Windows aux trois gestes de reprise d'une réception.
 * Seule la fenêtre principale, depuis l'origine locale exacte et sa frame principale,
 * peut appeler le stockage ; une iframe ou une navigation étrangère ne reçoit aucun accès disque.
 */
import type { IpcMain, IpcMainInvokeEvent, WebContents } from "electron";
import type { ReceptionIntentStore } from "./reception-intent-store";
import type { RecoveryScopeAuthorizer } from "./recovery-ipc";

export const receptionChannels = { load: "rackpro:reception:load", save: "rackpro:reception:save", remove: "rackpro:reception:remove" } as const;

/** Je contrôle l'émetteur à chaque appel, même si les navigations sont déjà filtrées ailleurs. */
export function isTrustedReceptionSender(event: IpcMainInvokeEvent, contents: WebContents, applicationUrl: string): boolean {
  try {
    return event.sender === contents && event.senderFrame === contents.mainFrame &&
      new URL(event.senderFrame.url).origin === applicationUrl && new URL(contents.getURL()).origin === applicationUrl;
  } catch { return false; }
}

/** Un blocage de migration reste une erreur explicite ; il n'est jamais converti en liste vide. */
export function registerReceptionIntentIpc(ipc: IpcMain, contents: WebContents, applicationUrl: string,
  store: ReceptionIntentStore, migrationFailure: string | null, authorize?: RecoveryScopeAuthorizer): void {
  const register = (channel: string, count: number, operation: (...args: unknown[]) => Promise<unknown>): void => {
    ipc.handle(channel, async (event: IpcMainInvokeEvent, ...args: unknown[]) => {
      try {
        if (!isTrustedReceptionSender(event, contents, applicationUrl) || args.length !== count) throw new Error("Impossible : cet appel au stockage des réceptions n'est pas autorisé.");
        if (migrationFailure) throw new Error(migrationFailure);
        // La fenêtre peut changer d'opérateur : le main relit sa session avant chaque accès natif.
        const scope = channel === receptionChannels.save && args[0] && typeof args[0] === "object" && "scope" in args[0] ? args[0].scope : args[0];
        if (authorize) await authorize(scope);
        if (!isTrustedReceptionSender(event, contents, applicationUrl)) throw new Error("Impossible : la fenêtre autorisée a changé.");
        return { ok: true, value: await operation(...args) };
      } catch (error) {
        const message = error instanceof Error && error.message.startsWith("Impossible :") ? error.message
          : "Impossible : le stockage Windows des réceptions est indisponible. Faites vérifier le dossier de données.";
        return { ok: false, error: message };
      }
    });
  };
  register(receptionChannels.load, 1, scope => store.load(scope));
  register(receptionChannels.save, 1, intent => store.save(intent));
  register(receptionChannels.remove, 2, (scope, key) => store.remove(scope, key));
}
