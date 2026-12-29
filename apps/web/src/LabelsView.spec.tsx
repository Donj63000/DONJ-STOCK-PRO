/**
 * Je verifie que deux sites avec les memes allees restent distincts a l'impression.
 * Aucune etiquette de rack ne doit etre preparee avec une adresse implicite ou inventee.
 */
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { RackEditorSummary } from "@rack-stock-pro/contracts";
import { LabelsView } from "./LabelsView";
import * as api from "./apiClient";

vi.mock("./apiClient", () => ({
  listRacks: vi.fn(), isDemoPrefillEnabled: () => false,
  createRackLabelPrintJob: vi.fn(), createLocationLabelPrintJob: vi.fn(),
  createLocationLabelPrintBatch: vi.fn(), createPalletLabelPrintJob: vi.fn(),
  confirmLabelPrintJobBatch: vi.fn(), listLocationLabelPrintJobs: vi.fn(),
  listPalletLabelPrintJobs: vi.fn(), listRackLabelPrintJobs: vi.fn(),
}));
vi.mock("./PrintableLabels", () => ({ PrintableLabels: () => null }));

let root: Root;
let container: HTMLDivElement;
function rack(siteCode: string): RackEditorSummary {
  return { version: 1, id: siteCode, rackCode: `${siteCode}-RESERVE-B12-07`, siteCode, zoneCode: "RESERVE", aisle: "B12", bay: 7,
    status: "AVAILABLE", accessMode: "SINGLE_SIDE_LIFO", storageCategoryId: null, storageCategoryLabel: null,
    maxWeightKg: "2000", levels: 2, depths: 3, firstLevelOnGround: false, totalLocations: 6,
    activePalletCount: 0, archivedAt: null, createdAt: "2026-09-12", updatedAt: "2026-09-12" };
}
beforeEach(() => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  container = document.createElement("div"); document.body.append(container); root = createRoot(container);
  vi.mocked(api.listRacks).mockResolvedValue({ racks: [rack("DEPOT"), rack("ATELIER")], total: 2 });
  vi.mocked(api.createRackLabelPrintJob).mockRejectedValue(new Error("Impression indisponible."));
  vi.mocked(api.createLocationLabelPrintJob).mockRejectedValue(new Error("Impression indisponible."));
  vi.mocked(api.createLocationLabelPrintBatch).mockResolvedValue({ jobs: [], total: 0 });
});
afterEach(async () => { await act(async () => { root.unmount(); await Promise.resolve(); }); container.remove(); vi.clearAllMocks(); });
async function render() { await act(async () => { await Promise.resolve(); root.render(<LabelsView capabilities={{canPrintLabels:true}} />); }); }
async function select(label: string, value: string) {
  const target = container.querySelector<HTMLSelectElement>(`[aria-label="${label}"]`);
  if (!target) throw new Error(`Selection ${label} absente.`);
  await act(async () => { await Promise.resolve(); target.value = value; target.dispatchEvent(new Event("change", { bubbles: true })); });
}
async function submit(selector: string) {
  const form = container.querySelector<HTMLFormElement>(selector);
  if (!form) throw new Error("Formulaire absent.");
  await act(async () => { await Promise.resolve(); form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })); });
}

describe("adresses completes des etiquettes", () => {
  /** Les deux formulaires doivent accepter les anciens numéros et la plage au-delà du million. */
  it("accepte les codes palette étendus pour les étiquettes générales et par type", async () => {
    await render();
    for (const label of ["Code palette etiquette generale", "Code palette etiquette"]) {
      if (label === "Code palette etiquette") {
        await act(async () => { await Promise.resolve(); [...container.querySelectorAll("button")].find(button => button.textContent === "Étiquettes par type")!.click(); });
      }
      const input = container.querySelector<HTMLInputElement>(`[aria-label="${label}"]`)!;
      for (const digits of ["000001", "999999", "1000000", "999999999"]) {
        input.value = `PAL-2027-${digits}`;
        expect(input.checkValidity()).toBe(true);
      }
      input.value = "PAL-2027-0123456";
      expect(input.checkValidity()).toBe(false);
    }
  });
  /** Je propose le premier geste sans présenter de faux code ni activer l'impression. */
  it("guide la préparation d'une planche vide sans inventer d'étiquette", async () => {
    await render();
    expect(container.querySelector(".labels-guidance")?.textContent).toContain("Préparez une étiquette");
    expect(container.querySelector(".labels-print-panel h2")?.textContent).toBe("Aucune étiquette");
    expect(container.querySelectorAll(".labels-print-actions button:enabled")).toHaveLength(0);
    expect(api.createPalletLabelPrintJob).not.toHaveBeenCalled();
  });
  it("ne présente aucune préparation ou impression sans capacité",async()=>{
    await act(async()=>{root.render(<LabelsView/>);await Promise.resolve();});
    expect(container.querySelector("form")).toBeNull();expect(container.querySelector("h1")).toBeNull();
    expect(api.createPalletLabelPrintJob).not.toHaveBeenCalled();expect(api.createRackLabelPrintJob).not.toHaveBeenCalled();
    expect(api.confirmLabelPrintJobBatch).not.toHaveBeenCalled();
  });
  it("prepare le rack du site choisi quand deux sites ont la meme allee et travee", async () => {
    await render();
    await select("Type cible etiquette generale", "RACK");
    await select("Allee rack etiquette generale", "ATELIER-RESERVE-B12");
    await submit(".labels-general-panel");
    expect(api.createRackLabelPrintJob).toHaveBeenCalledWith("ATELIER-RESERVE-B12-07", expect.any(Object));
    expect(container.textContent).toContain("Impression indisponible");
  });

  it("transmet site et zone dans la planche sans melanger les racks homonymes", async () => {
    await render();
    await act(async () => { await Promise.resolve(); [...container.querySelectorAll("button")].find((button) => button.textContent === "Étiquettes par type")!.click(); });
    await select("Allee planche etiquette", "ATELIER-RESERVE-B12");
    await submit(".labels-batch-panel");
    expect(api.createLocationLabelPrintBatch).toHaveBeenCalledWith(expect.objectContaining({
      siteCode: "ATELIER", zoneCode: "RESERVE", aisle: "B12", bayFrom: 7, bayTo: 7, levels: [1], depths: [1],
    }));
  });

  it("refuse une impression rack quand l'installation n'a aucun rack", async () => {
    vi.mocked(api.listRacks).mockResolvedValue({ racks: [], total: 0 });
    await render(); await select("Type cible etiquette generale", "RACK"); await submit(".labels-general-panel");
    expect(api.createRackLabelPrintJob).not.toHaveBeenCalled();
    expect(container.textContent).toContain("Choisissez un rack existant");
  });
});
