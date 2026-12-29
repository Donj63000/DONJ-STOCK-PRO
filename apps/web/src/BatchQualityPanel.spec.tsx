/** Je vérifie la portée globale d'une décision de lot et la récupération d'un résultat perdu sans nouveau POST. */
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { BatchQualityDto, DecideBatchQualityResponse } from "@rack-stock-pro/contracts";
import { BatchQualityPanel } from "./BatchQualityPanel";
import * as api from "./batchQualityApi";
import * as storage from "./stockMutationIntent";

vi.mock("./batchQualityApi", () => ({ listBatchQuality: vi.fn(), getBatchPalletImpacts: vi.fn(), getBatchMovementImpacts: vi.fn(), decideBatchQuality: vi.fn(), getBatchQualityResult: vi.fn() }));
vi.mock("./stockMutationIntent", () => ({ loadStockMutationIntent: vi.fn(), saveStockMutationIntent: vi.fn(), removeStockMutationIntent: vi.fn() }));
vi.mock("./ProductSelector", () => ({ ProductSelector: () => <div>Produit des lots</div> }));
const batch: BatchQualityDto = { id: "2", productId: "1", productReference: "PRODUIT", productName: "Produit", unitLabel: "pièces", lotNumber: "LOT-01", dlc: null, qualityStatus: "OK", version: 1, archivedAt: null };
let root: Root, container: HTMLDivElement;
beforeEach(() => {
    (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    container = document.createElement("div"); document.body.appendChild(container); root = createRoot(container);
    vi.mocked(storage.loadStockMutationIntent).mockResolvedValue(null); vi.mocked(storage.saveStockMutationIntent).mockResolvedValue(); vi.mocked(storage.removeStockMutationIntent).mockResolvedValue();
    vi.mocked(api.listBatchQuality).mockResolvedValue({ items: [batch], total: 1, page: 1, pageSize: 20 });
    vi.mocked(api.getBatchPalletImpacts).mockResolvedValue({ items: [{ palletCode: "PAL-2026-000001", status: "IN_STOCK", currentLocationCode: "SITE-ZONE-A1-01-N1-P01", quantity: "12.000", hasNonConformingLine: true }], total: 1, page: 1, pageSize: 20 });
    vi.mocked(api.getBatchMovementImpacts).mockResolvedValue({ items: [], total: 0, page: 1, pageSize: 20 });
});
afterEach(async () => { await act(async () => { root.unmount(); await Promise.resolve(); }); container.remove(); vi.resetAllMocks(); });
async function render() { await act(async () => { root.render(<BatchQualityPanel initialProductId="1" contextScope="installation:acteur" onChanged={vi.fn()} />); await Promise.resolve(); }); }
async function expand() { await act(async () => { const element = container.querySelector("details")!; element.open = true; element.dispatchEvent(new Event("toggle")); await Promise.resolve(); }); }
async function change(label: string, value: string) {
    const field = container.querySelector<HTMLInputElement | HTMLSelectElement>(`[aria-label="${label}"]`)!;
    await act(async () => { const prototype = field instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
        Object.getOwnPropertyDescriptor(prototype, "value")?.set?.call(field, value); field.dispatchEvent(new Event(field instanceof HTMLSelectElement ? "change" : "input", { bubbles: true })); await Promise.resolve(); });
}
async function click(text: string) { await act(async () => { [...container.querySelectorAll("button")].find(button => button.textContent === text)!.click(); await Promise.resolve(); }); }
it("n'ajoute pas de lectures réseau à la consultation d'une fiche tant que l'action reste repliée", async () => {
    await render(); expect(api.listBatchQuality).not.toHaveBeenCalled(); expect(api.decideBatchQuality).not.toHaveBeenCalled();
    await expand(); expect(api.listBatchQuality).toHaveBeenCalledWith("1", 1, ""); expect(container.textContent).toContain("tous les sites");
    expect(container.textContent).toContain("contenu encore non conforme");
});
it("garde l'UUID envoyé et résout le résultat perdu avant d'autoriser une nouvelle décision", async () => {
    vi.mocked(api.decideBatchQuality).mockRejectedValueOnce(new Error("Réponse perdue"));
    const proof: DecideBatchQualityResponse = { batch: { ...batch, version: 2, qualityStatus: "BLOCKED" }, auditLogId: "9", idempotencyKey: "12345678-1234-1234-1234-123456789012", affectedPalletCountAtDecision: 1 };
    vi.mocked(api.getBatchQualityResult).mockResolvedValue(proof);
    await render(); await expand(); await change("Nouvelle qualité du lot", "BLOCKED"); await change("Motif qualité du lot", "Contrôle laboratoire");
    await click("Confirmer la décision sur tous les sites");
    const intent = vi.mocked(storage.saveStockMutationIntent).mock.calls[0]![0];
    expect(api.decideBatchQuality).toHaveBeenCalledWith(batch.id, intent.request); expect(container.querySelector('[aria-label="Décision lot à résoudre"]')).not.toBeNull();
    expect(vi.mocked(storage.saveStockMutationIntent).mock.invocationCallOrder[0]!).toBeLessThan(vi.mocked(api.decideBatchQuality).mock.invocationCallOrder[0]!);
    await click("Vérifier la décision de lot"); expect(api.getBatchQualityResult).toHaveBeenCalledWith(batch.id, intent.request.idempotencyKey);
    expect(api.decideBatchQuality).toHaveBeenCalledTimes(1); expect(storage.removeStockMutationIntent).toHaveBeenCalledWith(intent.scope, intent.kind, intent.request.idempotencyKey);
    expect(container.querySelector('[aria-label="Décision lot à résoudre"]')).toBeNull();
});
it("signale un contrat de liste invalide sans inventer un lot ni afficher une décision possible", async () => {
    vi.mocked(api.listBatchQuality).mockResolvedValue({ items: undefined } as unknown as Awaited<ReturnType<typeof api.listBatchQuality>>);
    await render(); await expand(); expect(container.textContent).toContain("liste des lots reçue est invalide");
    expect(container.querySelector('select[aria-label="Nouvelle qualité du lot"]')).toBeNull();
});
/** Plusieurs lots sur une fiche exigent le choix explicite de la ligne.
 * Le motif de quarantaine ne doit pas suivre un changement de cible. */
it("ne choisit pas le premier lot et efface les préparations quand la cible change", async () => {
    vi.mocked(api.listBatchQuality).mockResolvedValue({
        items: [batch, { ...batch, id: "3", lotNumber: "LOT-02" }], total: 2, page: 1, pageSize: 20,
    });
    await render(); await expand();
    expect(container.querySelector("fieldset")).toBeNull();
    await change("Lot qualité", "2");
    await change("Nouvelle qualité du lot", "QUARANTINE");
    await change("Motif qualité du lot", "Film percé");
    await change("Lot qualité", "3");
    expect(container.querySelector<HTMLInputElement>('[aria-label="Motif qualité du lot"]')!.value).toBe("");
    expect(container.querySelector<HTMLSelectElement>('[aria-label="Nouvelle qualité du lot"]')!.value).toBe("");
    expect(container.querySelector<HTMLButtonElement>('button[type="submit"].ui-button-primary')!.disabled).toBe(true);
    expect(api.decideBatchQuality).not.toHaveBeenCalled();
});

/** Une consultation indisponible ne doit jamais être confondue avec un lot
 * vide ni permettre de valider une décision sans en voir la portée. */
it("interdit une décision si les impacts sont inaccessibles", async () => {
    vi.mocked(api.getBatchPalletImpacts).mockRejectedValueOnce(new Error("Service indisponible"));
    await render(); await expand();
    expect(container.querySelector('[role="alert"]')?.textContent).toContain("Service indisponible");
    expect(container.textContent).not.toContain("Confirmer la décision");
    await click("Actualiser les lots");
    expect(container.textContent).toContain("1 palette concernée");
    expect(container.textContent).toContain("En stock");
    expect(container.textContent).not.toContain("IN_STOCK");
});
