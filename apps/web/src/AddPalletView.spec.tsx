/**
 * Je verifie la creation generique depuis un catalogue vide ou des produits libres.
 * Les tests garantissent que l'adresse vient du rack serveur et qu'un apercu ne cree pas de stock.
 */
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PutawaySuggestionResponse, RackEditorSummary } from "@rack-stock-pro/contracts";
import { AddPalletView } from "./AddPalletView";
import * as api from "./apiClient";
import * as draftStorage from "./palletDraft";
vi.mock("./palletDraft", () => ({ loadPalletDraft: vi.fn(), savePalletDraft: vi.fn(), removePalletDraft: vi.fn() }));
vi.mock("./installationApi", () => ({ getInstallation: vi.fn().mockResolvedValue({ companyName: null, version: 0, sites: [] }) }));
import * as catalogue from "./catalogueApi";
import * as installationApi from "./installationApi";
import { testCatalogueEntries, testCatalogueProducts } from "./catalogueTestFixtures";

vi.mock("./apiClient", async (importOriginal) => {
  const actual = await importOriginal<typeof api>();
  return { ApiClientError: actual.ApiClientError, listRacks: vi.fn(), createPallet: vi.fn(), getPalletCreationResult: vi.fn(), suggestPutawayLocations: vi.fn(), listPalletCharacteristics: vi.fn() };
});
vi.mock("./palletCreationIntent", () => ({ loadPalletCreationIntent: vi.fn(), savePalletCreationIntent: vi.fn(), removePalletCreationIntent: vi.fn() }));
import * as receptionStorage from "./palletCreationIntent";
vi.mock("./catalogueApi", () => ({ listCatalogueEntries: vi.fn(), listProducts: vi.fn() }));
vi.mock("./RackMapPreviewDialog", () => ({ RackMapPreviewDialog: ({ target, onClose }: { target: unknown; onClose: () => void }) => target ? <div role="dialog">Apercu lecture seule<button onClick={onClose}>Fermer apercu</button></div> : null }));
let root: Root;
let container: HTMLDivElement;
const rack: RackEditorSummary = { version: 1, id: "rack", rackCode: "ATELIER-RESERVE-B12-07", siteCode: "ATELIER", zoneCode: "RESERVE", aisle: "B12", bay: 7, status: "AVAILABLE", accessMode: "SINGLE_SIDE_LIFO", storageCategoryId: null, storageCategoryLabel: null, maxWeightKg: "2000", levels: 2, depths: 3, firstLevelOnGround: false, totalLocations: 6, activePalletCount: 0, archivedAt: null, createdAt: "2026-09-12", updatedAt: "2026-09-12" };
beforeEach(() => {
  vi.mocked(installationApi.getInstallation).mockResolvedValue({ instanceId: "12345678-1234-4123-8123-123456789012", companyName: null, version: 0, sites: [] });
  vi.mocked(draftStorage.loadPalletDraft).mockResolvedValue(null);
  vi.mocked(draftStorage.savePalletDraft).mockImplementation((_scope, revision) => Promise.resolve(revision + 1));
  vi.mocked(draftStorage.removePalletDraft).mockResolvedValue();
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  container = document.createElement("div"); document.body.append(container); root = createRoot(container);
  vi.mocked(receptionStorage.loadPalletCreationIntent).mockResolvedValue(null);
  vi.mocked(receptionStorage.savePalletCreationIntent).mockResolvedValue();
  vi.mocked(receptionStorage.removePalletCreationIntent).mockResolvedValue();
  vi.mocked(api.getPalletCreationResult).mockResolvedValue(null);
  vi.mocked(api.listRacks).mockResolvedValue({ racks: [rack], total: 1 });
  vi.mocked(api.listPalletCharacteristics).mockResolvedValue({ items: [], total: 0 });
  vi.mocked(catalogue.listProducts).mockResolvedValue({ items: [{ ...testCatalogueProducts[0]!, unitLabel: "pieces" }], total: 1, page: 1, pageSize: 50 });
  vi.mocked(catalogue.listCatalogueEntries).mockImplementation((query = {}) => {
    const items = testCatalogueEntries.filter((entry) => entry.kind === query.kind);
    return Promise.resolve({ items, total: items.length, page: 1, pageSize: 100 });
  });
  vi.mocked(api.createPallet).mockImplementation(request => Promise.reject(new api.ApiClientError("Emplacement deja occupe.", 409, "LOCATION_ALREADY_OCCUPIED", request.idempotencyKey)));
});
afterEach(async () => { await act(async () => { root.unmount(); await Promise.resolve(); }); container.remove(); vi.clearAllMocks(); });
async function render() { await act(async () => { await Promise.resolve(); root.render(<AddPalletView creationScope="audit:operator" capabilities={{canCreatePallet:true}} />); }); }
async function field(label: string, value: string) {
  const target = container.querySelector<HTMLInputElement | HTMLSelectElement>(`[aria-label="${label}"]`);
  if (!target) throw new Error(`Champ ${label} absent.`);
  await act(async () => { await Promise.resolve(); const prototype = target instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLInputElement.prototype; Object.getOwnPropertyDescriptor(prototype, "value")?.set?.call(target, value); target.dispatchEvent(new Event(target instanceof HTMLSelectElement ? "change" : "input", { bubbles: true })); });
}
async function submit() { await act(async () => { await Promise.resolve(); container.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })); }); }
async function fillComposition() { await field("Support palette", "EPAL_1_EURO"); await field("Produit ligne 1", "product-default"); await field("Quantite ligne 1", "12"); await field("Poids brut palette", "20"); await field("Hauteur totale chargee", "900"); await field("Rack", rack.rackCode); }

describe("nouvelle palette generique", () => {
  /** Une adresse P01 reste valable quand le rack est chargé de côté.
   * Seul un choix explicite de file LIFO à plusieurs places justifie le repère. */
  it("réserve l'indication de l'entrée au rack profond choisi", async () => {
    const side: RackEditorSummary = { ...rack, id: "side", rackCode: "ATELIER-RESERVE-B12-08", bay: 8, accessMode: "FREE" };
    const simple: RackEditorSummary = { ...rack, id: "simple", rackCode: "ATELIER-RESERVE-B12-09", bay: 9, depths: 1, totalLocations: 2 };
    vi.mocked(api.listRacks).mockResolvedValueOnce({ racks: [rack, side, simple], total: 3 });
    await render();
    const note = () => container.querySelector(".creation-location .ui-help")?.textContent;
    expect(note()).not.toContain("côté allée");
    await field("Rack", rack.rackCode);
    expect(note()).toContain("P01 est la position côté allée.");
    for (const other of [side, simple]) {
      await field("Rack", other.rackCode);
      expect(note()).not.toContain("côté allée");
      expect(container.querySelector(".location-output")?.textContent).toBe(other.rackCode + "-N1-P01");
    }
    expect(api.createPallet).not.toHaveBeenCalled();
  });

  /** Une mesure absente reste à saisir. Le résumé ne crée ni poids nul,
   * ni emplacement, ni code palette tant que le serveur n'a rien confirmé. */
  it("distingue l’aperçu d’une création et conserve les unités du formulaire", async () => {
    await render();
    const preview = container.querySelector('[aria-label="Apercu palette"]');
    expect(preview?.querySelector("h2")?.textContent).toBe("Nouvelle palette");
    expect(preview?.textContent).toContain("Attribué à la création");
    expect(preview?.textContent).toContain("Non renseignée");
    expect(preview?.textContent).not.toContain("- kg");
    expect(preview?.querySelectorAll("li")).toHaveLength(0);
    await fillComposition();
    await field("Poids brut palette", "20.125");
    await field("Numero de lot ligne 1", "LOT-21");
    expect(preview?.textContent).toContain("20,125 kg");
    expect(preview?.textContent).toContain("900 mm");
    expect(preview?.textContent).toContain("ATELIER-RESERVE-B12-07-N1-P01");
    expect(preview?.querySelector("li")?.textContent).toContain("12 pieces");
    expect(preview?.querySelector("li")?.textContent).toContain("LOT-21");
    const summary = container.querySelector(".creation-check");
    for (const field of ["20,125 kg brut", "900 mm", "12 pieces", "LOT-21", "ATELIER-RESERVE-B12-07-N1-P01"]) {
      expect(summary?.textContent).toContain(field);
    }
    const submit = container.querySelector('.creation-submit button')!;
    expect(summary!.compareDocumentPosition(submit) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(api.createPallet).not.toHaveBeenCalled();
  });

  /** Un délai de réponse ne suffit pas à conclure que l'entreprise n'a pas de rack. */
  it("attend le résultat des racks avant d’afficher un état vide", async () => {
    let finish!: (value: { racks: RackEditorSummary[]; total: number }) => void;
    vi.mocked(api.listRacks).mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
    await render();
    expect(container.textContent).toContain("Chargement des racks");
    expect(container.textContent).not.toContain("Aucun rack configuré");
    await act(async () => { finish({ racks: [], total: 0 }); await Promise.resolve(); });
    expect(container.textContent).not.toContain("Chargement des racks");
    expect(container.textContent).toContain("Aucun rack configuré");
  });
  /** Une lecture impossible peut masquer un premier commit : je bloque toute nouvelle intention avant le rapprochement. */
  it("reste verrouillé et n'envoie rien quand le stockage des réceptions ne peut pas être relu", async () => {
    vi.mocked(receptionStorage.loadPalletCreationIntent).mockRejectedValue(new Error("Anciennes réceptions à rapprocher"));
    await render();
    expect(container.textContent).toContain("Anciennes réceptions à rapprocher");
    expect(container.querySelector<HTMLFieldSetElement>("fieldset")?.disabled).toBe(true);
    await submit();
    expect(receptionStorage.savePalletCreationIntent).not.toHaveBeenCalled();
    expect(api.createPallet).not.toHaveBeenCalled();
  });
  /** Changer d'opérateur ne permet pas de reprendre l'intention affichée pour l'identité précédente. */
  it("retire l'ancienne reprise quand une autre identité ne peut pas relire son propre stockage", async () => {
    const request = { idempotencyKey: crypto.randomUUID(), grossWeightKg: "20", heightMm: 900, palletSupportId: "EPAL_1_EURO",
      locationCode: "ATELIER-RESERVE-B12-07-N1-P01", items: [{ productId: "product-default", quantity: "12" }] };
    vi.mocked(receptionStorage.loadPalletCreationIntent).mockResolvedValue({ scope: "audit:operator", request });
    await render();
    expect(container.textContent).toContain("Récupérer ou réessayer la même réception");
    vi.mocked(receptionStorage.loadPalletCreationIntent).mockRejectedValue(new Error("Lecture de l'autre opérateur impossible"));
    await act(async () => { root.render(<AddPalletView creationScope="audit:other" capabilities={{ canCreatePallet: true }} />); await Promise.resolve(); });
    expect(container.textContent).not.toContain("Récupérer ou réessayer la même réception");
    expect(container.querySelector<HTMLFieldSetElement>("fieldset")?.disabled).toBe(true);
    expect(api.getPalletCreationResult).not.toHaveBeenCalled(); expect(api.createPallet).not.toHaveBeenCalled();
  });
  /** Je simule un commit dont la réponse est perdue : seule la même intention peut être retentée. */
  it("gèle une réception incertaine et conserve exactement son UUID et son corps au rejeu", async () => {
    vi.mocked(api.createPallet).mockRejectedValue(new Error("Réponse perdue après commit"));
    await render(); await fillComposition(); await submit();
    const first = vi.mocked(api.createPallet).mock.calls[0]![0];
    expect(first.idempotencyKey).toMatch(/^[0-9a-f-]{36}$/u);
    expect(receptionStorage.savePalletCreationIntent).toHaveBeenCalledWith({scope:"audit:operator",request:first});
    expect(container.querySelector<HTMLFieldSetElement>("fieldset")?.disabled).toBe(true);
    await submit(); expect(api.createPallet).toHaveBeenCalledTimes(1);
    await act(async () => { [...container.querySelectorAll("button")].find(button=>button.textContent?.startsWith("Récupérer ou réessayer"))!.click(); await Promise.resolve(); });
    expect(api.createPallet).toHaveBeenCalledTimes(2);
    expect(vi.mocked(api.createPallet).mock.calls[1]![0]).toEqual(first);
    expect(receptionStorage.removePalletCreationIntent).not.toHaveBeenCalled();
  });

  /** Le disque navigateur précède le réseau, afin qu'un redémarrage ne perde pas une réception. */
  it("n'envoie aucune création lorsque la conservation de l'intention échoue", async () => {
    vi.mocked(receptionStorage.savePalletCreationIntent).mockRejectedValue(new Error("Stockage refusé"));
    await render(); await fillComposition(); await submit();
    expect(api.createPallet).not.toHaveBeenCalled();
    expect(container.textContent).toContain("Stockage refusé");
  });

  /** Un refus d'authentification au rejeu ne dit rien du résultat du premier envoi. */
  it("retrouve la réception après remontage et reste verrouillé sur une reprise 401", async () => {
    const request = { idempotencyKey: crypto.randomUUID(), grossWeightKg:"20",heightMm:900,palletSupportId:"EPAL_1_EURO",
      locationCode:"ATELIER-RESERVE-B12-07-N1-P01", items:[{productId:"product-default",quantity:"12"}] };
    vi.mocked(receptionStorage.loadPalletCreationIntent).mockResolvedValue({scope:"audit:operator",request});
    vi.mocked(api.getPalletCreationResult).mockRejectedValue(new api.ApiClientError("Session expirée",401,null));
    await render();
    expect(container.textContent).toContain(request.locationCode);
    await act(async () => { [...container.querySelectorAll("button")].find(button=>button.textContent?.startsWith("Récupérer ou réessayer"))!.click(); await Promise.resolve(); });
    expect(api.createPallet).not.toHaveBeenCalled();
    expect(receptionStorage.removePalletCreationIntent).not.toHaveBeenCalled();
    expect(container.querySelector<HTMLFieldSetElement>("fieldset")?.disabled).toBe(true);
  });
  it("garde la consultation du formulaire mais interdit la création sans capacité", async () => {
    await act(async()=>{root.render(<AddPalletView/>);await Promise.resolve();});
    expect(container.querySelector<HTMLFieldSetElement>("fieldset")?.disabled).toBe(true);
    await submit();expect(api.createPallet).not.toHaveBeenCalled();expect(api.suggestPutawayLocations).not.toHaveBeenCalled();
    expect(container.querySelector("h1")).toBeNull();
  });
  it("ne preselectionne aucun catalogue ou rack et ne cree rien au chargement", async () => {
    await render();
    expect(container.querySelector<HTMLSelectElement>('[aria-label="Produit ligne 1"]')?.value).toBe("");
    expect(container.querySelector<HTMLSelectElement>('[aria-label="Support palette"]')?.value).toBe("");
    expect(container.querySelector<HTMLSelectElement>('[aria-label="Rack"]')?.value).toBe("");
    expect(api.createPallet).not.toHaveBeenCalled();
  });
  /** Je reproduis les claviers de la balance et du quai. Un séparateur en trop
   * doit être signalé, jamais supprimé ou converti en une valeur multipliée. */
  it("accepte les mesures françaises et refuse les séparateurs ambigus", async () => {
    await render(); await fillComposition();
    await field("Poids brut palette", "125,5");
    await field("Quantite ligne 1", "3,125");
    await field("Poids net ligne 1", "10,2,4");
    await submit();
    expect(api.createPallet).not.toHaveBeenCalled();
    await field("Poids net ligne 1", "10,24");
    await submit();
    expect(api.createPallet).toHaveBeenCalledTimes(1);
    expect(vi.mocked(api.createPallet).mock.calls[0]![0]).toMatchObject({
      grossWeightKg: "125.5", items: [{ quantity: "3.125", netWeightKg: "10.24" }],
    });
  });
  it("envoie les quantites libres, sans lot ou masse fictifs, a une adresse serveur complete", async () => {
    await render(); await fillComposition(); await field("Niveau", "2"); await field("Profondeur", "3");
    expect(api.createPallet).not.toHaveBeenCalled(); await submit();
    const request = vi.mocked(api.createPallet).mock.calls[0]![0];
    expect(request).toMatchObject({ palletSupportId: "EPAL_1_EURO", storageCategoryId: null, locationCode: "ATELIER-RESERVE-B12-07-N2-P03", grossWeightKg: "20", heightMm: 900, items: [{ productId: "product-default", quantity: "12", lotNumber: null, dlc: null, netWeightKg: null }] });
    expect(container.textContent).toContain("Emplacement deja occupe");
    expect(container.querySelector<HTMLInputElement>('[aria-label="Quantite ligne 1"]')?.value).toBe("12");
  });
  it("ouvre un apercu sans enregistrer et conserve la composition a sa fermeture", async () => {
    await render(); await fillComposition();
    await act(async () => { await Promise.resolve(); [...container.querySelectorAll("button")].find((button) => button.textContent === "Visualiser le rack")!.click(); });
    expect(container.querySelector('[role="dialog"]')).not.toBeNull(); expect(api.createPallet).not.toHaveBeenCalled();
    await act(async () => { await Promise.resolve(); [...container.querySelectorAll("button")].find((button) => button.textContent === "Fermer apercu")!.click(); });
    expect(container.querySelector<HTMLInputElement>('[aria-label="Quantite ligne 1"]')?.value).toBe("12");
  });
  it("affiche un etat vide quand aucun rack n'existe et refuse un emplacement invente", async () => {
    vi.mocked(api.listRacks).mockResolvedValue({ racks: [], total: 0 });
    await render();
    expect(container.textContent).toContain("Aucun rack configuré");
    await submit(); expect(api.createPallet).not.toHaveBeenCalled();
  });

  it("compose plusieurs produits dans leurs propres unites sans sommer leurs quantites", async () => {
    vi.mocked(catalogue.listProducts).mockResolvedValue({ items: [
      { ...testCatalogueProducts[0]!, unitLabel: "pieces" },
      { ...testCatalogueProducts[0]!, id: "product-length", reference: "TISSU", name: "Tissu libre", unitId: "metre", unitLabel: "m" },
    ], total: 2, page: 1, pageSize: 50 });
    await render(); await fillComposition();
    await field("Poids net ligne 1", "4");
    await act(async () => {
      [...container.querySelectorAll("button")].find((button) => button.textContent === "Ajouter une ligne produit")!.click();
      await Promise.resolve();
    });
    await field("Produit ligne 2", "product-length"); await field("Quantite ligne 2", "3.125");
    expect(container.querySelector('[aria-label="Masse nette connue"]')?.textContent).toContain("4 kg (partielle)");
    await submit();
    expect(vi.mocked(api.createPallet).mock.calls[0]?.[0].items).toEqual([
      { productId: "product-default", quantity: "12", lotNumber: null, dlc: null, netWeightKg: "4" },
      { productId: "product-length", quantity: "3.125", lotNumber: null, dlc: null, netWeightKg: null },
    ]);
  });

  it("limite les racks visibles au site et à la zone de travail sans créer de palette", async () => {
    vi.mocked(installationApi.getInstallation).mockResolvedValue({ instanceId: "12345678-1234-4123-8123-123456789012", companyName: null, version: 1,
      sites: [{ id: "1", code: "ATELIER", name: "Atelier", zones: [{ id: "11", code: "RESERVE", name: "Réserve" }, { id: "12", code: "QUAI", name: "Quai" }] }, { id: "2", code: "DEPOT", name: "Dépôt", zones: [] }] });
    vi.mocked(api.listRacks).mockResolvedValue({ racks: [rack, { ...rack, id: "other-site", siteCode: "DEPOT", rackCode: "DEPOT-RESERVE-B12-07" }, { ...rack, id: "other-zone", zoneCode: "QUAI", rackCode: "ATELIER-QUAI-B12-07" }], total: 3 });
    await render(); await field("Site de travail", "1");
    const codes = () => [...container.querySelectorAll<HTMLOptionElement>('[aria-label="Rack"] option')].map(option => option.value).filter(Boolean);
    expect(codes()).toEqual(["ATELIER-RESERVE-B12-07", "ATELIER-QUAI-B12-07"]);
    await field("Zone de travail", "11"); expect(codes()).toEqual([rack.rackCode]);
    await field("Site de travail", "2"); expect(codes()).toEqual(["DEPOT-RESERVE-B12-07"]);
    expect(api.createPallet).not.toHaveBeenCalled();
  });
  it("applique une suggestion du bon site et attend la confirmation de creation", async () => {
    const otherRack = { ...rack, id: "rack-other", siteCode: "DEPOT", rackCode: "DEPOT-RESERVE-B12-07" };
    vi.mocked(api.listRacks).mockResolvedValue({ racks: [rack, otherRack], total: 2 });
    vi.mocked(api.suggestPutawayLocations).mockResolvedValue({ generatedAt: "2026-09-12", message: null, recommendations: [{
      locationCode: "DEPOT-RESERVE-B12-07-N2-P03", aisle: "B12", bay: 7, level: 2, depth: 3,
      rackAccessMode: "SINGLE_SIDE_LIFO", score: 1, reason: "Emplacement compatible", warnings: [],
      sameProductPalletCount: 0, sameLotPalletCount: 0, nearestDlc: null,
    }] });
    await render(); await fillComposition();
    await act(async () => {
      container.querySelector<HTMLButtonElement>('[aria-label="Proposition rangement auto palette"]')!.click();
      await Promise.resolve();
    });
    await act(async () => {
      [...container.querySelectorAll("button")].find((button) => button.textContent === "Choisir")!.click();
      await Promise.resolve();
    });
    expect(container.querySelector('[aria-label="Code emplacement genere"]')?.textContent).toBe("DEPOT-RESERVE-B12-07-N2-P03");
    expect(api.createPallet).not.toHaveBeenCalled();
    await submit();
    expect(api.createPallet).toHaveBeenCalledWith(expect.objectContaining({ locationCode: "DEPOT-RESERVE-B12-07-N2-P03" }));
  });

  it("ignore un calcul de rangement termine apres une modification du brouillon", async () => {
    let resolveSuggestion: (response: PutawaySuggestionResponse) => void = () => { throw new Error("Calcul non demarre."); };
    vi.mocked(api.suggestPutawayLocations).mockReturnValue(new Promise((resolve) => { resolveSuggestion = resolve; }));
    await render(); await fillComposition();
    await act(async () => {
      container.querySelector<HTMLButtonElement>('[aria-label="Proposition rangement auto palette"]')!.click();
      await Promise.resolve();
    });
    await field("Quantite ligne 1", "18");
    await act(async () => {
      resolveSuggestion({ generatedAt: "2026-09-12", recommendations: [], message: "Proposition de l'ancien brouillon" });
      await Promise.resolve();
    });
    expect(container.textContent).not.toContain("Proposition de l'ancien brouillon");
    expect(container.querySelector<HTMLInputElement>('[aria-label="Quantite ligne 1"]')?.value).toBe("18");
    expect(api.createPallet).not.toHaveBeenCalled();
  });
});
