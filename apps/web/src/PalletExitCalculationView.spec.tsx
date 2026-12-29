/**
 * Commentaire pedagogique :
 * Ce fichier concerne l interface utilisateur React utilisee sur PC et mobile.
 * Ce test explique le scenario verifie, le risque evite et la garantie attendue.
 * Je commente ce code pour qu un non-dev comprenne quel comportement est protege par le test.
 * Les commentaires expliquent l intention metier sans changer le comportement du code.
 */
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  CalculatePalletExitResponse,
  CreatePalletExitMissionResponse,
  RackMapLocation,
  RackMapResponse,
} from "@rack-stock-pro/contracts";
import { PalletExitCalculationView } from "./PalletExitCalculationView";
import type { NavigationProtection } from "./uiCapabilities";
// La métadonnée d'installation est une dépendance distincte du calcul métier inspecté ici.
vi.mock("./installationApi", () => ({ getInstallation: vi.fn().mockResolvedValue({ companyName: null, version: 0, sites: [] }) }));

vi.mock("./RackMapCanvas", () => ({
  RackMapCanvas: (props: {
    locations: RackMapLocation[];
    selectedLocationId: string | null;
    selectedRackKey: string | null;
    highlights?: Array<{ locationId: string; kind: string }>;
    onClearSelection: () => void;
  }) => (
    <div>
      <div
        aria-label="Canvas mock sortie palette"
        data-location-codes={props.locations.map(location => location.code).join("|")}
        data-highlight-kinds={props.highlights?.map((highlight) => `${highlight.locationId}:${highlight.kind}`).join("|")}
        data-selected-location={props.selectedLocationId ?? ""}
        data-selected-rack={props.selectedRackKey ?? ""}
      />
      <button type="button" onClick={props.onClearSelection}>
        Clic vide sortie palette
      </button>
    </div>
  ),
}));

vi.mock("./catalogueApi", async () => {
  const fixtures = await import("./catalogueTestFixtures");
  return { listCatalogueEntries: fixtures.testListCatalogueEntries, listProducts: fixtures.testListProducts };
});

let container: HTMLDivElement;
let root: Root;
let fetchMock: ReturnType<typeof vi.fn<typeof fetch>>;
let exitResponses: Array<Response | Promise<Response>>;
let missionResponses: Array<Response | Promise<Response>>;
let rackMapResponses: Response[];
let detailResponses: Array<Response | Promise<Response>>;

beforeEach(() => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  exitResponses = [];
  missionResponses = [];
  rackMapResponses = [];
  detailResponses = [];
  fetchMock = vi.fn<typeof fetch>((input) => {
    const url = readFetchUrlFromInput(input);

    if (url === "http://127.0.0.1:3000/racks") {
      return Promise.resolve(rackListResponse());
    }

    if (url.startsWith("http://127.0.0.1:3000/pallet-characteristics")) {
      return Promise.resolve(palletCharacteristicsResponse());
    }

    if (url === "http://127.0.0.1:3000/pallet-exit-missions") {
      return Promise.resolve(missionResponses.shift() ?? createPalletExitMissionResponse());
    }

    if (url.startsWith("http://127.0.0.1:3000/pallets/exit-proposals")) {
      return Promise.resolve(exitResponses.shift() ?? exitCalculationResponse());
    }

    if (url.startsWith("http://127.0.0.1:3000/storage-locations/rack-map")) {
      return Promise.resolve(rackMapResponses.shift() ?? rackMapResponse());
    }
    if (url.startsWith("http://127.0.0.1:3000/pallets/PAL-")) {
      return Promise.resolve(detailResponses.shift() ?? new Response(JSON.stringify({ message: "Fiche indisponible" }), { status: 503 }));
    }

    return Promise.reject(new Error(`Reponse API non mockee pour ${url}.`));
  });
  globalThis.fetch = fetchMock;
});

afterEach(async () => {
  await act(async () => { root.unmount(); await Promise.resolve(); });
  document.body.innerHTML = "";
  vi.restoreAllMocks();
});

describe("PalletExitCalculationView", () => {
  it("normalise le profil DLC en passant à FEFO strict et conserve les filtres de date", async () => {
    await renderView();
    await changeSelect("Profil DLC client", "LONGEST_DLC");
    await changeSelect("Mode optimisation sortie palette", "FEFO_STRICT");
    const profile = container.querySelector<HTMLSelectElement>('[aria-label="Profil DLC client"]');
    expect(profile?.value).toBe("FEFO");
    expect([...profile!.options].map((option) => option.value)).toEqual(expect.arrayContaining(["DATE_WINDOW", "TARGET_DATE"]));
    expect([...profile!.options].map((option) => option.value)).not.toEqual(expect.arrayContaining(["LONGEST_DLC", "IGNORE_DLC"]));
  });
  it("explique une palette réservée sans proposer une sortie fictive", async () => {
    const data = await exitCalculationResponse().json() as CalculatePalletExitResponse;
    data.recommendation = null;
    data.alternatives = [];
    data.stats = { ...data.stats, totalMatchingPallets: 1, eligiblePallets: 0,
      exclusions: [{ reason: "Mission en cours", count: 1 }] };
    exitResponses = [Promise.resolve(new Response(JSON.stringify(data), { status: 201 }))];
    await renderView();
    await submitForm(false);
    await waitForText("Aucune palette disponible");
    expect(container.textContent).toContain("Mission en cours · 1");
    expect(container.querySelector(".pallet-exit-confirm-button")).toBeNull();
  });

  it("interdit la création du plan affiché pendant un recalcul retardé", async () => {
    await renderView(); await submitForm(false);
    let finish: (response: Response) => void = () => undefined;
    exitResponses = [new Promise(resolve => { finish = resolve; })];
    await submitCurrentForm(false);
    expect(container.textContent).toContain("PAL-REC");
    expect(container.querySelector<HTMLButtonElement>(".pallet-exit-confirm-button")?.disabled).toBe(true);
    await clickButton("Créer la mission carriste");
    expect(readBusinessFetchCalls().filter(call => readFetchUrlFromInput(call[0]).endsWith("/pallet-exit-missions"))).toHaveLength(0);
    await act(async () => { finish(exitCalculationResponse()); await Promise.resolve(); });
    expect(container.querySelector<HTMLButtonElement>(".pallet-exit-confirm-button")?.disabled).toBe(false);
  });

  it("ignore un GET périmé pendant la création et reprend le corps capturé après HTTP 408", async () => {
    await renderView(); await submitForm(false);
    let finishOldCalculation: (response: Response) => void = () => undefined;
    exitResponses = [new Promise(resolve => { finishOldCalculation = resolve; })];
    await submitCurrentForm(false);
    // Modifier le brouillon invalide cette lecture, puis un nouveau calcul fournit le plan à capturer.
    await act(async () => {
      const lot = container.querySelector<HTMLInputElement>('[aria-label="Lot a sortir"]');
      if (!lot) throw new Error("Champ lot absent");
      setNativeValue(lot, "LOT-CAPTURE"); lot.dispatchEvent(new Event("input", { bubbles: true })); await Promise.resolve();
    });
    await submitCurrentForm(false);
    let finishCreation: (response: Response) => void = () => undefined;
    missionResponses = [new Promise(resolve => { finishCreation = resolve; })];
    await clickButton("Créer la mission carriste");
    const obsoletePayload = await exitCalculationResponse().json() as CalculatePalletExitResponse;
    obsoletePayload.recommendation = palletExitPlan("obsolete", [palletExitCandidate({ code: "PAL-OBSOLETE" })]);
    await act(async () => { finishOldCalculation(new Response(JSON.stringify(obsoletePayload), { status: 200 })); await Promise.resolve(); });
    expect(container.textContent).not.toContain("PAL-OBSOLETE");
    await act(async () => { finishCreation(new Response(JSON.stringify({ message: "Délai HTTP dépassé" }), { status: 408 })); await Promise.resolve(); });
    expect(container.textContent).toContain("Résultat serveur non confirmé");
    expect(container.textContent).toContain("PAL-REC");
    await clickButton("Créer la mission carriste");
    const calls = readBusinessFetchCalls().filter(call => readFetchUrlFromInput(call[0]).endsWith("/pallet-exit-missions"));
    expect(calls).toHaveLength(2);
    expect(calls[1]?.[1]?.body).toBe(calls[0]?.[1]?.body);
    const body = JSON.parse(readStringBody(calls[0]?.[1]?.body)) as { selectedPalletCodes: string[]; idempotencyKey: string };
    expect(body.selectedPalletCodes).toEqual(["PAL-REC"]); expect(body.idempotencyKey).toMatch(/^exit-confirm:/u);
  });

  it("met la quantité avant la création et charge la carte uniquement sur demande", async () => {
    await renderView(); await submitForm(false);
    expect(document.querySelector('[aria-label="Canvas mock sortie palette"]')).toBeNull();
    expect(readBusinessFetchCalls()).toHaveLength(1);
    const summary = container.querySelector(".exit-commercial-summary");
    const create = container.querySelector(".pallet-exit-confirm-button");
    expect((summary?.compareDocumentPosition(create!) ?? 0) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(container.querySelector(".pallet-exit-command-metrics")?.textContent).toContain("Quantité sélectionnée");
    await clickButton("Afficher la carte d'aide");
    expect(readBusinessFetchCalls()).toHaveLength(2);
  });

  it("laisse consulter le calcul au rôle de lecture sans créer une mission", async () => {
    await renderView(false); await submitForm(false);
    expect(container.textContent).toContain("PAL-REC");
    expect(container.querySelector(".pallet-exit-confirm-button")).toBeNull();
    expect(readBusinessFetchCalls().every(call => !readFetchUrlFromInput(call[0]).endsWith("/pallet-exit-missions"))).toBe(true);
  });

  it("montre un autre lot du même produit et une autre unité depuis la preuve serveur", async () => {
    const payload = await exitCalculationResponse().json() as CalculatePalletExitResponse;
    const item = palletExitCandidate().matchingItems[0];
    if (!item) throw new Error("Ligne de test absente");
    payload.recommendation = palletExitPlan("mixed", [palletExitCandidate({ isMixed: true, accompanyingItems: [
      { ...item, id: "lot-b", batchLotNumber: "LOT-B", quantity: "20.000" },
      { ...item, id: "other", productId: "other", productName: "Autre produit", quantity: "12.000", unitLabel: "pièces" },
    ] })]);
    exitResponses = [new Response(JSON.stringify(payload), { status: 200 })];
    await renderView(); await submitForm(false);
    expect(readBusinessFetchCalls()).toHaveLength(1);
    expect(container.querySelector('[aria-label="Produits accompagnants"]')?.textContent).toContain("LOT-B");
    expect(container.querySelector('[aria-label="Produits accompagnants"]')?.querySelectorAll("li")).toHaveLength(2);
    expect(container.querySelector('[aria-label="Produits accompagnants"]')?.textContent).toContain("Autre produit");
    expect(container.querySelector('[aria-label="Produits accompagnants"]')?.textContent).toContain("12.000 pièces");
    const create = container.querySelector(".pallet-exit-confirm-button");
    expect((container.querySelector('[aria-label="Produits accompagnants"]')?.compareDocumentPosition(create!) ?? 0) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("signale un ancien plan sans inventer les lignes initialement confirmées", async () => {
    const payload = await exitCalculationResponse().json() as CalculatePalletExitResponse;
    const legacy = palletExitCandidate({ isMixed: true });
    delete legacy.contentPartitionVersion; delete legacy.accompanyingItems;
    payload.recommendation = palletExitPlan("mixed", [legacy]);
    exitResponses = [new Response(JSON.stringify(payload), { status: 200 })];
    await renderView(); await submitForm(false);
    expect(container.textContent).toContain("plan historique ne contient pas de récapitulatif exhaustif");
    expect(container.querySelector('[aria-label="Produits accompagnants"]')).toBeNull();
    expect(container.querySelector<HTMLButtonElement>(".pallet-exit-confirm-button")?.disabled).toBe(false);
  });

  it("change les accompagnants avec l'option sans relire une fiche plus récente", async () => {
    const payload = await exitCalculationResponse().json() as CalculatePalletExitResponse;
    const item = palletExitCandidate().matchingItems[0];
    if (!item) throw new Error("Ligne absente");
    payload.recommendation = palletExitPlan("mixed", [palletExitCandidate({ accompanyingItems: [{ ...item, id: "old", productName: "Ancien accompagnant" }] })]);
    exitResponses = [new Response(JSON.stringify(payload), { status: 200 })];
    await renderView(); await submitForm(false);
    expect(container.textContent).toContain("Ancien accompagnant");
    await clickButton("Option 1");
    expect(container.textContent).toContain("PAL-ALT");
    expect(container.textContent).not.toContain("Ancien accompagnant");
    expect(container.textContent).toContain("Aucune ligne accompagnante");
    expect(readBusinessFetchCalls()).toHaveLength(1);
  });

  it.each([
    ["Lot a sortir", "LOT-APRES"], ["Quantite cible", "10"], ["Tolerance DLC en jours", "180"],
    ["DLC cible", "2028-01-01"], ["DLC minimale", "2027-01-01"], ["DLC maximale", "2029-12-31"],
    ["Nombre d'alternatives", "3"],
  ])("invalide un résultat déjà reçu après modification de %s", async (label, value) => {
    await renderView(); await submitForm(false);
    await act(async () => {
      const input = container.querySelector<HTMLInputElement>(`[aria-label="${label}"]`);
      if (!input) throw new Error(`Champ ${label} absent`);
      setNativeValue(input, value); input.dispatchEvent(new Event("input", { bubbles: true })); await Promise.resolve();
    });
    expect(container.querySelector(".pallet-exit-confirm-button")).toBeNull();
    expect(readBusinessFetchCalls().filter(call => readFetchUrlFromInput(call[0]).endsWith("/pallet-exit-missions"))).toHaveLength(0);
  });

  it("garde le même corps après HTTP 408 et protège la navigation et les critères capturés", async () => {
    missionResponses = [new Response(JSON.stringify({ message: "Délai HTTP dépassé" }), { status: 408 })];
    const protection = vi.fn<(value: NavigationProtection | null) => void>();
    await renderView(true, protection); await submitForm(false); await clickButton("Créer la mission carriste");
    expect(protection).toHaveBeenLastCalledWith({ pending: false, uncertain: true });
    expect(container.querySelector<HTMLFieldSetElement>("fieldset")?.disabled).toBe(true);
    expect(readPlanOptionButtons().every(button => button.disabled)).toBe(true);
    await changeSelect("Produit a sortir", "");
    expect(container.textContent).toContain("PAL-REC");
    await clickButton("Créer la mission carriste");
    const calls = readBusinessFetchCalls().filter(call => readFetchUrlFromInput(call[0]).endsWith("/pallet-exit-missions"));
    expect(calls).toHaveLength(2); expect(calls[1]?.[1]?.body).toBe(calls[0]?.[1]?.body);
    expect(protection).toHaveBeenLastCalledWith({ pending: false, uncertain: false });
  });

  it("sépare les sites homonymes d'un plan et conserve la zone après désélection", async () => {
    // Deux palettes du même plan peuvent appartenir à deux origines physiques : je contrôle chaque canvas séparément.
    const payload = await exitCalculationResponse().json() as CalculatePalletExitResponse;
    const depot = palletExitCandidate({ id: "depot", code: "PAL-DEPOT", currentLocationCode: "DEPOT-STOCK-F-03-N1-P02", rackKey: "DEPOT::STOCK::F::3" });
    payload.recommendation = palletExitPlan("multi", [palletExitCandidate(), depot]);
    exitResponses = [new Response(JSON.stringify(payload), { status: 200 })];
    const map = await rackMapResponse().json() as RackMapResponse;
    const reference = map.locations.find(location => location.id === "loc-rec");
    if (!reference) throw new Error("Emplacement de référence absent");
    map.locations.push({ ...reference, id: "loc-depot", code: depot.currentLocationCode, siteCode: "DEPOT",
      pallet: reference.pallet ? { ...reference.pallet, code: depot.code } : null });
    rackMapResponses = [new Response(JSON.stringify(map), { status: 200 }), new Response(JSON.stringify(map), { status: 200 })];
    await renderView(); await submitForm(); await waitForText("PAL-DEPOT");
    expect(readBusinessFetchCalls()).toHaveLength(1);
    await changeSelect("Site et zone du plan de sortie", "USINE1::STOCK");
    await waitForCondition(() => document.querySelector('[aria-label="Canvas mock sortie palette"]') !== null, "Carte absente");
    expect(document.querySelector<HTMLElement>('[aria-label="Canvas mock sortie palette"]')?.dataset.locationCodes).not.toContain("DEPOT-");
    await act(async () => {
      [...document.querySelectorAll<HTMLButtonElement>(".pallet-exit-map-focus-list button")].find(button => button.textContent?.includes("PAL-DEPOT"))?.click();
      await Promise.resolve();
    });
    expect(readFetchUrl(2)).toBe("http://127.0.0.1:3000/storage-locations/rack-map?siteCode=DEPOT&zoneCode=STOCK");
    expect(document.querySelector<HTMLElement>('[aria-label="Canvas mock sortie palette"]')?.dataset.locationCodes).toBe("DEPOT-STOCK-F-03-N1-P02");
    await clickButton("Clic vide sortie palette");
    expect(document.querySelector<HTMLSelectElement>('[aria-label="Site et zone du plan de sortie"]')?.value).toBe("DEPOT::STOCK");
    expect(readBusinessFetchCalls()).toHaveLength(3);
  });
  it("affiche une DLC ISO sans ecran blanc et transmet les highlights au canvas 3D", async () => {
    await renderView();
    await submitForm();
    await waitForText("PAL-REC");
    await waitForText("Où aller chercher");

    const canvas = document.querySelector<HTMLElement>('[aria-label="Canvas mock sortie palette"]');

    expect(readFetchUrl(0)).toBe(
      "http://127.0.0.1:3000/pallets/exit-proposals",
    );
    expect(readFetchUrl(1)).toBe("http://127.0.0.1:3000/storage-locations/rack-map?siteCode=USINE1&zoneCode=STOCK");
    expect(document.body.textContent).toContain("22/06/2028");
    expect(document.body.textContent).toContain("Support test");
    expect(document.body.textContent).toContain("Blanc");
    expect(document.body.textContent).toContain("Palettes à aller chercher");
    expect(document.body.textContent).not.toContain("Contexte du calcul");
    expect(readPlanOptionButtons()).toHaveLength(2);
    expect(readPlanOptionButtons()[0]?.textContent).toContain("Recommandé");
    expect(readPlanOptionButtons()[0]?.getAttribute("aria-pressed")).toBe("true");
    expect(readPlanOptionButtons()[1]?.textContent).toContain("Option 1");
    expect(readPlanOptionButtons()[1]?.textContent).not.toContain("PAL-ALT");
    expect(document.body.textContent).not.toContain("PAL-ALT");
    expect(canvas?.dataset.selectedLocation).toBe("loc-rec");
    expect(canvas?.dataset.selectedRack).toBe("USINE1::STOCK::F::3");
    expect(canvas?.dataset.highlightKinds).toContain("loc-rec:recommended");
    expect(canvas?.dataset.highlightKinds).toContain("loc-block:blocker");
  });

  it("bascule vers une option alternative compacte sans garder la liste du plan recommande", async () => {
    await renderView();
    await submitForm();
    await waitForText("PAL-REC");
    await waitForCondition(
      () => document.querySelector<HTMLElement>('[aria-label="Canvas mock sortie palette"]') !== null,
      "Canvas sortie palette introuvable.",
    );

    const optionButton = readPlanOptionButtons().find((button) => button.textContent?.includes("Option 1"));

    expect(optionButton).toBeDefined();

    await act(async () => {
      optionButton?.click();
      await Promise.resolve();
    });

    await waitForText("PAL-ALT");

    const canvas = document.querySelector<HTMLElement>('[aria-label="Canvas mock sortie palette"]');

    expect(document.body.textContent).toContain("Option 1");
    expect(document.body.textContent).not.toContain("Afficher cette option");
    expect(document.body.textContent).not.toContain("PAL-REC");
    expect(readPlanOptionButtons()[0]?.getAttribute("aria-pressed")).toBe("false");
    expect(readPlanOptionButtons()[1]?.getAttribute("aria-pressed")).toBe("true");
    expect(canvas?.dataset.selectedLocation).toBe("loc-alt");
    expect(canvas?.dataset.selectedRack).toBe("USINE1::STOCK::F::4");
    expect(canvas?.dataset.highlightKinds).toContain("loc-alt:recommended");
    expect(canvas?.dataset.highlightKinds).not.toContain("loc-rec:recommended");
  });

  it("cree une mission carriste avec un POST simple et verrouille le choix", async () => {
    await renderView();
    await submitForm();
    await waitForText("PAL-REC");

    await clickButton("Créer la mission carriste");
    await waitForText("Mission RPM-2026-000001 créée.");

    const confirmCall = fetchMock.mock.calls.find(
      (call) => readFetchUrlFromInput(call[0]) === "http://127.0.0.1:3000/pallet-exit-missions",
    );
    const body = JSON.parse(readStringBody(confirmCall?.[1]?.body)) as {
      proposalId?: string;
      idempotencyKey?: string;
      planId?: string;
      reason?: string;
      selectedPalletCodes?: string[];
    };

    expect(confirmCall?.[1]?.method).toBe("POST");
    expect(body.proposalId).toBe("12345678-1234-4123-8123-123456789012");
    expect(body.planId).toBe("PAL-REC");
    expect(body.selectedPalletCodes).toEqual(["PAL-REC"]);
    expect(body.reason).toBe("Validation calcul sortie palette - 1 palette");
    expect(body.idempotencyKey).toBe(`exit-confirm:${body.proposalId}`);
    expect(readPlanOptionButtons().every((button) => button.disabled)).toBe(true);
    expect(document.body.textContent).toContain("Mission carriste créée");
  });

  it("garde les candidates visibles quand la carte 3D ne charge pas", async () => {
    rackMapResponses = [
      new Response(JSON.stringify({ message: "Impossible : la carte racks n'a pas pu etre consultee." }), {
        status: 500,
        headers: { "Content-Type": "application/json" },
      }),
    ];

    await renderView();
    await submitForm();
    await waitForText("PAL-REC");
    await waitForText("Impossible : la carte racks n'a pas pu etre consultee.");

    expect(document.body.textContent).toContain("Plan recommandé");
    expect(document.body.textContent).toContain("USINE1-STOCK-F-03-N1-P02");
  });

  it("vide vraiment la selection 3D de sortie palette quand l'utilisateur clique ailleurs", async () => {
    await renderView();
    await submitForm();
    await waitForText("Où aller chercher");

    expect(document.querySelector<HTMLElement>('[aria-label="Canvas mock sortie palette"]')?.dataset.selectedLocation).toBe(
      "loc-rec",
    );

    await clickButton("Clic vide sortie palette");
    await waitForCondition(
      () => document.querySelector<HTMLElement>('[aria-label="Canvas mock sortie palette"]')?.dataset.selectedLocation === "",
      "Selection 3D sortie palette non videe.",
    );

    const canvas = document.querySelector<HTMLElement>('[aria-label="Canvas mock sortie palette"]');

    expect(canvas?.dataset.selectedLocation).toBe("");
    expect(canvas?.dataset.selectedRack).toBe("");
  });

  it("transmet les filtres certification et caracteristique au calcul serveur", async () => {
    await renderView();
    await changeSelect("Catégorie de stockage sortie", "FRAGILE");
    await changePalletCharacteristic("Blanc", true);
    await submitForm();

    expect(readFetchUrl(0)).toBe(
      "http://127.0.0.1:3000/pallets/exit-proposals",
    );
    expect(JSON.parse(readStringBody(readBusinessFetchCalls()[0]?.[1]?.body))).toMatchObject({
      productId: "product-default", storageCategoryId: "FRAGILE", palletCharacteristicIds: ["tag-white"],
    });
  });

  it("garde le filtre caracteristiques et le champ alternatives dans une ligne dediee", async () => {
    await renderView();

    const row = document.querySelector<HTMLElement>(".pallet-exit-characteristics-row");
    const characteristicSelector = row?.querySelector<HTMLElement>(".pallet-characteristic-selector");
    const alternativesInput = row?.querySelector<HTMLInputElement>('[aria-label="Nombre d\'alternatives"]');

    expect(row).not.toBeNull();
    expect(characteristicSelector).not.toBeNull();
    expect(alternativesInput).not.toBeNull();
    expect(alternativesInput?.value).toBe("5");
  });
});

function rackListResponse(): Response {
  return new Response(
    JSON.stringify({
      racks: [
        {
firstLevelOnGround: true,
storageCategoryLabel: "Categorie test",

          id: "rack-f-03",
          rackCode: "USINE1-STOCK-F-03",
          siteCode: "USINE1",
          zoneCode: "STOCK",
          aisle: "F",
          bay: 3,
          status: "AVAILABLE",
          accessMode: "SINGLE_SIDE_LIFO",
          storageCategoryId: "STANDARD",
          maxWeightKg: "4800",
          levels: 3,
          depths: 10,
          totalLocations: 30,
          activePalletCount: 1,
          archivedAt: null,
          createdAt: "2026-06-14T08:00:00.000Z",
          updatedAt: "2026-06-14T08:00:00.000Z",
        },
      ],
      total: 1,
    }),
    { status: 200, headers: { "Content-Type": "application/json" } },
  );
}

async function renderView(canCreateExitMission = true, onNavigationProtectionChange?: (value: NavigationProtection | null) => void): Promise<void> {
  await act(async () => {
    root.render(<PalletExitCalculationView capabilities={{ canCreateExitMission }} {...(onNavigationProtectionChange ? { onNavigationProtectionChange } : {})} onViewRackMap={vi.fn()} />);
    await Promise.resolve();
  });
}

async function submitForm(showMap = true): Promise<void> {
  await changeSelect("Produit a sortir", "product-default");
  await submitCurrentForm(showMap);
}

async function submitCurrentForm(showMap = false): Promise<void> {
  const form = document.querySelector<HTMLFormElement>("form");

  if (!form) {
    throw new Error("Formulaire introuvable.");
  }

  await act(async () => {
    form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    await Promise.resolve();
  });
  if (showMap) await clickButton("Afficher la carte d'aide");
}

async function changeSelect(label: string, value: string): Promise<void> {
  const select = document.querySelector<HTMLSelectElement>(`[aria-label="${label}"]`);

  if (!select) {
    throw new Error(`Liste ${label} introuvable.`);
  }

  await act(async () => {
    setNativeValue(select, value);
    select.dispatchEvent(new Event("change", { bubbles: true }));
    await Promise.resolve();
  });
}

async function changePalletCharacteristic(label: string, checked: boolean): Promise<void> {
  if (!document.querySelector<HTMLInputElement>(`[aria-label="${label}"]`)) {
    await openPalletCharacteristicMenu(label);
  }

  await changeCheckbox(label, checked);
}

async function openPalletCharacteristicMenu(expectedOptionLabel: string): Promise<void> {
  const trigger = [...document.querySelectorAll<HTMLButtonElement>(".pallet-characteristic-trigger")].find(
    (candidate) => !candidate.disabled,
  );

  if (!trigger) {
    throw new Error("Menu caracteristiques introuvable.");
  }

  await act(async () => {
    if (trigger.getAttribute("aria-expanded") !== "true") {
      trigger.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    }

    await Promise.resolve();
  });

  await waitForCondition(
    () => document.querySelector<HTMLInputElement>(`[aria-label="${expectedOptionLabel}"]`) !== null,
    `Option ${expectedOptionLabel} introuvable dans le menu caracteristiques.`,
  );
}

async function changeCheckbox(label: string, checked: boolean): Promise<void> {
  const input = document.querySelector<HTMLInputElement>(`[aria-label="${label}"]`);

  if (!input) {
    throw new Error(`Case ${label} introuvable.`);
  }

  await act(async () => {
    if (input.checked !== checked) {
      input.click();
    }

    await Promise.resolve();
  });
}

async function clickButton(text: string): Promise<void> {
  const button = [...document.querySelectorAll<HTMLButtonElement>("button")].find((candidate) =>
    candidate.textContent?.includes(text),
  );

  if (!button) {
    throw new Error(`Bouton ${text} introuvable.`);
  }

  await act(async () => {
    button.click();
    await Promise.resolve();
  });
}

function readPlanOptionButtons(): HTMLButtonElement[] {
  return [...document.querySelectorAll<HTMLButtonElement>(".pallet-exit-option-button")];
}

async function waitForText(text: string): Promise<void> {
  await waitForCondition(() => document.body.textContent?.includes(text) ?? false, `Texte ${text} introuvable.`);
}

async function waitForCondition(predicate: () => boolean, errorMessage: string): Promise<void> {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    if (predicate()) {
      return;
    }

    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 10));
    });
  }

  throw new Error(errorMessage);
}

function readFetchUrl(callIndex: number): string {
  return readFetchUrlFromInput(readBusinessFetchCalls()[callIndex]?.[0]);
}

function readBusinessFetchCalls(): Parameters<typeof fetch>[] {
  return fetchMock.mock.calls.filter((call) => {
    const url = readFetchUrlFromInput(call[0]);

    return (
      !url.startsWith("http://127.0.0.1:3000/racks") &&
      !url.startsWith("http://127.0.0.1:3000/pallet-characteristics")
    );
  });
}

function readFetchUrlFromInput(input: RequestInfo | URL | undefined): string {
  if (typeof input === "string") {
    return input;
  }

  if (input instanceof URL) {
    return input.toString();
  }

  if (input instanceof Request) {
    return input.url;
  }

  throw new Error("URL fetch introuvable.");
}

function readStringBody(body: BodyInit | null | undefined): string {
  if (typeof body === "string") {
    return body;
  }

  throw new Error("Body fetch string introuvable.");
}

function setNativeValue(element: HTMLInputElement | HTMLSelectElement, value: string): void {
  const prototype = Object.getPrototypeOf(element) as HTMLInputElement | HTMLSelectElement;
  const descriptor = Object.getOwnPropertyDescriptor(prototype, "value");

  descriptor?.set?.call(element, value);
}

function exitCalculationResponse(): Response {
  const recommendedPallet = palletExitCandidate();
  const alternativePallet = palletExitCandidate({
    id: "alt",
    code: "PAL-ALT",
    currentLocationCode: "USINE1-STOCK-F-04-N1-P01",
    bay: 4,
    depth: 1,
    rackKey: "USINE1::STOCK::F::4",
    palletCharacteristics: [{ id: "tag-grilled", label: "Grille", archivedAt: null }],
    batchLotNumber: "LOT-ALT",
    dlc: "2028-06-23",
    fifoRank: 2,
    dlcDeltaDays: 1,
    latestDlcDeltaDays: 1,
    blockedByPalletCodes: [],
    depthBlockedByPalletCodes: [],
    blockingPalletCount: 0,
    accessCost: {
      estimatedSeconds: 100,
      estimatedMinutes: 1.7,
      palletPickSeconds: 90,
      blockerHandlingSeconds: 0,
      depthBlockerHandlingSeconds: 0,
      heightBlockerHandlingSeconds: 0,
      depthTravelSeconds: 0,
      liftSeconds: 0,
      approachTravelSeconds: 10,
      rackManeuverSeconds: 0,
      rackSwitchSeconds: 0,
      fifoPenaltySeconds: 0,
      score: 100,
    },
    selectionScore: {
      total: 175,
      accessScore: 100,
      dlcScore: 75,
      blockerScore: 0,
      reasonCode: "BALANCED_SCORE",
    },
    selectionReason:
      "DLC courte demandee : ecart 1 jour(s) avec la DLC la plus courte. Palette directement accessible, temps estime 100 s.",
  });
  const payload: CalculatePalletExitResponse = {
    request: {
      productId: "CARTON",
      dlcPreference: "FEFO",
      maxDlcDeltaDays: 90,
      maxDlcDeltaYears: 0.2,
      optimizationMode: "BALANCED",
      maxAlternatives: 5,
    },
    recommendation: palletExitPlan("PAL-REC", [recommendedPallet], {
      blockedByPalletCodes: ["PAL-BLOCK"],
      depthBlockedByPalletCodes: ["PAL-BLOCK"],
    }),
    alternatives: [palletExitPlan("PAL-ALT", [alternativePallet])],
    stats: {
      totalMatchingPallets: 2,
      eligiblePallets: 2,
      eligibleQuantity: 96,
      earliestDlc: "2028-06-22T12:00:00.000Z",
      latestDlc: "2028-06-23",
      generatedAt: "2026-06-14T08:00:00.000Z",
    },
    strategy: palletExitStrategy(),
  };

  return new Response(JSON.stringify(payload), {
    status: 200,
    headers: { "Content-Type": "application/json" },
  });
}

function createPalletExitMissionResponse(): Response {
  const targetPallet = palletExitCandidate();
  const plan = palletExitPlan("PAL-REC", [targetPallet], {
    blockedByPalletCodes: ["PAL-BLOCK"],
    depthBlockedByPalletCodes: ["PAL-BLOCK"],
  });
  const payload: CreatePalletExitMissionResponse = {
    mission: {
      id: "mission-1",
      code: "RPM-2026-000001",
      version: 1,
      stopRequestedAt: null,
      stopReason: null,
      requiresReplanning: false,
      status: "READY",
      currentAction: "START",
      targetPalletCodes: ["PAL-REC"],
      blockerPalletCodes: ["PAL-BLOCK"],
      removedPalletCodes: [],
      shippedPalletCodes: [],
      restackedPalletCodes: [],
      totalPalletCount: 2,
      blockerCount: 1,
      rackLabels: ["F03"],
      reason: "Validation calcul sortie palette - 1 palette",
      createdByDisplayName: "Responsable stock",
      updatedAt: "2026-06-14T08:05:00.000Z",
      createdAt: "2026-06-14T08:05:00.000Z",
      request: {
        productId: "CARTON",
        dlcPreference: "FEFO",
        maxDlcDeltaDays: 90,
        maxDlcDeltaYears: 0.2,
        optimizationMode: "BALANCED",
        maxAlternatives: 5,
      },
      plan,
      pallets: [
        {
          id: "rec",
          code: "PAL-REC",
          role: "TARGET",
          currentStatus: "IN_STOCK",
          currentLocationCode: "USINE1-STOCK-F-03-N1-P02",
          initialStatus: "IN_STOCK",
          initialLocationId: "loc-rec",
          initialLocationCode: "USINE1-STOCK-F-03-N1-P02",
          initialRackId: "rack-f-03",
          initialRackLabel: "F03",
          aisle: "F",
          bay: 3,
          level: 1,
          depth: 2,
          isRemoved: false,
          isShipped: false,
          isRestacked: false,
        },
        {
          id: "block",
          code: "PAL-BLOCK",
          role: "BLOCKER",
          currentStatus: "IN_STOCK",
          currentLocationCode: "USINE1-STOCK-F-03-N1-P01",
          initialStatus: "IN_STOCK",
          initialLocationId: "loc-block",
          initialLocationCode: "USINE1-STOCK-F-03-N1-P01",
          initialRackId: "rack-f-03",
          initialRackLabel: "F03",
          aisle: "F",
          bay: 3,
          level: 1,
          depth: 1,
          isRemoved: false,
          isShipped: false,
          isRestacked: false,
        },
      ],
      unavailableLocationCodes: [],
      nextInstruction: {
        action: "START",
        title: "Démarrer la mission",
        description: "Verrouillage rack prêt. Démarrez avant de sortir les bloqueurs.",
        palletCode: null,
        destination: null,
        availablePalletCodes: [],
      },
    },
    message: "Mission RPM-2026-000001 créée.",
  };

  return new Response(JSON.stringify(payload), { status: 200, headers: { "Content-Type": "application/json" } });
}

type PalletExitPlanFixture = NonNullable<CalculatePalletExitResponse["recommendation"]>;
type PalletExitCandidateFixture = PalletExitPlanFixture["selectedPallets"][number];

function palletExitCandidate(overrides: Partial<PalletExitCandidateFixture> = {}): PalletExitCandidateFixture {
  return {
productId: "product-default",
familyLabel: "Famille test",
formatLabel: "Format test",
quantity: "48.000",
unitLabel: "kg",
palletSupportLabel: "Support test",
storageCategoryLabel: "Categorie test",

    id: "rec",
    code: "PAL-REC",
    status: "IN_STOCK",
    currentLocationCode: "USINE1-STOCK-F-03-N1-P02",
    aisle: "F",
    bay: 3,
    level: 1,
    depth: 2,
    rackKey: "USINE1::STOCK::F::3",
    productReference: "CARTON-PLAQUES",
    productName: "Carton - Plaques",
    familyId: "CARTON",
    formatId: "PLAQUES",
    storageCategoryId: "STANDARD",
    palletSupportId: "EPAL_1_EURO",
    palletCharacteristics: [{ id: "tag-white", label: "Blanc", archivedAt: null }],
    batchLotNumber: "LOT-REC",
    dlc: "2028-06-22T12:00:00.000Z",
    grossWeightKg: "510.000",
    netWeightKg: "48.000",

    contentPartitionVersion: 1,
    accompanyingItems: [],
    matchingItems: [
      {
productId: "product-default",
familyLabel: "Famille test",
formatLabel: "Format test",
quantity: "48.000",
unitId: "unit-kg",
unitLabel: "kg",

        productReference: "CARTON-PLAQUES",
        productName: "Carton - Plaques",
        familyId: "CARTON",
        formatId: "PLAQUES",
        batchLotNumber: "LOT-REC",
        dlc: "2028-06-22T12:00:00.000Z",
        netWeightKg: "48.000",

        qualityStatus: "OK",
      },
    ],
    isMixed: false,
    fifoRank: 1,
    dlcDeltaDays: 0,
    latestDlcDeltaDays: 0,
    dlcTargetDeltaDays: null,
    blockingPalletCount: 1,
    blockedByPalletCodes: ["PAL-BLOCK"],
    depthBlockedByPalletCodes: ["PAL-BLOCK"],
    heightBlockedByPalletCodes: [],
    accessCost: {
      estimatedSeconds: 315,
      estimatedMinutes: 5.3,
      palletPickSeconds: 90,
      blockerHandlingSeconds: 180,
      depthBlockerHandlingSeconds: 180,
      heightBlockerHandlingSeconds: 0,
      depthTravelSeconds: 20,
      liftSeconds: 0,
      approachTravelSeconds: 0,
      rackManeuverSeconds: 25,
      rackSwitchSeconds: 0,
      fifoPenaltySeconds: 0,
      score: 315,
    },
    selectionScore: {
      total: 335,
      accessScore: 315,
      dlcScore: 0,
      blockerScore: 20,
      reasonCode: "BALANCED_SCORE",
    },
    selectionReason:
      "DLC courte demandee : meilleure rotation FEFO. 1 palette(s) a deplacer en profondeur, temps estime 315 s.",
    ...overrides,
  };
}

function palletExitPlan(
  id: string,
  selectedPallets: PalletExitCandidateFixture[],
  overrides: Partial<PalletExitPlanFixture> = {},
): PalletExitPlanFixture {
  const totalNetWeightKg = selectedPallets.reduce((sum, candidate) => sum + Number(candidate.netWeightKg ?? 0), 0);

  return {
    id,
    proposalId: "12345678-1234-4123-8123-123456789012",
    selectedPallets,
    palletCount: selectedPallets.length,
    totalQuantity: totalNetWeightKg,
    unitLabel: "kg",
    targetQuantity: null,
    quantityGap: null,
    missingQuantity: 0,
    surplusQuantity: 0,
    quantityCoveragePercent: null,
    uniqueRackCount: new Set(selectedPallets.map((candidate) => candidate.rackKey)).size,
    rackKeys: [...new Set(selectedPallets.map((candidate) => candidate.rackKey))],
    blockedByPalletCodes: [],
    depthBlockedByPalletCodes: [],
    heightBlockedByPalletCodes: [],
    accessCost: selectedPallets[0]?.accessCost ?? {
      estimatedSeconds: 0,
      estimatedMinutes: 0,
      palletPickSeconds: 0,
      blockerHandlingSeconds: 0,
      depthBlockerHandlingSeconds: 0,
      heightBlockerHandlingSeconds: 0,
      depthTravelSeconds: 0,
      liftSeconds: 0,
      approachTravelSeconds: 0,
      rackManeuverSeconds: 0,
      rackSwitchSeconds: 0,
      fifoPenaltySeconds: 0,
      score: 0,
    },
    selectionScore: {
      total: selectedPallets[0]?.selectionScore.total ?? 0,
      accessScore: selectedPallets[0]?.selectionScore.accessScore ?? 0,
      dlcScore: selectedPallets[0]?.selectionScore.dlcScore ?? 0,
      quantityScore: 0,
      routeScore: 0,
      blockerScore: selectedPallets[0]?.selectionScore.blockerScore ?? 0,
      palletCountScore: 0,
      reasonCode: "NO_TARGET_SINGLE",
    },
    selectionReason:
      "Plan de sortie conseille : poids net cible non renseigne, palette directement prioritaire selon DLC et acces.",
    warnings: [],
    ...overrides,
  };
}

function palletExitStrategy(): CalculatePalletExitResponse["strategy"] {
  return {
    mode: "BALANCED",
    dlcPreference: "FEFO",
    maxDlcDeltaDays: 90,
    maxDlcDeltaYears: 0.2,
    timingModel: {
      palletPickSeconds: 90,
      blockerMoveSeconds: 180,
      heightBlockerMoveSeconds: 210,
      depthStepSeconds: 20,
      levelLiftSeconds: 35,
      rackManeuverSeconds: 25,
      rackSwitchSeconds: 55,
      travelMmPerSecond: 900,
    },
    quantityModel: {
      unit: "kg",
      resolution: 5,
      beamWidth: 750,
      maxSelectedPallets: 40,
      maxOveragePercent: 12,
      maxOverage: 1000,
    },
    scoringWeights: {
      accessMultiplier: 1,
      dlcDayPenaltySeconds: 75,
      blockerPenaltySeconds: 20,
      missingDlcPenaltySeconds: 18000,
      missingQuantityPenaltySeconds: 90,
      surplusQuantityPenaltySeconds: 35,
      rackSpreadPenaltySeconds: 160,
      palletCountPenaltySeconds: 45,
    },
  };
}

function palletCharacteristicsResponse(): Response {
  return new Response(
    JSON.stringify({
      items: [
        {
          id: "tag-white",
          label: "Blanc",
          archivedAt: null,
          version: 1,
          palletCount: 1,
          createdAt: "2026-06-14T08:00:00.000Z",
          updatedAt: "2026-06-14T08:00:00.000Z",
        },
      ],
      total: 1,
    }),
    { status: 200, headers: { "Content-Type": "application/json" } },
  );
}

function rackMapResponse(): Response {
  const payload: RackMapResponse = {
    locations: [
      rackMapLocation({
        id: "loc-block",
        code: "USINE1-STOCK-F-03-N1-P01",
        bay: 3,
        depth: 1,
        palletCode: "PAL-BLOCK",
      }),
      rackMapLocation({
        id: "loc-rec",
        code: "USINE1-STOCK-F-03-N1-P02",
        bay: 3,
        depth: 2,
        palletCode: "PAL-REC",
      }),
      rackMapLocation({
        id: "loc-alt",
        code: "USINE1-STOCK-F-04-N1-P01",
        bay: 4,
        depth: 1,
        palletCode: "PAL-ALT",
      }),
    ],
    stats: {
      totalLocations: 3,
      occupiedLocations: 3,
      availableLocations: 0,
      blockedLocations: 0,
      palletCount: 3,
      byFormat: {
        PLAQUES: 3,
        ROULEAU: 0,
        LOT4: 0,
        "50_M": 0,
        FEUILLES: 0,
        PETIT_FORMAT: 0,
        AUTRES: 0,
        UNKNOWN: 0,
      },
    },
    options: {
      aisles: ["F"],
    },
    generatedAt: "2026-06-14T08:00:00.000Z",
  };

  return new Response(JSON.stringify(payload), {
    status: 200,
    headers: { "Content-Type": "application/json" },
  });
}

function rackMapLocation(input: {
  id: string;
  code: string;
  bay: number;
  depth: number;
  palletCode: string;
}): RackMapLocation {
  return {
isGroundLevel: (1) === 1,
storageCategoryLabel: "Categorie test",

    id: input.id,
    code: input.code,
    status: "OCCUPIED",
    siteCode: "USINE1",
    zoneCode: "STOCK",
    aisle: "F",
    bay: input.bay,
    level: 1,
    depth: input.depth,
    rackAccessMode: "SINGLE_SIDE_LIFO",
    rackStatus: "AVAILABLE",
    storageCategoryId: "STANDARD",
    widthMm: 1200,
    depthMm: 1200,
    heightMm: 1600,
    maxWeightKg: null,
    xMm: input.bay * 1400,
    yMm: 15300 + input.depth * 1300,
    zMm: 0,
    pallet: {
productId: "product-default",
familyLabel: "Famille test",
formatLabel: "Format test",
palletSupportLabel: "Support test",
storageCategoryLabel: "Categorie test",

      id: `pallet-${input.id}`,
      code: input.palletCode,
      status: "IN_STOCK",
      productReference: "CARTON-PLAQUES",
      productName: "Carton - Plaques",
      familyId: "CARTON",
      formatId: "PLAQUES",
      storageCategoryId: "STANDARD",
      palletSupportId: "EPAL_1_EURO",
      palletCharacteristics: [{ id: "tag-white", label: "Blanc", archivedAt: null }],
      batchLotNumber: "LOT-2028",
      dlc: "2028-06-22",
      grossWeightKg: "520.000",
      heightMm: 1450,
      netWeightKg: "500.000",
      items: [],
      isMixed: false,
    },
    isAccessible: input.depth === 1,
    blockedByPalletCodes: input.depth === 1 ? [] : ["PAL-BLOCK"],
  };
}


