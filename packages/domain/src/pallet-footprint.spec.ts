/** Je protège l'orientation stricte et le refus des mesures inconnues avant toute admission en rack. */
import { describe, expect, it } from "vitest";
import { inspectPalletFootprint, isPalletFootprintCompatible } from "./pallet-footprint";

describe("empreinte physique du support", () => {
  const support = { widthMm: 1200, depthMm: 1000 };
  it("accepte un ajustement exact et une case plus grande", () => {
    expect(isPalletFootprintCompatible(support, support)).toBe(true);
    expect(isPalletFootprintCompatible(support, { widthMm: 1201, depthMm: 1001 })).toBe(true);
  });
  it("refuse un millimètre de dépassement sur chacun des axes", () => {
    expect(inspectPalletFootprint(support, { widthMm: 1199, depthMm: 1000 })).toBe("SUPPORT_TOO_WIDE");
    expect(inspectPalletFootprint(support, { widthMm: 1200, depthMm: 999 })).toBe("SUPPORT_TOO_DEEP");
  });
  it("ne permute jamais largeur et profondeur pour simuler une rotation", () => {
    expect(isPalletFootprintCompatible(support, { widthMm: 1000, depthMm: 1200 })).toBe(false);
  });
  it.each([null, 0, -1, Number.NaN, Number.POSITIVE_INFINITY, 1000.5])("refuse la mesure inconnue ou invalide %s", value => {
    expect(inspectPalletFootprint({ widthMm: value, depthMm: 1000 }, support)).toBe("SUPPORT_DIMENSIONS_UNKNOWN");
    expect(inspectPalletFootprint(support, { widthMm: 1200, depthMm: value })).toBe("LOCATION_DIMENSIONS_UNKNOWN");
  });
});
