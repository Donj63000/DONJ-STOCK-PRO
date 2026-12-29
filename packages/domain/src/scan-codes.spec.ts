/**
 * Commentaire pedagogique :
 * Ce fichier concerne les regles metier pures partagees entre backend et frontend.
 * Ce test explique le scenario verifie, le risque evite et la garantie attendue.
 * Je commente ce code pour qu un non-dev comprenne quel comportement est protege par le test.
 * Les commentaires expliquent l intention metier sans changer le comportement du code.
 */
import { describe, expect, it } from "vitest";
import { parseScannedCode } from "./scan-codes";

describe("parseScannedCode", () => {
  /** Une étiquette imprimée avant le million reste lisible sur une installation mise à jour. */
  it("reconnaît les deux générations sans tronquer le numéro ni accepter une graphie ambiguë", () => {
    for (const number of ["000001", "999999", "1000000", "10000000", "999999999"]) {
      const code = `PAL-2027-${number}`;
      expect(parseScannedCode(`PALLET:${code}`).parsedCode).toMatchObject({ kind: "PALLET", code });
    }
    for (const number of ["12345", "0000001", "09999999", "012345678", "1000000000", "123456A"]) {
      expect(parseScannedCode(`PAL-2027-${number}`).parsedCode).toBeNull();
    }
  });
  it("normalise un code palette valide", () => {
    const result = parseScannedCode(" pal-2026-000123 ");

    expect(result.error).toBeNull();
    expect(result.parsedCode).toEqual({
      kind: "PALLET",
      rawValue: "pal-2026-000123",
      code: "PAL-2026-000123",
    });
  });

  it("normalise un code rack de travee", () => {
    const result = parseScannedCode("usine1-stock-e-02");

    expect(result.error).toBeNull();
    expect(result.parsedCode).toMatchObject({
      kind: "RACK",
      code: "USINE1-STOCK-E-02",
      aisle: "E",
      bay: 2,
    });
  });

  it("normalise un code emplacement complet", () => {
    const result = parseScannedCode(" usine1-stock-f-20-n3-p10 ");

    expect(result.error).toBeNull();
    expect(result.parsedCode).toMatchObject({
      kind: "LOCATION",
      code: "USINE1-STOCK-F-20-N3-P10",
      aisle: "F",
      bay: 20,
      level: 3,
      depth: 10,
    });
  });

  it("accepte les prefixes explicites imprimes sur QR ou Code 128", () => {
    expect(parseScannedCode("PALLET:pal-2026-000123").parsedCode).toMatchObject({
      kind: "PALLET",
      code: "PAL-2026-000123",
    });
    expect(parseScannedCode("RACK:usine1-stock-e-02").parsedCode).toMatchObject({
      kind: "RACK",
      code: "USINE1-STOCK-E-02",
    });
    expect(parseScannedCode("LOCATION:usine1-stock-e-02-n1-p05").parsedCode).toMatchObject({
      kind: "LOCATION",
      code: "USINE1-STOCK-E-02-N1-P05",
    });
  });

  it("refuse les anciens aliases courts non documentes", () => {
    expect(parseScannedCode("PAL:pal-2026-000123").error?.code).toBe("UNKNOWN_FORMAT");
    expect(parseScannedCode("LOC:usine1-stock-e-02-n1-p05").error?.code).toBe("UNKNOWN_FORMAT");
  });

  it("refuse une URL ou un script scanne", () => {
    expect(parseScannedCode("https://example.test/PAL-2026-000123").error?.code).toBe("DANGEROUS_VALUE");
    expect(parseScannedCode("<script>alert(1)</script>").error?.code).toBe("DANGEROUS_VALUE");
  });

  it("refuse un chemin systeme ou une valeur trop longue", () => {
    expect(parseScannedCode("..\\secret").error?.code).toBe("DANGEROUS_VALUE");
    expect(parseScannedCode("P".repeat(97)).error?.code).toBe("TOO_LONG");
  });

  it("accepte une adresse rack generique valide", () => {
    expect(parseScannedCode("USINE1-STOCK-G-01-N1-P01").parsedCode).toMatchObject({
      kind: "LOCATION",
      code: "USINE1-STOCK-G-01-N1-P01",
      aisle: "G",
      bay: 1,
      level: 1,
      depth: 1,
    });
    expect(parseScannedCode("USINE1-STOCK-F-20-N4-P10").parsedCode).toMatchObject({
      kind: "LOCATION",
      code: "USINE1-STOCK-F-20-N4-P10",
      aisle: "F",
      bay: 20,
      level: 4,
      depth: 10,
    });
  });

  it("refuse un emplacement avec une travée ou profondeur mal formatee", () => {
    expect(parseScannedCode("USINE1-STOCK-G-1-N1-P01").error?.code).toBe("UNKNOWN_FORMAT");
    expect(parseScannedCode("USINE1-STOCK-G-01-N1-P00").error?.code).toBe("UNKNOWN_FORMAT");
  });
});

/** Le quai reste une adresse sans profondeur, y compris sous le préfixe imprimé des étiquettes d'emplacement. */
it("identifie une position de quai sans inventer de rack ni de niveau",()=>{
 expect(parseScannedCode("LOCATION:pos-depot-stock-q01").parsedCode).toEqual({kind:"POSITION",rawValue:"LOCATION:pos-depot-stock-q01",code:"POS-DEPOT-STOCK-Q01",siteCode:"DEPOT",zoneCode:"STOCK",positionCode:"Q01"});
 expect(parseScannedCode("POS-DEPOT-STOCK-01").parsedCode?.kind).toBe("RACK");
 expect(parseScannedCode("POS-DEPOT-STOCK-<Q01>").error).not.toBeNull();
});
