/** Je retrouve une correction déjà envoyée après rechargement, sans nouveau POST ni nouvel UUID. */
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { CorrectPalletResponse, StockPalletDetails } from "@rack-stock-pro/contracts";
import { EditPalletView } from "./EditPalletView";
import * as api from "./apiClient";
import type * as ApiClientModule from "./apiClient";
import * as recovery from "./palletReclassificationApi";
import * as storage from "./stockMutationIntent";

vi.mock("./apiClient", async importOriginal => ({ ...await importOriginal<typeof ApiClientModule>(), correctPallet: vi.fn(), listRacks: vi.fn(), listPallets: vi.fn(), getPalletDetails: vi.fn() }));
vi.mock("./palletReclassificationApi", () => ({ getPalletCorrectionResult: vi.fn() }));
vi.mock("./stockMutationIntent", () => ({ loadStockMutationIntent: vi.fn(), saveStockMutationIntent: vi.fn(), removeStockMutationIntent: vi.fn() }));
vi.mock("./operationScope", () => ({ useOperationSites: () => [], OperationScopeFields: () => <div>Site de la correction</div> }));
vi.mock("./CatalogueEntrySelector", () => ({ CatalogueEntrySelector: () => <div>Catalogue</div> }));
vi.mock("./ProductSelector", () => ({ ProductSelector: () => <div>Produit</div> }));
vi.mock("./PalletCharacteristicSelector", () => ({ PalletCharacteristicSelector: () => <div>Caractéristiques</div> }));
let root: Root, container: HTMLDivElement;
const pallet: StockPalletDetails = { id: "1", code: "PAL-2026-000001", status: "IN_STOCK", productReference: "PIECE", productName: "Pièce", productId: "2", familyId: null, familyLabel: null,
    formatId: null, formatLabel: null, batchLotNumber: null, dlc: null, storageCategoryId: null, storageCategoryLabel: null, palletSupportId: "3", palletSupportLabel: "Support", palletCharacteristics: [], grossWeightKg: "101.000", netWeightKg: null,
    items: [{ productId: "2", productReference: "PIECE", productName: "Pièce", familyId: null, familyLabel: null, formatId: null, formatLabel: null, batchLotNumber: null, dlc: null, quantity: "12.000", unitId: "5", unitLabel: "pièces", qualityStatus: "OK", netWeightKg: null }], isMixed: false,
    currentLocationCode: "SITE-ZONE-A1-01-N1-P01", aisle: "A1", bay: 1, level: 1, depth: 1, lastMovementType: "CORRECTION", lastMovementAt: "2026-01-01", createdAt: "2026-01-01", updatedAt: "2026-01-01", sscc: null, heightMm: 1000, version: 2 };
beforeEach(() => {
    (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    container = document.createElement("div"); document.body.appendChild(container); root = createRoot(container);
    vi.mocked(api.listRacks).mockResolvedValue({ racks: [], total: 0 }); vi.mocked(api.listPallets).mockResolvedValue({ items: [], total: 0, page: 1, pageSize: 20 });
    vi.mocked(storage.removeStockMutationIntent).mockResolvedValue();
});
afterEach(async () => { await act(async () => { root.unmount(); await Promise.resolve(); }); container.remove(); vi.resetAllMocks(); });
it("consulte la preuve de la correction conservée et rouvre seulement après son retrait local", async () => {
    const intent: storage.StoredStockMutationIntent<"CORRECTION"> = { scope: "installation:acteur", kind: "CORRECTION", entityCode: pallet.code,
        request: { idempotencyKey: "12345678-1234-1234-1234-123456789012", expectedVersion: 1, reason: "Mesure rectifiée", grossWeightKg: "101", heightMm: 1000, palletSupportId: "3", palletCharacteristicIds: [], storageCategoryId: null, status: "IN_STOCK", items: [{ productId: "2", quantity: "12", qualityStatus: "OK" }] } };
    vi.mocked(storage.loadStockMutationIntent).mockResolvedValue(intent);
    const response: CorrectPalletResponse = { pallet, movementId: "9", auditLogId: "10" }; vi.mocked(recovery.getPalletCorrectionResult).mockResolvedValue(response);
    await act(async () => { root.render(<EditPalletView correctionScope={intent.scope} capabilities={{ canCorrectPallet: true }} onDirtyStateChange={vi.fn()} onViewRackMap={vi.fn()} />); await Promise.resolve(); });
    expect(api.correctPallet).not.toHaveBeenCalled(); expect(recovery.getPalletCorrectionResult).not.toHaveBeenCalled();
    const button = [...container.querySelectorAll("button")].find(value => value.textContent === "Vérifier le résultat de correction")!;
    await act(async () => { button.click(); await Promise.resolve(); });
    expect(recovery.getPalletCorrectionResult).toHaveBeenCalledWith(intent.entityCode, intent.request.idempotencyKey);
    expect(api.correctPallet).not.toHaveBeenCalled(); expect(storage.removeStockMutationIntent).toHaveBeenCalledWith(intent.scope, intent.kind, intent.request.idempotencyKey);
    expect(container.textContent).toContain("Correction confirmée"); expect(container.querySelector('[aria-label="Correction à résoudre"]')).toBeNull();
});
