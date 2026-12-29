/**
 * Je n'ouvre le stockage qu'à la fenêtre principale, son origine exacte et sa session serveur
 * encore valide. L'installation et l'opérateur sont relus dans l'API locale, jamais choisis
 * par les arguments IPC ; aucun cookie, chemin disque ni canal libre n'est publié à React.
 */
import type { IpcMain, IpcMainInvokeEvent, WebContents } from "electron";
import { isTrustedReceptionSender } from "./reception-intent-ipc";
import { validateRecoveryScope } from "./recovery-validation";
import type { PalletDraftStore, StockMutationIntentStore } from "./stock-recovery-store";

export const mutationChannels = { load: "rackpro:mutation:load", save: "rackpro:mutation:save", remove: "rackpro:mutation:remove" } as const;
export const draftChannels = { load: "rackpro:draft:load", save: "rackpro:draft:save", remove: "rackpro:draft:remove", importLegacy: "rackpro:draft:import" } as const;
export type RecoveryScopeAuthorizer = (scope: unknown) => Promise<void>;

/** Les lectures utilisent la session Chromium et des URL fixes ; une déconnexion coupe aussi le pont disque. */
export function createRecoveryScopeAuthorizer(contents: WebContents, applicationUrl: string): RecoveryScopeAuthorizer {
  return async scope => {
    validateRecoveryScope(scope);
    const read = async (path: "/auth/session" | "/installation"): Promise<unknown> => {
      const response = await contents.session.fetch(`${applicationUrl}${path}`, { method: "GET", credentials: "include", redirect: "error", headers: { Accept: "application/json" }, signal: AbortSignal.timeout(10_000) });
      if (!response.ok) throw new Error("Impossible : reconnectez cet opérateur avant d'accéder aux preuves locales.");
      const raw = await response.text(); if (raw.length > 256_000) throw new Error("Impossible : la réponse d'identité locale est invalide.");
      return JSON.parse(raw) as unknown;
    };
    const [session, installation] = await Promise.all([read("/auth/session"), read("/installation")]);
    if (!session || typeof session !== "object" || !("user" in session) || !session.user || typeof session.user !== "object" || !("id" in session.user)
        || !installation || typeof installation !== "object" || !("instanceId" in installation)
        || scope.split(":").slice(0, 2).join(":") !== `${String(installation.instanceId)}:${String(session.user.id)}`) throw new Error("Impossible : ces preuves appartiennent à une autre installation ou à un autre opérateur.");
  };
}

/** Je répète le contrôle de frame après l'attente réseau pour fermer la course avec une navigation. */
export function registerRecoveryIpc(ipc: IpcMain, contents: WebContents, applicationUrl: string,
  mutations: StockMutationIntentStore, drafts: PalletDraftStore, migrationFailure: string | null,
  authorize: RecoveryScopeAuthorizer): void {
  const register = (channel: string, count: number, scopeOf: (args: unknown[]) => unknown, operation: (...args: unknown[]) => Promise<unknown>): void => {
    ipc.handle(channel, async (event: IpcMainInvokeEvent, ...args: unknown[]) => {
      try {
        if (!isTrustedReceptionSender(event, contents, applicationUrl) || args.length !== count) throw new Error("Impossible : cet appel au stockage de reprise n'est pas autorisé.");
        if (migrationFailure) throw new Error(migrationFailure);
        await authorize(scopeOf(args));
        if (!isTrustedReceptionSender(event, contents, applicationUrl)) throw new Error("Impossible : la fenêtre autorisée a changé pendant la lecture.");
        return { ok: true, value: await operation(...args) };
      } catch (error) { return { ok: false, error: error instanceof Error && error.message.startsWith("Impossible :") ? error.message : "Impossible : le stockage Windows de reprise est indisponible. Conservez le dossier de données." }; }
    });
  };
  const first = (args: unknown[]) => args[0];
  const objectScope = (args: unknown[]) => args[0] && typeof args[0] === "object" && "scope" in args[0] ? args[0].scope : undefined;
  register(mutationChannels.load, 2, first, (scope, kind) => mutations.load(scope, kind));
  register(mutationChannels.save, 1, objectScope, intent => mutations.save(intent));
  register(mutationChannels.remove, 3, first, (scope, kind, key) => mutations.remove(scope, kind, key));
  register(draftChannels.load, 1, first, scope => drafts.load(scope));
  register(draftChannels.save, 3, first, (scope, revision, data) => drafts.save(scope, revision, data));
  register(draftChannels.remove, 2, first, (scope, revision) => drafts.remove(scope, revision));
  register(draftChannels.importLegacy, 1, objectScope, draft => drafts.importLegacy(draft));
}
