/** Je protège la distinction entre palette, produit et référence libre avec des exemples publics GS1 et leurs variantes invalides. */
import { describe, expect, it } from "vitest";
import { hasValidGs1CheckDigit, parseExternalCode } from "./external-codes";
describe("codes externes et périmètre GS1", () => {
  it("normalise uniquement l'AI supporté, en conservant les zéros initiaux", () => {
    // Exemples publics : https://ref.gs1.org/standards/digital-link/uri-syntax/1.7.0/
    for (const prefix of ["", "00", "(00)", "]C100", "]d200", "SSCC:"]) expect(parseExternalCode(`${prefix}195201234567891232`).code).toEqual({ kind: "GS1_SSCC", value: "195201234567891232" });
    for (const prefix of ["", "01", "(01)", "]C101", "GTIN:"]) expect(parseExternalCode(`${prefix}09520123456788`).code).toEqual({ kind: "GS1_GTIN", value: "09520123456788" });
  });
  it("refuse clé incorrecte, troncature, concaténation, séparateurs arbitraires et URL", () => {
    expect(hasValidGs1CheckDigit("195201234567891233")).toBe(false);
    expect(parseExternalCode("(00)195201234567891233").error).toBe("INVALID_GS1_CHECK_DIGIT");
    for (const input of ["]C10019520123456789123", "(00)195201234567891232(10)LOT", "]C1010952012345678810LOT\u001d17270101", "https://id.gs1.org/00/195201234567891232", "ABC DEF", "ABC\u001dDEF", "javascript:alert"]) expect(parseExternalCode(input).code).toBeNull();
  });
  it("distingue une référence libre exacte des chiffres qui ne sont pas une preuve GS1", () => {
    expect(parseExternalCode("ref-client_42").code).toEqual({ kind: "ALIAS", value: "REF-CLIENT_42" });
    expect(parseExternalCode("123456789012345678").code).toBeNull();
  });
});
