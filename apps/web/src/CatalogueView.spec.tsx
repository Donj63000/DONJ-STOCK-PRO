/**
 * Je verifie la gestion d'un catalogue vide ou personnalise avec les droits et les motifs attendus.
 * Les mutations simulees permettent de prouver qu'aucun produit n'est invente dans le navigateur.
 */
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CatalogueView } from "./CatalogueView";
import * as api from "./catalogueApi";
import { testCatalogueEntries, testCatalogueProducts } from "./catalogueTestFixtures";

vi.mock("./catalogueApi", () => ({ listCatalogueEntries: vi.fn(), listProducts: vi.fn(), createCatalogueEntry: vi.fn(), updateCatalogueEntry: vi.fn(), archiveCatalogueEntry: vi.fn(), restoreCatalogueEntry: vi.fn(), createProduct: vi.fn(), updateProduct: vi.fn(), archiveProduct: vi.fn(), restoreProduct: vi.fn() }));
let root: Root;
let container: HTMLDivElement;
beforeEach(() => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  container = document.createElement("div"); document.body.append(container); root = createRoot(container);
  vi.mocked(api.listProducts).mockResolvedValue({ items: [], total: 0, page: 1, pageSize: 20 });
  vi.mocked(api.listCatalogueEntries).mockImplementation((query = {}) => {
    const items = testCatalogueEntries.filter((entry) => !query.kind || entry.kind === query.kind);
    return Promise.resolve({ items, total: items.length, page: 1, pageSize: query.pageSize ?? 20 });
  });
  vi.mocked(api.createProduct).mockResolvedValue({ product: testCatalogueProducts[0]!, auditLogId: "audit" });
  vi.mocked(api.archiveProduct).mockResolvedValue({ product: { ...testCatalogueProducts[0]!, archivedAt: "2026-09-12" }, auditLogId: "audit" });
  vi.spyOn(window, "confirm").mockReturnValue(true);
});
afterEach(async () => { await act(async () => { root.unmount(); await Promise.resolve(); }); container.remove(); vi.clearAllMocks(); vi.restoreAllMocks(); });

async function render(canManage = true) { await act(async () => { await Promise.resolve(); root.render(<CatalogueView canManage={canManage} />); }); }
async function setField(label: string, value: string) {
  const field = container.querySelector<HTMLInputElement | HTMLSelectElement>(`[aria-label="${label}"]`);
  if (!field) throw new Error(`Champ ${label} absent.`);
  await act(async () => { await Promise.resolve(); const prototype = field instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLInputElement.prototype; Object.getOwnPropertyDescriptor(prototype, "value")?.set?.call(field, value); field.dispatchEvent(new Event(field instanceof HTMLSelectElement ? "change" : "input", { bubbles: true })); });
}
async function click(text: string) { const button = [...container.querySelectorAll("button")].find((candidate) => candidate.textContent === text); if (!button) throw new Error(`Bouton ${text} absent.`); await act(async () => { button.click(); await Promise.resolve(); }); }
async function submit() { const form = container.querySelector("form"); if (!form) throw new Error("Formulaire absent."); await act(async () => { await Promise.resolve(); form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })); }); }

describe("catalogue d'entreprise", () => {
  /** Je ne présente pas les étapes de création à la personne qui peut seulement consulter. */
  it("réserve le guide de mise en service au responsable", async () => {
    await render(false);
    expect(container.querySelector(".catalogue-guide")).toBeNull();
    expect(container.querySelector('[role="tablist"]')).not.toBeNull();
    expect(container.querySelector(".catalogue-editor")).toBeNull();
    expect(api.createProduct).not.toHaveBeenCalled();
  });
  /** Je donne au premier administrateur un ordre utile sans modifier automatiquement la rubrique qu'il a choisie. */
  it("explique les prérequis et propose de commencer par les unités sans création automatique", async () => {
    await render();
    const guide = container.querySelector('[aria-label="Première configuration du catalogue"]');
    expect(guide?.textContent).toContain("Unités → Supports palettes → Produits");
    expect(guide?.textContent).toContain("Familles, formats et catégories de stockage sont facultatifs");
    expect(container.querySelector('[role="tab"][aria-selected="true"]')?.textContent).toBe("Produits");
    await click("Commencer par les unités");
    expect(container.querySelector('[role="tab"][aria-selected="true"]')?.textContent).toBe("Unités");
    expect(api.createCatalogueEntry).not.toHaveBeenCalled();
    expect(api.createProduct).not.toHaveBeenCalled();
  });

  /** Le raccourci du guide suit la même protection que les onglets et ne doit pas effacer une première référence en cours. */
  it("conserve le produit si l'abandon vers les unités est refusé puis suit un abandon accepté", async () => {
    await render();
    await setField("Reference produit", "REFERENCE-EN-COURS");
    vi.mocked(window.confirm).mockReturnValue(false);
    await click("Commencer par les unités");
    expect(container.querySelector('[role="tab"][aria-selected="true"]')?.textContent).toBe("Produits");
    expect(container.querySelector<HTMLInputElement>('[aria-label="Reference produit"]')?.value).toBe("REFERENCE-EN-COURS");
    expect(window.confirm).toHaveBeenCalledOnce();
    vi.mocked(window.confirm).mockReturnValue(true);
    await click("Commencer par les unités");
    expect(container.querySelector('[role="tab"][aria-selected="true"]')?.textContent).toBe("Unités");
    expect(window.confirm).toHaveBeenCalledTimes(2);
    expect(api.createCatalogueEntry).not.toHaveBeenCalled();
    expect(api.createProduct).not.toHaveBeenCalled();
  });

  /** Je prouve qu'une rubrique ou une valeur différente ne peut effacer un travail refusé à l'abandon. */
  it("conserve le brouillon quand l'abandon est refusé pour une rubrique, une valeur ou Nouveau", async () => {
    vi.mocked(api.listProducts).mockResolvedValue({ items: testCatalogueProducts, total: 1, page: 1, pageSize: 20 });
    vi.mocked(window.confirm).mockReturnValue(false);
    await render();
    await setField("Reference produit", "REFERENCE-EN-COURS");
    await click("Supports palettes");
    expect(container.querySelector('[role="tab"][aria-selected="true"]')?.textContent).toBe("Produits");
    await click("Modifier REFERENCE-LIBRE");
    await click("Nouveau / Annuler");
    expect(container.querySelector<HTMLInputElement>('[aria-label="Reference produit"]')?.value).toBe("REFERENCE-EN-COURS");
    expect(container.textContent).toContain("Modifications non enregistrées");
    expect(window.confirm).toHaveBeenCalledTimes(3);
    expect(api.createProduct).not.toHaveBeenCalled();
    expect(api.updateProduct).not.toHaveBeenCalled();
  });

  /** Je garde l'onglet et le focus courant si une navigation clavier aurait perdu la saisie. */
  it("ne réinitialise pas la rubrique active et conserve son focus après un changement clavier annulé", async () => {
    vi.mocked(window.confirm).mockReturnValue(false);
    await render();
    await setField("Nom produit", "Produit à terminer");
    await click("Produits");
    expect(window.confirm).not.toHaveBeenCalled();
    const selected = container.querySelector<HTMLButtonElement>('[role="tab"][aria-selected="true"]')!;
    await act(async () => { selected.focus(); selected.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true })); await Promise.resolve(); });
    expect(document.activeElement).toBe(selected);
    expect(selected.getAttribute("aria-selected")).toBe("true");
    expect(container.querySelector<HTMLInputElement>('[aria-label="Nom produit"]')?.value).toBe("Produit à terminer");
  });

  /** Je signale un vrai brouillon, puis je nettoie ce signal uniquement après le succès serveur. */
  it("compare les valeurs chargées, protège un conflit et libère le brouillon après enregistrement", async () => {
    const dirty = vi.fn();
    vi.mocked(api.listProducts).mockResolvedValue({ items: testCatalogueProducts, total: 1, page: 1, pageSize: 20 });
    vi.mocked(api.updateProduct).mockRejectedValueOnce(new Error("La valeur a changé."));
    vi.mocked(api.updateProduct).mockResolvedValueOnce({ product: testCatalogueProducts[0]!, auditLogId: "audit" });
    await act(async () => { root.render(<CatalogueView canManage onDirtyStateChange={dirty} />); await Promise.resolve(); });
    await click("Modifier REFERENCE-LIBRE");
    expect(dirty).toHaveBeenLastCalledWith(false);
    const originalName = container.querySelector<HTMLInputElement>('[aria-label="Nom produit"]')!.value;
    await setField("Nom produit", "Nom corrigé");
    expect(dirty).toHaveBeenLastCalledWith(true);
    await setField("Nom produit", originalName);
    expect(dirty).toHaveBeenLastCalledWith(false);
    await setField("Nom produit", "Nom corrigé");
    await submit();
    expect(dirty).toHaveBeenLastCalledWith(true);
    expect(container.querySelector<HTMLInputElement>('[aria-label="Nom produit"]')?.value).toBe("Nom corrigé");
    expect(container.querySelector('[role="alert"]')?.textContent).toContain("La valeur a changé");
    await submit();
    expect(dirty).toHaveBeenLastCalledWith(false);
    expect(container.querySelector<HTMLInputElement>('[aria-label="Nom produit"]')?.value).toBe("");
  });

  /** J'autorise un abandon choisi, mais ce choix ne doit ni enregistrer ni archiver une valeur. */
  it("change de rubrique après abandon accepté et ne réinitialise pas une valeur déjà sélectionnée", async () => {
    vi.mocked(api.listProducts).mockResolvedValue({ items: testCatalogueProducts, total: 1, page: 1, pageSize: 20 });
    await render();
    await click("Modifier REFERENCE-LIBRE");
    await setField("Nom produit", "Nom en cours");
    await click("Modifier REFERENCE-LIBRE");
    expect(window.confirm).not.toHaveBeenCalled();
    expect(container.querySelector<HTMLInputElement>('[aria-label="Nom produit"]')?.value).toBe("Nom en cours");
    await click("Unités");
    expect(window.confirm).toHaveBeenCalledTimes(1);
    expect(container.querySelector('[role="tab"][aria-selected="true"]')?.textContent).toBe("Unités");
    expect(container.querySelector<HTMLInputElement>('[aria-label="Libelle"]')?.value).toBe("");
    expect(api.updateProduct).not.toHaveBeenCalled();
    expect(api.archiveProduct).not.toHaveBeenCalled();
  });

  /** La fermeture reçoit un avertissement uniquement tant qu'il reste une saisie à perdre. */
  it("protège la fermeture du navigateur et retire l'avertissement après abandon explicite", async () => {
    await render();
    const clean = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(clean);
    expect(clean.defaultPrevented).toBe(false);
    await setField("Reference produit", "SAISIE-A-PRESERVER");
    const dirty = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(dirty);
    expect(dirty.defaultPrevented).toBe(true);
    await click("Nouveau / Annuler");
    const cleared = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(cleared);
    expect(cleared.defaultPrevented).toBe(false);
  });

  it("repart de la première page dans la même action lorsque la rubrique ou les archives changent",async()=>{
    vi.mocked(api.listProducts).mockResolvedValue({items:testCatalogueProducts,total:41,page:1,pageSize:20});
    await render(false);await click("Page suivante");
    expect(api.listProducts).toHaveBeenLastCalledWith(expect.objectContaining({page:2}));
    await act(async()=>{container.querySelector<HTMLInputElement>('input[type="checkbox"]')!.click();await Promise.resolve();});
    expect(api.listProducts).toHaveBeenLastCalledWith(expect.objectContaining({page:1,includeArchived:true}));
    expect(vi.mocked(api.listProducts).mock.calls.filter(([query])=>query?.includeArchived).every(([query])=>query?.page===1)).toBe(true);
    await click("Page suivante");await click("Unités");
    expect(api.listCatalogueEntries).toHaveBeenLastCalledWith(expect.objectContaining({kind:"UNIT",page:1}));
  });
  it("relie les onglets et leur panneau et permet la navigation clavier circulaire", async () => {
    await render(false);
    const tabs=[...container.querySelectorAll<HTMLButtonElement>('[role="tab"]')];
    expect(tabs.filter(tab=>tab.tabIndex===0)).toHaveLength(1);
    await act(async()=>{tabs[0]!.focus();tabs[0]!.dispatchEvent(new KeyboardEvent("keydown",{key:"End",bubbles:true}));await Promise.resolve();});
    expect(document.activeElement).toBe(tabs[tabs.length-1]);
    expect(tabs[tabs.length-1]?.getAttribute("aria-selected")).toBe("true");
    expect(container.querySelector('[role="tabpanel"]')?.getAttribute("aria-labelledby")).toBe(tabs[tabs.length-1]?.id);
    await act(async()=>{tabs[tabs.length-1]!.dispatchEvent(new KeyboardEvent("keydown",{key:"ArrowRight",bubbles:true}));await Promise.resolve();});
    expect(document.activeElement).toBe(tabs[0]);expect(tabs[0]?.getAttribute("aria-selected")).toBe("true");
  });
  it("affiche un catalogue vide sans creation automatique et masque les mutations en consultation", async () => {
    await render(false);
    expect(container.textContent).toContain("Aucune valeur");
    expect(container.querySelector("form")).toBeNull();
    expect(api.createProduct).not.toHaveBeenCalled();
    expect(api.createCatalogueEntry).not.toHaveBeenCalled();
  });
  it("cree un produit libre avec une unite explicite et sans famille ni format imposes", async () => {
    await render();
    await setField("Reference produit", "BOB-300"); await setField("Nom produit", "Bobine de tissu"); await setField("Unité principale", "pieces");
    await submit();
    expect(api.createProduct).toHaveBeenCalledWith({ reference: "BOB-300", name: "Bobine de tissu", unitId: "pieces", familyId: null, formatId: null });
    expect(container.textContent).toContain("Catalogue enregistre");
  });
  it("refuse un produit sans unite et un support sans dimensions", async () => {
    await render(); await setField("Reference produit", "R1"); await setField("Nom produit", "Piece"); await submit();
    expect(api.createProduct).not.toHaveBeenCalled(); expect(container.textContent).toContain("obligatoires");
    await click("Supports palettes"); await setField("Libelle", "Support sur mesure"); await submit();
    expect(api.createCatalogueEntry).not.toHaveBeenCalled(); expect(container.textContent).toContain("millimetres entiers positifs");
  });
  it("exige un motif pour archiver et transmet la version observee", async () => {
    vi.mocked(api.listProducts).mockResolvedValue({ items: testCatalogueProducts, total: 1, page: 1, pageSize: 20 });
    vi.spyOn(window, "confirm").mockReturnValue(true);
    await render(); await click("Modifier REFERENCE-LIBRE"); await click("Archiver");
    expect(api.archiveProduct).not.toHaveBeenCalled();
    await setField("Motif catalogue", "Produit retire du catalogue commercial"); await click("Archiver");
    expect(api.archiveProduct).toHaveBeenCalledWith("product-default", { expectedVersion: 1, reason: "Produit retire du catalogue commercial" });
  });

  it("garde reference et unite stables quand le produit a deja ete utilise", async () => {
    vi.mocked(api.listProducts).mockResolvedValue({ items: [{ ...testCatalogueProducts[0]!, unitLockedAt: "2026-09-12" }], total: 1, page: 1, pageSize: 20 });
    await render(); await click("Modifier REFERENCE-LIBRE");
    expect(container.querySelector<HTMLInputElement>('[aria-label="Reference produit"]')?.disabled).toBe(true);
    expect(container.querySelector<HTMLSelectElement>('[aria-label="Unité principale"]')?.disabled).toBe(true);
  });

  it("restaure la version observee avec un motif sans effacer le formulaire en cas de conflit", async () => {
    vi.mocked(api.listProducts).mockResolvedValue({ items: [{ ...testCatalogueProducts[0]!, version: 8, archivedAt: "2026-09-12" }], total: 1, page: 1, pageSize: 20 });
    vi.mocked(api.restoreProduct).mockRejectedValue(new Error("Cette valeur a change. Rechargez le catalogue."));
    vi.spyOn(window, "confirm").mockReturnValue(true);
    await render(); await click("Modifier REFERENCE-LIBRE");
    await setField("Motif catalogue", "Reprise de cette reference"); await click("Restaurer");
    expect(api.restoreProduct).toHaveBeenCalledWith("product-default", { expectedVersion: 8, reason: "Reprise de cette reference" });
    expect(container.textContent).toContain("Cette valeur a change");
    expect(container.querySelector<HTMLInputElement>('[aria-label="Motif catalogue"]')?.value).toBe("Reprise de cette reference");
  });
});
