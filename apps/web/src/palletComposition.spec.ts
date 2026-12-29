/**
 * Je verifie les compositions generiques pour proteger les quantites et les masses connues.
 * Ces cas remplacent les suppositions sur un produit ou une unite propres a une ancienne entreprise.
 */
import { describe, expect, it } from "vitest";
import { compositionLineFromItem, compositionItemRequest, emptyComposition, emptyCompositionLine, knownNetWeight, validateComposition } from "./palletComposition";

function validComposition() {
  return { ...emptyComposition(), palletSupportId: "support", grossWeightKg: "20", heightMm: "1200", items: [{ ...emptyCompositionLine(), productId: "produit", quantity: "12", unitLabel: "pieces" }] };
}
describe("composition libre", () => {
  it("demarre sans produit, support ou categorie impose", () => {
    expect(emptyComposition()).toMatchObject({ palletSupportId: "", storageCategoryId: "", items: [{ productId: "", quantity: "", lotNumber: "", dlc: "", netWeightKg: "" }] });
  });
  it("accepte des pieces sans lot, date ni masse et ne les convertit pas en kg", () => {
    const form = validComposition();
    expect(validateComposition(form)).toBeNull();
    expect(knownNetWeight(form.items)).toBeNull();
    expect(compositionItemRequest(form.items[0]!)).toEqual({ productId: "produit", quantity: "12", lotNumber: null, dlc: null, netWeightKg: null });
  });
  it("accepte une date sans numero de lot", () => {
    const form = validComposition(); form.items[0]!.dlc = "2028-12-31";
    expect(validateComposition(form)).toBeNull();
  });
  it("additionne seulement les masses connues de lignes ayant des unites differentes", () => {
    const form = validComposition();
    form.items.push({ ...emptyCompositionLine(), productId: "produit-2", quantity: "100", unitLabel: "metres", netWeightKg: "2.125" });
    expect(knownNetWeight(form.items)).toBe(2.125);
    expect(validateComposition(form)).toBeNull();
  });
  it("refuse quantite absente, support absent, doublon et masse superieure au brut", () => {
    const form = validComposition();
    expect(validateComposition({ ...form, palletSupportId: "" })).toContain("support");
    expect(validateComposition({ ...form, items: [{ ...form.items[0]!, quantity: "" }] })).toContain("quantite");
    expect(validateComposition({ ...form, items: [...form.items, { ...form.items[0]! }] })).toContain("deux fois");
    expect(validateComposition({ ...form, items: [{ ...form.items[0]!, netWeightKg: "21" }] })).toContain("depassent");
  });
  // Le blocage global ne doit jamais être recopié comme défaut local de la palette.
  it("distingue deux qualités du même lot après un reclassement", () => {
    const form = validComposition();
    const first = compositionLineFromItem({ productId: "2", productReference: "BOB", productName: "Bobine",
      familyId: null, familyLabel: null, formatId: null, formatLabel: null, batchLotNumber: "XYZ", dlc: "2030-01-02",
      quantity: "5", unitId: "8", unitLabel: "pièces", qualityStatus: "BLOCKED", lineQualityStatus: "OK",
      batchQualityStatus: "BLOCKED", netWeightKg: null });
    expect(first.qualityStatus).toBe("OK");
    const items = [first, { ...first, qualityStatus: "DAMAGED" as const }];
    expect(validateComposition({ ...form, items })).toContain("deux fois");
    expect(validateComposition({ ...form, items }, { editing: true })).toBeNull();
    items[1]!.dlc = "2030-01-03";
    expect(validateComposition({ ...form, items }, { editing: true })).toContain("Deux dates");
    items.forEach(item => { item.lotNumber = ""; });
    expect(validateComposition({ ...form, items })).toBeNull();
  });
  it("refuse trop de lignes, les dates impossibles et les nombres hors precision", () => {
    const form = validComposition();
    expect(validateComposition({ ...form, items: Array.from({ length: 21 }, (_, index) => ({ ...form.items[0]!, productId: String(index) })) })).toContain("20 lignes");
    expect(validateComposition({ ...form, items: [{ ...form.items[0]!, dlc: "2026-02-31" }] })).toContain("date");
    expect(validateComposition({ ...form, items: [{ ...form.items[0]!, quantity: "0.0001" }] })).toContain("decimales");
  });
});
