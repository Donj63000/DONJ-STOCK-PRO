/**
 * Commentaire pedagogique :
 * Ce fichier concerne les regles metier pures partagees entre backend et frontend.
 * Ce test explique le scenario verifie, le risque evite et la garantie attendue.
 * Je commente ce code pour qu un non-dev comprenne quel comportement est protege par le test.
 * Les commentaires expliquent l intention metier sans changer le comportement du code.
 */
import { describe, expect, it } from "vitest";
import {
  doesStorageLocationWeightLimitApply,
  groundStorageLevel,
  isGroundStorageLevel,
  readEffectiveLocationMaxWeightKg,
} from "./rack-levels";

describe("niveaux de rack", () => {
  it("respecte le choix physique du niveau sans inferer le sol depuis son numero", () => {
    expect(groundStorageLevel).toBe(1);
    expect(isGroundStorageLevel(true)).toBe(true);
    expect(isGroundStorageLevel(false)).toBe(false);
  });

  it("controle toute capacite configuree meme au sol", () => {
    expect(doesStorageLocationWeightLimitApply(null)).toBe(false);
    expect(doesStorageLocationWeightLimitApply("800")).toBe(true);
    expect(readEffectiveLocationMaxWeightKg("800")).toBe("800");
    expect(readEffectiveLocationMaxWeightKg(null)).toBeNull();
  });
});
