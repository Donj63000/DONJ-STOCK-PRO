/** Je contrôle les trois ponts métier du preload : leurs méthodes restent figées, sans API Electron ni accès fichiers. */
import { beforeEach, describe, expect, it, vi } from "vitest";

const { expose, invoke } = vi.hoisted(() => ({ expose: vi.fn(), invoke: vi.fn() }));
vi.mock("electron", () => ({ contextBridge: { exposeInMainWorld: expose }, ipcRenderer: { invoke } }));

beforeEach(() => { vi.clearAllMocks(); vi.resetModules(); });
describe("preload sandbox des reprises de stock", () => {
  it("publie seulement les ponts attendus et transmet leurs arguments sur des canaux fixes", async () => {
    invoke.mockResolvedValue({ ok: true, value: null });
    await import("./preload.js");
    expect(expose).toHaveBeenCalledTimes(3);
    const published = expose.mock.calls as [string, Record<string, (...args: unknown[]) => Promise<unknown>>][];
    expect(published.map(([name]) => name)).toEqual(["rackProReceptionIntents", "rackProStockMutations", "rackProPalletDrafts"]);
    const [receptions, mutations, drafts] = [published[0]![1], published[1]![1], published[2]![1]];

    // Je vérifie toute la surface accessible à React pour détecter une méthode ou un accès système ajouté par erreur.
    for (const bridge of [receptions, mutations, drafts]) expect(Object.isFrozen(bridge)).toBe(true);
    expect(Object.keys(receptions)).toEqual(["load", "save", "remove"]);
    expect(Object.keys(mutations)).toEqual(["load", "save", "remove"]);
    expect(Object.keys(drafts)).toEqual(["load", "save", "remove", "importLegacy"]);

    await receptions.load!("scope"); await receptions.save!({ scope: "scope" }); await receptions.remove!("scope", "key");
    await mutations.load!("scope", "correction"); await mutations.save!({ scope: "scope", kind: "correction" }); await mutations.remove!("scope", "correction", "key");
    await drafts.load!("scope"); await drafts.save!("scope", 7, { productId: "product" }); await drafts.remove!("scope", 7); await drafts.importLegacy!({ scope: "legacy" });
    expect(invoke.mock.calls).toEqual([
      ["rackpro:reception:load", "scope"],
      ["rackpro:reception:save", { scope: "scope" }],
      ["rackpro:reception:remove", "scope", "key"],
      ["rackpro:mutation:load", "scope", "correction"],
      ["rackpro:mutation:save", { scope: "scope", kind: "correction" }],
      ["rackpro:mutation:remove", "scope", "correction", "key"],
      ["rackpro:draft:load", "scope"],
      ["rackpro:draft:save", "scope", 7, { productId: "product" }],
      ["rackpro:draft:remove", "scope", 7],
      ["rackpro:draft:import", { scope: "legacy" }],
    ]);

    // Une reprise ne doit jamais masquer une panne de stockage ni accepter un accusé IPC illisible.
    invoke.mockResolvedValue({ ok: false, error: "Impossible : disque indisponible." });
    for (const bridge of [receptions, mutations, drafts]) await expect(bridge.load!("scope", "correction")).rejects.toThrow("disque indisponible");
    invoke.mockResolvedValue(null);
    for (const bridge of [receptions, mutations, drafts]) await expect(bridge.load!("scope", "correction")).rejects.toThrow("invalide");
  });
});
