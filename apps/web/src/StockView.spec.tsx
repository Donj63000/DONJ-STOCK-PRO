/** Je protège la recherche complète, les droits et l'ouverture volontaire des fiches sur mobile, sans écrire de stock. */
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ListPalletsResponse, StockPalletSummary } from "@rack-stock-pro/contracts";
import * as api from "./apiClient";
import { StockView } from "./StockView";
import type { UiCapabilities } from "./uiCapabilities";

vi.mock("./apiClient", () => ({ listPallets: vi.fn(), listRacks: vi.fn() }));
vi.mock("./catalogueApi", async () => {
  const fixtures = await import("./catalogueTestFixtures");
  return { listCatalogueEntries: fixtures.testListCatalogueEntries, listProducts: fixtures.testListProducts };
});
vi.mock("./PalletCharacteristicSelector", () => ({ PalletCharacteristicSelector: ({ selectedIds, onChange }: {
  selectedIds: string[]; onChange: (ids: string[]) => void;
}) => <label className="field">Caractéristiques<input aria-label="Caractéristique test" type="checkbox" checked={selectedIds.length > 0}
  onChange={event => onChange(event.target.checked ? ["tag"] : [])} /></label> }));

let root: Root;
let container: HTMLDivElement;
const pallet: StockPalletSummary = { id: "palette", code: "PAL-2026-000001", status: "IN_STOCK", productReference: null, productName: null,
  productId: null, familyId: null, familyLabel: null, formatId: null, formatLabel: null, batchLotNumber: null, dlc: null,
  storageCategoryId: null, storageCategoryLabel: null, palletSupportId: "support", palletSupportLabel: "Support", palletCharacteristics: [],
  grossWeightKg: "100", netWeightKg: null, items: [], isMixed: false, currentLocationCode: "SITE-ZONE-A1-01-N1-P01", aisle: "A1",
  bay: 1, level: 1, depth: 1, lastMovementType: null, lastMovementAt: null, createdAt: "2026-01-01", updatedAt: "2026-01-01" };

beforeEach(() => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  container = document.createElement("div"); document.body.appendChild(container); root = createRoot(container);
  vi.mocked(api.listRacks).mockResolvedValue({ racks: [], total: 0 });
  vi.mocked(api.listPallets).mockImplementation(query => Promise.resolve({ items: [pallet], total: 41, page: query.page ?? 1, pageSize: 20 }));
});
afterEach(async () => {
  await act(async () => { root.unmount(); await Promise.resolve(); }); container.remove(); vi.resetAllMocks(); vi.unstubAllGlobals();
});
async function render(capabilities: Partial<UiCapabilities> = {}, onCreatePallet = vi.fn()): Promise<void> {
  await act(async () => { root.render(<StockView capabilities={capabilities} onCreatePallet={onCreatePallet}
    onMovePallet={vi.fn()} onViewRackMap={vi.fn()} />); await Promise.resolve(); });
}
async function change(label: string, value: string): Promise<void> {
  const input = container.querySelector<HTMLInputElement | HTMLSelectElement>(`[aria-label="${label}"]`);
  if (!input) throw new Error(`Champ absent : ${label}`);
  await act(async () => {
    const prototype = input instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(prototype, "value")?.set?.call(input, value);
    input.dispatchEvent(new Event(input instanceof HTMLSelectElement ? "change" : "input", { bubbles: true })); await Promise.resolve();
  });
}
async function click(text: string): Promise<void> {
  const button = [...container.querySelectorAll("button")].find(value => value.textContent?.trim() === text);
  if (!button) throw new Error(`Bouton absent : ${text}`);
  await act(async () => { button.click(); await Promise.resolve(); });
}

describe("consultation stock", () => {
  /** Les commandes de lecture doivent rester accessibles sans déplier le catalogue,
   * et la fiche montre l'adresse avant les renseignements secondaires. */
  it("réunit recherche et statut au-dessus de la liste sans exposer de déplacement au lecteur", async () => {
    await render();
    const quick = container.querySelector(".stock-quick-filters");
    expect(quick?.querySelector('[aria-label="Recherche stock"]')).not.toBeNull();
    expect(quick?.querySelector('[aria-label="Filtre statut"]')).not.toBeNull();
    expect(container.querySelector<HTMLDetailsElement>(".stock-advanced-filters")?.open).toBe(false);
    const detail = container.querySelector('[aria-label="Detail palette"]');
    expect(detail?.textContent).toContain(pallet.currentLocationCode);
    expect(container.querySelector(".stock-row-product")?.textContent).toBe("Produit non renseigné");
    expect(detail?.querySelector(".stock-detail-list")?.textContent).not.toContain(pallet.currentLocationCode);
    expect(container.querySelector('[aria-label^="Preparer le mouvement"]')).toBeNull();
  });
  /** Le transit garde son document, même en l'absence de position physique confirmée. */
  it("affiche et filtre le transit avec son transfert", async () => {
    vi.mocked(api.listPallets).mockResolvedValue({ items: [{ ...pallet, status: "IN_TRANSIT", currentLocationCode: null, aisle: null, bay: null, level: null, depth: null, transferCode: "TRF-2026-000001", transferState: "IN_TRANSIT" }], total: 1, page: 1, pageSize: 20 });
    await render();
    expect(container.querySelector(".stock-row")?.textContent).toContain("TRF-2026-000001 : en transit, aucune position confirmée");
    expect(container.querySelector('[aria-label="Detail palette"]')?.textContent).toContain("TRF-2026-000001");
    await change("Filtre statut", "IN_TRANSIT");
    expect(api.listPallets).toHaveBeenLastCalledWith(expect.objectContaining({ status: "IN_TRANSIT" }));
  });
  /** Le statut physique IN_STOCK ne masque pas un contrôle encore attendu au quai ; la liste et la fiche le disent. */
  it("affiche l'état de réception dans la carte et dans la fiche", async () => {
    vi.mocked(api.listPallets).mockResolvedValue({ items: [{ ...pallet, receiptState: "WAITING_CHECK", locationKind: "RECEIVING_DOCK" }], total: 1, page: 1, pageSize: 20 });
    await render();
    expect(container.querySelector(".stock-row")?.textContent).toContain("Réception : contrôle et mesures attendus");
    expect(container.querySelector('[aria-label="Detail palette"]')?.textContent).toContain("Réception : contrôle et mesures attendus");
  });
  /** Je relis une recherche existante : le cariste garde sa page et la fiche qu'il est en train de vérifier. */
  it("actualise les mêmes critères et garde page et palette sélectionnée", async () => {
    const other = { ...pallet, id: "autre", code: "PAL-2026-000002" };
    vi.mocked(api.listPallets).mockImplementation(query => Promise.resolve({ items: [pallet, other], total: 41, page: query.page ?? 1, pageSize: 20 }));
    await render(); await change("Filtre statut", "IN_STOCK"); await change("Filtre numero de lot", "LOT-RECEPTION");
    await click("Page suivante");
    await act(async () => { container.querySelector<HTMLButtonElement>(`[aria-label="Selectionner ${other.code}"]`)?.click(); await Promise.resolve(); });
    const beforeRefresh = vi.mocked(api.listPallets).mock.calls.at(-1)?.[0];
    await click("Actualiser le stock");
    expect(api.listPallets).toHaveBeenLastCalledWith(beforeRefresh);
    expect(beforeRefresh).toEqual({ scopeMode: "ALL_SITES", status: "IN_STOCK", lotNumber: "LOT-RECEPTION", page: 2, pageSize: 20 });
    expect(container.querySelector('[aria-label="Detail palette"] h2')?.textContent).toBe(other.code);
  });

  /** Une panne de consultation ne change ni les critères, ni la page, ni la dernière fiche connue. */
  it("réessaie après une erreur de lecture sans effacer la sélection ou les filtres", async () => {
    await render(); await change("Filtre statut", "IN_STOCK"); await click("Page suivante");
    vi.mocked(api.listPallets).mockRejectedValueOnce(new Error("Lecture temporairement indisponible"));
    await click("Actualiser le stock");
    expect(container.querySelector('[aria-label="Detail palette"] h2')?.textContent).toBe(pallet.code);
    expect(container.querySelector<HTMLSelectElement>('[aria-label="Filtre statut"]')?.value).toBe("IN_STOCK");
    await click("Réessayer la consultation");
    expect(api.listPallets).toHaveBeenLastCalledWith({ scopeMode: "ALL_SITES", status: "IN_STOCK", page: 2, pageSize: 20 });
    expect(container.querySelector(".stock-error-message")).toBeNull();
  });

  /** Je fais arriver un ancien rafraîchissement après une nouvelle recherche : il ne doit pas écraser les résultats récents. */
  it("ignore une actualisation tardive après un changement de filtre", async () => {
    await render();
    let finish: (response: ListPalletsResponse) => void = () => undefined;
    vi.mocked(api.listPallets).mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    await click("Actualiser le stock");
    expect(container.querySelector<HTMLButtonElement>(".stock-refresh-actions button")?.disabled).toBe(true);
    vi.mocked(api.listPallets).mockResolvedValue({ items: [], total: 0, page: 1, pageSize: 20 });
    await change("Filtre statut", "QUARANTINE");
    await act(async () => { finish({ items: [pallet], total: 41, page: 1, pageSize: 20 }); await Promise.resolve(); });
    expect(container.textContent).toContain("Aucune palette trouvée");
    expect(container.querySelectorAll(".stock-row")).toHaveLength(0);
    expect(container.querySelector<HTMLSelectElement>('[aria-label="Filtre statut"]')?.value).toBe("QUARANTINE");
  });

  /** Les filtres numériques à zéro et la composition simple sont des critères valides, pas des champs vides. */
  it("résume les libellés réels et retire un critère sans perdre false, zéro ou les dates", async () => {
    await render();
    await change("Filtre Famille", "CARTON"); await change("Filtre Produit", "product-default");
    await change("Filtre poids brut minimum", "0"); await change("Filtre palette simple ou mixte", "false");
    await change("Filtre DLC minimale", "2026-02-01"); await change("Filtre DLC maximale", "2026-12-31");
    const summary = container.querySelector('[aria-label="Filtres de stock actifs"]');
    expect(summary?.textContent).toContain("Famille : Carton");
    expect(summary?.textContent).toContain("REFERENCE-LIBRE");
    expect(summary?.textContent).toContain("Poids brut minimum : 0 kg");
    expect(summary?.textContent).toContain("Composition : Palettes simples");
    expect(summary?.textContent).toContain("01/02/2026");
    await act(async () => { container.querySelector<HTMLButtonElement>('[aria-label="Retirer le filtre Famille"]')?.click(); await Promise.resolve(); });
    expect(api.listPallets).toHaveBeenLastCalledWith({ scopeMode: "ALL_SITES", productId: "product-default", grossWeightMinKg: "0", isMixed: false,
      dlcFrom: "2026-02-01", dlcTo: "2026-12-31", page: 1, pageSize: 20 });
    expect(summary?.textContent).not.toContain("Famille : Carton");
  });

  it("garde deux filtres visibles, les dix-sept avancés et la pagination serveur", async () => {
    await render();
    expect(container.querySelectorAll(".stock-filters-panel > .stock-filter-grid input, .stock-filters-panel > .stock-filter-grid select")).toHaveLength(2);
    expect(container.querySelector<HTMLDetailsElement>(".stock-advanced-filters")?.open).toBe(false);
    expect(container.querySelectorAll(".stock-advanced-filter-grid .field")).toHaveLength(17);
    await click("Page suivante");
    expect(api.listPallets).toHaveBeenLastCalledWith({ scopeMode: "ALL_SITES", page: 2, pageSize: 20 });
    await change("Filtre numero de lot", "LOT-1");
    expect(api.listPallets).toHaveBeenLastCalledWith({ scopeMode: "ALL_SITES", lotNumber: "LOT-1", page: 1, pageSize: 20 });
    expect(container.querySelector("summary")?.textContent).toContain("1 actif(s)");
    await click("Reinitialiser");
    expect(api.listPallets).toHaveBeenLastCalledWith({ scopeMode: "ALL_SITES", page: 1, pageSize: 20 });
  });

  it("transmet les dix-neuf critères sans perdre les nombres, dates ou caractéristiques", async () => {
    await render();
    const fields = [["Recherche stock", "PAL"], ["Filtre statut", "IN_STOCK"], ["Filtre Produit", "product-default"],
      ["Filtre Famille", "CARTON"], ["Filtre Format", "PLAQUES"], ["Filtre Catégorie de stockage", "FRAGILE"], ["Filtre Support palette", "EPAL_1_EURO"],
      ["Filtre numero de lot", "LOT"], ["Filtre DLC minimale", "2026-01-01"], ["Filtre DLC maximale", "2026-12-31"],
      ["Filtre poids brut minimum", "1"], ["Filtre poids brut maximum", "200"], ["Filtre poids net minimum", "1"], ["Filtre poids net maximum", "150"],
      ["Filtre hauteur minimum", "1"], ["Filtre hauteur maximum", "2000"], ["Filtre palette simple ou mixte", "true"], ["Filtre rack", "A1"]];
    for (const [label, value] of fields) if (label && value) await change(label, value);
    await act(async () => { container.querySelector<HTMLInputElement>('[aria-label="Caractéristique test"]')?.click(); await new Promise(resolve => setTimeout(resolve, 320)); });
    expect(api.listPallets).toHaveBeenLastCalledWith({ scopeMode: "ALL_SITES", q: "PAL", status: "IN_STOCK", productId: "product-default", familyId: "CARTON", formatId: "PLAQUES",
      storageCategoryId: "FRAGILE", palletSupportId: "EPAL_1_EURO", palletCharacteristicIds: ["tag"], lotNumber: "LOT", dlcFrom: "2026-01-01", dlcTo: "2026-12-31",
      grossWeightMinKg: "1", grossWeightMaxKg: "200", netWeightMinKg: "1", netWeightMaxKg: "150", heightMinMm: 1, heightMaxMm: 2000, isMixed: true,
      aisle: "A1", page: 1, pageSize: 20 });
    expect(container.querySelector("summary")?.textContent).toContain("17 actif(s)");
  });

  it("distingue le démarrage vide d'une recherche sans résultat et conditionne la première création", async () => {
    vi.mocked(api.listPallets).mockResolvedValue({ items: [], total: 0, page: 1, pageSize: 20 });
    const create = vi.fn();
    await render({}, create);
    expect(container.textContent).toContain("Votre stock est vide");
    expect(container.textContent).not.toContain("Ajouter ma première palette");
    await render({ canCreatePallet: true }, create); await click("Ajouter ma première palette"); expect(create).toHaveBeenCalledOnce();
    await change("Filtre statut", "BLOCKED");
    expect(container.textContent).toContain("Aucune palette trouvée");
    expect(container.textContent).not.toContain("Ajouter ma première palette");
    await click("Effacer les filtres"); expect(container.textContent).toContain("Votre stock est vide");
  });

  it("ouvre une fiche automatiquement sur PC et cache le déplacement sans autorisation", async () => {
    await render();
    expect(container.querySelector('[aria-label="Detail palette"] h2')?.textContent).toBe(pallet.code);
    expect(container.querySelector('[aria-label^="Preparer le mouvement"]')).toBeNull();
    await render({ canMovePallet: true });
    expect(container.querySelectorAll('[aria-label^="Preparer le mouvement"]')).toHaveLength(2);
  });

  it("attend le choix explicite sur mobile et revient à la liste sans sélection cachée", async () => {
    vi.stubGlobal("matchMedia", () => ({ matches: true, addEventListener: vi.fn(), removeEventListener: vi.fn() }));
    await render();
    expect(container.querySelector('[aria-label="Detail palette"] h2')?.textContent).toBe("Aucune palette sélectionnée");
    await act(async () => { container.querySelector<HTMLButtonElement>(`[aria-label="Selectionner ${pallet.code}"]`)?.click(); await Promise.resolve(); });
    expect(container.querySelector(".stock-mobile-detail-open")).not.toBeNull();
    expect(container.querySelector('[aria-label="Detail palette"] h2')?.textContent).toBe(pallet.code);
    expect(document.activeElement).toBe(container.querySelector('[aria-label="Detail palette"] h2'));
    await click("Retour à la liste");
    expect(container.querySelector(".stock-mobile-detail-open")).toBeNull();
    expect(container.querySelector('[aria-label="Detail palette"] h2')?.textContent).toBe("Aucune palette sélectionnée");
    expect(document.activeElement).toBe(container.querySelector(`[aria-label="Selectionner ${pallet.code}"]`));
  });
});
