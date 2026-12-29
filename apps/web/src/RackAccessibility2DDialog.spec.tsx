/** Je vérifie que le schéma respecte le passage et les interdictions, même sans palette devant la cible. */
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { RackMapLocation } from "@rack-stock-pro/contracts";
import { RackAccessibility2DDialog } from "./RackAccessibility2DDialog";

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  container = document.createElement("div");
  container.id = "root";
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => {
    root.unmount();
  });
  document.body.innerHTML = "";
});

describe("RackAccessibility2DDialog", () => {
  /** Une adresse P01 reste lisible sur une travée latérale, sans flèche ni indication d'une face obligatoire. */
  function expectNoEntry(): void {
    expect(document.querySelector(".rack-access-2d-entry")).toBeNull();
    expect(document.body.textContent).not.toMatch(/entrée|côté de l’allée|vue de face|rack en profondeur|devant la sélection/iu);
    expect(document.querySelector("caption")?.textContent).toContain("niveaux et positions");
  }

  /** Le mode libre ne doit jamais présenter la consigne réservée aux profondeurs LIFO. */
  it("explique le mode libre sans confondre présence et obstacle", () => {
    const target = createLocation({ level: 1, depth: 2, palletCode: "PAL-CIBLE" });
    renderDialog({
      locations: [
        { ...target, rackAccessMode: "FREE" },
        { ...createLocation({ level: 1, depth: 1, palletCode: "PAL-AUTRE" }), rackAccessMode: "FREE" },
      ],
      targetLocationCode: target.code,
    });
    expect(document.querySelector(".rack-access-2d-rule")?.textContent).toContain("accès libre");
    expectNoEntry();
    expect(document.body.textContent).toContain(target.code);
    expect(document.querySelector(".rack-access-2d-cell.is-blocker")).toBeNull();
    expect(document.querySelector(".rack-access-2d-summary")?.textContent).toContain("Accès direct");
  });

  /** Plusieurs niveaux en P01 ne forment jamais une file en profondeur. */
  it("conserve l'adresse et le blocage d'une travée LIFO à profondeur unique sans imposer de face", () => {
    const target = createLocation({ level: 2, depth: 1, palletCode: "PAL-CIBLE" });
    renderDialog({
      locations: [createLocation({ level: 1, depth: 1, palletCode: null }), { ...target, rackStatus: "BLOCKED" }],
      targetLocationCode: target.code,
    });
    expectNoEntry();
    expect(document.body.textContent).toContain(target.code);
    expect(document.body.textContent).toContain("Rack bloqué");
    expect(document.querySelector(".rack-access-2d-check")).toBeNull();
  });

  /** Les anciens modes, les données contradictoires et les fragments sans P01 ne prouvent aucun sens de circulation. */
  it.each([
    ["DOUBLE_SIDE", "DOUBLE_SIDE", 1],
    ["DRIVE_IN", "DRIVE_IN", 1],
    ["PUSH_BACK", "PUSH_BACK", 1],
    ["FREE", "SINGLE_SIDE_LIFO", 1],
    ["SINGLE_SIDE_LIFO", "SINGLE_SIDE_LIFO", 2],
  ] as const)("n'invente pas de flèche pour %s et %s à partir de la profondeur %i", (front, rear, depth) => {
    const target = createLocation({ level: 1, depth: depth + 1, palletCode: "PAL-CIBLE", blockedByPalletCodes: ["PAL-OBSTACLE"] });
    renderDialog({
      locations: [
        { ...createLocation({ level: 1, depth, palletCode: "PAL-OBSTACLE" }), rackAccessMode: front },
        { ...target, rackAccessMode: rear },
      ],
      targetLocationCode: target.code,
    });
    expectNoEntry();
    expect(document.querySelector(".rack-access-2d-sequence")?.textContent).toContain("PAL-OBSTACLE");
    expect(document.body.textContent).toContain(target.code);
  });

  /** La géométrie de toute la travée compte, même quand l'opérateur consulte sa première case. */
  it("dessine l'entrée en P01 d'une file LIFO complète sur deux profondeurs", () => {
    const target = createLocation({ level: 1, depth: 1, palletCode: "PAL-CIBLE" });
    renderDialog({
      locations: [createLocation({ level: 1, depth: 2, palletCode: null }), target],
      targetLocationCode: target.code,
    });
    expect(document.querySelector(".rack-access-2d-entry")?.textContent).toContain("Entrée P01");
    expect(document.querySelectorAll(".rack-access-2d-entry i")).toHaveLength(1);
    expect(document.querySelector("caption")?.textContent).toContain("entrée côté P01");
    expect(document.querySelector(".rack-access-2d-rule")?.textContent).toContain("du côté de l’allée");
  });

  /** N1 est une adresse. Seule la déclaration de la case autorise la mention du sol. */
  it.each([false, true])("affiche le sol uniquement si N1 est déclaré au sol (%s)", (ground) => {
    const target = { ...createLocation({ level: 1, depth: 1, palletCode: null }), isGroundLevel: ground };
    renderDialog({ locations: [target], targetLocationCode: target.code });
    const position = document.querySelector(".rack-access-2d-position")!;
    expect(position.textContent?.includes("Sol")).toBe(ground);
    expect(position.parentElement?.getAttribute("aria-label")?.includes("au sol")).toBe(ground);
  });

  /** Une réponse partielle ou une restriction sans palette identifiée ne permet pas de promettre le passage. */
  it.each([
    { codes: [], message: "Accès à vérifier" },
    { codes: ["PAL-ABSENTE"], message: "Plan incomplet" },
  ])("conserve l'avertissement $message si le serveur refuse l'accès", ({ codes, message }) => {
    const target = createLocation({ level: 1, depth: 2, palletCode: "PAL-CIBLE", blockedByPalletCodes: codes });
    renderDialog({ locations: [{ ...target, isAccessible: false }], targetLocationCode: target.code });
    expect(document.body.textContent).toContain(message);
    expect(document.body.textContent).not.toContain("Accès direct");
  });

  /** L'ancien serveur renvoie parfois isAccessible même pour une case interdite. */
  it.each([
    ["BLOCKED", "Emplacement bloqué"],
    ["RESERVED", "Emplacement réservé"],
    ["MAINTENANCE", "Emplacement en maintenance"],
    ["DISABLED", "Emplacement désactivé"],
  ] as const)("signale %s sans coche verte ni consigne d'accès libre", (status, reason) => {
    const target = createLocation({ level: 1, depth: 1, palletCode: "PAL-CIBLE" });
    renderDialog({ locations: [{ ...target, rackAccessMode: "FREE", status }], targetLocationCode: target.code });
    const cell = document.querySelector(".rack-access-2d-cell.is-restricted");
    expect(cell?.getAttribute("aria-label")).toContain(reason);
    expect(document.querySelector(".rack-access-2d-check")).toBeNull();
    expect(document.querySelector(".rack-access-2d-summary")?.textContent).toContain(reason);
    expect(document.body.textContent).not.toMatch(/accès (direct|libre)/iu);
  });

  /** Une position vide peut rester indisponible au rangement. */
  it("décrit une case sans palette sans annoncer d'accès direct", () => {
    const target = createLocation({ level: 1, depth: 1, palletCode: null });
    renderDialog({ locations: [{ ...target, status: "BLOCKED" }], targetLocationCode: target.code });
    expect(document.body.textContent).toContain("Sans palette");
    expect(document.body.textContent).not.toContain("Accès direct");
    expect(document.body.textContent).not.toContain("Palette cible");
  });

  it("affiche les palettes de l'enveloppe Clark devant une cible N3/P02", () => {
    renderDialog({
      locations: [
        createLocation({ level: 1, depth: 1, palletCode: "PAL-2026-000001" }),
        createLocation({ level: 2, depth: 1, palletCode: "PAL-2026-000002" }),
        createLocation({ level: 3, depth: 1, palletCode: "PAL-2026-000003" }),
        createLocation({ level: 4, depth: 1, palletCode: "PAL-2026-000004" }),
        createLocation({ level: 1, depth: 2, palletCode: "PAL-2026-000005" }),
        createLocation({ level: 3, depth: 2, palletCode: "PAL-2026-000006", blockedByPalletCodes: [] }),
      ],
      targetLocationCode: buildLocationCode(3, 2),
    });

    const sequence = document.querySelector<HTMLElement>(".rack-access-2d-sequence");

    expect(document.querySelector(".rack-access-2d-summary")?.textContent).toContain("Premier obstacle · PAL-2026-000003 · N3 · P01");
    expect(sequence?.textContent).toContain("PAL-2026-000003");
    expect(sequence?.textContent).toContain("PAL-2026-000002");
    expect(sequence?.textContent).toContain("PAL-2026-000001");
    expect(sequence?.textContent).not.toContain("PAL-2026-000004");
    expect(sequence?.textContent).not.toContain("PAL-2026-000005");
  });

  it("affiche toutes les palettes sélectionnées d'une sortie multi-palettes en vert", () => {
    renderDialog({
      locations: [
        createLocation({ level: 1, depth: 1, palletCode: null }),
        createLocation({ level: 2, depth: 1, palletCode: null }),
        createLocation({ level: 3, depth: 1, palletCode: null }),
        createLocation({ level: 1, depth: 2, palletCode: null }),
        createLocation({ level: 2, depth: 2, palletCode: null }),
        createLocation({ level: 3, depth: 2, palletCode: null }),
        createLocation({ level: 2, depth: 3, palletCode: "PAL-2026-000070", blockedByPalletCodes: [] }),
        createLocation({ level: 3, depth: 3, palletCode: "PAL-2026-000071", blockedByPalletCodes: [] }),
        createLocation({ level: 4, depth: 3, palletCode: "PAL-2026-000072", blockedByPalletCodes: [] }),
      ],
      targetLocationCode: buildLocationCode(2, 3),
      selectedPalletCodes: ["PAL-2026-000070", "PAL-2026-000071"],
    });

    const targetCells = [...document.querySelectorAll<HTMLElement>(".rack-access-2d-cell.is-target")];
    const targetTexts = targetCells.map((cell) => cell.textContent ?? "");
    const blockerCells = [...document.querySelectorAll<HTMLElement>(".rack-access-2d-cell.is-blocker")];

    expect(targetTexts.some((text) => text.includes("PAL-000070"))).toBe(true);
    expect(targetTexts.some((text) => text.includes("PAL-000071"))).toBe(true);
    expect(targetTexts.some((text) => text.includes("PAL-000072"))).toBe(false);
    expect(blockerCells).toHaveLength(0);
    expect(document.body.textContent).toContain("2 positions sélectionnées dans ce rack");
  });

  it("permet de faire tourner les pages 2D quand la mission touche plusieurs racks", () => {
    const firstTargetCode = buildLocationCode(1, 3, "E", 2);

    renderDialog({
      locations: [
        createLocation({ aisle: "E", bay: 2, level: 1, depth: 1, palletCode: null }),
        createLocation({ aisle: "E", bay: 2, level: 1, depth: 2, palletCode: null }),
        createLocation({ aisle: "E", bay: 2, level: 1, depth: 3, palletCode: "PAL-2026-000101", blockedByPalletCodes: [] }),
        createLocation({ aisle: "F", bay: 3, level: 1, depth: 1, palletCode: null }),
        createLocation({ aisle: "F", bay: 3, level: 1, depth: 2, palletCode: null }),
        createLocation({ aisle: "F", bay: 3, level: 1, depth: 3, palletCode: "PAL-2026-000102", blockedByPalletCodes: [] }),
      ],
      targetLocationCode: firstTargetCode,
      selectedPalletCodes: ["PAL-2026-000101", "PAL-2026-000102"],
    });

    expect(document.body.textContent).toContain("Page 1/2");
    expect(document.querySelector<HTMLElement>(".rack-access-2d-content")?.textContent).toContain("Rack E02");
    expect(document.querySelector<HTMLElement>(".rack-access-2d-content")?.textContent).toContain("PAL-000101");

    const nextButton = [...document.querySelectorAll<HTMLButtonElement>("button")].find((button) =>
      button.textContent?.includes("Rack suivant"),
    );

    expect(nextButton).toBeDefined();

    act(() => {
      nextButton?.click();
    });

    expect(document.querySelector<HTMLElement>(".rack-access-2d-content")?.textContent).toContain("Rack F03");
    expect(document.querySelector<HTMLElement>(".rack-access-2d-content")?.textContent).toContain("PAL-000102");
  });
});

function renderDialog({
  locations,
  targetLocationCode,
  selectedPalletCodes = [],
}: {
  readonly locations: readonly RackMapLocation[];
  readonly targetLocationCode: string;
  readonly selectedPalletCodes?: readonly string[];
}): void {
  act(() => {
    root.render(
      <RackAccessibility2DDialog
        open
        locations={locations}
        selectedPalletCodes={selectedPalletCodes}
        targetLocationCode={targetLocationCode}
        onClose={() => undefined}
      />,
    );
  });
}

function createLocation({
  level,
  depth,
  palletCode,
  blockedByPalletCodes = [],
  aisle = "E",
  bay = 2,
}: {
  readonly level: number;
  readonly depth: number;
  readonly palletCode: string | null;
  readonly blockedByPalletCodes?: string[];
  readonly aisle?: string;
  readonly bay?: number;
}): RackMapLocation {
  return {
isGroundLevel: true,
storageCategoryLabel: "Categorie test",

    id: `loc-${aisle}-${bay}-${level}-${depth}`,
    code: buildLocationCode(level, depth, aisle, bay),
    status: palletCode ? "OCCUPIED" : "AVAILABLE",
    siteCode: "USINE1",
    zoneCode: "STOCK",
    aisle,
    bay,
    level,
    depth,
    rackAccessMode: "SINGLE_SIDE_LIFO",
    rackStatus: "AVAILABLE",
    storageCategoryId: "STANDARD",
    widthMm: 1200,
    depthMm: 1200,
    heightMm: 1600,
    maxWeightKg: "800",
    xMm: bay * 1200,
    yMm: (aisle === "F" ? 20000 : 0) + depth * 1200,
    zMm: level * 1600,
    pallet: palletCode ? createPallet(palletCode) : null,
    isAccessible: blockedByPalletCodes.length === 0,
    blockedByPalletCodes,
  };
}

function createPallet(code: string): NonNullable<RackMapLocation["pallet"]> {
  return {
productId: "product-default",
familyLabel: "Famille test",
formatLabel: "Format test",
palletSupportLabel: "Support test",
storageCategoryLabel: "Categorie test",

    id: code.toLowerCase(),
    code,
    status: "IN_STOCK",
    productReference: "CARTON-PLAQUES",
    productName: "Carton plaques",
    familyId: "CARTON",
    formatId: "PLAQUES",
    storageCategoryId: "STANDARD",
    palletSupportId: "EPAL_1_EURO",
    palletCharacteristics: [],
    batchLotNumber: "LOT-TEST",
    dlc: "2028-06-22",
    grossWeightKg: "500",
    heightMm: 1400,
    netWeightKg: "450",

    items: [],
    isMixed: false,
  };
}

function buildLocationCode(level: number, depth: number, aisle = "E", bay = 2): string {
  return `USINE1-STOCK-${aisle}-${bay.toString().padStart(2, "0")}-N${level}-P${depth.toString().padStart(2, "0")}`;
}
