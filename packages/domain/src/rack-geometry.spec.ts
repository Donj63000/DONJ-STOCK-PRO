/**
 * Commentaire pedagogique :
 * Ce fichier concerne les regles metier pures partagees entre backend et frontend.
 * Ce test explique le scenario verifie, le risque evite et la garantie attendue.
 * Je commente ce code pour qu un non-dev comprenne quel comportement est protege par le test.
 * Les commentaires expliquent l intention metier sans changer le comportement du code.
 */
import { describe, expect, it } from "vitest";
import {
  axisAlignedBoxesOverlapMm,
  buildLocationAxisAlignedBoxMm,
  calculateRackLocationCoordinates,
  mergeAxisAlignedBoxesMm,
} from "./rack-geometry";

describe("rack geometry", () => {
  it("calcule les coordonnees depuis la profondeur et le niveau", () => {
    expect(
      calculateRackLocationCoordinates(
        {
          xOriginMm: 1000,
          yOriginMm: 2000,
          zOriginMm: 0,
          xStepMm: 100,
          yStepMm: 1300,
          zStepMm: 1800,
        },
        3,
        4,
      ),
    ).toEqual({
      xMm: 1300,
      yMm: 5900,
      zMm: 3600,
    });
  });

  it("place le niveau 1 sur zOriginMm", () => {
    expect(
      calculateRackLocationCoordinates(
        {
          xOriginMm: 0,
          yOriginMm: 0,
          zOriginMm: 250,
          xStepMm: 0,
          yStepMm: 1300,
          zStepMm: 1800,
        },
        1,
        1,
      ).zMm,
    ).toBe(250);
  });

  it("detecte un chevauchement sur les trois axes", () => {
    const left = buildLocationAxisAlignedBoxMm(
      { xMm: 0, yMm: 0, zMm: 0 },
      { widthMm: 1200, depthMm: 1200, heightMm: 1600 },
    );

    const right = buildLocationAxisAlignedBoxMm(
      { xMm: 1000, yMm: 0, zMm: 0 },
      { widthMm: 1200, depthMm: 1200, heightMm: 1600 },
    );

    expect(axisAlignedBoxesOverlapMm(left, right)).toBe(true);
  });

  it("n'interprete pas un simple contact comme une collision", () => {
    const left = buildLocationAxisAlignedBoxMm(
      { xMm: 0, yMm: 0, zMm: 0 },
      { widthMm: 1200, depthMm: 1200, heightMm: 1600 },
    );

    const right = buildLocationAxisAlignedBoxMm(
      { xMm: 1200, yMm: 0, zMm: 0 },
      { widthMm: 1200, depthMm: 1200, heightMm: 1600 },
    );

    expect(axisAlignedBoxesOverlapMm(left, right)).toBe(false);
  });

  it("detecte un chevauchement positif d'un millimetre", () => {
    const left = buildLocationAxisAlignedBoxMm(
      { xMm: 0, yMm: 0, zMm: 0 },
      { widthMm: 1200, depthMm: 1200, heightMm: 1600 },
    );

    const right = buildLocationAxisAlignedBoxMm(
      { xMm: 1199, yMm: 0, zMm: 0 },
      { widthMm: 1200, depthMm: 1200, heightMm: 1600 },
    );

    expect(axisAlignedBoxesOverlapMm(left, right)).toBe(true);
  });

  it("fusionne les limites de plusieurs emplacements", () => {
    const first = buildLocationAxisAlignedBoxMm(
      { xMm: 0, yMm: 0, zMm: 0 },
      { widthMm: 1000, depthMm: 1000, heightMm: 1000 },
    );

    const second = buildLocationAxisAlignedBoxMm(
      { xMm: 2000, yMm: 3000, zMm: 4000 },
      { widthMm: 1000, depthMm: 1000, heightMm: 1000 },
    );

    expect(mergeAxisAlignedBoxesMm([first, second])).toEqual({
      minX: -500,
      maxX: 2500,
      minY: -500,
      maxY: 3500,
      minZ: -500,
      maxZ: 4500,
    });
  });
});
