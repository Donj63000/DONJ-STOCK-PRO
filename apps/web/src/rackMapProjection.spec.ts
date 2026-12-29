/**
 * Commentaire pedagogique :
 * Ce fichier concerne l interface utilisateur React utilisee sur PC et mobile.
 * Ce test explique le scenario verifie, le risque evite et la garantie attendue.
 * Je commente ce code car la carte 2D/3D doit rester une projection visuelle, jamais la verite metier.
 * Les commentaires expliquent l intention metier sans changer le comportement du code.
 */
import { describe, expect, it } from "vitest";
import { Box3, Color, Matrix4, Vector3 } from "three";
import { createRackSteel } from "./rackMapSteel";
import { getMainMapBounds, getRackCameraOffset } from "./rackMapFraming";
import type { RackMapLocation, RackMapPalletSummary } from "@rack-stock-pro/contracts";
import {
  buildPalletTransform,
  calculateFocusedRackSceneBounds,
  buildRackMapSceneItems,
  calculateRackFrameBounds,
  getPalletColorGroup,
  getRackEntryMarkerTransform,
  getFocusedRackTransform,
  getRackKey,
  getRackLabel,
  getRackLabelPosition,
  getRackShortLabel,
  getRackLevelRailY,
  groupRackMapSceneItems,
  showsRackEntry,
} from "./rackMapProjection";

describe("projection carte racks 3D", () => {
  /** Je mesure les éléments réellement envoyés à Three.js, puis je recherche
   * tout obstacle graphique dans la voie centrale, du sol au haut de la file.
   * Les palettes présentes restent des obstacles physiques gérés par le serveur. */
  it.each([[0, 1300], [0, -1300], [1300, 0], [-1300, 0]])(
    "laisse le passage du chariot libre sur l'axe %i, %i", (dx, dy) => {
      const slots = [1, 2].flatMap(level => [1, 2, 3, 4].map(depth => ({
        ...location(String(level) + depth, "USINE1-STOCK-E-02-N" + level + "-P0" + depth, "E", 2, depth),
        level, isGroundLevel: level === 1, xMm: depth * dx, yMm: depth * dy, zMm: (level - 1) * 2000,
        widthMm: 1200, depthMm: 1200, heightMm: 1800,
      })));
      const items = buildRackMapSceneItems(slots);
      const rack = groupRackMapSceneItems(items)[0]!;
      const bounds = getMainMapBounds([rack], rack, rack.rackKey);
      const camera = getRackCameraOffset(bounds, 1.6, 42);
      expect(camera.x * dx + camera.z * dy).toBeLessThan(0);
      const pallet = buildPalletTransform(items[0]!);
      expect(pallet.position.y - pallet.size.y / 2).toBeCloseTo(0);
      for (const compact of [false, true]) {
        const { frame, rail } = createRackSteel(rack, compact);
        const matrix = new Matrix4();
        const across = dx === 0 ? "x" : "z";
        expect(rail.count).toBeGreaterThan(0);
        for (const mesh of [frame, rail]) {
          for (let i = 0; i < mesh.count; i++) {
            mesh.getMatrixAt(i, matrix);
            const box = new Box3(new Vector3(-.5, -.5, -.5), new Vector3(.5, .5, .5)).applyMatrix4(matrix);
            expect(box.max[across] < -0.4 || box.min[across] > 0.4).toBe(true);
            if (mesh === rail) expect(box.min.y + rack.bounds.center.y).toBeGreaterThan(1.9);
          }
          mesh.dispose();
          for (const material of [mesh.material].flat()) material.dispose();
        }
        frame.geometry.dispose();
      }
    },
  );
  /** Une travée libre s'utilise par le côté. Les diagonales restent aux
   * extrémités, même si les cases sont numérotées comme une file profonde. */
  it.each([[0, 1300], [0, -1300], [1300, 0], [-1300, 0]])(
    "conserve les faces latérales ouvertes et sans entrée sur l'axe %i, %i", (dx, dy) => {
      const slots = [1, 2, 3, 4].map(depth => ({
        ...location(String(depth), "DEPOT-RESERVE-A1-01-N1-P0" + depth, "A1", 1, depth),
        rackAccessMode: "FREE" as const, isGroundLevel: false, xMm: depth * dx, yMm: depth * dy, zMm: 1000,
        widthMm: 1200, depthMm: 1200, heightMm: 1800,
      }));
      const rack = groupRackMapSceneItems(buildRackMapSceneItems(slots))[0]!;
      expect(showsRackEntry(rack)).toBe(false);
      for (const compact of [false, true]) {
        const { frame, rail } = createRackSteel(rack, compact);
        const matrix = new Matrix4();
        const color = new Color();
        const along = dx === 0 ? "z" : "x";
        let braces = 0;
        for (let i = 0; i < frame.count; i++) {
          frame.getColorAt(i, color);
          if (color.getHexString() !== "7395a6") continue;
          braces++;
          frame.getMatrixAt(i, matrix);
          const box = new Box3(new Vector3(-.5, -.5, -.5), new Vector3(.5, .5, .5)).applyMatrix4(matrix);
          expect(box.max[along] < -2 || box.min[along] > 2).toBe(true);
        }
        expect(braces).toBeGreaterThanOrEqual(2);
        for (const mesh of [frame, rail]) {
          mesh.dispose();
          for (const material of [mesh.material].flat()) material.dispose();
        }
        frame.geometry.dispose();
      }
    },
  );

  it("represente les etats de stock sans dependance aux types de produits", () => {
    expect(getPalletColorGroup(pallet("FORMAT-LIBRE"))).toBe("IN_STOCK");
    expect(getPalletColorGroup({ ...pallet(null), status: "QUARANTINE" })).toBe("QUARANTINE");
    expect(getPalletColorGroup({ ...pallet(null), status: "BLOCKED" })).toBe("BLOCKED");
    expect(getPalletColorGroup(null)).toBe("AVAILABLE");
  });

  it("separe les allees E et F meme sans coordonnees explicites", () => {
    const items = buildRackMapSceneItems([
      location("1", "USINE1-STOCK-E-02-N1-P01", "E", 2, 1),
      location("2", "USINE1-STOCK-F-03-N1-P01", "F", 3, 1),
    ]);

    const eItem = items.find((item) => item.location.aisle === "E");
    const fItem = items.find((item) => item.location.aisle === "F");

    expect(eItem).toBeDefined();
    expect(fItem).toBeDefined();
    expect(Math.abs((eItem?.position.x ?? 0) - (fItem?.position.x ?? 0))).toBeGreaterThan(1.2);
  });

  it("calcule une cle et un libelle rack stables", () => {
    const rackLocation = location("1", "USINE1-STOCK-F-10-N1-P01", "F", 10, 1);

    expect(getRackKey(rackLocation)).toBe("USINE1::STOCK::F::10");
    expect(getRackLabel(rackLocation)).toBe("USINE1/STOCK F10");
    expect(getRackShortLabel(rackLocation)).toBe("F10");
    expect(getRackShortLabel(location("2", "USINE1-STOCK-E-02-N1-P01", "E", 2, 1))).toBe("E02");
  });

  it("inclut le site et la zone dans la cle rack interne", () => {
    const stockLocation = location("1", "USINE1-STOCK-E-02-N1-P01", "E", 2, 1);
    const coldLocation: RackMapLocation = {
      ...stockLocation,
      id: "2",
      code: "USINE1-FROID-E-02-N1-P01",
      zoneCode: "FROID",
    };

    expect(getRackKey(stockLocation)).toBe("USINE1::STOCK::E::2");
    expect(getRackKey(coldLocation)).toBe("USINE1::FROID::E::2");
  });

  it("regroupe les emplacements par allee et travee sans cote physique", () => {
    const front = location("1", "USINE1-STOCK-E-02-N1-P01", "E", 2, 1);
    const deep = location("2", "USINE1-STOCK-E-02-N1-P05", "E", 2, 5);

    expect(getRackKey(front)).toBe("USINE1::STOCK::E::2");
    expect(getRackKey(deep)).toBe("USINE1::STOCK::E::2");

    const racks = groupRackMapSceneItems(buildRackMapSceneItems([front, deep]));

    expect(racks.map((rack) => rack.rackKey)).toEqual(["USINE1::STOCK::E::2"]);
    expect(racks.map((rack) => rack.label)).toEqual(["USINE1/STOCK E02"]);
    expect(racks.map((rack) => rack.sceneLabel)).toEqual(["E02"]);
  });

  it("conserve l'etat de rendu d'une palette hors filtre", () => {
    const [matchingItem] = buildRackMapSceneItems([
      {
        ...location("1", "USINE1-STOCK-E-02-N1-P01", "E", 2, 1),
        pallet: pallet("ROULEAU"),
      },
    ]);
    const [mutedItem] = buildRackMapSceneItems(
      [
        {
          ...location("1", "USINE1-STOCK-E-02-N1-P01", "E", 2, 1),
          pallet: pallet("ROULEAU"),
        },
      ],
      new Set(["1"]),
    );

    expect(matchingItem?.palletRenderState).toBe("MATCH");
    expect(mutedItem?.palletRenderState).toBe("OUT_OF_FILTER");
    expect(mutedItem?.location.pallet?.code).toBe("PAL-2026-000001");
  });

  it("centre les labels de rack sur les bounds de la travee", () => {
    const items = buildRackMapSceneItems([
      location("1", "USINE1-STOCK-F-10-N1-P01", "F", 10, 1),
      location("2", "USINE1-STOCK-F-10-N1-P10", "F", 10, 10),
      location("3", "USINE1-STOCK-F-10-N3-P03", "F", 10, 3),
    ]);
    const rack = groupRackMapSceneItems(items)[0];

    if (!rack) {
      throw new Error("Rack attendu.");
    }

    const labelPosition = getRackLabelPosition(rack);

    expect(labelPosition.x).toBeCloseTo(rack.bounds.center.x);
    expect(labelPosition.y).toBeGreaterThan(rack.bounds.max.y);
    expect(labelPosition.z).toBeLessThan(rack.bounds.min.z);
  });

  it("place le repere d'entree devant le rack cote P01", () => {
    const rack = groupRackMapSceneItems(
      buildRackMapSceneItems([
        location("1", "USINE1-STOCK-E-12-N1-P01", "E", 12, 1),
        location("2", "USINE1-STOCK-E-12-N1-P05", "E", 12, 5),
      ]),
    )[0];

    if (!rack) {
      throw new Error("Rack attendu.");
    }

    const frame = calculateRackFrameBounds(rack);
    const marker = getRackEntryMarkerTransform(rack);

    expect(marker.lineStart.z).toBeLessThan(frame.min.z);
    expect(marker.lineEnd.z).toBeLessThan(frame.min.z);
    expect(marker.arrowStart.z).toBeLessThan(marker.arrowEnd.z);
    expect(marker.arrowEnd.z).toBeLessThan(frame.center.z);
    expect(marker.labelPosition.z).toBeLessThan(frame.min.z);
    expect(marker.lineStart.x).toBeGreaterThanOrEqual(frame.min.x);
    expect(marker.lineEnd.x).toBeLessThanOrEqual(frame.max.x);
  });

  it("place P05 au fond du rack E par rapport a l'entree P01", () => {
    const items = buildRackMapSceneItems([
      location("1", "USINE1-STOCK-E-12-N1-P01", "E", 12, 1),
      {
        ...location("2", "USINE1-STOCK-E-12-N1-P05", "E", 12, 5),
        pallet: pallet("PLAQUES"),
      },
    ]);
    const entryItem = items.find((item) => item.location.depth === 1);
    const deepItem = items.find((item) => item.location.depth === 5);
    const rack = groupRackMapSceneItems(items)[0];

    if (!entryItem || !deepItem || !rack) {
      throw new Error("Emplacements P01 et P05 attendus.");
    }

    const marker = getRackEntryMarkerTransform(rack);
    const palletTransform = buildPalletTransform(deepItem);

    expect(marker.arrowEnd.z).toBeLessThan(entryItem.position.z);
    expect(entryItem.position.z).toBeLessThan(deepItem.position.z);
    expect(palletTransform.position.z).toBeCloseTo(deepItem.position.z);
    expect(palletTransform.position.z).toBeGreaterThan(entryItem.position.z);
  });

  it("garde un espace visuel positif entre deux cadres de racks adjacents", () => {
    const racks = groupRackMapSceneItems(
      buildRackMapSceneItems([
        location("1", "USINE1-STOCK-E-02-N1-P01", "E", 2, 1),
        location("2", "USINE1-STOCK-E-03-N1-P01", "E", 3, 1),
      ]),
    );
    const leftRack = racks[0];
    const rightRack = racks[1];

    if (!leftRack || !rightRack) {
      throw new Error("Deux racks adjacents attendus.");
    }

    const leftFrame = calculateRackFrameBounds(leftRack);
    const rightFrame = calculateRackFrameBounds(rightRack);

    expect(rightFrame.min.x - leftFrame.max.x).toBeGreaterThan(0);
  });

  it("agrandit la travée sélectionnée en gardant ses pieds au sol", () => {
    const rack = groupRackMapSceneItems(
      buildRackMapSceneItems([
        location("1", "USINE1-STOCK-F-10-N1-P01", "F", 10, 1),
        location("2", "USINE1-STOCK-F-10-N3-P10", "F", 10, 10),
      ]),
    )[0];

    if (!rack) {
      throw new Error("Rack attendu.");
    }

    const transform = getFocusedRackTransform(rack);

    expect(transform.scale).toBeGreaterThan(1);
    expect(transform.lift).toBeGreaterThan(0);
    expect(transform.position.y).toBeGreaterThan(rack.bounds.center.y);
    expect(calculateFocusedRackSceneBounds(rack).min.y).toBeCloseTo(calculateRackFrameBounds(rack).min.y);
  });

  it("calcule les limites du cadrage pour la travée sélectionnée", () => {
    const rack = groupRackMapSceneItems(
      buildRackMapSceneItems([
        location("1", "USINE1-STOCK-F-10-N1-P01", "F", 10, 1),
        location("2", "USINE1-STOCK-F-10-N3-P10", "F", 10, 10),
      ]),
    )[0];

    if (!rack) {
      throw new Error("Rack attendu.");
    }

    const frame = calculateRackFrameBounds(rack);
    const focusedBounds = calculateFocusedRackSceneBounds(rack);

    expect(focusedBounds.center.y).toBeGreaterThan(frame.center.y);
    expect(focusedBounds.max.y).toBeGreaterThan(frame.max.y);
    expect(focusedBounds.max.x - focusedBounds.min.x).toBeGreaterThan(frame.size.x);
    expect(focusedBounds.max.z - focusedBounds.min.z).toBeGreaterThan(frame.size.z);
  });

  it("ne chevauche aucun cadre de rack avec les coordonnees 3D du seed", () => {
    const racks = groupRackMapSceneItems(
      buildRackMapSceneItems(
        Array.from({ length: 35 }, (_, index) => {
          const bay = index + 2;

          return locationWithSeedCoordinates(
            `seed-${bay}`,
            `USINE1-STOCK-E-${bay.toString().padStart(2, "0")}-N1-P01`,
            bay,
          );
        }),
      ),
    );

    for (let index = 1; index < racks.length; index += 1) {
      const previousRack = racks[index - 1];
      const currentRack = racks[index];

      if (!previousRack || !currentRack) {
        throw new Error("Racks consecutifs attendus.");
      }

      const previousFrame = calculateRackFrameBounds(previousRack);
      const currentFrame = calculateRackFrameBounds(currentRack);

      expect(currentFrame.min.x - previousFrame.max.x).toBeGreaterThan(0);
    }
  });

  it("pose les palettes dans les limites de leur emplacement au-dessus des rails", () => {
    const [item] = buildRackMapSceneItems([
      {
        ...location("1", "USINE1-STOCK-E-02-N2-P03", "E", 2, 3),
        level: 2,
        pallet: pallet("PLAQUES"),
      },
    ]);

    if (!item) {
      throw new Error("Emplacement attendu.");
    }

    const transform = buildPalletTransform(item);
    const railTopY = getRackLevelRailY(item) + 0.04;
    const palletBottomY = transform.position.y - transform.size.y / 2;

    expect(transform.position.x).toBeCloseTo(item.position.x);
    expect(transform.position.z).toBeCloseTo(item.position.z);
    expect(palletBottomY).toBeGreaterThan(railTopY);
    expect(transform.position.x - transform.size.x / 2).toBeGreaterThanOrEqual(item.position.x - item.size.x / 2);
    expect(transform.position.x + transform.size.x / 2).toBeLessThanOrEqual(item.position.x + item.size.x / 2);
    expect(transform.position.z - transform.size.z / 2).toBeGreaterThanOrEqual(item.position.z - item.size.z / 2);
    expect(transform.position.z + transform.size.z / 2).toBeLessThanOrEqual(item.position.z + item.size.z / 2);
  });

  // Les deux contrats décrivent la même travée. Le bas de N1 sur lisse reste à
  // 20 cm du sol, et les centres restent identiques malgré les hauteurs différentes.
  it("respecte les centres Rust et les bases historiques pour deux hauteurs de case", () => {
    const lower = { ...location("n1", "DEPOT-STOCK-E-02-N1-P01", "E", 2, 1),
      level: 1, heightMm: 1200, xMm: 400, yMm: 600, isGroundLevel: false };
    const upper = { ...lower, id: "n2", code: "DEPOT-STOCK-E-02-N2-P01", level: 2, heightMm: 1600 };
    const centered = buildRackMapSceneItems([
      { ...lower, zReference: "CENTER", zMm: 800 },
      { ...upper, zReference: "CENTER", zMm: 2300 },
    ]);
    const historical = buildRackMapSceneItems([
      { ...lower, zMm: 200 },
      { ...upper, zReference: "BASE", zMm: 1500 },
    ]);
    expect(centered.map(item => item.position)).toEqual(historical.map(item => item.position));
    expect(centered[0]?.position.y).toBeCloseTo(0.8);
    expect(centered[1]?.position.y).toBeCloseTo(2.3);
    expect(centered[0]?.location.zMm).toBe(800);
  });

  it("interprète une cote historique sans repère comme le bas de la case", () => {
    const [item] = buildRackMapSceneItems([
      {
        ...location("1", "USINE1-STOCK-E-02-N1-P01", "E", 2, 1),
        level: 1,
        heightMm: 1600,
        zMm: 0,
      },
    ]);

    if (!item) {
      throw new Error("Emplacement N1 attendu.");
    }

    const levelBaseY = item.position.y - item.size.y / 2;

    expect(levelBaseY).toBeCloseTo(0);
    expect(item.position.y).toBeGreaterThan(levelBaseY);
    expect(getRackLevelRailY(item)).toBeGreaterThan(levelBaseY);
  });

  it("ne chevauche pas deux palettes de meme hauteur entre N1 et N2", () => {
    const items = buildRackMapSceneItems([
      {
        ...location("n1", "USINE1-STOCK-E-02-N1-P03", "E", 2, 3),
        level: 1,
        heightMm: 1600,
        xMm: 2800,
        yMm: 3900,
        zMm: 0,
        pallet: pallet("PLAQUES", { heightMm: 1450 }),
      },
      {
        ...location("n2", "USINE1-STOCK-E-02-N2-P03", "E", 2, 3),
        level: 2,
        heightMm: 1600,
        xMm: 2800,
        yMm: 3900,
        zMm: 1800,
        pallet: pallet("PLAQUES", { heightMm: 1450 }),
      },
    ]);
    const n1 = items.find((item) => item.location.level === 1);
    const n2 = items.find((item) => item.location.level === 2);

    if (!n1 || !n2) {
      throw new Error("Emplacements N1 et N2 attendus.");
    }

    const n1Transform = buildPalletTransform(n1);
    const n2Transform = buildPalletTransform(n2);
    const n1TopY = n1Transform.position.y + n1Transform.size.y / 2;
    const n2BottomY = n2Transform.position.y - n2Transform.size.y / 2;

    expect(n1TopY).toBeLessThan(n2BottomY);
  });

  it("utilise la hauteur reelle de la palette quand elle est disponible", () => {
    const [item] = buildRackMapSceneItems([
      {
        ...location("1", "USINE1-STOCK-E-02-N1-P01", "E", 2, 1),
        heightMm: 1600,
        pallet: pallet("PLAQUES", { heightMm: 1289 }),
      },
    ]);

    if (!item) {
      throw new Error("Emplacement avec palette attendue.");
    }

    expect(buildPalletTransform(item).size.y).toBeCloseTo(1.289);
  });

  it("plafonne la hauteur reelle de la palette a la hauteur utile de l'emplacement", () => {
    const [item] = buildRackMapSceneItems([
      {
        ...location("1", "USINE1-STOCK-E-02-N1-P01", "E", 2, 1),
        heightMm: 1600,
        pallet: pallet("PLAQUES", { heightMm: 1900 }),
      },
    ]);

    if (!item) {
      throw new Error("Emplacement avec palette attendue.");
    }

    expect(buildPalletTransform(item).size.y).toBeCloseTo(item.size.y);
  });

  /** Deux N1 peuvent avoir des supports différents. Une palette sur lisse
   * est surélevée, une palette déclarée au sol touche la base de la case. */
  it.each([true, false])("respecte la déclaration du sol en N1 (%s)", isGroundLevel => {
    const [item] = buildRackMapSceneItems([
      {
        ...location("1", "USINE1-STOCK-E-02-N1-P01", "E", 2, 1),
        level: 1,
        isGroundLevel,
        zMm: 0,
        pallet: pallet("PLAQUES"),
      },
    ]);

    if (!item) {
      throw new Error("Emplacement attendu.");
    }

    const transform = buildPalletTransform(item);
    const palletBottomY = transform.position.y - transform.size.y / 2;

    if (isGroundLevel) expect(palletBottomY).toBeCloseTo(0);
    else expect(palletBottomY).toBeGreaterThan(0);
  });

  it("conserve la palette dans le cadre visuel de son rack", () => {
    const [item] = buildRackMapSceneItems([
      {
        ...locationWithSeedCoordinates("1", "USINE1-STOCK-E-02-N2-P03", 2),
        depth: 3,
        yMm: 3900,
        level: 2,
        zMm: 3600,
        pallet: pallet("PLAQUES"),
      },
    ]);

    if (!item) {
      throw new Error("Emplacement avec palette attendu.");
    }

    const rack = groupRackMapSceneItems([item])[0];

    if (!rack) {
      throw new Error("Rack attendu.");
    }

    const frame = calculateRackFrameBounds(rack);
    const transform = buildPalletTransform(item);

    expect(transform.position.x - transform.size.x / 2).toBeGreaterThanOrEqual(frame.min.x);
    expect(transform.position.x + transform.size.x / 2).toBeLessThanOrEqual(frame.max.x);
    expect(transform.position.y - transform.size.y / 2).toBeGreaterThanOrEqual(frame.min.y);
    expect(transform.position.y + transform.size.y / 2).toBeLessThanOrEqual(frame.max.y);
    expect(transform.position.z - transform.size.z / 2).toBeGreaterThanOrEqual(frame.min.z);
    expect(transform.position.z + transform.size.z / 2).toBeLessThanOrEqual(frame.max.z);
  });

  it("utilise le fallback complet si les coordonnees importees sont incompletes", () => {
    const completeItems = buildRackMapSceneItems([
      location("anchor", "USINE1-STOCK-E-02-N2-P03", "E", 2, 3),
      {
        ...location("complete", "USINE1-STOCK-E-03-N2-P03", "E", 3, 3),
        level: 2,
        xMm: 4200,
        yMm: 3900,
        zMm: 3600,
      },
    ]);
    const partialItems = buildRackMapSceneItems([
      location("anchor", "USINE1-STOCK-E-02-N2-P03", "E", 2, 3),
      {
        ...location("partial", "USINE1-STOCK-E-03-N2-P03", "E", 3, 3),
        level: 2,
        xMm: 999999,
        yMm: null,
        zMm: 3600,
      },
    ]);
    const fallbackItems = buildRackMapSceneItems([
      location("anchor", "USINE1-STOCK-E-02-N2-P03", "E", 2, 3),
      {
        ...location("fallback", "USINE1-STOCK-E-03-N2-P03", "E", 3, 3),
        level: 2,
      },
    ]);
    const completeItem = completeItems.find((item) => item.location.id === "complete");
    const partialItem = partialItems.find((item) => item.location.id === "partial");
    const fallbackItem = fallbackItems.find((item) => item.location.id === "fallback");

    if (!completeItem || !partialItem || !fallbackItem) {
      throw new Error("Emplacements projetes attendus.");
    }

    expect(partialItem.position).toEqual(fallbackItem.position);
    expect(partialItem.position).not.toEqual(completeItem.position);
  });
  /** Je protege les installations dont les allees ont le meme prefixe ou plusieurs sites. */
  it("separe A1, A2 et les homonymes de sites dans la projection sans coordonnees", () => {
    const base = location("1", "SITE-ZONE-A1-01-N1-P01", "A1", 1, 1);
    const items = buildRackMapSceneItems([base, { ...base, id: "2", aisle: "A2" }, { ...base, id: "3", siteCode: "SITE2" }]);
    expect(new Set(items.map((item) => item.position.x)).size).toBe(3);
    expect(new Set(items.map((item) => item.rackKey)).size).toBe(3);
  });

  /** Je verifie le cote d'approche pour les quatre orientations configurables d'un rack. */
  it.each([[1300, 0], [-1300, 0], [0, 1300], [0, -1300]])("place l'entree du cote P01 pour le pas %i/%i", (xStep, yStep) => {
    const base = { ...location("1", "SITE-ZONE-A1-01-N1-P01", "A1", 1, 1), widthMm: 1200, depthMm: 1200, heightMm: 1600, xMm: 0, yMm: 0, zMm: 400, isGroundLevel: false };
    const items = buildRackMapSceneItems([base, { ...base, id: "2", depth: 2, xMm: xStep, yMm: yStep }]);
    const rack = groupRackMapSceneItems(items)[0];
    const entry = items[0];
    if (!rack || !entry) throw new Error("Rack attendu");
    const marker = getRackEntryMarkerTransform(rack);
    const approachDot = (entry.position.x - marker.arrowStart.x) * xStep + (entry.position.z - marker.arrowStart.z) * yStep;
    expect(approachDot).toBeGreaterThan(0);
    expect(entry.position.y).toBeCloseTo(1.2);
  });
});

function pallet(
  productFormat: string | null,
  options: { heightMm?: number | null } = {},
): RackMapPalletSummary {
  return {
    id: "1",
    code: "PAL-2026-000001",
    status: "IN_STOCK",
    productReference: productFormat ? `CARTON-${productFormat.replace(/_/gu, "-")}` : null,
    productName: null,
    productId: "1",
    familyId: null, familyLabel: null, formatId: null, formatLabel: null,
    storageCategoryId: null,
    storageCategoryLabel: null,
    palletSupportId: "1",
    palletSupportLabel: "Support test",
    palletCharacteristics: [{ id: "tag-white", label: "Blanc", archivedAt: null }],
    batchLotNumber: null,
    dlc: null,
    grossWeightKg: null,
    heightMm: options.heightMm ?? null,
    netWeightKg: null,
    items: [],
    isMixed: false,
  };
}

function location(
  id: string,
  code: string,
  aisle: RackMapLocation["aisle"],
  bay: number,
  depth: number,
): RackMapLocation {
  return {
    id,
    code,
    status: "AVAILABLE",
    siteCode: "USINE1",
    zoneCode: "STOCK",
    aisle,
    bay,
    level: 1,
    depth,
    rackAccessMode: "SINGLE_SIDE_LIFO",
    rackStatus: "AVAILABLE",
    storageCategoryId: null,
    storageCategoryLabel: null,
    isGroundLevel: true,
    widthMm: null,
    depthMm: null,
    heightMm: null,
    maxWeightKg: null,
    xMm: null,
    yMm: null,
    zMm: null,
    pallet: null,
    isAccessible: true,
    blockedByPalletCodes: [],
  };
}

function locationWithSeedCoordinates(id: string, code: string, bay: number): RackMapLocation {
  return {
    ...location(id, code, "E", bay, 1),
    widthMm: 1200,
    depthMm: 1200,
    heightMm: 1600,
    xMm: bay * 1400,
    yMm: 1300,
    zMm: 1800,
  };
}

