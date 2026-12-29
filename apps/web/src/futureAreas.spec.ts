/**
 * Commentaire pedagogique :
 * Ce fichier concerne l interface utilisateur React utilisee sur PC et mobile.
 * Ce test explique le scenario verifie, le risque evite et la garantie attendue.
 * Je commente ce code pour qu un non-dev comprenne quel comportement est protege par le test.
 * Les commentaires expliquent l intention metier sans changer le comportement du code.
 */
import { describe, expect, it } from "vitest";
import { futureAreas } from "./futureAreas";

describe("futureAreas", () => {
  it("declare les zones MVP attendues", () => {
    expect(futureAreas.map((area) => area.title)).toEqual(["Scan", "Carte 2D", "Palettes", "Emplacements"]);
  });
});
