/** Je vérifie la reprise de la même étiquette après panne ou réponse perdue, sans déclencher de nouvelle réception. */
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import type { LabelPrintJobResponse } from "@rack-stock-pro/contracts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiClientError } from "./apiClient";
import { ReceptionLabelActions } from "./ReceptionLabelActions";
import * as api from "./firstPalletLabelApi";
vi.mock("./firstPalletLabelApi", () => ({ prepareFirstPalletLabel: vi.fn(), confirmFirstPalletLabel: vi.fn() }));
let root: Root; let container: HTMLDivElement;
const code = "PAL-2026-000001";
function response(status: "REQUESTED" | "PRINTED" = "REQUESTED"): LabelPrintJobResponse {
  return { job: { id: "12", labelType: "PALLET", template: "PALLET", codeFormat: "QR_ONLY", sizePreset: "STANDARD_90X50", widthMm: 90, heightMm: 50,
    targetCode: code, status, printerName: null, reason: null, createdAt: "2026-10-17T12:00:00Z", completedAt: status === "PRINTED" ? "2026-10-17T12:01:00Z" : null },
    label: { title: "Palette", code, template: "PALLET", codeFormat: "QR_ONLY", widthMm: 90, heightMm: 50, qrDataUri: null, barcodeDataUri: null, textLines: [code] } };
}
beforeEach(() => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  container = document.createElement("div"); document.body.append(container); root = createRoot(container);
  vi.spyOn(window, "print").mockImplementation(() => undefined);
  vi.mocked(api.prepareFirstPalletLabel).mockResolvedValue(response());
});
afterEach(async () => { await act(async () => { root.unmount(); await Promise.resolve(); }); container.remove(); vi.restoreAllMocks(); vi.resetAllMocks(); });
async function click(label: string): Promise<void> {
  const button = [...container.querySelectorAll("button")].find(item => item.textContent === label);
  if (!button) throw new Error(`Bouton absent : ${label}`);
  await act(async () => { button.click(); await Promise.resolve(); });
}
async function fill(label: string, value: string): Promise<void> {
  const field = [...container.querySelectorAll("label")].find(item => item.querySelector("span")?.textContent === label)?.querySelector("input");
  if (!field) throw new Error(`Champ absent : ${label}`);
  await act(async () => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(field, value); field.dispatchEvent(new Event("input", { bubbles: true })); await Promise.resolve(); });
}
async function submit(): Promise<void> { await act(async () => { container.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })); await Promise.resolve(); }); }

describe("suite de réception et première étiquette", () => {
  it("sépare dialogue d'impression, identité contrôlée puis passage à la palette suivante", async () => {
    const next = vi.fn();
    await act(async () => { root.render(<ReceptionLabelActions palletCode={code} onNext={next} />); await Promise.resolve(); });
    await click("Préparer ma première étiquette");
    expect(next).not.toHaveBeenCalled();
    expect(container.querySelector<HTMLButtonElement>('button[type="submit"]')!.disabled).toBe(true);
    await click("Ouvrir l'impression de cette étiquette");
    expect(window.print).toHaveBeenCalledOnce();
    // Je bloque une confusion de palette avant l’appel. Le serveur conserve aussi son propre contrôle.
    await fill("Code relu sur l'étiquette imprimée", "PAL-2026-000099"); await submit();
    expect(container.querySelector('[role="alert"]')?.textContent).toContain("Mauvaise palette");
    expect(api.confirmFirstPalletLabel).not.toHaveBeenCalled();
    expect(next).not.toHaveBeenCalled();
    vi.mocked(api.confirmFirstPalletLabel).mockResolvedValueOnce(response("PRINTED"));
    await fill("Code relu sur l'étiquette imprimée", code); await submit();
    await click("Palette suivante");
    expect(next).toHaveBeenCalledOnce();
    expect(api.prepareFirstPalletLabel).toHaveBeenCalledTimes(1);
  });

  it("oriente la réception contrôlée selon son état physique", async () => {
    const check = vi.fn(), move = vi.fn();
    vi.mocked(api.prepareFirstPalletLabel).mockResolvedValue(response("PRINTED"));
    await act(async () => { root.render(<ReceptionLabelActions palletCode={code} placement="WAITING_CHECK" onCheck={check} onMove={move}/>); await Promise.resolve(); });
    await click("Préparer ma première étiquette");
    expect(container.textContent).not.toContain("Ranger cette palette");
    await click("Contrôler les mesures");
    expect(check).toHaveBeenCalledOnce();
    await act(async () => { root.render(<ReceptionLabelActions palletCode={code} placement="READY_FOR_PUTAWAY" onMove={move}/>); await Promise.resolve(); });
    await click("Ranger cette palette");
    await act(async () => { root.render(<ReceptionLabelActions palletCode={code} placement="RACK" onMove={move}/>); await Promise.resolve(); });
    expect(container.textContent).not.toContain("Ranger cette palette");
    await click("Déplacer cette palette");
    expect(move.mock.calls).toEqual([[code], [code]]);
  });

  it("reprend le même job après bourrage sans recréer la palette ou une nouvelle demande", async () => {
    vi.mocked(api.confirmFirstPalletLabel).mockResolvedValue(response());
    await act(async () => { root.render(<ReceptionLabelActions palletCode={code} />); await Promise.resolve(); });
    await click("Préparer ma première étiquette");
    await click("Ouvrir l'impression de cette étiquette");
    await fill("Motif de panne d'impression", "Bourrage papier");
    await click("Signaler la panne et conserver cette palette");
    expect(api.confirmFirstPalletLabel).toHaveBeenCalledWith(code, { status: "FAILED", reason: "Bourrage papier" });
    await click("Retrouver ou reprendre la première étiquette");
    expect(container.textContent).toContain("Demande 12");
    expect(vi.mocked(api.prepareFirstPalletLabel).mock.calls).toEqual([[code], [code]]);
    expect(container.querySelector<HTMLButtonElement>('button[type="submit"]')!.disabled).toBe(true);
  });

  it("conserve la palette après une réponse perdue et vérifie le résultat avant de déverrouiller", async () => {
    const protection = vi.fn();
    vi.mocked(api.prepareFirstPalletLabel).mockRejectedValueOnce(new ApiClientError("Réponse perdue", 0, null)).mockResolvedValueOnce(response());
    await act(async () => { root.render(<ReceptionLabelActions palletCode={code} onProtectionChange={protection} />); await Promise.resolve(); });
    await click("Préparer ma première étiquette");
    expect(container.textContent).toContain("Le résultat n'est pas confirmé");
    expect(protection).toHaveBeenCalledWith({ pending: false, uncertain: true });
    await click("Vérifier la première impression");
    expect(protection).toHaveBeenLastCalledWith({ pending: false, uncertain: false });
    expect(vi.mocked(api.prepareFirstPalletLabel).mock.calls).toEqual([[code], [code]]);
    expect(container.textContent).toContain("Demande 12");
  });
});
