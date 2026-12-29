/** Je teste le contrôle de chaque appel IPC afin qu'une page étrangère ou une iframe n'accède jamais au disque. */
import type { IpcMain, IpcMainInvokeEvent, WebContents } from "electron";
import { describe, expect, it, vi } from "vitest";
import { isTrustedReceptionSender, receptionChannels, registerReceptionIntentIpc } from "./reception-intent-ipc";
import { ReceptionIntentStore } from "./reception-intent-store";

/** Je représente la fenêtre et ses frames sans démarrer Electron : le test vise l'autorisation du pont. */
function sender() {
  const mainFrame = { url: "http://127.0.0.1:4455/stock" };
  const contents = { mainFrame, getURL: () => mainFrame.url } as unknown as WebContents;
  const event = { sender: contents, senderFrame: mainFrame } as unknown as IpcMainInvokeEvent;
  return { contents, event, mainFrame };
}

describe("pont des intentions Windows", () => {
  it("accepte seulement la frame principale de la fenêtre attendue et l'origine exacte", () => {
    const { contents, event, mainFrame } = sender();
    expect(isTrustedReceptionSender(event, contents, "http://127.0.0.1:4455")).toBe(true);
    expect(isTrustedReceptionSender({ ...event, sender: {} } as IpcMainInvokeEvent, contents, "http://127.0.0.1:4455")).toBe(false);
    expect(isTrustedReceptionSender({ ...event, senderFrame: { url: mainFrame.url } } as IpcMainInvokeEvent, contents, "http://127.0.0.1:4455")).toBe(false);
    for (const url of ["http://127.0.0.1:4456/", "https://evil.example/", "data:text/html,test", "http://127.0.0.1:4455@evil.example/"]) {
      mainFrame.url = url;
      expect(isTrustedReceptionSender(event, contents, "http://127.0.0.1:4455")).toBe(false);
    }
  });

  it("n'expose que trois opérations et refuse arguments inattendus, portée invalide et migration incomplète", async () => {
    const { contents, event } = sender();
    const handlers = new Map<string, (event: IpcMainInvokeEvent, ...args: unknown[]) => Promise<unknown>>();
    const ipc = { handle: (channel: string, handler: (event: IpcMainInvokeEvent, ...args: unknown[]) => Promise<unknown>) => handlers.set(channel, handler) } as unknown as IpcMain;
    const store = new ReceptionIntentStore("unused-test-file"); const read = vi.spyOn(store, "load");
    registerReceptionIntentIpc(ipc, contents, "http://127.0.0.1:4455", store, null);
    expect([...handlers.keys()]).toEqual(Object.values(receptionChannels));
    const load = handlers.get(receptionChannels.load)!;
    const invalidScope = await load(event, "../file") as { ok: boolean; error: string };
    expect(invalidScope.ok).toBe(false); expect(invalidScope.error).toContain("invalide");
    const extraArgument = await load(event, "scope", "extra") as { ok: boolean; error: string };
    expect(extraArgument.ok).toBe(false); expect(extraArgument.error).toContain("pas autorisé");
    expect(await load({ ...event, sender: {} } as IpcMainInvokeEvent, "scope")).toMatchObject({ ok: false });
    const count = read.mock.calls.length;
    registerReceptionIntentIpc(ipc, contents, "http://127.0.0.1:4455", store, "Impossible : anciennes réceptions à rapprocher.");
    expect(await handlers.get(receptionChannels.load)!(event, "scope")).toEqual({ ok: false, error: "Impossible : anciennes réceptions à rapprocher." });
    expect(read).toHaveBeenCalledTimes(count);
  });
});
