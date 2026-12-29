/** Je vérifie que l'interface choisit le stockage Windows durable et conserve les erreurs avant tout envoi réseau. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { loadPalletCreationIntent, removePalletCreationIntent, savePalletCreationIntent, type PalletCreationIntent } from "./palletCreationIntent";

const scope = "12345678-1234-4123-8123-123456789012:1";
const intent: PalletCreationIntent = { scope, request: { idempotencyKey: "12345678-1234-4123-8123-123456789011",
  grossWeightKg: "20", heightMm: 900, palletSupportId: "support", locationCode: "TEST-STOCK-A1-01-N1-P01", items: [{ productId: "p", quantity: "12" }] } };

beforeEach(() => { vi.stubGlobal("indexedDB", undefined); });
afterEach(() => { delete window.rackProReceptionIntents; vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe("sélection du stockage des intentions", () => {
  it("relit le même corps par le pont Windows sans ouvrir IndexedDB dans le nouveau port", async () => {
    const bridge = { load: vi.fn().mockResolvedValue(intent), save: vi.fn().mockResolvedValue(undefined), remove: vi.fn().mockResolvedValue(undefined) };
    window.rackProReceptionIntents = bridge;
    expect(await loadPalletCreationIntent(scope)).toEqual(intent);
    await savePalletCreationIntent(intent); await removePalletCreationIntent(scope, intent.request.idempotencyKey);
    expect(bridge.load).toHaveBeenCalledWith(scope); expect(bridge.save).toHaveBeenCalledWith(intent);
    expect(bridge.remove).toHaveBeenCalledWith(scope, intent.request.idempotencyKey);
  });

  it("ne convertit jamais une panne native en absence de réception ni en fallback navigateur", async () => {
    window.rackProReceptionIntents = { load: vi.fn().mockRejectedValue(new Error("Lecture disque impossible")), save: vi.fn().mockRejectedValue(new Error("Écriture impossible")), remove: vi.fn().mockRejectedValue(new Error("Retrait impossible")) };
    await expect(loadPalletCreationIntent(scope)).rejects.toThrow("Lecture disque impossible");
    await expect(savePalletCreationIntent(intent)).rejects.toThrow("Écriture impossible");
    await expect(removePalletCreationIntent(scope, intent.request.idempotencyKey)).rejects.toThrow("Retrait impossible");
  });

  it("refuse un Electron sans preload au lieu de recréer un stockage dépendant du port", async () => {
    vi.spyOn(navigator, "userAgent", "get").mockReturnValue("Mozilla/5.0 Electron/43.5.0");
    await expect(loadPalletCreationIntent(scope)).rejects.toThrow("n'a pas été chargé");
    await expect(savePalletCreationIntent(intent)).rejects.toThrow("n'a pas été chargé");
  });
});
