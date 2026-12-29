/**
 * Je vérifie le contrat de composition libre partagé par le formulaire et l'API.
 * Les références physiques restent obligatoires, tandis que lot et masse nette peuvent être inconnus.
 */
import { describe, expect, it } from "vitest";
import type { CreatePalletRequest, PutawaySuggestionRequest } from "./pallet";

describe("composition libre", () => {
  it("transporte des quantités distinctes des masses et conserve les mesures physiques", () => {
    const request = { idempotencyKey: "befb6e03-c573-4d3e-aeec-8151a46f2a2f",
      grossWeightKg: "520", heightMm: 1450, palletSupportId: "8",
      palletCharacteristicIds: [], locationCode: "DEPOT-RESERVE-A1-01-N1-P01",
      storageCategoryId: null,
      items: [
        { productId: "15", quantity: "24", dlc: "2028-12-31", netWeightKg: null },
        { productId: "21", quantity: "8.5", lotNumber: null, netWeightKg: "50" },
      ],
    } satisfies CreatePalletRequest;
    const suggestion = {
      grossWeightKg: request.grossWeightKg, heightMm: request.heightMm,
      palletSupportId: request.palletSupportId, items: request.items,
    } satisfies PutawaySuggestionRequest;
    expect(suggestion.items[0]?.quantity).toBe("24");
    expect(suggestion.items[0]?.netWeightKg).toBeNull();
    expect(suggestion.heightMm).toBe(1450);
    expect(request.storageCategoryId).toBeNull();
  });
});
