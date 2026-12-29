/** Je vérifie que la carte d'aide au déplacement conserve un seul contexte et suit une destination complète d'un autre site. */
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MovePalletView } from "./MovePalletView";
import { RackMapContextProvider } from "./rackMapContext";
vi.mock("./RackMapCanvas", () => ({ RackMapCanvas: () => <div aria-label="Canvas déplacement" /> }));
let root: Root;
let container: HTMLDivElement;
let fetchMock: ReturnType<typeof vi.fn<typeof fetch>>;
beforeEach(() => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  container = document.createElement("div"); document.body.appendChild(container); root = createRoot(container);
  fetchMock = vi.fn<typeof fetch>().mockResolvedValue(new Response(JSON.stringify({ locations: [], options: { aisles: [] }, stats: {}, generatedAt: "2026-01-01" }), { status: 200 }));
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(async () => { await act(async () => { root.unmount(); await Promise.resolve(); }); container.remove(); vi.unstubAllGlobals(); });
async function render(): Promise<void> {
  await act(async () => {
    root.render(<RackMapContextProvider installation={{ companyName: "Entreprise", version: 1, sites: [
      { id: "a", code: "SITE", name: "Site", zones: [{ id: "za", code: "ZONE", name: "Zone" }] },
      { id: "b", code: "DEPOT", name: "Dépôt", zones: [{ id: "zb", code: "ZONE", name: "Zone" }] },
    ] }} preferredContext={{ siteCode: "SITE", zoneCode: "ZONE" }} onContextChange={() => undefined}><MovePalletView capabilities={{ canMovePallet: true }} /></RackMapContextProvider>);
    await Promise.resolve();
  });
}
async function loadMap(): Promise<void> {
  await act(async () => { [...container.querySelectorAll("button")].find(button => button.textContent?.includes("Charger carte 3D"))?.click(); await Promise.resolve(); });
}
describe("contexte carte de déplacement", () => {
  /** Le guidage laisse la carte consultable mais interdit la confirmation
   * tant que le serveur n'a pas fourni l'identité de la palette. */
  it("commence par la palette, avec carte et périmètre réunis et confirmation inactive", async () => {
    await render();
    const progress = container.querySelector('[aria-label="Étapes du déplacement"]');
    expect(progress?.querySelectorAll("li")).toHaveLength(3);
    expect(progress?.querySelector('[aria-current="step"]')?.textContent).toContain("Palette");
    const map = container.querySelector('[aria-label="Selection carte racks"]');
    expect(map?.querySelector('[aria-label="Site et zone destination"]')).not.toBeNull();
    expect(map?.textContent).toContain("Charger carte 3D");
    const confirm = [...container.querySelectorAll("button")].find(button => button.textContent?.trim() === "Confirmer le mouvement");
    expect(confirm?.disabled).toBe(true);
    expect(fetchMock).not.toHaveBeenCalled();
  });
  it("borne la carte au contexte préféré", async () => {
    await render(); await loadMap();
    expect(fetchMock.mock.calls[0]?.[0]).toBe("http://127.0.0.1:3000/storage-locations/rack-map?siteCode=SITE&zoneCode=ZONE");
  });
  /** Une case vide peut rester inaccessible si une autre palette gêne le passage. */
  it("explique quel obstacle empêche de choisir une case libre dans la carte", async () => {
    const code = "SITE-ZONE-A1-01-N1-P02";
    fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({
      locations: [{
        id: "cible", code, siteCode: "SITE", zoneCode: "ZONE", aisle: "A1", bay: 1, level: 1, depth: 2,
        status: "AVAILABLE", rackStatus: "AVAILABLE", rackAccessMode: "SINGLE_SIDE_LIFO", pallet: null,
        isAccessible: false, isPathClear: false, blockedByPalletCodes: ["PAL-2026-001234"],
      }], options: { aisles: ["A1"] }, stats: {}, generatedAt: "2026-01-01",
    }), { status: 200 }));
    await render();
    await act(async () => {
      const input = container.querySelector<HTMLInputElement>('[aria-label="Emplacement destination mouvement"]');
      if (!input) throw new Error("Destination absente");
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(input, code);
      input.dispatchEvent(new Event("input", { bubbles: true }));
      await Promise.resolve();
    });
    await loadMap();
    const panel = container.querySelector('[aria-label="Emplacement selectionne"]');
    expect(panel?.textContent).toContain("Passage bloqué par PAL-2026-001234");
    expect(panel?.querySelector("button")?.disabled).toBe(true);
  });
  it("donne priorité à la destination complète sur le contexte préféré", async () => {
    await render();
    await act(async () => {
      const input = container.querySelector<HTMLInputElement>('[aria-label="Emplacement destination mouvement"]');
      if (!input) throw new Error("Destination absente");
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(input, "DEPOT-ZONE-A1-01-N1-P01");
      input.dispatchEvent(new Event("input", { bubbles: true }));
      await Promise.resolve();
    });
    await loadMap();
    // Toute la file est demandée pour conserver les obstacles, sans dépendre du premier secteur.
    expect(fetchMock.mock.calls[0]?.[0]).toBe("http://127.0.0.1:3000/storage-locations/rack-map?siteCode=DEPOT&zoneCode=ZONE&aisle=A1&bay=1");
    expect(container.querySelector<HTMLSelectElement>('[aria-label="Site et zone destination"]')?.value).toBe("DEPOT::ZONE");
  });
});
