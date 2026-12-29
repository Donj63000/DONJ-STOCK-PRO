/**
 * Commentaire pedagogique :
 * Ce fichier concerne l interface utilisateur React utilisee sur PC et mobile.
 * Ce test explique le scenario verifie, le risque evite et la garantie attendue.
 * Je commente ce code car la carte 2D/3D doit rester une projection visuelle, jamais la verite metier.
 * Les commentaires expliquent l intention metier sans changer le comportement du code.
 */
import { act, type ComponentProps } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  RackMapLocation,
  RackMapResponse,
  StockPalletItemSummary,
} from "@rack-stock-pro/contracts";
import { RackMapView } from "./RackMapView";
import { RackMapContextProvider } from "./rackMapContext";
import type { InstallationDto } from "@rack-stock-pro/contracts";

vi.mock("./RackMapCanvas", () => ({
  RackMapCanvas: (props: {
    locations: RackMapLocation[];
    mutedPalletLocationIds?: ReadonlySet<string>;
    selectedLocationId: string | null;
    selectedRackKey: string | null;
    highlights?: readonly { locationId: string; kind: string }[];
    onSelectLocation: (locationId: string, rackKey: string) => void;
    onSelectRack: (rackKey: string | null) => void;
    onClearSelection: () => void;
  }) => (
    <div
      aria-label="Canvas mock"
      data-location-codes={props.locations.map((location) => location.code).join("|")}
      data-pallet-codes={props.locations.map((location) => location.pallet?.code ?? "-").join("|")}
      data-muted-location-ids={[...(props.mutedPalletLocationIds ?? new Set<string>())].sort().join("|")}
      data-highlight-ids={(props.highlights ?? []).map((highlight) => `${highlight.kind}:${highlight.locationId}`).join("|")}
      data-selected-location={props.selectedLocationId ?? ""}
      data-selected-rack={props.selectedRackKey ?? ""}
    >
      <button type="button" onClick={() => props.onSelectRack("USINE1::STOCK::F::3")}>
        Clic simple F03
      </button>
      <button type="button" onClick={() => props.onSelectRack("USINE1::STOCK::F::3")}>
        Focus F03
      </button>
      <button type="button" onClick={() => props.onSelectLocation("loc-f-1", "USINE1::STOCK::F::3")}>
        Selection F03 emplacement
      </button>
      <button
        type="button"
        onClick={() => {
          const firstLocation = props.locations[0];

          if (firstLocation) {
            props.onSelectLocation(
              firstLocation.id,
              `${firstLocation.siteCode}::${firstLocation.zoneCode}::${firstLocation.aisle}::${firstLocation.bay}`,
            );
          }
        }}
      >
        Selection premier canvas
      </button>
      <button type="button" onClick={() => props.onClearSelection()}>
        Clic vide
      </button>
    </div>
  ),
}));

vi.mock("./catalogueApi", async () => {
  const fixtures = await import("./catalogueTestFixtures");
  return { listCatalogueEntries: fixtures.testListCatalogueEntries, listProducts: fixtures.testListProducts };
});

let container: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
let fetchMock: ReturnType<typeof vi.fn<typeof fetch>>;
let installation: InstallationDto;

beforeEach(() => {
  installation = { companyName: "Test", version: 1, sites: [{ id: "site", code: "USINE1", name: "Usine", zones: [{ id: "zone", code: "STOCK", name: "Stock" }] }] };
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  fetchMock = vi.fn<typeof fetch>();
  globalThis.fetch = fetchMock;
});

afterEach(() => {
  // Chaque vue retire ses écouteurs réseau et ses réveils programmés. Un
  // ancien site ne doit pas recevoir les événements de la recette suivante.
  act(() => root.unmount());
  vi.useRealTimers();
  document.body.innerHTML = "";
  vi.restoreAllMocks();
});

describe("RackMapView focus rack", () => {
  /** Je garde l'accès physique visible en permanence. Les mesures se déplient sur place sans requête. */
  it("sépare la fiche de la carte et garde les mesures consultables en lecture seule", async () => {
    fetchMock.mockResolvedValueOnce(palletCharacteristicsResponse()).mockResolvedValueOnce(rackMapResponse());
    await renderRackMapView();
    await waitForText("Détail de l’emplacement");
    const site = document.querySelector<HTMLSelectElement>('[aria-label="Site et zone de la carte"]');
    expect(site?.selectedOptions[0]?.textContent?.trim()).toBe("USINE1 / STOCK");
    expect(site?.title).toBe("Usine (USINE1) / Stock (STOCK)");
    const panel = document.querySelector(".map-explorer .rack-map-side-panel");
    expect(panel?.querySelector('[aria-label="Emplacement à consulter"]')).toBeTruthy();
    expect(panel?.querySelector(".rack-map-detail > dl")?.textContent).toContain("Accessibilité");
    const logistics = panel?.querySelector("details");
    expect(logistics?.open).toBe(false);
    logistics?.querySelector("summary")?.click();
    expect(logistics?.open).toBe(true);
    expect(logistics?.textContent).toContain("Support test");
    expect(document.querySelectorAll(".map-open-plan")).toHaveLength(1);
    expect(readBusinessFetchCalls()).toHaveLength(1);
  });
  /** Une zone de grande taille reste consultable par secteur entier. Changer
   * d'allée repart de sa première travée, sans réemployer le numéro précédent. */
  it("affiche le périmètre des compteurs et navigue entre secteurs", async () => {
    fetchMock.mockResolvedValueOnce(palletCharacteristicsResponse()).mockResolvedValueOnce(rackMapResponse(undefined,1))
      .mockResolvedValueOnce(rackMapResponse(undefined,2)).mockResolvedValueOnce(rackMapResponse());
    await renderRackMapView();
    await waitForText("Secteur 1 sur 50");
    await clickButton("Secteur suivant");
    await waitForText("Secteur 2 sur 50");
    await changeSelect("Filtre allee carte", "F");
    await waitForCondition(() => !document.querySelector(".rack-sector-nav"), "L'allée garde un secteur périmé.");
    const calls = readBusinessFetchCalls().map(call => new URL(readFetchUrlFromInput(call[0])));
    expect(calls[1]?.searchParams.get("sector")).toBe("2");
    expect(calls[2]?.searchParams.get("aisle")).toBe("F");
    expect(calls[2]?.searchParams.has("sector")).toBe(false);
  });
  /** Une palette éloignée doit ouvrir directement sa travée, sans parcours des cinquante secteurs. */
  it("localise une palette dans la zone entière à partir de sa fiche", async () => {
    fetchMock.mockResolvedValueOnce(palletCharacteristicsResponse()).mockResolvedValueOnce(rackMapResponse([], 1))
      .mockResolvedValueOnce(new Response(JSON.stringify({currentLocationCode: "USINE1-STOCK-F-03-N1-P01"})))
      .mockResolvedValueOnce(rackMapResponse());
    await renderRackMapView();
    await waitForText("Secteur 1 sur 50");
    await changeInput("Recherche carte racks", "PAL-2026-000010");
    await clickButton("Localiser dans toute la zone");
    await waitForCondition(() => readBusinessFetchCalls().length === 3, "Travée non chargée.");
    const calls = readBusinessFetchCalls().map(call => new URL(readFetchUrlFromInput(call[0])));
    expect(calls[1]?.pathname).toBe("/pallets/PAL-2026-000010");
    expect(calls[2]?.searchParams.get("aisle")).toBe("F");
    expect(calls[2]?.searchParams.get("bay")).toBe("3");
    expect(calls[2]?.searchParams.has("sector")).toBe(false);
  });

  /** La recherche ne doit jamais changer implicitement d'entreprise ou de zone. */
  it("refuse de charger la travée d’une autre zone", async () => {
    fetchMock.mockResolvedValueOnce(palletCharacteristicsResponse()).mockResolvedValueOnce(rackMapResponse([], 1));
    await renderRackMapView();
    await waitForText("Secteur 1 sur 50");
    await changeInput("Recherche carte racks", "USINE1-AUTRE-F-03-N1-P01");
    await clickButton("Localiser dans toute la zone");
    await waitForText("une autre zone");
    expect(readBusinessFetchCalls()).toHaveLength(1);
  });

  it("consulte le détail et le schéma 2D sans canvas puis conserve la sélection à son retour",async()=>{
    fetchMock.mockResolvedValueOnce(palletCharacteristicsResponse()).mockResolvedValueOnce(rackMapResponse());
    await renderRackMapView();await waitForText("Carte racks 3D");
    await clickButton("Masquer la 3D");
    expect(document.querySelector('[aria-label="Canvas mock"]')).toBeNull();
    await changeSelect("Emplacement à consulter","loc-f-1");
    expect(document.body.textContent).toContain("Détail de l’emplacement");
    expect(document.body.textContent).toContain("Réservée ou en préparation");
    expect(document.body.textContent).toContain("Endommagée");
    await clickButton("Ouvrir le schéma 2D");
    expect(document.querySelector('[role="dialog"]')).not.toBeNull();
    await clickButton("Fermer");
    await clickButton("Afficher la 3D");
    expect(document.querySelector<HTMLElement>('[aria-label="Canvas mock"]')?.dataset.selectedLocation).toBe("loc-f-1");
    expect(readBusinessFetchCalls()).toHaveLength(1);
  });
  it("conserve le site et la zone après désélection d'une cible et réinitialisation des filtres", async () => {
    fetchMock.mockResolvedValueOnce(palletCharacteristicsResponse()).mockResolvedValueOnce(rackMapResponse())
      .mockResolvedValueOnce(rackMapResponse());
    await renderRackMapView({ target: { locationCode: "USINE1-STOCK-F-03-N1-P01", palletCode: "PAL-2026-000010" } });
    await waitForText("PAL-2026-000010"); await clickButton("Clic vide");
    await clickButton("Réinitialiser");
    const mapCalls = readBusinessFetchCalls().map(call => new URL(readFetchUrlFromInput(call[0])));
    expect(mapCalls.length).toBeGreaterThanOrEqual(2);
    expect(mapCalls.every(url => url.searchParams.get("siteCode") === "USINE1" && url.searchParams.get("zoneCode") === "STOCK")).toBe(true);
    expect(document.querySelector<HTMLSelectElement>('[aria-label="Site et zone de la carte"]')?.value).toBe("USINE1::STOCK");
  });
  it("applique une cible initiale et selectionne l'emplacement exact apres chargement", async () => {
    fetchMock.mockResolvedValueOnce(palletCharacteristicsResponse()).mockResolvedValueOnce(rackMapResponse());

    await renderRackMapView({
      target: {
        palletCode: "PAL-2026-000010",
        locationCode: "USINE1-STOCK-F-03-N1-P01",
        aisle: "F",
        bay: 3,
        level: 1,
        depth: 1,
      },
    });
    await waitForText("USINE1-STOCK-F-03-N1-P01");

    const canvasMock = document.querySelector<HTMLElement>('[aria-label="Canvas mock"]');
    const searchInput = document.querySelector<HTMLInputElement>('[aria-label="Recherche carte racks"]');

    expect(readFetchUrl(0)).toBe(
      "http://127.0.0.1:3000/storage-locations/rack-map?siteCode=USINE1&zoneCode=STOCK&aisle=F&bay=3",
    );
    expect(searchInput?.value).toBe("PAL-2026-000010");
    expect(canvasMock?.dataset.selectedRack).toBe("USINE1::STOCK::F::3");
    expect(canvasMock?.dataset.selectedLocation).toBe("loc-f-1");
    expect(document.body.textContent).toContain("Détail de l’emplacement");
    expect(document.body.textContent).toContain("PAL-2026-000010");
  });

  it("affiche une cible en mode embarque sans filtres et avec highlight visuel", async () => {
    fetchMock.mockResolvedValueOnce(rackMapResponse());

    await renderRackMapView({
      displayMode: "embedded",
      target: {
        locationCode: "USINE1-STOCK-F-03-N1-P01",
        aisle: "F",
        bay: 3,
        level: 1,
        depth: 1,
      },
    });
    await waitForText("USINE1-STOCK-F-03-N1-P01");

    const canvasMock = document.querySelector<HTMLElement>('[aria-label="Canvas mock"]');

    expect(readFetchUrl(0)).toBe(
      "http://127.0.0.1:3000/storage-locations/rack-map?siteCode=USINE1&zoneCode=STOCK&aisle=F&bay=3",
    );
    expect(document.querySelector<HTMLInputElement>('[aria-label="Recherche carte racks"]')).toBeNull();
    expect(document.body.textContent).not.toContain("Légende");
    expect(canvasMock?.dataset.highlightIds).toBe("recommended:loc-f-1");
    expect(canvasMock?.dataset.selectedLocation).toBe("loc-f-1");
  });

  it("applique une cible rack seule et affiche directement le contenu de la travee", async () => {
    fetchMock.mockResolvedValueOnce(palletCharacteristicsResponse()).mockResolvedValueOnce(rackMapResponse());

    await renderRackMapView({
      target: {
        rackCode: "USINE1-STOCK-F-03",
        aisle: "F",
        bay: 3,
      },
    });
    await waitForText("Détail du rack");

    const canvasMock = document.querySelector<HTMLElement>('[aria-label="Canvas mock"]');
    const searchInput = document.querySelector<HTMLInputElement>('[aria-label="Recherche carte racks"]');

    expect(readFetchUrl(0)).toBe(
      "http://127.0.0.1:3000/storage-locations/rack-map?siteCode=USINE1&zoneCode=STOCK&aisle=F&bay=3",
    );
    expect(searchInput?.value).toBe("USINE1-STOCK-F-03");
    expect(canvasMock?.dataset.selectedRack).toBe("USINE1::STOCK::F::3");
    expect(canvasMock?.dataset.selectedLocation).toBe("");
    expect(document.body.textContent).toContain("Rack USINE1/STOCK F03");
    expect(document.body.textContent).toContain("PAL-2026-000010");
  });

  it("borne la requete carte avec le site et la zone d'une cible explicite", async () => {
    fetchMock.mockResolvedValueOnce(palletCharacteristicsResponse()).mockResolvedValueOnce(rackMapResponse());

    await renderRackMapView({
      target: {
        siteCode: "USINE1",
        zoneCode: "FROID",
        aisle: "E",
        bay: 2,
      },
    });
    await waitForText("Carte racks 3D");

    const searchInput = document.querySelector<HTMLInputElement>('[aria-label="Recherche carte racks"]');

    expect(readFetchUrl(0)).toBe(
      "http://127.0.0.1:3000/storage-locations/rack-map?siteCode=USINE1&zoneCode=FROID&aisle=E&bay=2",
    );
    expect(searchInput?.value).toBe("USINE1-FROID-E-02");
  });

  it("reste compatible avec une reponse carte sans options", async () => {
    const legacyPayload: Partial<RackMapResponse> = { ...((await rackMapResponse().json()) as RackMapResponse) };
    delete legacyPayload.options;
    fetchMock.mockResolvedValueOnce(palletCharacteristicsResponse()).mockResolvedValueOnce(
      new Response(JSON.stringify(legacyPayload), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      }),
    );

    await renderRackMapView();
    await waitForText("Carte racks 3D");

    expect(document.body.textContent).toContain("Détail de l’emplacement");
    expect(document.body.textContent).not.toContain("Erreur d'affichage");
  });

  it("affiche un resume rack quand le canvas demande le focus", async () => {
    fetchMock.mockResolvedValueOnce(palletCharacteristicsResponse()).mockResolvedValueOnce(rackMapResponse());

    await renderRackMapView();
    await waitForText("Carte racks 3D");
    await clickButton("Focus F03");
    await waitForText("Détail du rack");

    expect(document.body.textContent).toContain("Rack USINE1/STOCK F03");
    expect(document.body.textContent).toContain("PAL-2026-000010");
    expect(document.body.textContent).toContain("Rouleau");
  });

  it("selectionne un rack au clic simple pour isoler visuellement la travee", async () => {
    fetchMock.mockResolvedValueOnce(palletCharacteristicsResponse()).mockResolvedValueOnce(rackMapResponse());

    await renderRackMapView();
    await waitForText("Carte racks 3D");
    await clickButton("Clic simple F03");

    const canvasMock = document.querySelector<HTMLElement>('[aria-label="Canvas mock"]');

    expect(canvasMock?.dataset.selectedRack).toBe("USINE1::STOCK::F::3");
    expect(document.body.textContent).toContain("Détail du rack");
    expect(document.body.textContent).toContain("Rack USINE1/STOCK F03");
  });

  it("deselectionne le rack et l'emplacement apres clic vide", async () => {
    fetchMock.mockResolvedValueOnce(palletCharacteristicsResponse()).mockResolvedValueOnce(rackMapResponse());

    await renderRackMapView();
    await waitForText("Carte racks 3D");
    await clickButton("Focus F03");
    await waitForText("Détail du rack");
    await clickButton("Clic vide");
    await waitForText("Aucun emplacement");

    const canvasMock = document.querySelector<HTMLElement>('[aria-label="Canvas mock"]');

    expect(canvasMock?.dataset.selectedRack).toBe("");
    expect(document.body.textContent).toContain("Sélectionnez un emplacement ou une palette sur la carte 3D.");
  });

  it("selectionne un emplacement et garde le rack associe actif", async () => {
    fetchMock.mockResolvedValueOnce(palletCharacteristicsResponse()).mockResolvedValueOnce(rackMapResponse());

    await renderRackMapView();
    await waitForText("Carte racks 3D");
    await clickButton("Selection F03 emplacement");

    const canvasMock = document.querySelector<HTMLElement>('[aria-label="Canvas mock"]');

    expect(canvasMock?.dataset.selectedRack).toBe("USINE1::STOCK::F::3");
    expect(document.body.textContent).toContain("USINE1-STOCK-F-03-N1-P01");
    expect(document.body.textContent).toContain("Support test");
  });

  /** Une case vide et dégagée ne doit jamais être présentée comme accessible si le rack est fermé. */
  it("précise la restriction du rack sur une case sans palette", async () => {
    const empty = rackMapLocation({
      id: "loc-vide", code: "USINE1-STOCK-F-03-N1-P01", aisle: "F", bay: 3, palletCode: null, formatId: null,
    });
    fetchMock.mockResolvedValueOnce(palletCharacteristicsResponse()).mockResolvedValueOnce(
      rackMapResponse([{ ...empty, rackStatus: "BLOCKED", isPathClear: true, isAccessible: false }]),
    );
    await renderRackMapView();
    await waitForText("Rack bloqué");
    expect(document.querySelector(".map-blocked")?.textContent).toContain("Rack bloqué");
    expect(document.querySelector(".map-accessible")).toBeNull();
  });

  it("affiche un message non accessible clair sans bloqueur palette liste", async () => {
    fetchMock.mockResolvedValueOnce(palletCharacteristicsResponse()).mockResolvedValueOnce(
      rackMapResponse([
        rackMapLocation({
          id: "loc-inaccessible",
          code: "USINE1-STOCK-F-03-N1-P01",
          aisle: "F",
          bay: 3,
          palletCode: "PAL-2026-000011",
          formatId: "ROULEAU",
          isAccessible: false,
          blockedByPalletCodes: [],
        }),
      ]),
    );

    await renderRackMapView();
    await waitForText("Non accessible avec le mode ou l’état actuel du rack");

    expect(document.body.textContent).not.toContain("Bloquée par ");
  });

  it("garde les racks complets quand le filtre format masque les autres palettes", async () => {
    fetchMock.mockResolvedValueOnce(palletCharacteristicsResponse()).mockResolvedValueOnce(
      rackMapResponse([
        rackMapLocation({
          id: "loc-rouleau",
          code: "USINE1-STOCK-E-02-N1-P01",
          aisle: "E",
          bay: 2,
          palletCode: "PAL-ROULEAU",
          formatId: "ROULEAU",
        }),
        rackMapLocation({
          id: "loc-50M",
          code: "USINE1-STOCK-E-02-N1-P02",
          aisle: "E",
          bay: 2,
          depth: 2,
          palletCode: "PAL-50M",
          formatId: "50_M",
        }),
        rackMapLocation({
          id: "loc-empty",
          code: "USINE1-STOCK-E-02-N1-P03",
          aisle: "E",
          bay: 2,
          depth: 3,
          palletCode: null,
          formatId: null,
        }),
      ]),
    );

    await renderRackMapView();
    await waitForText("PAL-ROULEAU");
    await changeSelect("Filtre Format", "50_M");
    await waitForText("PAL-50M");

    const canvasMock = document.querySelector<HTMLElement>('[aria-label="Canvas mock"]');

    expect(canvasMock?.dataset.locationCodes).toBe(
      "USINE1-STOCK-E-02-N1-P01|USINE1-STOCK-E-02-N1-P02|USINE1-STOCK-E-02-N1-P03",
    );
    expect(canvasMock?.dataset.palletCodes).toBe("PAL-ROULEAU|PAL-50M|-");
    expect(canvasMock?.dataset.mutedLocationIds).toBe("loc-rouleau");

    await clickButton("Selection premier canvas");

    expect(document.body.textContent).toContain("Rack E02");
    expect(document.body.textContent).toContain("PAL-ROULEAU");
    expect(document.body.textContent).toContain("Palette présente, mais hors filtre");
  });

  it("filtre les palettes par type produit sans masquer les emplacements occupes", async () => {
    fetchMock.mockResolvedValueOnce(palletCharacteristicsResponse()).mockResolvedValueOnce(
      rackMapResponse([
        rackMapLocation({
          id: "loc-carton",
          code: "USINE1-STOCK-E-02-N1-P01",
          aisle: "E",
          bay: 2,
          palletCode: "PAL-CARTON",
          familyId: "CARTON",
          formatId: "ROULEAU",
        }),
        rackMapLocation({
          id: "loc-film",
          code: "USINE1-STOCK-E-02-N1-P02",
          aisle: "E",
          bay: 2,
          depth: 2,
          palletCode: "PAL-FILM",
          familyId: "FILM",
          formatId: "ROULEAU",
        }),
        rackMapLocation({
          id: "loc-ruban",
          code: "USINE1-STOCK-E-02-N1-P03",
          aisle: "E",
          bay: 2,
          depth: 3,
          palletCode: "PAL-RUBAN",
          familyId: "RUBAN",
          formatId: "ROULEAU",
        }),
      ]),
    );

    await renderRackMapView();
    await waitForText("PAL-CARTON");
    await changeSelect("Filtre Famille", "FILM");

    const canvasMock = document.querySelector<HTMLElement>('[aria-label="Canvas mock"]');

    expect(canvasMock?.dataset.locationCodes).toBe(
      "USINE1-STOCK-E-02-N1-P01|USINE1-STOCK-E-02-N1-P02|USINE1-STOCK-E-02-N1-P03",
    );
    expect(canvasMock?.dataset.mutedLocationIds).toBe("loc-carton|loc-ruban");

    await changeSelect("Filtre Famille", "RUBAN");

    expect(canvasMock?.dataset.mutedLocationIds).toBe("loc-carton|loc-film");
  });

  it("filtre les formats plaques, rouleau et Lot de 4 dans tous les lots de la carte", async () => {
    fetchMock.mockResolvedValueOnce(palletCharacteristicsResponse()).mockResolvedValueOnce(
      rackMapResponse([
        rackMapLocation({
          id: "loc-plaques",
          code: "USINE1-STOCK-F-03-N1-P01",
          aisle: "F",
          bay: 3,
          palletCode: "PAL-PLAQUES",
          formatId: "PLAQUES",
        }),
        rackMapLocation({
          id: "loc-rouleau",
          code: "USINE1-STOCK-F-03-N1-P02",
          aisle: "F",
          bay: 3,
          depth: 2,
          palletCode: "PAL-ROULEAU",
          formatId: "ROULEAU",
        }),
        rackMapLocation({
          id: "loc-lot4",
          code: "USINE1-STOCK-F-03-N1-P03",
          aisle: "F",
          bay: 3,
          depth: 3,
          palletCode: "PAL-LOT4",
          formatId: "LOT4",
        }),
      ]),
    );

    await renderRackMapView();
    await waitForText("PAL-PLAQUES");
    await changeSelect("Filtre Format", "LOT4");

    const canvasMock = document.querySelector<HTMLElement>('[aria-label="Canvas mock"]');

    expect(canvasMock?.dataset.mutedLocationIds).toBe("loc-plaques|loc-rouleau");

    await changeSelect("Filtre Format", "PLAQUES");

    expect(canvasMock?.dataset.mutedLocationIds).toBe("loc-lot4|loc-rouleau");
  });

  it("filtre support, poids, hauteur, lot, DLC et palette mixte en conservant le rack complet", async () => {
    fetchMock.mockResolvedValueOnce(palletCharacteristicsResponse()).mockResolvedValueOnce(
      rackMapResponse([
        rackMapLocation({
          id: "loc-other",
          code: "USINE1-STOCK-E-05-N1-P01",
          aisle: "E",
          bay: 5,
          palletCode: "PAL-OTHER",
          familyId: "CARTON",
          formatId: "ROULEAU",
          palletSupportId: "EPAL_1_EURO",
          lotNumber: "LOT-OTHER",
          dlc: "2027-01-10",
          grossWeightKg: "520",
          netWeightKg: "500",
          heightMm: 1450,
        }),
        rackMapLocation({
          id: "loc-match",
          code: "USINE1-STOCK-E-05-N1-P02",
          aisle: "E",
          bay: 5,
          depth: 2,
          palletCode: "PAL-MIX",
          familyId: "FILM",
          formatId: "LOT4",
          palletSupportId: "H1_PLASTIC_1200_800",
          lotNumber: "LOT-MIX-42",
          dlc: "2026-08-20",
          grossWeightKg: "320",
          netWeightKg: "300",
          heightMm: 1200,
          isMixed: true,
          items: [
            stockItem({
              familyId: "FILM",
              formatId: "LOT4",
              lotNumber: "LOT-MIX-42",
              dlc: "2026-08-20",
              netWeightKg: "180",
            }),
            stockItem({
              familyId: "RUBAN",
              formatId: "PLAQUES",
              lotNumber: "LOT-MIX-43",
              dlc: "2026-09-01",
              netWeightKg: "120",
            }),
          ],
        }),
        rackMapLocation({
          id: "loc-empty",
          code: "USINE1-STOCK-E-05-N1-P03",
          aisle: "E",
          bay: 5,
          depth: 3,
          palletCode: null,
          formatId: null,
        }),
      ]),
    );

    await renderRackMapView();
    await waitForText("PAL-OTHER");
    await changeSelect("Filtre Support palette", "H1_PLASTIC_1200_800");
    await changeInput("Filtre lot carte", "mix-42");
    await changeInput("Filtre DLC minimale carte", "2026-08-01");
    await changeInput("Filtre DLC maximale carte", "2026-08-31");
    await changeInput("Filtre poids brut minimum carte", "300");
    await changeInput("Filtre poids brut maximum carte", "330");
    await changeInput("Filtre poids net minimum carte", "290");
    await changeInput("Filtre poids net maximum carte", "310");
    await changeInput("Filtre hauteur minimum carte", "1000");
    await changeInput("Filtre hauteur maximum carte", "1300");
    await changeSelect("Filtre palette simple ou mixte carte", "true");

    const canvasMock = document.querySelector<HTMLElement>('[aria-label="Canvas mock"]');

    expect(canvasMock?.dataset.locationCodes).toBe(
      "USINE1-STOCK-E-05-N1-P01|USINE1-STOCK-E-05-N1-P02|USINE1-STOCK-E-05-N1-P03",
    );
    expect(canvasMock?.dataset.palletCodes).toBe("PAL-OTHER|PAL-MIX|-");
    expect(canvasMock?.dataset.mutedLocationIds).toBe("loc-other");

    await clickButton("Selection premier canvas");

    expect(document.body.textContent).toContain("Palette présente, mais hors filtre");
  });

  it("filtre les palettes de la carte par certification", async () => {
    fetchMock.mockResolvedValueOnce(palletCharacteristicsResponse()).mockResolvedValueOnce(
      rackMapResponse([
        rackMapLocation({
          id: "loc-fragile",
          code: "USINE1-STOCK-E-09-N1-P05",
          aisle: "E",
          bay: 9,
          palletCode: "PAL-FRAGILE",
          formatId: "ROULEAU",
          storageCategoryId: "FRAGILE",
        }),
        rackMapLocation({
          id: "loc-conventional",
          code: "USINE1-STOCK-E-02-N1-P05",
          aisle: "E",
          bay: 2,
          palletCode: "PAL-CONV",
          formatId: "ROULEAU",
          storageCategoryId: "STANDARD",
        }),
        rackMapLocation({
          id: "loc-empty-fragile",
          code: "USINE1-STOCK-E-35-N1-P05",
          aisle: "E",
          bay: 35,
          palletCode: null,
          formatId: null,
          storageCategoryId: "FRAGILE",
        }),
      ]),
    );

    await renderRackMapView();
    await waitForText("PAL-FRAGILE");
    await changeSelect("Filtre Catégorie de stockage", "FRAGILE");

    expect(document.body.textContent).toContain("PAL-FRAGILE");
    expect(document.body.textContent).not.toContain("PAL-CONV");
    expect(document.querySelector<HTMLElement>('[aria-label="Canvas mock"]')?.dataset.locationCodes).toContain(
      "USINE1-STOCK-E-35-N1-P05",
    );
  });

  it("garde tout le rack a categorie libre et ses bloqueurs sans inclure un rack homonyme d'un autre site", async () => {
    installation = { companyName: "Test", version: 1, sites: [{ id: "site", code: "ATELIER", name: "Atelier", zones: [{ id: "zone", code: "RESERVE", name: "Réserve" }] }] };
    // Je garde la structure physique entiere lorsque des categories differentes partagent un rack libre.
    const positions = [
      rackMapLocation({ id: "blocker", code: "ATELIER-RESERVE-A1-02-N1-P01", aisle: "A1", bay: 2, palletCode: "PAL-BLOCKER", formatId: "ROULEAU", storageCategoryId: "STANDARD" }),
      rackMapLocation({ id: "target", code: "ATELIER-RESERVE-A1-02-N1-P02", aisle: "A1", bay: 2, depth: 2, palletCode: "PAL-TARGET", formatId: "ROULEAU", storageCategoryId: "FRAGILE", isAccessible: false, blockedByPalletCodes: ["PAL-BLOCKER"] }),
      rackMapLocation({ id: "empty", code: "ATELIER-RESERVE-A1-02-N1-P03", aisle: "A1", bay: 2, depth: 3, palletCode: null, formatId: null }),
    ].map((location): RackMapLocation => ({ ...location, siteCode: "ATELIER", zoneCode: "RESERVE", storageCategoryId: null, storageCategoryLabel: null }));
    const otherSite: RackMapLocation = {
      ...rackMapLocation({ id: "other-site", code: "DEPOT-RESERVE-A1-02-N1-P01", aisle: "A1", bay: 2, palletCode: "PAL-OTHER-SITE", formatId: "ROULEAU", storageCategoryId: "STANDARD" }),
      siteCode: "DEPOT", zoneCode: "RESERVE", storageCategoryId: null, storageCategoryLabel: null,
    };
    fetchMock.mockResolvedValueOnce(palletCharacteristicsResponse()).mockResolvedValueOnce(rackMapResponse([...positions, otherSite]));
    await renderRackMapView(); await waitForText("PAL-BLOCKER");
    await changeSelect("Filtre Catégorie de stockage", "FRAGILE");
    const canvas = document.querySelector<HTMLElement>('[aria-label="Canvas mock"]');
    expect(canvas?.dataset.locationCodes).toBe("ATELIER-RESERVE-A1-02-N1-P01|ATELIER-RESERVE-A1-02-N1-P02|ATELIER-RESERVE-A1-02-N1-P03");
    expect(canvas?.dataset.palletCodes).toBe("PAL-BLOCKER|PAL-TARGET|-");
    expect(canvas?.dataset.mutedLocationIds).toBe("blocker");
  });

  // Les cartons seuls ont un lot et une date. Même un filtre texte « film »
  // ne doit pas faire croire que ces renseignements concernent le film voisin.
  it("garde le lot, les dates inclusives et la recherche sur le même produit", async () => {
    const carton = { ...stockItem({ familyId: "CARTON", formatId: "ROULEAU", lotNumber: "CN-10", dlc: "2030-07-26", netWeightKg: "1" }),
      productReference: "CARTON-40", productName: "Carton", productId: "carton" };
    const film = { ...carton, productId: "product-default", productReference: "FILM-50", productName: "Film",
      batchLotNumber: null, dlc: null };
    fetchMock.mockResolvedValueOnce(palletCharacteristicsResponse()).mockResolvedValueOnce(rackMapResponse([
      rackMapLocation({ id: "mixed", code: "USINE1-STOCK-E-02-N1-P01", aisle: "E", bay: 2, palletCode: "PAL-MIXED",
        isMixed: true, formatId: "ROULEAU", lotNumber: "CN-10", dlc: "2030-07-26", items: [carton, film] }),
    ]));
    await renderRackMapView();
    await waitForText("PAL-MIXED");
    const canvas = document.querySelector<HTMLElement>('[aria-label="Canvas mock"]');
    await changeSelect("Filtre Produit", "product-default");
    await changeInput("Filtre lot carte", "cn-1");
    expect(canvas?.dataset.mutedLocationIds).toBe("mixed");
    await changeInput("Filtre lot carte", "");
    await changeInput("Filtre DLC minimale carte", "2030-07-26");
    await changeInput("Filtre DLC maximale carte", "2030-07-26");
    expect(canvas?.dataset.mutedLocationIds).toBe("mixed");
    await changeSelect("Filtre Produit", "");
    await changeInput("Recherche carte racks", "film-50");
    expect(canvas?.dataset.mutedLocationIds).toBe("mixed");
    await changeInput("Filtre lot carte", "CN-10");
    await changeInput("Recherche carte racks", "carton");
    expect(canvas?.dataset.mutedLocationIds).toBe("");
    await changeInput("Recherche carte racks", "PAL-MIXED");
    expect(canvas?.dataset.mutedLocationIds).toBe("");
    expect(canvas?.dataset.palletCodes).toBe("PAL-MIXED");
  });

  it("combine produit famille et format sur la meme ligne de composition comme le stock serveur", async () => {
    // Je refuse une correspondance artificielle obtenue en prenant le produit d'une ligne et le format d'une autre.
    const first = stockItem({ familyId: "CARTON", formatId: "ROULEAU", lotNumber: "A", dlc: "2026-12-31", netWeightKg: "1" });
    const second = { ...stockItem({ familyId: "FILM", formatId: "LOT4", lotNumber: "B", dlc: "2026-12-31", netWeightKg: "1" }), productId: "other-product" };
    fetchMock.mockResolvedValueOnce(palletCharacteristicsResponse()).mockResolvedValueOnce(rackMapResponse([
      rackMapLocation({ id: "mixed", code: "USINE1-STOCK-E-02-N1-P01", aisle: "E", bay: 2, palletCode: "PAL-MIXED", formatId: "ROULEAU", items: [first, second] }),
    ]));
    await renderRackMapView(); await waitForText("PAL-MIXED");
    await changeSelect("Filtre Produit", "product-default"); await changeSelect("Filtre Format", "LOT4");
    const canvas = document.querySelector<HTMLElement>('[aria-label="Canvas mock"]');
    expect(canvas?.dataset.mutedLocationIds).toBe("mixed");
    await changeSelect("Filtre Produit", ""); await changeSelect("Filtre Famille", "CARTON");
    expect(canvas?.dataset.mutedLocationIds).toBe("mixed");
    await changeSelect("Filtre Famille", "FILM");
    expect(canvas?.dataset.mutedLocationIds).toBe("");
  });
});

describe("Suivi de la carte depuis plusieurs postes", () => {
  const first = "a".repeat(64);
  const second = "b".repeat(64);
  const checkedAt = "2026-06-14T08:00:30.000Z";
  const cursor = (token: string) => Response.json({ cursor: token, checkedAt });
  const canvas = () => document.querySelector<HTMLElement>('[aria-label="Canvas mock"]');

  /** Une sonde inchangée n'entraîne aucun chargement lourd. Après un mouvement
   * sur un autre poste, le code de la palette prime sur l'ancienne adresse. */
  it("suit la palette déplacée puis retire sa sélection quand elle quitte le secteur", async () => {
    vi.useFakeTimers();
    const target = { locationCode: "USINE1-STOCK-F-03-N1-P01", palletCode: "PAL-2026-000010" };
    const other = rackMapLocation({
      id: "loc-f-1", code: target.locationCode, aisle: "F", bay: 3, palletCode: "PAL-2026-000011", formatId: "ROULEAU",
    });
    const moved = rackMapLocation({
      id: "loc-f-2", code: "USINE1-STOCK-F-03-N1-P02", aisle: "F", bay: 3, depth: 2,
      palletCode: target.palletCode, formatId: "ROULEAU",
    });
    fetchMock.mockResolvedValueOnce(rackMapResponse(undefined, undefined, first))
      .mockResolvedValueOnce(cursor(first))
      .mockResolvedValueOnce(cursor(second))
      .mockResolvedValueOnce(rackMapResponse([other, moved], undefined, second))
      .mockResolvedValueOnce(rackMapResponse([other]));
    await renderRackMapView({ target, displayMode: "embedded" });
    expect(canvas()?.dataset.selectedLocation).toBe("loc-f-1");
    const original = canvas();
    await act(async () => { await vi.advanceTimersByTimeAsync(4_999); });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    await act(async () => { await vi.advanceTimersByTimeAsync(1); });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(readFetchUrl(1)).toMatch(/rack-map\/cursor$/u);
    expect(document.querySelector("time")?.dateTime).toBe(checkedAt);
    expect(canvas()).toBe(original);
    await act(async () => { await vi.advanceTimersByTimeAsync(5_000); });
    expect(readFetchUrl(3)).toBe(readFetchUrl(0));
    expect(canvas()?.dataset.selectedLocation).toBe("loc-f-2");
    expect(canvas()?.dataset.highlightIds).toBe("recommended:loc-f-2");
    await clickButton("Actualiser");
    expect(canvas()?.dataset.selectedLocation).toBe("");
    expect(canvas()?.dataset.highlightIds).toBe("");
    expect(document.body.textContent).toContain("absente du secteur");
  });

  /** Une panne ne transforme pas le dernier état en stock actuel. Le retour
   * réseau impose une vérification, même juste après une première lecture. */
  it("signale la coupure et une erreur réseau, retrouve les filtres et purge sur expiration de session", async () => {
    fetchMock.mockResolvedValueOnce(palletCharacteristicsResponse())
      .mockResolvedValueOnce(rackMapResponse(undefined, undefined, first))
      .mockResolvedValueOnce(cursor(first))
      .mockRejectedValueOnce(new Error("réseau"))
      .mockResolvedValueOnce(rackMapResponse(undefined, undefined, first))
      .mockResolvedValueOnce(Response.json({ code: "AUTH_REQUIRED" }, { status: 401 }));
    await renderRackMapView();
    await changeInput("Recherche carte racks", "PAL-2026-000010");
    await clickButton("Ouvrir le schéma 2D");
    expect(document.querySelector('[role="dialog"]')).toBeTruthy();
    act(() => { window.dispatchEvent(new Event("offline")); });
    expect(document.body.textContent).toContain("Carte périmée");
    expect(document.querySelector<HTMLButtonElement>('[aria-label="Actualiser la carte"]')?.disabled).toBe(true);
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    expect(canvas()?.dataset.palletCodes).toContain("PAL-2026-000010");
    await act(async () => { window.dispatchEvent(new Event("online")); await Promise.resolve(); });
    expect(document.body.textContent).not.toContain("Carte périmée");
    expect(document.querySelector<HTMLButtonElement>('[aria-label="Actualiser la carte"]')?.disabled).toBe(false);
    expect(document.querySelector("time")?.dateTime).toBe(checkedAt);
    await clickButton("Actualiser");
    expect(document.body.textContent).toContain("Carte périmée");
    expect(document.querySelector("time")?.dateTime).toBe(checkedAt);
    await clickButton("Actualiser");
    expect(document.body.textContent).not.toContain("Carte périmée");
    expect(document.querySelector<HTMLInputElement>('[aria-label="Recherche carte racks"]')?.value).toBe("PAL-2026-000010");
    await act(async () => { window.dispatchEvent(new Event("rackpro:stock-changed")); await Promise.resolve(); });
    expect(canvas()).toBeNull();
    expect(document.querySelector("time")).toBeNull();
    expect(document.body.textContent).toContain("Vérifiez votre session");
  });

  /** Une réponse de l'ancien site peut arriver trop tard, même en cas d'annulation
   * du transport. Aucun détail ou total du premier site ne doit réapparaître. */
  it("ignore une réponse tardive lors du passage à un site homonyme", async () => {
    installation = { ...installation, sites: [...installation.sites,
      { id: "site-2", code: "SUD", name: "Dépôt sud", zones: [{ id: "zone-2", code: "STOCK", name: "Stock" }] }] };
    let finish!: (response: Response) => void;
    const delayed = new Promise<Response>(resolve => { finish = resolve; });
    const location = { ...rackMapLocation({
      id: "sud", code: "SUD-STOCK-F-03-N1-P01", aisle: "F", bay: 3, palletCode: "PAL-SUD", formatId: "ROULEAU",
    }), siteCode: "SUD" };
    fetchMock.mockResolvedValueOnce(palletCharacteristicsResponse())
      .mockResolvedValueOnce(rackMapResponse()).mockReturnValueOnce(delayed)
      .mockResolvedValueOnce(rackMapResponse([location]));
    await renderRackMapView();
    await changeSelect("Site et zone de la carte", "USINE1::STOCK");
    expect(canvas()?.dataset.palletCodes).toContain("PAL-2026-000010");
    await clickButton("Actualiser");
    await changeSelect("Site et zone de la carte", "SUD::STOCK");
    expect(canvas()?.dataset.palletCodes).toBe("PAL-SUD");
    await act(async () => { finish(rackMapResponse()); await Promise.resolve(); });
    expect(canvas()?.dataset.palletCodes).toBe("PAL-SUD");
    expect(document.body.textContent).not.toContain("PAL-2026-000010");
  });

  /** Pendant le travail dans un autre onglet, aucune vérification périodique
   * ne consomme le réseau du site. Le retour relit la bonne carte une fois. */
  it("suspend les sondes en arrière-plan et regroupe le retour et le focus", async () => {
    vi.useFakeTimers();
    const hidden = vi.spyOn(document, "hidden", "get").mockReturnValue(false);
    let finish!: (response: Response) => void;
    const delayed = new Promise<Response>(resolve => { finish = resolve; });
    fetchMock.mockResolvedValueOnce(palletCharacteristicsResponse())
      .mockResolvedValueOnce(rackMapResponse(undefined, undefined, first))
      .mockReturnValueOnce(delayed);
    await renderRackMapView();
    hidden.mockReturnValue(true);
    document.dispatchEvent(new Event("visibilitychange"));
    await act(async () => { await vi.advanceTimersByTimeAsync(180_000); });
    expect(readBusinessFetchCalls()).toHaveLength(1);
    hidden.mockReturnValue(false);
    await act(async () => {
      document.dispatchEvent(new Event("visibilitychange"));
      window.dispatchEvent(new Event("focus"));
      await Promise.resolve();
    });
    expect(readBusinessFetchCalls()).toHaveLength(2);
    expect(document.body.textContent).toContain("Carte périmée");
    await act(async () => { finish(cursor(first)); await Promise.resolve(); });
    expect(document.body.textContent).not.toContain("Carte périmée");
    expect(document.querySelector("time")?.dateTime).toBe(checkedAt);
  });
});

async function renderRackMapView(props: ComponentProps<typeof RackMapView> = {}): Promise<void> {
  await act(async () => {
    root.render(<RackMapContextProvider installation={installation} preferredContext={null} onContextChange={() => undefined}>
      <RackMapView {...props} /></RackMapContextProvider>);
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
    button.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    await Promise.resolve();
  });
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

async function changeInput(label: string, value: string): Promise<void> {
  const input = document.querySelector<HTMLInputElement>(`[aria-label="${label}"]`);

  if (!input) {
    throw new Error(`Champ ${label} introuvable.`);
  }

  await act(async () => {
    setNativeValue(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
    await Promise.resolve();
  });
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

    return !url.startsWith("http://127.0.0.1:3000/pallet-characteristics");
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

function rackMapResponse(locations?: RackMapLocation[], sector?: number, cursor?: string): Response {
  const payload: RackMapResponse = {
    ...(cursor ? { cursor } : {}),
    locations: locations ?? [
      rackMapLocation({
        id: "loc-f-1",
        code: "USINE1-STOCK-F-03-N1-P01",
        aisle: "F",
        bay: 3,
        palletCode: "PAL-2026-000010",
        formatId: "ROULEAU",
      }),
      rackMapLocation({
        id: "loc-f-2",
        code: "USINE1-STOCK-F-03-N1-P02",
        aisle: "F",
        bay: 3,
        depth: 2,
        palletCode: null,
        formatId: null,
      }),
      rackMapLocation({
        id: "loc-e-1",
        code: "USINE1-STOCK-E-02-N1-P01",
        aisle: "E",
        bay: 2,
        palletCode: null,
        formatId: null,
      }),
    ],
    stats: {
      totalLocations: 3,
      occupiedLocations: 1,
      availableLocations: 2,
      blockedLocations: 0,
      palletCount: 1,
      byFormat: {
        PLAQUES: 0,
        ROULEAU: 1,
        LOT4: 0,
        "50_M": 0,
        FEUILLES: 0,
        PETIT_FORMAT: 0,
        AUTRES: 0,
        UNKNOWN: 0,
      },
    },
    options: {
      aisles: ["E", "F"],
      ...(sector ? {sector, sectorCount:50, scopeLocations:125000} : {}),
    },
    generatedAt: "2026-06-14T08:00:00.000Z",
  };

  return new Response(JSON.stringify(payload), {
    status: 200,
    headers: { "Content-Type": "application/json" },
  });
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

function rackMapLocation(input: {
  id: string;
  code: string;
  aisle: RackMapLocation["aisle"];
  bay?: number;
  depth?: number;
  palletCode: string | null;
  familyId?: string;
  formatId: string | null;
  palletSupportId?: string;
  lotNumber?: string;
  dlc?: string;
  grossWeightKg?: string;
  netWeightKg?: string;
  heightMm?: number;
  items?: StockPalletItemSummary[];
  isMixed?: boolean;
  storageCategoryId?: "STANDARD" | "FRAGILE" | "DRY";
  isAccessible?: boolean;
  blockedByPalletCodes?: string[];
}): RackMapLocation {
  const familyId = input.familyId ?? "CARTON";
  const formatId = input.formatId ?? "ROULEAU";
  const productReference = buildProductReference(familyId, formatId);
  const productName = buildProductName(familyId, formatId);
  const lotNumber = input.lotNumber ?? "LOT-2026-001";
  const dlc = input.dlc ?? "2026-12-31";
  const netWeightKg = input.netWeightKg ?? "500.000";
  const items =
    input.items ??
    [
      {
        productReference,
        productName,
        productId: "product-default", familyLabel: "Famille test", formatLabel: "Format test", quantity: netWeightKg, unitId: "unit-kg", unitLabel: "kg",
        familyId,
        formatId: input.formatId,
        batchLotNumber: lotNumber,
        dlc,
        netWeightKg,

        qualityStatus: "OK",
      },
    ];

  return {
isGroundLevel: (1) === 1,
storageCategoryLabel: "Categorie test",

    id: input.id,
    code: input.code,
    status: input.palletCode ? "OCCUPIED" : "AVAILABLE",
    siteCode: "USINE1",
    zoneCode: "STOCK",
    aisle: input.aisle,
    bay: input.bay ?? (input.aisle === "E" ? 2 : 3),
    level: 1,
    depth: input.depth ?? 1,
    rackAccessMode: "SINGLE_SIDE_LIFO",
    rackStatus: "AVAILABLE",
    storageCategoryId: input.storageCategoryId ?? input.storageCategoryId ?? "STANDARD",
    widthMm: 1200,
    depthMm: 1200,
    heightMm: 1600,
    maxWeightKg: null,
    xMm: (input.bay ?? (input.aisle === "E" ? 2 : 3)) * 1400,
    yMm: input.aisle === "F" ? 15300 + (input.depth ?? 1) * 1300 : (input.depth ?? 1) * 1300,
    zMm: 0,
    pallet: input.palletCode
      ? {
palletSupportLabel: "Support test",
storageCategoryLabel: "Categorie test",

          id: `pallet-${input.id}`,
          code: input.palletCode,
          status: "IN_STOCK",
          productReference,
          productName,
          productId: "product-default", familyLabel: "Famille test", formatLabel: "Format test",
          familyId,
          formatId: input.formatId,
          storageCategoryId: input.storageCategoryId ?? "STANDARD",
          palletSupportId: input.palletSupportId ?? "EPAL_1_EURO",
          palletCharacteristics: [{ id: "tag-white", label: "Blanc", archivedAt: null }],
          batchLotNumber: lotNumber,
          dlc,
          grossWeightKg: input.grossWeightKg ?? "520.000",
          heightMm: input.heightMm ?? 1450,
          netWeightKg,

          items,
          isMixed: input.isMixed ?? items.length > 1,
        }
      : null,
    isAccessible: input.isAccessible ?? true,
    blockedByPalletCodes: input.blockedByPalletCodes ?? [],
  };
}

function stockItem(input: {
  familyId: string;
  formatId: string;
  lotNumber: string;
  dlc: string;
  netWeightKg: string;
}): StockPalletItemSummary {
  return {
productId: "product-default",
familyLabel: "Famille test",
formatLabel: "Format test",
quantity: input.netWeightKg,
unitId: "unit-kg",
unitLabel: "kg",

    productReference: buildProductReference(input.familyId, input.formatId),
    productName: buildProductName(input.familyId, input.formatId),
    familyId: input.familyId,
    formatId: input.formatId,
    batchLotNumber: input.lotNumber,
    dlc: input.dlc,
    netWeightKg: input.netWeightKg,

    qualityStatus: "OK",
  };
}

function buildProductReference(
  familyId: string,
  formatId: string,
): string {
  return `${familyId}-${formatId.replace(/_/gu, "-")}`;
}

function buildProductName(
  familyId: string,
  formatId: string,
): string {
  const productLabels: Record<string, string> = {
    CARTON: "Carton",
    FILM: "Film",
    RUBAN: "Ruban",
  };
  const formatLabels: Record<string, string> = {
    PLAQUES: "Plaques",
    ROULEAU: "Rouleau",
    LOT4: "Lot de 4",
    "50_M": "50 m",
    FEUILLES: "Feuilles",
    PETIT_FORMAT: "Petit format",
    AUTRES: "Autres",
  };

  return `${productLabels[familyId]} - ${formatLabels[formatId]}`;
}

function setNativeValue(element: HTMLInputElement | HTMLSelectElement, value: string): void {
  const prototype = Object.getPrototypeOf(element) as HTMLInputElement | HTMLSelectElement;
  const descriptor = Object.getOwnPropertyDescriptor(prototype, "value");

  descriptor?.set?.call(element, value);
}


