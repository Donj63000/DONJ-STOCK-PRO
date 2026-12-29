/** Je vérifie qu'une décision de qualité à réponse perdue garde son UUID et se résout sans nouvelle correction. */
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { PalletReclassificationDetails, ReclassifyPalletResponse } from "@rack-stock-pro/contracts";
import { PalletReclassificationPanel } from "./PalletReclassificationPanel";
import * as api from "./palletReclassificationApi";
import * as storage from "./stockMutationIntent";

vi.mock("./palletReclassificationApi", () => ({ getReclassificationDetails: vi.fn(), getReclassificationResult: vi.fn(), reclassifyPallet: vi.fn() }));
vi.mock("./stockMutationIntent", () => ({ loadStockMutationIntent: vi.fn(), saveStockMutationIntent: vi.fn(), removeStockMutationIntent: vi.fn() }));
vi.mock("./operationScope", () => ({ useOperationSites: () => [], OperationScopeFields: () => <div>Site du stock courant</div> }));
let root: Root, container: HTMLDivElement;
const detail: PalletReclassificationDetails = { palletCode: "PAL-2026-000001", version: 1, lines: [{ id: "4", productId: "2", productReference: "PIECE", productName: "Pièce", batchId: null,
    lotNumber: null, dlc: null, qualityStatus: "OK", effectiveQualityStatus: "OK", quantity: "12.000", unitLabel: "pièces", netWeightKg: null }] };
const proof: ReclassifyPalletResponse = { ...detail, version: 2, idempotencyKey: "12345678-1234-1234-1234-123456789012", sourceLineId: "4", destinationLineId: "5", movementId: "9", auditLogId: "10",
    lines: [{ ...detail.lines[0]!, quantity: "10.000" }, { ...detail.lines[0]!, id: "5", qualityStatus: "DAMAGED", effectiveQualityStatus: "DAMAGED", quantity: "2.000" }] };
beforeEach(() => {
    (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    container = document.createElement("div"); document.body.appendChild(container); root = createRoot(container);
    vi.mocked(api.getReclassificationDetails).mockResolvedValue(detail);
    vi.mocked(storage.loadStockMutationIntent).mockResolvedValue(null);
    vi.mocked(storage.saveStockMutationIntent).mockResolvedValue(); vi.mocked(storage.removeStockMutationIntent).mockResolvedValue();
});
afterEach(async () => { await act(async () => { root.unmount(); await Promise.resolve(); }); container.remove(); vi.resetAllMocks(); });
async function change(label: string, value: string) {
    const field = container.querySelector<HTMLInputElement>(`[aria-label="${label}"]`)!;
    await act(async () => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(field, value); field.dispatchEvent(new Event("input", { bubbles: true })); await Promise.resolve(); });
}
async function click(label: string) {
    const button = [...container.querySelectorAll("button")].find(value => value.textContent === label)!;
    await act(async () => { button.click(); await Promise.resolve(); });
}
async function expand() { await act(async () => { const element = container.querySelector("details")!; element.open = true; element.dispatchEvent(new Event("toggle")); await Promise.resolve(); }); }
it("conserve le corps avant le réseau puis récupère le résultat perdu sans nouveau POST", async () => {
    const changed = vi.fn(); vi.mocked(api.reclassifyPallet).mockRejectedValueOnce(new Error("Réponse réseau perdue")); vi.mocked(api.getReclassificationResult).mockResolvedValue(proof);
    await act(async () => { root.render(<PalletReclassificationPanel palletCode={detail.palletCode} contextScope="installation:acteur" operationScope={{ siteId: "1" }} onChanged={changed} />); await Promise.resolve(); });
    await expand();
    await change("Quantité à reclasser", "2"); await change("Motif du reclassement", "Contrôle visuel du contenu");
    await click("Confirmer le reclassement");
    expect(storage.saveStockMutationIntent).toHaveBeenCalledTimes(1); expect(api.reclassifyPallet).toHaveBeenCalledTimes(1);
    const intent = vi.mocked(storage.saveStockMutationIntent).mock.calls[0]![0];
    expect(api.reclassifyPallet).toHaveBeenLastCalledWith(detail.palletCode, intent.request);
    expect(vi.mocked(storage.saveStockMutationIntent).mock.invocationCallOrder[0]!).toBeLessThan(vi.mocked(api.reclassifyPallet).mock.invocationCallOrder[0]!);
    expect(container.textContent).toContain("Confirmation de PAL-2026-000001 conservée");
    await click("Vérifier le résultat");
    expect(api.getReclassificationResult).toHaveBeenCalledWith(detail.palletCode, intent.request.idempotencyKey);
    expect(api.reclassifyPallet).toHaveBeenCalledTimes(1); expect(storage.removeStockMutationIntent).toHaveBeenCalledWith(intent.scope, intent.kind, intent.request.idempotencyKey);
    expect(changed).toHaveBeenCalledTimes(1); expect(container.textContent).toContain("Reclassement confirmé");
});
// Le clavier français doit conserver les millièmes. Deux appuis pendant
// l'écriture locale correspondent à une seule décision de qualité.
it("contrôle la pesée, accepte la virgule et bloque le double appui", async () => {
    vi.mocked(api.getReclassificationDetails).mockResolvedValueOnce({ ...detail, lines: [{ ...detail.lines[0]!, netWeightKg: "24.005" }] });
    vi.mocked(api.reclassifyPallet).mockRejectedValueOnce(new Error("Réponse perdue"));
    await act(async () => { root.render(<PalletReclassificationPanel palletCode={detail.palletCode} contextScope="installation:acteur" operationScope={{ siteId: "1" }} onChanged={vi.fn()} />); await Promise.resolve(); });
    await expand();
    await change("Quantité à reclasser", "12,001");
    await change("Motif du reclassement", "Contrôle du poste");
    await click("Confirmer le reclassement");
    expect(container.textContent).toContain("sans dépasser le solde");
    await change("Quantité à reclasser", "1,002");
    await change("Masse nette reclassée", "24,005");
    await click("Confirmer le reclassement");
    expect(container.textContent).toContain("masse inférieure");
    expect(storage.saveStockMutationIntent).not.toHaveBeenCalled();
    await change("Masse nette reclassée", "2,017");
    await act(async () => {
        const form = container.querySelector("form")!;
        form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
        form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
        await Promise.resolve();
    });
    expect(storage.saveStockMutationIntent).toHaveBeenCalledTimes(1);
    expect(api.reclassifyPallet).toHaveBeenCalledWith(detail.palletCode, expect.objectContaining({ quantity: "1.002", targetNetWeightKg: "2.017" }));
});

it("charge une confirmation conservée sans la soumettre automatiquement et rejoue exactement son UUID", async () => {
    const intent: storage.StoredStockMutationIntent<"RECLASSIFICATION"> = { scope: "installation:acteur", kind: "RECLASSIFICATION", entityCode: detail.palletCode,
        request: { idempotencyKey: proof.idempotencyKey, expectedVersion: 1, sourceLineId: "4", quantity: "2", targetQualityStatus: "DAMAGED", reason: "Contrôle terrain", siteId: "1" } };
    vi.mocked(storage.loadStockMutationIntent).mockResolvedValue(intent); vi.mocked(api.reclassifyPallet).mockResolvedValue(proof);
    await act(async () => { root.render(<PalletReclassificationPanel palletCode={detail.palletCode} contextScope={intent.scope} operationScope={{ siteId: "1" }} onChanged={vi.fn()} />); await Promise.resolve(); });
    await expand();
    expect(api.reclassifyPallet).not.toHaveBeenCalled();
    await click("Rejouer la même confirmation"); expect(api.reclassifyPallet).toHaveBeenCalledWith(intent.entityCode, intent.request);
});
