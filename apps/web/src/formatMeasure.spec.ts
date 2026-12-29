/** Je vérifie qu'un cariste ne confondra pas douze rouleaux et douze mille,
 * et qu'un responsable conserve les millièmes même pour un très grand total. */
import { expect, it } from "vitest";
import { formatMeasure, formatWeights } from "./formatMeasure";

it.each([
  ["12.000", "12"], ["12.010", "12,01"], ["12000", "12\u202f000"],
  ["0.000", "0"], ["-1.125", "-1,125"], [null, "Non renseigné"],
  ["9007199254740993.001", "9\u202f007\u202f199\u202f254\u202f740\u202f993,001"],
])("affiche la mesure %s en français", (value, label) => {
  expect(formatMeasure(value)).toBe(label);
});

it("omet l'unité d'un poids inconnu", () => {
  expect(formatWeights("125.500", null)).toBe("125,5 kg brut / Poids net non renseigné");
});
