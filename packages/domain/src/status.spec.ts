/**
 * Commentaire pedagogique :
 * Ce fichier concerne les regles metier pures partagees entre backend et frontend.
 * Ce test explique le scenario verifie, le risque evite et la garantie attendue.
 * Je commente ce code pour qu un non-dev comprenne quel comportement est protege par le test.
 * Les commentaires expliquent l intention metier sans changer le comportement du code.
 */
import { describe, expect, it } from "vitest";
import {
  AnomalySeverity,
  AnomalyStatus,
  MovementType,
  PalletStatus,
  ProductQualityStatus,
  RoleName,
  StorageLocationStatus,
  isActivePalletStatus,
  isValidStorageLocationCode,
} from "./status";

describe("domain status enums", () => {
  it("expose les statuts palette initiaux", () => {
    expect(PalletStatus.InStock).toBe("IN_STOCK");
    expect(PalletStatus.Shipped).toBe("SHIPPED");
    expect(PalletStatus.Archived).toBe("ARCHIVED");
  });

  it("expose les statuts emplacement initiaux", () => {
    expect(StorageLocationStatus.Available).toBe("AVAILABLE");
    expect(StorageLocationStatus.Blocked).toBe("BLOCKED");
    expect(StorageLocationStatus.Disabled).toBe("DISABLED");
  });

  it("expose les types de mouvement initiaux", () => {
    expect(MovementType.Move).toBe("MOVE");
    expect(MovementType.Correction).toBe("CORRECTION");
    expect(MovementType.InventoryMismatch).toBe("INVENTORY_MISMATCH");
  });

  it("expose les roles et statuts transverses du socle base", () => {
    expect(RoleName.Admin).toBe("ADMIN");
    expect(RoleName.ForkliftDriver).toBe("FORKLIFT_DRIVER");
    expect(ProductQualityStatus.Quarantine).toBe("QUARANTINE");
    expect(AnomalyStatus.Open).toBe("OPEN");
    expect(AnomalySeverity.Critical).toBe("CRITICAL");
  });

  it("identifie les palettes actives protegees par l'index partiel", () => {
    expect(isActivePalletStatus(PalletStatus.InStock)).toBe(true);
    expect(isActivePalletStatus(PalletStatus.Reserved)).toBe(true);
    expect(isActivePalletStatus(PalletStatus.Shipped)).toBe(false);
    expect(isActivePalletStatus(PalletStatus.Archived)).toBe(false);
  });

  it("valide le format d'adresse rack documente", () => {
    expect(isValidStorageLocationCode("USINE1-STOCK-E-02-N1-P01")).toBe(true);
    expect(isValidStorageLocationCode("USINE1-STOCK-E-36-N4-P05")).toBe(true);
    expect(isValidStorageLocationCode("USINE1-STOCK-E-12-N3-P05")).toBe(true);
    expect(isValidStorageLocationCode("USINE1-STOCK-F-03-N1-P01")).toBe(true);
    expect(isValidStorageLocationCode("USINE1-STOCK-F-20-N3-P10")).toBe(true);
    expect(isValidStorageLocationCode("USINE1-STOCK-E-12-A-N3-P05")).toBe(false);
    expect(isValidStorageLocationCode("USINE1-STOCK-F-03-A-N1-P10")).toBe(false);
    expect(isValidStorageLocationCode("USINE1-STOCK-E-12-N3-P00")).toBe(false);
    expect(isValidStorageLocationCode("E-12-N3-P05")).toBe(false);
  });
});
