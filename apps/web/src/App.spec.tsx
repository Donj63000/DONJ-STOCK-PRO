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
  PutawaySuggestionResponse,
  CalculatePalletExitResponse,
  ConfirmLabelPrintJobBatchRequest,
  CorrectPalletRequest,
  CorrectPalletResponse,
  CreateLabelPrintJobRequest,
  CreateLocationLabelPrintBatchRequest,
  LabelCodeFormatDto,
  LabelPrintBatchResponse,
  LabelPrintJobHistoryResponse,
  LabelPrintJobResponse,
  LabelPrintJobStatusDto,
  LabelSizePresetDto,
  LabelTemplateDto,
  ListPalletsResponse,
  ListRacksResponse,
  MovePalletRequest,
  MovePalletResponse,
  RackEditorDetails,
  RackEditorSummary,
  RackMapLocation,
  RackMapResponse,
  RackContentsResponse,
  RackAuditResponse,
  RackCsvImportResponse,
  RackMutationResponse,
  RackSimulationResponse,
  ScanResolveRequest,
  ScanResolveResponse,
  StockPalletDetails,
  StockPalletSummary,
} from "@rack-stock-pro/contracts";
import { App } from "./App";
import { clearStockViewContexts } from "./stockViewContext";
// Ces tests du shell simulent le disque ; les transactions IndexedDB réelles ont leur recette navigateur séparée.
vi.mock("./palletDraft", () => ({ loadPalletDraft: vi.fn(() => Promise.resolve(null)), savePalletDraft: vi.fn((_scope: string, revision: number) => Promise.resolve(revision + 1)), removePalletDraft: vi.fn(() => Promise.resolve()) }));
vi.mock("./stockMutationIntent", () => ({ loadStockMutationIntent: vi.fn(() => Promise.resolve(null)), saveStockMutationIntent: vi.fn(() => Promise.resolve()), removeStockMutationIntent: vi.fn(() => Promise.resolve()) }));
vi.mock("./palletReclassificationApi", () => ({ getReclassificationDetails: vi.fn(() => Promise.resolve({ lines: [], version: 1 })),
  getReclassificationResult: vi.fn(() => Promise.resolve(null)), getCorrectionResult: vi.fn(() => Promise.resolve(null)), reclassifyPallet: vi.fn() }));

vi.mock("./catalogueApi", async () => {
  const fixtures = await import("./catalogueTestFixtures");
  return { listCatalogueEntries: fixtures.testListCatalogueEntries, listProducts: fixtures.testListProducts };
});

let container: HTMLDivElement;
let appRoot: Root | null;
let fetchMock: ReturnType<typeof vi.fn<typeof fetch>>;
let businessFetchQueue: Array<Response | Error | Promise<Response>>;
let authSessionMock: Response | null;
let scrollIntoViewMock: ReturnType<typeof vi.fn>;
let printMock: ReturnType<typeof vi.fn>;

const EMPTY_SUGGESTED_LOCATION = "USINE1-STOCK-E-30-N1-P05";

const stockPallets: StockPalletSummary[] = [
  {
productId: "product-default",
familyLabel: "Famille test",
formatLabel: "Format test",
palletSupportLabel: "Support test",
storageCategoryLabel: "Categorie test",

    id: "1",
    code: "PAL-2026-000001",
    status: "IN_STOCK",
    productReference: "CARTON-PLAQUES",
    productName: "Carton - Plaques",
    familyId: "CARTON",
    formatId: "PLAQUES",
    storageCategoryId: "STANDARD",
    palletSupportId: "EPAL_1_EURO",
    palletCharacteristics: [{ id: "tag-white", label: "Blanc", archivedAt: null }],
    batchLotNumber: "LOT-2026-001",
    dlc: "2026-12-31",
    grossWeightKg: "520.000",
    netWeightKg: "500.000",
    items: [
      {
productId: "product-default",
familyLabel: "Famille test",
formatLabel: "Format test",
quantity: "500.000",
unitId: "unit-kg",
unitLabel: "kg",

        productReference: "CARTON-PLAQUES",
        productName: "Carton - Plaques",
        familyId: "CARTON",
        formatId: "PLAQUES",
        batchLotNumber: "LOT-2026-001",
        dlc: "2026-12-31",
        netWeightKg: "500.000",
        qualityStatus: "OK",
      },
    ],
    isMixed: false,
    currentLocationCode: "USINE1-STOCK-E-02-N1-P05",
    aisle: "E",
    bay: 2,
    level: 1,
    depth: 5,
    lastMovementType: "PUTAWAY",
    lastMovementAt: "2026-06-14T08:00:00.000Z",
    createdAt: "2026-06-14T08:00:00.000Z",
    updatedAt: "2026-06-14T08:00:00.000Z",
  },
  {
productId: "product-default",
familyLabel: "Famille test",
formatLabel: "Format test",
palletSupportLabel: "Support test",
storageCategoryLabel: "Categorie test",

    id: "2",
    code: "PAL-2026-000002",
    status: "BLOCKED",
    productReference: "FILM-50-M",
    productName: "Film - 50 m",
    familyId: "FILM",
    formatId: "50_M",
    storageCategoryId: "STANDARD",
    palletSupportId: "H1_PLASTIC_1200_800",
    palletCharacteristics: [{ id: "tag-mis-sorted", label: "Mal trie", archivedAt: null }],
    batchLotNumber: "LOT-2027-001",
    dlc: "2027-01-15",
    grossWeightKg: "610.000",
    netWeightKg: "580.000",
    items: [
      {
productId: "product-default",
familyLabel: "Famille test",
formatLabel: "Format test",
quantity: "300.000",
unitId: "unit-kg",
unitLabel: "kg",

        productReference: "FILM-50-M",
        productName: "Film - 50 m",
        familyId: "FILM",
        formatId: "50_M",
        batchLotNumber: "LOT-2027-001",
        dlc: "2027-01-15",
        netWeightKg: "300.000",
        qualityStatus: "OK",
      },
      {
productId: "product-default",
familyLabel: "Famille test",
formatLabel: "Format test",
quantity: "280.000",
unitId: "unit-kg",
unitLabel: "kg",

        productReference: "CARTON-ROULEAU",
        productName: "Carton - Rouleau",
        familyId: "CARTON",
        formatId: "ROULEAU",
        batchLotNumber: "LOT-2027-002",
        dlc: "2027-01-20",
        netWeightKg: "280.000",
        qualityStatus: "OK",
      },
    ],
    isMixed: true,
    currentLocationCode: "USINE1-STOCK-F-08-N2-P04",
    aisle: "F",
    bay: 8,
    level: 2,
    depth: 4,
    lastMovementType: "MOVE",
    lastMovementAt: "2026-06-14T09:00:00.000Z",
    createdAt: "2026-06-14T08:30:00.000Z",
    updatedAt: "2026-06-14T09:00:00.000Z",
  },
];

beforeEach(() => {
  // Chaque scénario représente un nouveau poste ; la conservation entre vues est testée dans un même scénario.
  clearStockViewContexts();
  Object.defineProperty(window, "innerWidth", { configurable: true, value: 1366 });
  window.localStorage.clear();
  appRoot = null;
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  container = document.createElement("div");
  document.body.appendChild(container);
  businessFetchQueue = [];
  authSessionMock = null;
  scrollIntoViewMock = vi.fn();
  printMock = vi.fn();
  Object.defineProperty(window, "print", {
    configurable: true,
    value: printMock,
  });
  Object.defineProperty(HTMLElement.prototype, "scrollIntoView", {
    configurable: true,
    value: scrollIntoViewMock,
  });
  vi.spyOn(HTMLElement.prototype, "focus").mockImplementation(() => undefined);
  window.history.replaceState(null, "", "/");
  fetchMock = vi.fn<typeof fetch>((input, init) => {
    const url = readFetchUrlFromInput(input);
    const method = readFetchMethod(input, init);
    if (url.endsWith("/installation")) return Promise.resolve(new Response(JSON.stringify({ instanceId: "11111111-1111-4111-8111-111111111111", companyName: "Entreprise test", version: 1, sites: [{ id: "site-test", code: "USINE1", name: "Site test", zones: [{ id: "zone-test", code: "STOCK", name: "Zone test" }] }] }), { headers: { "Content-Type": "application/json" } }));

    if (url === "http://127.0.0.1:3000/auth/session" && method === "GET") {
      return Promise.resolve(authSessionMock ?? authSessionResponse());
    }

    if (url === "http://127.0.0.1:3000/auth/login" && method === "POST") {
      return Promise.resolve(authSessionResponse());
    }

    if (url === "http://127.0.0.1:3000/auth/logout" && method === "POST") {
      return Promise.resolve(new Response(null, { status: 204 }));
    }

    if (url === "http://127.0.0.1:3000/health") {
      return Promise.resolve(healthResponse("api"));
    }

    if (url === "http://127.0.0.1:3000/health/db") {
      return Promise.resolve(databaseHealthResponse());
    }

    if (url === "http://127.0.0.1:3000/racks" && method === "GET") {
      return Promise.resolve(rackListResponse());
    }

    if (url === "http://127.0.0.1:3000/racks/USINE1-STOCK-G-07" && method === "GET") {
      return Promise.resolve(rackDetailsResponse());
    }

    if (url === "http://127.0.0.1:3000/racks/USINE1-STOCK-E-02" && method === "GET") {
      return Promise.resolve(rackDetailsResponse({ rackCode: "USINE1-STOCK-E-02", aisle: "E", bay: 2 }));
    }

    if (url.startsWith("http://127.0.0.1:3000/pallet-characteristics") && method === "GET") {
      return Promise.resolve(palletCharacteristicsResponse());
    }

    const nextResponse = businessFetchQueue.shift();

    if (!nextResponse) {
      return Promise.reject(new Error(`Reponse API metier non mockee pour ${url}.`));
    }

    if (nextResponse instanceof Error) {
      return Promise.reject(nextResponse);
    }

    if (isPromiseResponse(nextResponse)) {
      return nextResponse;
    }

    return Promise.resolve(nextResponse);
  });
  globalThis.fetch = fetchMock;
});

afterEach(async () => {
  await act(async () => { appRoot?.unmount(); await Promise.resolve(); });
  document.body.innerHTML = "";
  vi.restoreAllMocks();
});

describe("Démo locale Rust", () => {
  afterEach(() => { vi.unstubAllEnvs(); });

  /** Une URL enregistrée pendant un autre essai ne doit lancer aucune lecture
   * d'une fonction absente. La carte et le mouvement restent accessibles. */
  it("filtre le menu, les raccourcis et les accès directs sans retirer la carte", async () => {
    vi.stubEnv("VITE_DONJ_RUST_DEMO", "1");
    window.history.replaceState(null, "", "/?view=security");
    await renderApp();
    await waitForText("Préparer votre utilisation");
    expect(document.querySelector(".app-topbar")?.textContent).toContain("Démo locale · données temporaires");
    expect(new URL(window.location.href).searchParams.get("view")).toBe("home");
    for (const label of ["Équipe et accès", "Sécurité de mon compte"]) {
      expect(findButton(label)).toBeUndefined();
    }
    for (const label of ["Sorties palettes", "Calcul sortie palette", "Modifier palette", "Demandes de sortie", "Transferts entre sites", "Carte racks", "Mouvement de palette", "Étiquettes", "Synthèse et alertes", "Réceptions et quais", "Codes externes", "Qualité des lots", "Inventaires", "Écarts et signalements", "Importer les données", "Exports de mon entreprise"]) {
      expect(findButton(label), label).toBeDefined();
    }
    mockWebGlUnavailable();
    queueBusinessResponse(rackMapResponse());
    await clickButton("Ouvrir la carte");
    await waitForText("Carte racks 3D");
    await waitForText("Légende");
    expect(document.querySelector('[aria-label="Consultation sans 3D"]')).not.toBeNull();
    expect(readBusinessFetchCalls()).toHaveLength(1);
  });

  /** Le lecteur sur mobile garde son accès à la consultation, sans recevoir
   * les commandes sensibles de l'administrateur ni celles du cariste. */
  it("respecte les rôles dans le menu mobile et les liens profonds", async () => {
    vi.stubEnv("VITE_DONJ_RUST_DEMO", "1");
    Object.defineProperty(window, "innerWidth", { configurable: true, value: 390 });
    authSessionMock = authSessionResponse(["READ_ONLY"]);
    window.history.replaceState(null, "", "/?view=pallet-movement");
    await renderApp();
    await waitForText("Préparer votre utilisation");
    await clickButtonByLabel("Ouvrir le menu");
    const menu = document.querySelector("dialog[open]")?.textContent;
    expect(menu).toContain("Carte racks");
    expect(menu).toContain("Inventaires");
    expect(menu).not.toContain("Sécurité de mon compte");
    expect(menu).toContain("Calcul sortie palette");
    for (const label of ["Mouvement de palette", "Équipe et accès", "Codes externes", "Qualité des lots", "Exports de mon entreprise", "Éditeur de rack", "Modifier palette"]) {
      expect(menu).not.toContain(label);
    }
  });

  /** Le raccourci utilisé pendant la recette de concurrence doit continuer à
   * ouvrir la préparation du mouvement, sans créer d'intention au chargement. */
  it("ouvre le parcours de déplacement du cariste depuis son URL", async () => {
    vi.stubEnv("VITE_DONJ_RUST_DEMO", "1");
    authSessionMock = authSessionResponse(["FORKLIFT_DRIVER"]);
    window.history.replaceState(null, "", "/?view=pallet-movement");
    await renderApp();
    await waitForText("Nouvelle palette");
    expect(document.querySelector("h1")?.textContent).toBe("Mouvement de palette");
    expect(readBusinessFetchCalls()).toHaveLength(0);
  });

  /** Les opérations de la version d'essai s'exercent sur les adresses et
   * restrictions du même serveur que la vue des emplacements. */
  it("permet aussi la modification, l’archivage et le CSV sur les racks de l’essai", async () => {
    vi.stubEnv("VITE_DONJ_RUST_DEMO", "1");
    await renderApp();
    await clickButton("Éditeur de rack");
    await waitForText("USINE1-STOCK-G-07");
    const tabs = () => [...document.querySelectorAll(".rack-editor-tabs button")].map(tab => tab.textContent);
    const tools = ["Formulaire", "Emplacements", "Simulation", "Historique", "Import/Export"];
    expect(tabs()).toEqual(tools);
    expect(findButton("Archiver")).toBeDefined();
    expect(findButton("Dupliquer")).toBeDefined();
    await clickButton("USINE1-STOCK-G-07");
    await waitForText("Emplacements du rack");
    expect(tabs()).toEqual(tools);
    expect(findButton("Étiquette rack")).toBeDefined();
    const cell = document.querySelector<HTMLButtonElement>(".rack-editor-location-grid button");
    expect(cell).not.toBeNull();
    await act(async () => { cell?.click(); await Promise.resolve(); });
    expect(findButton("Enregistrer emplacement")).toBeDefined();
    expect(findButton("Étiquette emplacement")).toBeDefined();
    queueBusinessResponse(rackAuditResponse());
    await clickButton("Historique");
    await waitForText("Modification rack");
    expect(findFetchCall("http://127.0.0.1:3000/racks/USINE1-STOCK-G-07/audit", "GET")).toBeDefined();
  });

  /** Le sélecteur de démo est volontairement strict. Une installation
   * habituelle garde les raccourcis d'importation et de préparation de sortie. */
  it.each([undefined, "0", "true"])("préserve les fonctions habituelles avec le paramètre %s", async flag => {
    vi.stubEnv("VITE_DONJ_RUST_DEMO", flag);
    await renderApp();
    await waitForText("Préparer votre utilisation");
    expect(document.body.textContent).not.toContain("Démo locale · données temporaires");
    for (const label of ["Importer les données", "Sorties et missions", "Modifier palette", "Calcul sortie palette"]) {
      expect(findButton(label)).toBeDefined();
    }
    expect(document.querySelectorAll(".side-nav-button")).toHaveLength(23);
  });
});

describe("App menu principal", () => {
  /** Je vérifie la recherche clavier à partir d'une demande simple, sans valider le moindre mouvement. */
  it("retrouve le mouvement au clavier puis passe par le titre de la vue", async () => {
    await renderApp();
    const focus = vi.spyOn(HTMLElement.prototype, "focus");
    act(() => { window.dispatchEvent(new KeyboardEvent("keydown", { ctrlKey: true, key: "k" })); });
    const input = document.querySelector<HTMLInputElement>('[aria-label="Rechercher une action"]');
    expect(focus.mock.instances).toContain(input);
    await changeInput("Rechercher une action", "Où est ma palette ?");
    expect(document.querySelector(".finder-results")?.textContent).toContain("Consulter le stock");
    await changeInput("Rechercher une action", "deplacer une palette");
    expect(document.querySelector(".finder-results button")?.textContent).toContain("Mouvement de palette");
    await act(async () => {
      input!.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
      await Promise.resolve();
    });
    await waitForText("Déplacement contrôlé");
    expect(document.querySelector("dialog.finder")).toBeNull();
    expect(document.querySelector("h1")?.textContent).toBe("Mouvement de palette");
    expect(readBusinessFetchCalls()).toHaveLength(0);
  });

  /** Les suggestions restent soumises au rôle et à l'édition de la session, y compris sur téléphone. */
  it("écarte les actions indisponibles et permet de repartir après une recherche vide", async () => {
    vi.stubEnv("VITE_DONJ_RUST_DEMO", "1");
    try {
      authSessionMock = authSessionResponse(["READ_ONLY"]);
      await renderApp();
      await clickButtonByLabel("Trouver une action");
      const results = document.querySelector(".finder-results");
      expect(results?.textContent).toContain("Carte racks");
      expect(results?.textContent).not.toMatch(/Mouvement de palette|Équipe et accès|Modifier palette|Sécurité de mon compte/u);
      await changeInput("Rechercher une action", "Inventaires");
      expect(results?.textContent).toContain("Inventaires");
      await changeInput("Rechercher une action", "introuvable");
      await clickButton("Voir toutes les actions");
      expect(results?.textContent).toContain("Scanner");
    } finally { vi.unstubAllEnvs(); }
  });
  /** Je rends le titre atteignable après navigation, sans rendre les titres accessibles au tabulateur courant. */
  it("ramène le focus et le défilement au titre seulement après une navigation acceptée", async () => {
    await renderApp();
    const focus = vi.spyOn(HTMLElement.prototype, "focus");
    focus.mockClear(); scrollIntoViewMock.mockClear();
    await clickButton("Catalogues");
    await waitForText("Produits et référentiels");
    expect(document.querySelector("h1")?.tabIndex).toBe(-1);
    expect(focus).toHaveBeenCalledWith({ preventScroll: true });
    expect(scrollIntoViewMock).toHaveBeenCalledWith({ block: "start", behavior: "auto" });
    focus.mockClear(); scrollIntoViewMock.mockClear();
    await clickButton("Catalogues");
    expect(focus).not.toHaveBeenCalled();
    expect(scrollIntoViewMock).not.toHaveBeenCalled();
  });

  /** Je ne remonte pas la page lorsque le mouvement engagé interdit de changer d'écran. */
  it("conserve le défilement lorsque la navigation est refusée pendant un envoi", async () => {
    const pending = createDeferredResponse();
    queueBusinessResponse(scanPalletResponse(), scanLocationResponse(), pending.promise);
    await renderApp(); await clickButton("Mouvement de palette");
    await waitForText("Déplacement contrôlé");
    await changeInput("Code palette a deplacer", "PAL-2026-000001"); await clickButton("Charger palette");
    await waitForText("Palette PAL-2026-000001 chargee.");
    await changeInput("Emplacement destination mouvement", EMPTY_SUGGESTED_LOCATION);
    await clickButton("Préparer le mouvement"); await clickButton("Confirmer le mouvement");
    scrollIntoViewMock.mockClear();
    await clickButton("Accueil");
    expect(document.querySelector("h1")?.textContent).toBe("Mouvement de palette");
    expect(scrollIntoViewMock).not.toHaveBeenCalled();
  });

  /** Je demande avant d'abandonner une saisie du catalogue, et une annulation conserve le formulaire. */
  it("protège le brouillon catalogue lors d'une navigation interne", async () => {
    await renderApp(); await clickButton("Catalogues");
    await waitForText("Produits et référentiels");
    await changeInput("Nom produit", "Un produit non enregistré");
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    await clickButton("Accueil");
    expect(document.querySelector("h1")?.textContent).toBe("Catalogues");
    expect(document.querySelector<HTMLInputElement>('[aria-label="Nom produit"]')?.value).toBe("Un produit non enregistré");
    expect(confirm).toHaveBeenCalledOnce();
    confirm.mockReturnValue(true); await clickButton("Accueil");
    expect(document.querySelector("h1")?.textContent).toBe("Accueil");
  });

  /** Une entreprise vide doit être expliquée dans l'accueil, sans déplacer l'utilisateur pendant ses actions. */
  it("conserve l'accueil après la lecture d'une installation métier vide", async () => {
    const normalFetch = fetchMock.getMockImplementation();
    fetchMock.mockImplementation((input, init) => {
      if (readFetchUrlFromInput(input).endsWith("/installation")) return Promise.resolve(jsonResponse({ companyName: null, version: 0, sites: [] }));
      if (!normalFetch) throw new Error("Transport de test absent");
      return normalFetch(input, init);
    });
    await renderApp(); await waitForText("Préparer votre utilisation");
    expect(document.querySelector("h1")?.textContent).toBe("Accueil");
    expect(document.querySelector(".home-setup-list")?.textContent).toContain("À préparer");
    expect(document.body.textContent).not.toContain("Configurer mon entreprise");
    expectBusinessFetchCalls(0);
  });

  /** Je vérifie le même seuil que le CSS et l'accès au menu complet sans afficher un déplacement interdit. */
  it("affiche la barre mobile à 1023 pixels et réserve Déplacer au rôle autorisé", async () => {
    Object.defineProperty(window, "innerWidth", { configurable: true, value: 1023 });
    authSessionMock = authSessionResponse(["READ_ONLY"]);
    await renderApp(); await waitForText("Préparer votre utilisation");
    expect(document.querySelector("aside.sidebar")).toBeNull();
    const mobile = document.querySelector(".mobile-nav");
    expect([...mobile?.querySelectorAll("button") ?? []].map(value => value.textContent)).toEqual(["Accueil", "Scanner", "Stock", "Menu"]);
    await act(async () => { document.querySelector<HTMLButtonElement>('[aria-label="Ouvrir le menu"]')?.click(); await Promise.resolve(); });
    expect(document.querySelector("dialog[open]")?.textContent).toContain("Configuration");
    expect(document.querySelector('[aria-label="Navigation principale"]')?.textContent).not.toContain("Mouvement de palette");
    await act(async () => { document.querySelector("dialog")?.dispatchEvent(new Event("cancel", { cancelable: true })); await Promise.resolve(); });
    expect(document.querySelector("dialog[open]")).toBeNull();
    await act(async () => { Object.defineProperty(window, "innerWidth", { configurable: true, value: 1024 }); window.dispatchEvent(new Event("resize")); await Promise.resolve(); });
    expect(document.querySelector("aside.sidebar")).not.toBeNull(); expect(document.querySelector(".mobile-nav")).toBeNull();
  });

  it("ajoute le raccourci Déplacer sur mobile pour le cariste", async () => {
    Object.defineProperty(window, "innerWidth", { configurable: true, value: 390 });
    authSessionMock = authSessionResponse(["FORKLIFT_DRIVER"]);
    await renderApp(); await waitForText("Préparer votre utilisation");
    expect([...document.querySelectorAll(".mobile-nav button")].map(value => value.textContent)).toEqual(["Accueil", "Scanner", "Stock", "Déplacer", "Menu"]);
  });

  it("affiche le menu principal DONJ STOCK PRO avec les vues terrain actuelles uniquement", async () => {
    await renderApp();

    const logo = document.querySelector(".sidebar .product-brand");
    expect(logo?.getAttribute("aria-label")).toBe("DONJ STOCK PRO");
    expect(logo?.querySelector("img")?.getAttribute("src")).toBeTruthy();
    expect(document.body.textContent).not.toContain("by Donj");
    expect(document.body.textContent).not.toContain("Administrateur de developpement");

    const nav = document.querySelector<HTMLElement>('[aria-label="Navigation principale"]');
    const navButtons = Array.from(nav?.querySelectorAll("button") ?? []);

    expect(navButtons).toHaveLength(23);
    expect(navButtons.map((button) => button.textContent)).toEqual([
      expect.stringContaining("Accueil"),
      expect.stringContaining("Scanner"),
      expect.stringContaining("Ajouter une palette"),
      expect.stringContaining("Mouvement de palette"),
      expect.stringContaining("Réceptions et quais"),
      expect.stringContaining("Demandes de sortie"),
      expect.stringContaining("Calcul sortie palette"),
      expect.stringContaining("Sorties palettes"),
      expect.stringContaining("Transferts entre sites"),
      expect.stringContaining("Consulter le stock"),
      expect.stringContaining("Synthèse et alertes"),
      expect.stringContaining("Carte racks"),
      expect.stringContaining("Étiquettes"),
      expect.stringContaining("Modifier palette"),
      expect.stringContaining("Inventaires"),
      expect.stringContaining("Écarts et signalements"),
      expect.stringContaining("Qualité des lots"),
      expect.stringContaining("Catalogues"),
      expect.stringContaining("Éditeur de rack"),
      expect.stringContaining("Mon entreprise"),
      expect.stringContaining("Codes externes"),
      expect.stringContaining("Importer mes données"),
      expect.stringContaining("Exports de mon entreprise"),
    ]);
    expect([...document.querySelectorAll("h1")].map(value => value.textContent)).toEqual(["Accueil"]);
    expect([...nav?.querySelectorAll(".nav-group-title") ?? []].map(value => value.textContent)).toEqual(["Terrain", "Expédition", "Stock", "Contrôle", "Configuration", "Données"]);
    const control = nav?.querySelector('[aria-label="Contrôle"]');
    expect(control?.textContent).toContain("Inventaires");
    expect(control?.textContent).toContain("Écarts et signalements");
    expect(nav?.textContent).not.toContain("Administration");
  });

  it("ouvre l'application apres controle de la session auth", async () => {
    await renderApp();
    await waitForText("Ajouter une palette");

    const urls = fetchMock.mock.calls.map((call) => readFetchUrlFromInput(call[0]));

    expect(window.location.pathname).toBe("/");
    expect(urls).not.toContain("http://127.0.0.1:3000/demo/session");
    expect(urls).toContain("http://127.0.0.1:3000/auth/session");
    expect(urls).not.toContain("http://127.0.0.1:3000/auth/demo-admin-session");
    expect(document.body.textContent).not.toContain("Connexion");
    expect(document.body.textContent).toContain("Administrateur");
  });

  it("affiche la connexion quand aucune session n'est active", async () => {
    authSessionMock = jsonResponse(
      {
        code: "AUTH_REQUIRED",
        message: "Impossible : authentification obligatoire.",
      },
      401,
    );

    await renderApp();
    await waitForText("Connexion");

    expect(document.body.textContent).toContain("Utilisateur");
    expect(document.body.textContent).not.toContain("Ajouter une palette");
  });

  it("connecte l'utilisateur puis ouvre l'application metier", async () => {
    authSessionMock = jsonResponse(
      {
        code: "AUTH_REQUIRED",
        message: "Impossible : authentification obligatoire.",
      },
      401,
    );

    await renderApp();
    await waitForText("Connexion");
    await changeInput("Utilisateur", "dev.admin");
    await changeInput("Mot de passe", "secret-test");
    await clickButton("Se connecter");
    await waitForText("Ajouter une palette");

    const loginCall = findFetchCall("http://127.0.0.1:3000/auth/login", "POST");

    expect(readJsonRequestBody<{ username: string; password: string }>(loginCall[1])).toEqual({
      username: "dev.admin",
      password: "secret-test",
    });
  });

  it("deconnecte l'utilisateur et revient a l'ecran de connexion", async () => {
    await renderApp();
    await waitForText("Ajouter une palette");
    await clickButton("Déconnexion");
    await waitForText("Connexion");

    expect(findFetchCall("http://127.0.0.1:3000/auth/logout", "POST")).toBeDefined();
    expect(document.body.textContent).not.toContain("Ajouter une palette");
  });

  it("garde le poste verrouillé au rechargement après une déconnexion réseau en échec", async () => {
    // Le serveur continue de renvoyer l'ancien utilisateur ; le marqueur local doit empêcher sa publication.
    const normalFetch = fetchMock.getMockImplementation();
    let disconnected = true;
    fetchMock.mockImplementation((input, init) => {
      if (disconnected && readFetchUrlFromInput(input).endsWith("/auth/logout")) return Promise.reject(new Error("hors ligne"));
      if (!normalFetch) throw new Error("Transport de test absent");
      return normalFetch(input, init);
    });
    await renderApp(); await clickButton("Déconnexion"); await waitForText("Déconnexion serveur non confirmée");
    await act(async () => { appRoot?.unmount(); await Promise.resolve(); });
    appRoot = null;
    await renderApp(); await waitForText("Déconnexion serveur non confirmée");
    expect(document.body.textContent).not.toContain("Ajouter une palette");
    expect(document.querySelector('[aria-label="Navigation principale"]')).toBeNull();
    disconnected = false;
    await act(async () => { window.dispatchEvent(new Event("online")); await Promise.resolve(); });
    await waitForCondition(() => window.localStorage.getItem("rsp.browser-logout.v1")?.includes('"status":"SIGNED_OUT"') ?? false, "Révocation non terminée.");
    expect(document.body.textContent).toContain("Connexion");
    expect(document.querySelector('[aria-label="Navigation principale"]')).toBeNull();
  });

  it("masque les vues reservees quand le role est lecture seule", async () => {
    authSessionMock = authSessionResponse(["READ_ONLY"]);

    await renderApp();
    await waitForText("Consulter le stock");

    const nav = document.querySelector<HTMLElement>('[aria-label="Navigation principale"]');

    expect(nav?.textContent).toContain("Consulter le stock");
    expect(nav?.textContent).toContain("Carte racks");
    expect(nav?.textContent).not.toContain("Ajouter une palette");
    expect(nav?.textContent).not.toContain("Étiquettes");
    expect(nav?.textContent).not.toContain("Éditeur de rack");
  });

  it("neutralise l'ancienne URL /demo/login sans rouvrir le portail demo", async () => {
    window.history.replaceState(null, "", "/demo/login");

    await renderApp();
    await waitForText("Ajouter une palette");

    const urls = fetchMock.mock.calls.map((call) => readFetchUrlFromInput(call[0]));

    expect(window.location.pathname).toBe("/");
    expect(urls).not.toContain("http://127.0.0.1:3000/demo/session");
    expect(urls).toContain("http://127.0.0.1:3000/auth/session");
    expect(urls).not.toContain("http://127.0.0.1:3000/auth/demo-admin-session");
    expect(document.body.textContent).not.toContain("Connexion");
  });

  it("controle la sante systeme sans appeler /health/db par defaut", async () => {
    await renderApp();
    await waitForCondition(
      () => fetchMock.mock.calls.some((call) => readFetchUrlFromInput(call[0]) === "http://127.0.0.1:3000/health"),
      "Appel /health introuvable.",
    );

    const urls = fetchMock.mock.calls.map((call) => readFetchUrlFromInput(call[0]));

    expect(urls).toContain("http://127.0.0.1:3000/health");
    expect(urls).not.toContain("http://127.0.0.1:3000/health/db");
    expect(document.body.textContent).not.toContain("DB non vérifiée");
  });

  it("affiche l'editeur de rack pour ADMIN et cree un rack via POST /racks", async () => {
    queueBusinessResponse(rackMutationResponse({ rackCode: "USINE1-STOCK-G-01", aisle: "G", bay: 1 }));

    await renderApp();
    await clickButton("Éditeur de rack");
    await waitForText("Créer un rack");
    const depthAccessModeOption = Array.from(document.querySelectorAll<HTMLOptionElement>("select option")).find(
      (option) => option.value === "SINGLE_SIDE_LIFO",
    );
    expect(depthAccessModeOption?.textContent).toBe("Profondeur");
    await fillRackIdentity();
    await clickButton("Créer le rack");
    await waitForText("Rack USINE1-STOCK-G-01 créé");

    const createCall = findFetchCall("http://127.0.0.1:3000/racks", "POST");
    const payload = readJsonRequestBody<{ aisle: string; bay: number; levels: number; depths: number; accessMode: string }>(
      createCall[1],
    );

    expect(new Headers(createCall[1]?.headers).get("Content-Type")).toBe("application/json");
    expect(payload).toMatchObject({ aisle: "G", bay: 1, levels: 3, depths: 5, accessMode: "SINGLE_SIDE_LIFO" });
  });

  it("affiche la vraie scene 3D dans l'apercu de l'editeur de rack", async () => {
    mockWebGlUnavailable();

    await renderApp();
    await clickButton("Éditeur de rack");
    await waitForText("Aperçu du rack");
    const preview = document.querySelector(".rack-editor-live-preview");
    expect(preview?.textContent).toContain("Votre future travée");
    expect(preview?.textContent).not.toContain("--A-01");
    expect(preview?.textContent).toContain("À définir");
    expect(preview?.querySelector(".editor-sketch")).not.toBeNull();
    await clickButton("Afficher l’aperçu 3D (facultatif)");
    await waitForText("WebGL indisponible");

    expect(document.querySelector(".rack-editor-real-3d-stage .rack-map-canvas-shell")).not.toBeNull();
    expect(document.querySelector(".rack-editor-3d-rack")).toBeNull();
  });

  it("garde les hooks responsive des champs longs dans la configuration rapide du rack", async () => {
    await renderApp();
    await clickButton("Éditeur de rack");
    await waitForText("Créer un rack");

    const fastGrid = document.querySelector(".rack-editor-fast-grid");
    const depthInput = document.querySelector<HTMLInputElement>(".rack-editor-depth-field input");
    const certificationSelect = document.querySelector<HTMLSelectElement>('select[aria-label="Catégorie acceptée"]');

    expect(fastGrid?.textContent).toContain("Profondeur palettes");
    expect(fastGrid?.textContent).toContain("Catégorie acceptée");
    expect(depthInput?.value).toBe("");
    expect(certificationSelect?.value).toBe("");
  });

  it("modifie un rack existant via PATCH /racks/:rackCode", async () => {
    queueBusinessResponse(rackMutationResponse({
firstLevelOnGround: true,
storageCategoryLabel: "Categorie test",
 rackCode: "USINE1-STOCK-G-07", aisle: "G", bay: 7, levels: 2, depths: 3 }));

    await renderApp();
    await clickButton("Éditeur de rack");
    await waitForText("USINE1-STOCK-G-07");
    await clickButton("USINE1-STOCK-G-07");
    await waitForText("Modifier le rack");
    // La navigation peut aussi parler d'enregistrer une palette. Je vérifie
    // le bouton du formulaire du rack et l'envoi de son propre changement.
    const saveRack = document.querySelector<HTMLButtonElement>('.rack-editor-form button[type="submit"]');
    expect(saveRack?.textContent?.trim()).toBe("Enregistrer");
    await act(async () => { saveRack?.click(); await Promise.resolve(); });
    await waitForText("Rack USINE1-STOCK-G-07 enregistré.");

    const updateCall = findFetchCall("http://127.0.0.1:3000/racks/USINE1-STOCK-G-07", "PATCH");
    const payload = readJsonRequestBody<{ reason: string }>(updateCall[1]);

    expect(payload).toEqual({ expectedVersion: 1, reason: "Modification rack" });
  });

  it("affiche l'erreur serveur quand l'archivage d'un rack occupe est refuse", async () => {
    queueBusinessResponse(
      jsonResponse(
        {
          code: "RACK_OCCUPIED",
          message: "Impossible : le rack USINE1-STOCK-G-07 contient encore 1 palette active.",
        },
        409,
      ),
    );

    await renderApp();
    await clickButton("Éditeur de rack");
    await waitForText("USINE1-STOCK-G-07");
    await clickButton("Archiver");
    expect(fetchMock.mock.calls.some(([, init]) => init?.method === "DELETE")).toBe(false);
    await changeInput("Motif de la décision", "Archivage test");
    await clickButton("Confirmer l’archivage");
    await waitForText("contient encore 1 palette active");

    expect(
      fetchMock.mock.calls.some(
        ([input, init]) =>
          readFetchUrlFromInput(input).startsWith("http://127.0.0.1:3000/racks/") &&
          readFetchMethod(input, init) === "DELETE",
      ),
    ).toBe(true);
    expect(document.body.textContent).toContain("Créer un rack");
  });

  it("simule un rack avant sauvegarde via POST /racks/preview", async () => {
    queueBusinessResponse(rackSimulationResponse({ rackCode: "USINE1-STOCK-G-01" }));

    await renderApp();
    await clickButton("Éditeur de rack");
    await waitForText("Créer un rack");
    await fillRackIdentity();
    await clickButton("Simuler");
    await waitForText("Configuration possible");

    const simulationCall = findFetchCall("http://127.0.0.1:3000/racks/preview", "POST");
    const payload = readJsonRequestBody<{ aisle: string; bay: number }>(simulationCall[1]);

    expect(payload).toMatchObject({ aisle: "G", bay: 1 });
    expect(document.body.textContent).toContain("Aucune alerte détectée.");
  });

  it("duplique un rack existant et repasse en creation", async () => {
    await renderApp();
    await clickButton("Éditeur de rack");
    await waitForText("USINE1-STOCK-G-07");
    await clickButton("Dupliquer");
    await waitForText("Mode duplication depuis");

    expect(document.body.textContent).toContain("Créer un rack");
    expect(document.body.textContent).toContain("Duplication de");
  });

  it("affiche la grille d'emplacements et modifie un emplacement via PATCH", async () => {
    queueBusinessResponse(rackMutationResponse({
firstLevelOnGround: true,
storageCategoryLabel: "Categorie test",
 rackCode: "USINE1-STOCK-G-07", aisle: "G", bay: 7, levels: 2, depths: 3 }));

    await renderApp();
    await clickButton("Éditeur de rack");
    await waitForText("USINE1-STOCK-G-07");
    await clickButton("USINE1-STOCK-G-07");
    await waitForText("Modifier le rack");
    await clickButton("Emplacements");
    await waitForText("Sol P01");
    await clickButton("Sol P01");
    await waitForText("USINE1-STOCK-G-07-N1-P01");
    await waitForText("Capacité au sol kg");
    await clickButton("Enregistrer emplacement");
    await waitForText("Emplacement USINE1-STOCK-G-07-N1-P01 enregistré.");

    const updateCall = findFetchCall(
      "http://127.0.0.1:3000/racks/USINE1-STOCK-G-07/locations/USINE1-STOCK-G-07-N1-P01",
      "PATCH",
    );
    const payload = readJsonRequestBody<{ expectedVersion: number; reason: string }>(updateCall[1]);

    expect(payload).toEqual({ expectedVersion: 1, reason: "Modification emplacement rack" });
  });

  it("charge l'historique du rack depuis l'onglet Historique", async () => {
    queueBusinessResponse(rackAuditResponse());

    await renderApp();
    await clickButton("Éditeur de rack");
    await waitForText("USINE1-STOCK-G-07");
    await clickButton("USINE1-STOCK-G-07");
    await waitForText("Modifier le rack");
    await clickButton("Historique");
    await waitForText("Modification rack");

    expect(findFetchCall("http://127.0.0.1:3000/racks/USINE1-STOCK-G-07/audit", "GET")).toBeDefined();
  });

  it("utilise l'export CSV puis le dry-run d'import", async () => {
    queueBusinessResponse(
      new Response("rackCode;aisle;bay\nUSINE1-STOCK-G-22;G;22", {
        status: 200,
        headers: { "Content-Type": "text/csv" },
      }),
      rackCsvImportResponse(),
    );

    await renderApp();
    await clickButton("Éditeur de rack");
    await waitForText("Créer un rack");
    await clickButton("Import/Export");
    await clickButton("Exporter CSV");
    await waitForText("Export CSV chargé");
    await clickButton("Vérifier le fichier");
    await waitForText("1 ligne(s) valide(s)");

    expect(findFetchCall("http://127.0.0.1:3000/racks/export.csv", "GET")).toBeDefined();
    expect(findFetchCall("http://127.0.0.1:3000/racks/import", "POST")).toBeDefined();
  });

  it("charge et corrige une palette depuis la page dediee sans deplacement", async () => {
    queueBusinessResponse(
      stockResponse(stockPallets),
      palletDetailsResponse(),
      correctPalletResponse({ version: 5, grossWeightKg: "540.000", palletSupportId: "H1_PLASTIC_1200_800" }),
      stockResponse(stockPallets),
    );

    await renderApp();
    await clickButton("Modifier palette");
    await waitForText("Chaque correction est enregistrée avec son motif");
    await changeInput("Code palette", "PAL-2026-000001");
    await clickButton("Charger la palette");
    await waitForText("version 4");
    await changeSelect("Support palette", "H1_PLASTIC_1200_800");
    await changeInput("Poids brut palette", "540");
    await changeInput("Motif correction", "Correction inventaire apres controle quai");
    await clickButton("Enregistrer la correction");
    await waitForText("Nouvelle version 5");

    const payload = readJsonRequestBody<CorrectPalletRequest>(2);

    expect(readFetchUrl(0)).toBe("http://127.0.0.1:3000/pallets?scopeMode=ALL_SITES&page=1&pageSize=20");
    expect(readFetchUrl(1)).toBe("http://127.0.0.1:3000/pallets/PAL-2026-000001");
    expect(readFetchUrl(2)).toBe("http://127.0.0.1:3000/pallets/PAL-2026-000001/corrections");
    expect(payload).toMatchObject({

      expectedVersion: 4,
      reason: "Correction inventaire apres controle quai",
      palletSupportId: "H1_PLASTIC_1200_800",
      grossWeightKg: "540",
      heightMm: 1450,
      storageCategoryId: "STANDARD",
      palletCharacteristicIds: ["tag-white"],
      status: "IN_STOCK",
    });
    expect(payload.items).toHaveLength(2);
    expect(readBusinessFetchCalls().map((call) => readFetchUrlFromInput(call[0]))).not.toContainEqual(
      expect.stringMatching(/\/pallets\/[^/]+\/move$/u),
    );
  });

  it("exige un motif avant d'envoyer une correction palette", async () => {
    queueBusinessResponse(stockResponse(stockPallets), palletDetailsResponse());

    await renderApp();
    await clickButton("Modifier palette");
    await waitForText("Chaque correction est enregistrée avec son motif");
    await changeInput("Code palette", "PAL-2026-000001");
    await clickButton("Charger la palette");
    await waitForText("version 4");
    await changeInput("Poids brut palette", "540");
    await submitForm(".edit-pallet-form");

    expect(document.body.textContent).toContain("Impossible : le motif de correction est obligatoire.");
    expectBusinessFetchCalls(2);
  });

  it("affiche clairement une erreur de version obsolete", async () => {
    queueBusinessResponse(
      stockResponse(stockPallets),
      palletDetailsResponse(),
      jsonResponse(
        {
          code: "PALLET_VERSION_CONFLICT",
          message: "Impossible : la palette PAL-2026-000001 a deja ete modifiee. Rechargez la palette.",
        },
        409,
      ),
    );

    await renderApp();
    await clickButton("Modifier palette");
    await waitForText("Chaque correction est enregistrée avec son motif");
    await changeInput("Code palette", "PAL-2026-000001");
    await clickButton("Charger la palette");
    await waitForText("version 4");
    await changeInput("Poids brut palette", "540");
    await changeInput("Motif correction", "Correction inventaire apres controle quai");
    await clickButton("Enregistrer la correction");
    await waitForText("Rechargez la palette");

    expect(readFetchUrl(2)).toBe("http://127.0.0.1:3000/pallets/PAL-2026-000001/corrections");
    expect(readBusinessFetchCalls().map((call) => readFetchUrlFromInput(call[0]))).not.toContainEqual(
      expect.stringMatching(/\/pallets\/[^/]+\/move$/u),
    );
  });

  it("affiche une liste stock paginee dans Modifier palette sans deplacement", async () => {
    queueBusinessResponse(stockResponse(stockPallets));

    await renderApp();
    await clickButton("Modifier palette");
    await waitForText("Recherche stock");
    await waitForText("PAL-2026-000001");
    await waitForText("PAL-2026-000002");

    const manualSearch = document.querySelector<HTMLElement>(".edit-pallet-search");
    const stockPanel = document.querySelector<HTMLElement>(".edit-pallet-stock-panel");

    expect(manualSearch && stockPanel ? Boolean(manualSearch.compareDocumentPosition(stockPanel) & Node.DOCUMENT_POSITION_FOLLOWING) : false).toBe(
      true,
    );
    expect(readFetchUrl(0)).toBe("http://127.0.0.1:3000/pallets?scopeMode=ALL_SITES&page=1&pageSize=20");
    expect(document.body.textContent).toContain("USINE1-STOCK-E-02-N1-P05");
    expect(readBusinessFetchCalls().map((call) => readFetchUrlFromInput(call[0]))).not.toContainEqual(
      expect.stringMatching(/\/pallets\/[^/]+\/move$/u),
    );
  });

  it("filtre la liste stock depuis Modifier palette", async () => {
    const blockedPallet = requireStockPallet(1);
    queueBusinessResponse(stockResponse(stockPallets), stockResponse([blockedPallet]), stockResponse([blockedPallet]));

    await renderApp();
    await clickButton("Modifier palette");
    await waitForText("PAL-2026-000001");
    await changeInput("Recherche stock modifier palette", "PAL-2026-000002");
    await waitForFetchCalls(2);
    await waitForCondition(
      () => !(document.body.textContent?.includes("PAL-2026-000001") ?? true),
      "La liste filtree affiche encore la palette initiale.",
    );
    await changeSelect("Filtre statut modifier palette", "BLOCKED");
    await waitForFetchCalls(3);

    expect(readFetchUrl(1)).toBe("http://127.0.0.1:3000/pallets?scopeMode=ALL_SITES&q=PAL-2026-000002&page=1&pageSize=20");
    expect(readFetchUrl(2)).toBe(
      "http://127.0.0.1:3000/pallets?scopeMode=ALL_SITES&q=PAL-2026-000002&status=BLOCKED&page=1&pageSize=20",
    );
    expect(readBusinessFetchCalls().map((call) => readFetchUrlFromInput(call[0]))).not.toContainEqual(
      expect.stringMatching(/\/pallets\/[^/]+\/move$/u),
    );
  });

  it("selectionne une palette depuis la liste et charge le formulaire de correction", async () => {
    queueBusinessResponse(
      stockResponse(stockPallets),
      palletDetailsResponse({ code: "PAL-2026-000002", id: "2", status: "BLOCKED", version: 7 }),
    );

    await renderApp();
    await clickButton("Modifier palette");
    await waitForText("PAL-2026-000002");
    await clickButtonByLabel("Modifier PAL-2026-000002");
    await waitForText("version 7");
    await waitForCondition(() => scrollIntoViewMock.mock.calls.length > 0, "Le formulaire n'a pas ete rejoint.");

    expect(readFetchUrl(1)).toBe("http://127.0.0.1:3000/pallets/PAL-2026-000002");
    expect(document.body.textContent).toContain("USINE1-STOCK-E-02-N1-P05");
    expect(document.querySelector<HTMLButtonElement>('[aria-label="Aller au formulaire PAL-2026-000002"]')?.textContent).toContain(
      "Aller au formulaire",
    );
    expect(document.querySelector<HTMLElement>(".edit-pallet-form h2")?.getAttribute("tabindex")).toBe("-1");
    expect(readBusinessFetchCalls().map((call) => readFetchUrlFromInput(call[0]))).not.toContainEqual(
      expect.stringMatching(/\/pallets\/[^/]+\/move$/u),
    );
  });

  it("annule les modifications locales d'une palette sans appel API", async () => {
    const confirmSpy = vi.spyOn(window, "confirm").mockReturnValue(true);
    queueBusinessResponse(stockResponse(stockPallets), palletDetailsResponse());

    await renderApp();
    await clickButton("Modifier palette");
    await waitForText("PAL-2026-000001");
    await clickButtonByLabel("Modifier PAL-2026-000001");
    await waitForText("version 4");
    await changeInput("Poids brut palette", "540");
    await changeInput("Motif correction", "Correction temporaire");
    await clickButton("Annuler les modifications");

    expect(confirmSpy).toHaveBeenCalledWith(expect.stringContaining("Annuler les modifications"));
    expect(document.querySelector<HTMLInputElement>('[aria-label="Poids brut palette"]')?.value).toBe("520.000");
    expect(document.querySelector<HTMLTextAreaElement>('[aria-label="Motif correction"]')?.value).toBe("");
    expectBusinessFetchCalls(2);
    expect(readBusinessFetchCalls().map((call) => readFetchUrlFromInput(call[0]))).not.toContainEqual(
      expect.stringMatching(/\/pallets\/[^/]+\/move$/u),
    );
  });

  it("ouvre la carte 3D depuis Modifier palette avec le bouton Voir", async () => {
    mockWebGlUnavailable();
    queueBusinessResponse(stockResponse(stockPallets), rackMapResponse());

    await renderApp();
    await clickButton("Modifier palette");
    await waitForText("PAL-2026-000001");
    await clickButtonByLabel("Voir PAL-2026-000001 dans la carte 3D");
    await waitForText("Carte racks 3D");
    await waitForFetchUrl("aisle=E");

    expect(readFetchUrl(1)).toBe(
      "http://127.0.0.1:3000/storage-locations/rack-map?siteCode=USINE1&zoneCode=STOCK&aisle=E&bay=2",
    );
    expect(document.body.textContent).toContain("USINE1-STOCK-E-02-N1-P05");
    expect(readBusinessFetchCalls().map((call) => readFetchUrlFromInput(call[0]))).not.toContainEqual(
      expect.stringMatching(/\/pallets\/[^/]+\/move$/u),
    );
  });

  it("desactive Voir dans Modifier palette pour une palette sans emplacement", async () => {
    const palletWithoutLocation: StockPalletSummary = {
      ...requireStockPallet(0),
      id: "no-location",
      code: "PAL-2026-008888",
      currentLocationCode: null,
      aisle: null,
      bay: null,
      level: null,
      depth: null,
    };
    queueBusinessResponse(stockResponse([palletWithoutLocation]));

    await renderApp();
    await clickButton("Modifier palette");
    await waitForText("PAL-2026-008888");

    const viewButton = document.querySelector<HTMLButtonElement>(
      '[aria-label="Voir PAL-2026-008888 indisponible dans la carte 3D : sans emplacement"]',
    );

    expect(viewButton?.disabled).toBe(true);

    await act(async () => {
      viewButton?.click();
      await Promise.resolve();
    });

    expect(document.body.textContent).not.toContain("Carte racks 3D");
    expectBusinessFetchCalls(1);
  });

  it("confirme avant de quitter une correction non enregistree vers la carte 3D", async () => {
    const confirmSpy = vi.spyOn(window, "confirm").mockReturnValue(false);
    queueBusinessResponse(stockResponse(stockPallets), palletDetailsResponse());

    await renderApp();
    await clickButton("Modifier palette");
    await waitForText("PAL-2026-000001");
    await clickButtonByLabel("Modifier PAL-2026-000001");
    await waitForText("version 4");
    await changeInput("Poids brut palette", "540");
    await clickButtonByLabel("Voir PAL-2026-000001 dans la carte 3D");

    expect(confirmSpy).toHaveBeenCalledWith(expect.stringContaining("Ouvrir la carte 3D"));
    expect(document.body.textContent).toContain("Modifier une palette");
    expect(document.body.textContent).not.toContain("Carte racks 3D");
    expectBusinessFetchCalls(2);
  });

  it("confirme avant de quitter Modifier palette par la navigation interne", async () => {
    const confirmSpy = vi.spyOn(window, "confirm").mockReturnValue(false);
    queueBusinessResponse(stockResponse(stockPallets), palletDetailsResponse());

    await renderApp();
    await clickButton("Modifier palette");
    await waitForText("PAL-2026-000001");
    await clickButtonByLabel("Modifier PAL-2026-000001");
    await waitForText("version 4");
    await changeInput("Poids brut palette", "540");
    await clickButton("Recherche stock");

    expect(confirmSpy).toHaveBeenCalledWith(expect.stringContaining("Changer de vue"));
    expect(document.querySelector<HTMLElement>('[aria-current="page"]')?.textContent).toContain("Modifier palette");
    expect(document.body.textContent).toContain("Modifier une palette");
    expectBusinessFetchCalls(2);
  });

  it("affiche un chargement uniquement sur la palette cliquee depuis la liste", async () => {
    const pendingPalletDetails = createDeferredResponse();
    queueBusinessResponse(stockResponse(stockPallets), pendingPalletDetails.promise);

    await renderApp();
    await clickButton("Modifier palette");
    await waitForText("PAL-2026-000001");
    await clickButtonByLabel("Modifier PAL-2026-000001");
    await waitForText("Chargement...");

    expect(document.querySelector<HTMLButtonElement>('[aria-label="Modifier PAL-2026-000001"]')?.textContent).toContain(
      "Chargement...",
    );
    expect(document.querySelector<HTMLButtonElement>('[aria-label="Modifier PAL-2026-000002"]')?.textContent).toContain(
      "Modifier",
    );

    await act(async () => {
      pendingPalletDetails.resolve(palletDetailsResponse());
      await Promise.resolve();
    });
    await waitForText("Formulaire pret ci-dessous");
  });

  it("ignore un rechargement manuel pendant qu'un detail palette est deja en cours", async () => {
    const pendingPalletDetails = createDeferredResponse();
    queueBusinessResponse(stockResponse(stockPallets), pendingPalletDetails.promise);

    await renderApp();
    await clickButton("Modifier palette");
    await waitForText("PAL-2026-000001");
    await changeInput("Code palette", "PAL-2026-000001");
    await clickButton("Charger la palette");
    await waitForText("Chargement...");
    await submitForm(".edit-pallet-search");

    expectBusinessFetchCalls(2);

    await act(async () => {
      pendingPalletDetails.resolve(palletDetailsResponse());
      await Promise.resolve();
    });
    await waitForText("Formulaire pret ci-dessous");
    expectBusinessFetchCalls(2);
  });

  it("renvoie au formulaire sans refaire d'appel API quand la palette est deja chargee", async () => {
    queueBusinessResponse(stockResponse(stockPallets), palletDetailsResponse());

    await renderApp();
    await clickButton("Modifier palette");
    await waitForText("PAL-2026-000001");
    await clickButtonByLabel("Modifier PAL-2026-000001");
    await waitForText("Formulaire pret ci-dessous");
    await waitForCondition(() => scrollIntoViewMock.mock.calls.length > 0, "Le formulaire n'a pas ete rejoint.");

    const fetchCountAfterLoad = readBusinessFetchCalls().length;

    await clickButtonByLabel("Aller au formulaire PAL-2026-000001");
    await waitForCondition(
      () => scrollIntoViewMock.mock.calls.length > 1,
      "Le bouton Aller au formulaire n'a pas rejoint le formulaire.",
    );

    expect(readBusinessFetchCalls()).toHaveLength(fetchCountAfterLoad);
    expect(document.body.textContent).toContain("Palette PAL-2026-000001 deja chargee.");
  });

  it("demande confirmation avant de recharger une palette avec correction non enregistree", async () => {
    const confirmSpy = vi.spyOn(window, "confirm").mockReturnValue(false);
    queueBusinessResponse(stockResponse(stockPallets), palletDetailsResponse());

    await renderApp();
    await clickButton("Modifier palette");
    await waitForText("PAL-2026-000001");
    await clickButtonByLabel("Modifier PAL-2026-000001");
    await waitForText("version 4");
    await changeInput("Poids brut palette", "540");
    await clickButton("Charger la palette");

    expect(confirmSpy).toHaveBeenCalledWith(expect.stringContaining("recharger cette palette"));
    expectBusinessFetchCalls(2);
    expect(document.querySelector<HTMLInputElement>('[aria-label="Poids brut palette"]')?.value).toBe("540");
    expect(readBusinessFetchCalls().map((call) => readFetchUrlFromInput(call[0]))).not.toContainEqual(
      expect.stringMatching(/\/pallets\/[^/]+\/move$/u),
    );
  });

  it("affiche l'erreur de chargement detail pres de la liste stock", async () => {
    queueBusinessResponse(
      stockResponse(stockPallets),
      jsonResponse({ message: "Impossible : palette introuvable." }, 404),
    );

    await renderApp();
    await clickButton("Modifier palette");
    await waitForText("PAL-2026-000001");
    await clickButtonByLabel("Modifier PAL-2026-000001");
    await waitForText("Impossible : palette introuvable.");

    expect(document.querySelector<HTMLElement>(".edit-pallet-stock-panel .form-message.error")?.textContent).toContain(
      "Impossible : palette introuvable.",
    );
    expect(document.querySelector(".edit-pallet-form")).toBeNull();
  });

  it("corrige une palette choisie depuis la liste sans appeler le deplacement", async () => {
    queueBusinessResponse(
      stockResponse(stockPallets),
      palletDetailsResponse(),
      correctPalletResponse({ version: 5, grossWeightKg: "540.000" }),
      stockResponse(stockPallets),
    );

    await renderApp();
    await clickButton("Modifier palette");
    await waitForText("PAL-2026-000001");
    await clickButtonByLabel("Modifier PAL-2026-000001");
    await waitForText("version 4");
    await changeInput("Poids brut palette", "540");
    await changeInput("Motif correction", "Correction depuis liste stock");
    await clickButton("Enregistrer la correction");
    await waitForText("Nouvelle version 5");
    await waitForFetchCalls(4);

    const payload = readJsonRequestBody<CorrectPalletRequest>(2);

    expect(readFetchUrl(0)).toBe("http://127.0.0.1:3000/pallets?scopeMode=ALL_SITES&page=1&pageSize=20");
    expect(readFetchUrl(1)).toBe("http://127.0.0.1:3000/pallets/PAL-2026-000001");
    expect(readFetchUrl(2)).toBe("http://127.0.0.1:3000/pallets/PAL-2026-000001/corrections");
    expect(readFetchUrl(3)).toBe("http://127.0.0.1:3000/pallets?scopeMode=ALL_SITES&page=1&pageSize=20");
    expect(payload.reason).toBe("Correction depuis liste stock");
    expect(payload.grossWeightKg).toBe("540");
    expect(readBusinessFetchCalls().map((call) => readFetchUrlFromInput(call[0]))).not.toContainEqual(
      expect.stringMatching(/\/pallets\/[^/]+\/move$/u),
    );
  });

  it("conserve le chargement direct si la liste stock echoue", async () => {
    queueBusinessResponse(
      jsonResponse({ message: "Impossible : le stock filtre est indisponible." }, 503),
      palletDetailsResponse(),
    );

    await renderApp();
    await clickButton("Modifier palette");
    await waitForText("stock filtre est indisponible");
    await changeInput("Code palette", "PAL-2026-000001");
    await clickButton("Charger la palette");
    await waitForText("version 4");

    expect(readFetchUrl(0)).toBe("http://127.0.0.1:3000/pallets?scopeMode=ALL_SITES&page=1&pageSize=20");
    expect(readFetchUrl(1)).toBe("http://127.0.0.1:3000/pallets/PAL-2026-000001");
    expect(readBusinessFetchCalls().map((call) => readFetchUrlFromInput(call[0]))).not.toContainEqual(
      expect.stringMatching(/\/pallets\/[^/]+\/move$/u),
    );
  });

  it("affiche un etat vide dans Modifier palette en gardant la recherche exacte", async () => {
    queueBusinessResponse(stockResponse([]));

    await renderApp();
    await clickButton("Modifier palette");
    await waitForText("Aucune palette trouvee.");

    expect(document.body.textContent).toContain("Code palette");
    expect(readFetchUrl(0)).toBe("http://127.0.0.1:3000/pallets?scopeMode=ALL_SITES&page=1&pageSize=20");
  });

  it("affiche une palette non modifiable sans charger de correction depuis la liste", async () => {
    const shippedPallet: StockPalletSummary = {
      ...requireStockPallet(0),
      id: "shipped-1",
      code: "PAL-2026-009999",
      status: "SHIPPED",
    };
    queueBusinessResponse(stockResponse([shippedPallet]));

    await renderApp();
    await clickButton("Modifier palette");
    await waitForText("PAL-2026-009999");
    await waitForText("Non modifiable");

    expectBusinessFetchCalls(1);
    expect(readBusinessFetchCalls().map((call) => readFetchUrlFromInput(call[0]))).not.toContainEqual(
      expect.stringMatching(/\/pallets\/PAL-2026-009999$/u),
    );
  });

  it("affiche le statut reel en lecture seule apres chargement direct d'une palette non modifiable", async () => {
    queueBusinessResponse(
      stockResponse([]),
      palletDetailsResponse({ code: "PAL-2026-009999", id: "shipped-1", status: "SHIPPED" }),
    );

    await renderApp();
    await clickButton("Modifier palette");
    await changeInput("Code palette", "PAL-2026-009999");
    await clickButton("Charger la palette");
    await waitForText("ne peut pas etre corrige depuis cette page");

    expect(document.querySelector<HTMLElement>('[aria-label="Statut palette non modifiable"]')?.textContent).toBe(
      "Expédiée",
    );
    expect(document.querySelector<HTMLSelectElement>('[aria-label="Statut palette correction"]')).toBeNull();
    expectBusinessFetchCalls(2);
  });

  it("prepare et confirme une etiquette emplacement depuis la page dediee sans mouvement", async () => {
    queueBusinessResponse(
      labelPrintJobResponse("LOCATION", "USINE1-STOCK-E-02-N1-P01"),
      labelPrintBatchResponse([labelPrintJobPayload("LOCATION", "USINE1-STOCK-E-02-N1-P01", "1", "PRINTED")]),
    );

    await renderApp();
    await clickButton("Étiquettes");
    await waitForText("Choisissez le format puis renseignez le code ou l’emplacement à étiqueter.");
    await clickButton("Étiquettes par type");
    await clickButtonByLabel("Preparer etiquette emplacement");
    await waitForText("Etiquette prete a imprimer.");
    expect(findButton("Confirmer impression")?.disabled).toBe(true);
    await clickButton("Imprimer");
    expect(printMock).toHaveBeenCalledTimes(1);
    await changeInput("Code controle USINE1-STOCK-E-02-N1-P01", "USINE1-STOCK-E-02-N1-P01");
    await clickButton("Confirmer impression");
    await waitForText("Impression controlee et confirmee.");

    const payload = readJsonRequestBody<CreateLabelPrintJobRequest>(0);
    const confirmPayload = readJsonRequestBody<ConfirmLabelPrintJobBatchRequest>(1);

    expect(readFetchUrl(0)).toBe("http://127.0.0.1:3000/labels/locations/USINE1-STOCK-E-02-N1-P01/print-jobs");
    expect(readFetchUrl(1)).toBe("http://127.0.0.1:3000/labels/print-jobs/batch-confirm");
    expect(payload).toMatchObject({
      template: "LOCATION",
      codeFormat: "QR_AND_BARCODE",
      sizePreset: "STANDARD_90X50",
    });
    expect(confirmPayload).toMatchObject({
      jobIds: ["1"],
      status: "PRINTED",
      verifiedCodes: [{ jobId: "1", verifiedCode: "USINE1-STOCK-E-02-N1-P01" }],
    });
    expect(document.querySelector<HTMLImageElement>('img[alt="QR USINE1-STOCK-E-02-N1-P01"]')?.src).toContain(
      "data:image/svg+xml;base64,",
    );
    expect(readBusinessFetchCalls().map((call) => readFetchUrlFromInput(call[0]))).not.toContainEqual(
      expect.stringMatching(/\/pallets\/[^/]+\/move$/u),
    );
  });

  it("prepare une planche d'emplacements depuis la page dediee", async () => {
    queueBusinessResponse(
      labelPrintBatchResponse([
        labelPrintJobPayload("LOCATION", "USINE1-STOCK-E-02-N1-P01", "1", "REQUESTED", {
          codeFormat: "QR_ONLY",
          sizePreset: "COMPACT_60X40",
        }),
        labelPrintJobPayload("LOCATION", "USINE1-STOCK-E-03-N1-P01", "2", "REQUESTED", {
          codeFormat: "QR_ONLY",
          sizePreset: "COMPACT_60X40",
        }),
      ]),
      labelPrintBatchResponse([
        labelPrintJobPayload("LOCATION", "USINE1-STOCK-E-02-N1-P01", "1", "PRINTED", {
          codeFormat: "QR_ONLY",
          sizePreset: "COMPACT_60X40",
        }),
        labelPrintJobPayload("LOCATION", "USINE1-STOCK-E-03-N1-P01", "2", "PRINTED", {
          codeFormat: "QR_ONLY",
          sizePreset: "COMPACT_60X40",
        }),
      ]),
    );

    await renderApp();
    await clickButton("Étiquettes");
    await clickButton("Étiquettes par type");
    await waitForText("Planche emplacements");
    await clickButton("QR seul");
    await changeSelect("Format etiquette", "COMPACT_60X40");
    await changeSelect("Travee fin planche", "3");
    await clickButtonByLabel("Preparer planche emplacements");
    await waitForText("2 etiquettes pretes a imprimer.");

    const payload = readJsonRequestBody<CreateLocationLabelPrintBatchRequest>(0);

    expect(readFetchUrl(0)).toBe("http://127.0.0.1:3000/labels/locations/print-jobs/batch");
    expect(payload).toMatchObject({
      aisle: "E",
      bayFrom: 2,
      bayTo: 3,
      levels: [1],
      depths: [1],
      template: "LOCATION",
      codeFormat: "QR_ONLY",
      sizePreset: "COMPACT_60X40",
    });
    expect(document.querySelector<HTMLImageElement>('img[alt="QR USINE1-STOCK-E-03-N1-P01"]')?.src).toContain(
      "data:image/svg+xml;base64,",
    );
    expect(document.querySelector<HTMLImageElement>('img[alt="Code barre USINE1-STOCK-E-03-N1-P01"]')).toBeNull();

    expect(findButton("Confirmer impression")?.disabled).toBe(true);
    await clickButton("Imprimer");
    await changeInput("Code controle USINE1-STOCK-E-02-N1-P01", "USINE1-STOCK-E-02-N1-P01");
    await changeInput("Code controle USINE1-STOCK-E-03-N1-P01", "USINE1-STOCK-E-03-N1-P01");
    await clickButton("Confirmer impression");
    await waitForText("Impressions controlees et confirmees.");

    expect(readFetchUrl(1)).toBe("http://127.0.0.1:3000/labels/print-jobs/batch-confirm");
  });

  it("prepare une etiquette generale palette en QR seul sans image code-barres cassee", async () => {
    queueBusinessResponse(
      labelPrintJobResponse("PALLET", "PAL-2026-000001", "REQUESTED", {
        template: "GENERAL",
        codeFormat: "QR_ONLY",
      }),
    );

    await renderApp();
    await clickButton("Étiquettes");
    await waitForText("Étiquette générale");
    await clickButton("QR seul");
    await changeInput("Code palette etiquette generale", "PAL-2026-000001");
    await clickButtonByLabel("Preparer etiquette generale");
    await waitForText("Etiquette prete a imprimer.");

    const payload = readJsonRequestBody<CreateLabelPrintJobRequest>(0);

    expect(readFetchUrl(0)).toBe("http://127.0.0.1:3000/labels/pallets/PAL-2026-000001/print-jobs");
    expect(payload).toMatchObject({
      template: "GENERAL",
      codeFormat: "QR_ONLY",
      sizePreset: "STANDARD_90X50",
    });
    expect(document.querySelector<HTMLImageElement>('img[alt="QR PAL-2026-000001"]')?.src).toContain(
      "data:image/svg+xml;base64,",
    );
    expect(document.querySelector<HTMLImageElement>('img[alt="Code barre PAL-2026-000001"]')).toBeNull();
    expect(readBusinessFetchCalls().map((call) => readFetchUrlFromInput(call[0]))).not.toContainEqual(
      expect.stringMatching(/\/pallets\/[^/]+\/move$/u),
    );
  });

  it("charge l'historique des etiquettes et relance une ancienne preparation", async () => {
    queueBusinessResponse(
      labelPrintHistoryResponse([
        labelPrintJobPayload("PALLET", "PAL-2026-000001", "2", "PRINTED", {
          template: "GENERAL",
          codeFormat: "QR_ONLY",
        }),
        labelPrintJobPayload("PALLET", "PAL-2026-000001", "1", "CANCELLED", {
          template: "GENERAL",
          codeFormat: "QR_ONLY",
        }),
      ]),
      labelPrintJobResponse("PALLET", "PAL-2026-000001", "REQUESTED", {
        template: "GENERAL",
        codeFormat: "QR_ONLY",
      }),
      labelPrintHistoryResponse([
        labelPrintJobPayload("PALLET", "PAL-2026-000001", "3", "REQUESTED", {
          template: "GENERAL",
          codeFormat: "QR_ONLY",
        }),
      ]),
    );

    await renderApp();
    await clickButton("Étiquettes");
    await waitForText("Étiquette générale");
    await changeInput("Code palette etiquette generale", "PAL-2026-000001");
    await clickButton("Historique des étiquettes");
    await waitForText("2 etiquettes dans l'historique de PAL-2026-000001.");
    await waitForText("Annulee");
    await clickButton("Repreparer");
    await waitForText("Etiquette PAL-2026-000001 reprise depuis l'historique.");

    const payload = readJsonRequestBody<CreateLabelPrintJobRequest>(1);

    expect(readFetchUrl(0)).toBe("http://127.0.0.1:3000/labels/pallets/PAL-2026-000001/print-jobs");
    expect(readFetchUrl(1)).toBe("http://127.0.0.1:3000/labels/pallets/PAL-2026-000001/print-jobs");
    expect(readFetchUrl(2)).toBe("http://127.0.0.1:3000/labels/pallets/PAL-2026-000001/print-jobs");
    expect(payload).toMatchObject({
      template: "GENERAL",
      codeFormat: "QR_ONLY",
      sizePreset: "STANDARD_90X50",
      reason: "Reimpression depuis historique",
    });
  });

  it("prepare une etiquette rack par type en code-barres seul", async () => {
    queueBusinessResponse(
      labelPrintJobResponse("RACK", "USINE1-STOCK-E-02", "REQUESTED", {
        template: "RACK",
        codeFormat: "BARCODE_ONLY",
      }),
    );

    await renderApp();
    await clickButton("Étiquettes");
    await clickButton("Étiquettes par type");
    await clickButton("Code-barres seul");
    await clickButtonByLabel("Preparer etiquette rack");
    await waitForText("Etiquette prete a imprimer.");

    const payload = readJsonRequestBody<CreateLabelPrintJobRequest>(0);

    expect(readFetchUrl(0)).toBe("http://127.0.0.1:3000/labels/racks/USINE1-STOCK-E-02/print-jobs");
    expect(payload).toMatchObject({
      template: "RACK",
      codeFormat: "BARCODE_ONLY",
      sizePreset: "STANDARD_90X50",
    });
    expect(document.querySelector<HTMLImageElement>('img[alt="QR USINE1-STOCK-E-02"]')).toBeNull();
    expect(document.querySelector<HTMLImageElement>('img[alt="Code barre USINE1-STOCK-E-02"]')?.src).toContain(
      "data:image/svg+xml;base64,",
    );
  });

  it("applique les dimensions personnalisees a une etiquette generale emplacement", async () => {
    queueBusinessResponse(
      labelPrintJobResponse("LOCATION", "USINE1-STOCK-E-02-N1-P01", "REQUESTED", {
        template: "GENERAL",
        sizePreset: "CUSTOM",
        widthMm: 70,
        heightMm: 40,
      }),
    );

    await renderApp();
    await clickButton("Étiquettes");
    await changeSelect("Type cible etiquette generale", "LOCATION");
    await changeSelect("Format etiquette", "CUSTOM");
    await changeInput("Largeur etiquette personnalisee", "70");
    await changeInput("Hauteur etiquette personnalisee", "40");
    await clickButtonByLabel("Preparer etiquette generale");
    await waitForText("Etiquette prete a imprimer.");

    const payload = readJsonRequestBody<CreateLabelPrintJobRequest>(0);
    const card = document.querySelector<HTMLElement>(".print-label-card");

    expect(readFetchUrl(0)).toBe("http://127.0.0.1:3000/labels/locations/USINE1-STOCK-E-02-N1-P01/print-jobs");
    expect(payload).toMatchObject({
      template: "GENERAL",
      codeFormat: "QR_AND_BARCODE",
      sizePreset: "CUSTOM",
      widthMm: 70,
      heightMm: 40,
    });
    expect(card?.getAttribute("style")).toContain("--label-width-mm: 70mm");
    expect(card?.getAttribute("style")).toContain("--label-height-mm: 40mm");
  });

  it("refuse un format personnalise trop petit pour QR plus code-barres", async () => {
    await renderApp();
    await clickButton("Étiquettes");
    await changeInput("Code palette etiquette generale", "PAL-2026-000001");
    await changeSelect("Format etiquette", "CUSTOM");
    await changeInput("Largeur etiquette personnalisee", "40");
    await changeInput("Hauteur etiquette personnalisee", "30");
    await clickButtonByLabel("Preparer etiquette generale");
    await waitForText("QR + code-barres demande au moins 60 x 40 mm");

    expectBusinessFetchCalls(0);
  });

  it("resout une palette depuis la saisie scanner sans creer de mouvement", async () => {
    queueBusinessResponse(scanPalletResponse());

    await renderApp();
    await clickButton("Scanner");
    await waitForText("Code scanné");
    await changeInput("Code scan manuel", "PAL-2026-000001");
    await clickButton("Lire le code");
    await waitForText("USINE1-STOCK-E-02-N1-P05");

    expect(readFetchUrl(0)).toBe("http://127.0.0.1:3000/scan/resolve");
    expect(document.body.textContent).toContain("PAL-2026-000001");
    expect(document.body.textContent).toContain("USINE1-STOCK-E-02-N1-P05");
    expect(document.body.textContent).toContain("SSCC-DEMO-001");
    expect(document.body.textContent).toContain("Palette mixte");
    expect(document.body.textContent).toContain("Contenu detaille de la palette");
    expect(readBusinessFetchCalls()).toHaveLength(1);
  });

  it("resout un rack puis ouvre la fiche palette depuis la liste de consultation", async () => {
    queueBusinessResponse(scanRackResponse(), scanPalletResponse());

    await renderApp();
    await clickButton("Scanner");
    await waitForText("Code scanné");
    await changeInput("Code scan manuel", "USINE1-STOCK-E-02");
    await clickButton("Lire le code");
    await waitForText("Rack scanne");
    await waitForText("PAL-2026-000001");

    expect(readFetchUrl(0)).toBe("http://127.0.0.1:3000/scan/resolve");
    expect(document.body.textContent).toContain("USINE1-STOCK-E-02");
    expect(document.body.textContent).toContain("Palettes");
    expect(document.body.textContent).toContain("Palettes presentes");
    expect(document.body.textContent).toContain("PAL-2026-000001");
    expect(document.body.textContent).toContain("Sol-P05");

    await clickButtonByLabel("Consulter la palette PAL-2026-000001 depuis le rack scanne");
    await waitForText("Contenu detaille de la palette");

    expect(readFetchUrl(1)).toBe("http://127.0.0.1:3000/scan/resolve");
    expect(readJsonRequestBody<ScanResolveRequest>(1)).toEqual({ code: "PAL-2026-000001" });
    expect(document.body.textContent).toContain("SSCC-DEMO-001");
    expect(document.body.textContent).toContain("USINE1-STOCK-E-02-N1-P05");
    expect(readBusinessFetchCalls()).toHaveLength(2);
    expect(readBusinessFetchCalls().map((call) => readFetchUrlFromInput(call[0]))).not.toContainEqual(
      expect.stringMatching(/\/pallets\/[^/]+\/move$/u),
    );
    expect(readBusinessFetchCalls().map((call) => readFetchUrlFromInput(call[0]))).not.toContain(
      "http://127.0.0.1:3000/storage-locations/rack-map",
    );
  });

  it("affiche explicitement une masse nette incomplete apres scan rack sans exposer null kg", async () => {
    // Je garde l'absence de masse distincte d'un poids nul quand les quantites utilisent une autre unite.
    queueBusinessResponse(scanRackResponse(null));
    await renderApp(); await clickButton("Scanner"); await waitForText("Code scanné");
    await changeInput("Code scan manuel", "USINE1-STOCK-E-02"); await clickButton("Lire le code");
    await waitForText("Rack scanne");
    const weightLabel = [...document.querySelectorAll("dt")].find((element) => element.textContent === "Poids net total");
    expect(weightLabel?.parentElement?.textContent).toContain("Non renseigne ou incomplet");
    expect(document.body.textContent).not.toContain("null kg");
  });

  it("affiche un etat vide clair quand un rack scanne ne contient aucune palette", async () => {
    queueBusinessResponse(scanEmptyRackResponse());

    await renderApp();
    await clickButton("Scanner");
    await changeInput("Code scan manuel", "USINE1-STOCK-E-02");
    await clickButton("Lire le code");
    await waitForText("Aucune palette presente dans ce rack.");

    expect(document.body.textContent).toContain("Palettes presentes");
    expect(document.body.textContent).toContain("Emplacements du rack");
    expect(readBusinessFetchCalls()).toHaveLength(1);
    expect(readBusinessFetchCalls().map((call) => readFetchUrlFromInput(call[0]))).not.toContainEqual(
      expect.stringMatching(/\/pallets\/[^/]+\/move$/u),
    );
  });

  it("garde la palette scannee et remplit la destination quand un emplacement est scanne ensuite", async () => {
    queueBusinessResponse(scanPalletResponse(), scanLocationResponse());

    await renderApp();
    await clickButton("Scanner");
    await changeInput("Code scan manuel", "PAL-2026-000001");
    await clickButton("Lire le code");
    await waitForText("USINE1-STOCK-E-02-N1-P05");
    await changeInput("Code scan manuel", "USINE1-STOCK-E-30-N1-P05");
    await clickButton("Lire le code");
    await waitForText("Destination retenue · USINE1-STOCK-E-30-N1-P05");

    expect(document.body.textContent).toContain("PAL-2026-000001");
    expect(document.querySelector<HTMLInputElement>('[aria-label="Emplacement destination"]')?.value).toBe(
      "USINE1-STOCK-E-30-N1-P05",
    );
    expect(readBusinessFetchCalls()).toHaveLength(2);
    expect(readBusinessFetchCalls().map((call) => readFetchUrlFromInput(call[0]))).not.toContainEqual(
      expect.stringMatching(/\/pallets\/[^/]+\/move$/u),
    );
  });

  it("prepare une etiquette emplacement depuis un scan emplacement", async () => {
    queueBusinessResponse(scanLocationResponse(), labelPrintJobResponse("LOCATION", "USINE1-STOCK-E-30-N1-P05"));

    await renderApp();
    await clickButton("Scanner");
    await changeInput("Code scan manuel", "USINE1-STOCK-E-30-N1-P05");
    await clickButton("Lire le code");
    await waitForText("USINE1-STOCK-E-30-N1-P05");
    await clickButton("Preparer etiquette");
    await waitForText("Etiquette prete a imprimer.");

    expect(readFetchUrl(0)).toBe("http://127.0.0.1:3000/scan/resolve");
    expect(readFetchUrl(1)).toBe(
      "http://127.0.0.1:3000/labels/locations/USINE1-STOCK-E-30-N1-P05/print-jobs",
    );
    expect(document.querySelector<HTMLImageElement>('img[alt="QR USINE1-STOCK-E-30-N1-P05"]')?.src).toContain(
      "data:image/svg+xml;base64,",
    );
  });

  it.each(["FAILED", "CANCELLED"] as const)("finalise une impression %s depuis le scan avec un motif et sans code contrôlé", async status => {
    queueBusinessResponse(scanLocationResponse(), labelPrintJobResponse("LOCATION", EMPTY_SUGGESTED_LOCATION),
      labelPrintJobResponse("LOCATION", EMPTY_SUGGESTED_LOCATION, status));
    await renderApp(); await clickButton("Scanner");
    await changeInput("Code scan manuel", EMPTY_SUGGESTED_LOCATION); await clickButton("Lire le code");
    await waitForText(EMPTY_SUGGESTED_LOCATION); await clickButton("Preparer etiquette"); await waitForText("Etiquette prete a imprimer.");
    await changeSelect("Statut final etiquette scannee", status);
    expect(findButton("Confirmer impression")?.disabled).toBe(true);
    await changeInput("Motif statut etiquette imprimee", "Incident imprimante contrôlé");
    await clickButton("Confirmer impression");
    await waitForFetchCalls(3);
    const payload = readJsonRequestBody<{ status: string; reason: string; verifiedCode?: string }>(2);
    expect(payload).toEqual({ status, reason: "Incident imprimante contrôlé" });
    expect(printMock).not.toHaveBeenCalled();
    expect(findButton("Confirmer impression")?.disabled).toBe(true);
    expect(findButton("Imprimer")?.disabled).toBe(true);
  });

  it("explique pourquoi la camera mobile est bloquee hors HTTPS", async () => {
    Object.defineProperty(window, "isSecureContext", {
      configurable: true,
      value: false,
    });

    try {
      await renderApp();
      await clickButton("Scanner");
      await clickButton("Caméra arrière");
      await waitForText("La caméra nécessite une connexion HTTPS");
      expect(document.body.textContent).not.toContain("192.168.");
      expect(document.body.textContent).toContain("saisie manuelle ou la douchette");
      expect(document.body.textContent).toContain("saisie manuelle ou la douchette");
    } finally {
      Reflect.deleteProperty(window, "isSecureContext");
    }
  });

  it("ne deplace pas une palette scannee avant confirmation explicite", async () => {
    queueBusinessResponse(scanPalletResponse(), scanLocationResponse());

    await renderApp();
    await clickButton("Scanner");
    await waitForText("Code scanné");
    await changeInput("Code scan manuel", "PAL-2026-000001");
    await clickButton("Lire le code");
    await waitForText("USINE1-STOCK-E-02-N1-P05");
    await changeInput("Emplacement destination", "USINE1-STOCK-E-30-N1-P05");
    await clickButton("Préparer");

    expect(document.body.textContent).toContain("Confirmation requise");
    expect(readBusinessFetchCalls()).toHaveLength(2);
    expect(readFetchUrl(1)).toMatch(/\/scan\/resolve$/u);

    queueBusinessResponse(movePalletResponse(), scanMovedPalletResponse());
    await clickButton("Confirmer");
    await waitForText("USINE1-STOCK-E-30-N1-P05");

    expect(readFetchUrl(2)).toBe("http://127.0.0.1:3000/pallets/PAL-2026-000001/move");
    expect(readFetchUrl(3)).toBe("http://127.0.0.1:3000/scan/resolve");
  });

  it("conserve la meme cle d'idempotence quand la confirmation de deplacement est rejouee", async () => {
    queueBusinessResponse(scanPalletResponse(), scanLocationResponse());

    await renderApp();
    await clickButton("Scanner");
    await waitForText("Code scanné");
    await changeInput("Code scan manuel", "PAL-2026-000001");
    await clickButton("Lire le code");
    await waitForText("USINE1-STOCK-E-02-N1-P05");
    await changeInput("Emplacement destination", "USINE1-STOCK-E-30-N1-P05");
    await clickButton("Préparer");

    queueBusinessResponse(new TypeError("Failed to fetch"));
    await clickButton("Confirmer");
    await waitForText("Résultat serveur non confirmé");

    queueBusinessResponse(movePalletResponse(), scanMovedPalletResponse());
    await clickButton("Réessayer la même demande");
    await waitForText("USINE1-STOCK-E-30-N1-P05");

    const firstMovePayload = readJsonRequestBody<MovePalletRequest>(2);
    const retryMovePayload = readJsonRequestBody<MovePalletRequest>(3);

    expect(firstMovePayload.idempotencyKey).toEqual(expect.any(String));
    expect(firstMovePayload.idempotencyKey).not.toBe("");
    expect(retryMovePayload.idempotencyKey).toBe(firstMovePayload.idempotencyKey);
    expect(retryMovePayload.toLocationCode).toBe("USINE1-STOCK-E-30-N1-P05");
  });

  it("ouvre la vue mouvement, applique une suggestion et attend la confirmation explicite", async () => {
    queueBusinessResponse(
      scanPalletResponse(),
      moveSuggestionResponse(),
      scanLocationResponse(),
      movePalletResponse(),
      palletDetailsResponse({
        currentLocationCode: "USINE1-STOCK-E-30-N1-P05",
        aisle: "E",
        bay: 30,
        level: 1,
        depth: 5,
        lastMovementType: "MOVE",
      }),
    );

    await renderApp();
    await clickButton("Mouvement de palette");
    await waitForText("Déplacement contrôlé");
    await changeInput("Code palette a deplacer", "PAL-2026-000001");
    await clickButton("Charger palette");
    await waitForText("Palette PAL-2026-000001 chargee.");
    await clickButton("Suggerer un emplacement");
    await waitForText(EMPTY_SUGGESTED_LOCATION);
    await clickButton(EMPTY_SUGGESTED_LOCATION);
    await clickButton("Préparer le mouvement");

    expect(readBusinessFetchCalls()).toHaveLength(3);
    expect(document.querySelector('[aria-label="Confirmation mouvement"]')?.textContent).toContain(EMPTY_SUGGESTED_LOCATION);

    await clickButton("Confirmer le mouvement");
    await waitForText("Palette PAL-2026-000001 déplacée vers USINE1-STOCK-E-30-N1-P05.");

    const movePayload = readJsonRequestBody<MovePalletRequest>(3);

    expect(readFetchUrl(0)).toBe("http://127.0.0.1:3000/scan/resolve");
    expect(readFetchUrl(1)).toBe("http://127.0.0.1:3000/pallets/PAL-2026-000001/move-suggestions");
    expect(readFetchUrl(3)).toBe("http://127.0.0.1:3000/pallets/PAL-2026-000001/move");
    expect(readFetchUrl(4)).toBe("http://127.0.0.1:3000/pallets/PAL-2026-000001");
    expect(movePayload.toLocationCode).toBe(EMPTY_SUGGESTED_LOCATION);
    expect(typeof movePayload.idempotencyKey).toBe("string");
    expect(movePayload.idempotencyKey).not.toBe("");
  });

  /** Je conserve l'intention engagée dans sa vue, puis je libère la navigation seulement après confirmation serveur. */
  it("empêche de quitter un mouvement en cours puis autorise le retour à l'accueil après succès", async () => {
    const pending = createDeferredResponse();
    queueBusinessResponse(scanPalletResponse(), scanLocationResponse(), pending.promise, palletDetailsResponse());
    await renderApp(); await clickButton("Mouvement de palette");
    await changeInput("Code palette a deplacer", "PAL-2026-000001"); await clickButton("Charger palette");
    await waitForText("Palette PAL-2026-000001 chargee.");
    await changeInput("Emplacement destination mouvement", EMPTY_SUGGESTED_LOCATION);
    await clickButton("Préparer le mouvement"); await clickButton("Confirmer le mouvement");
    await clickButton("Accueil");
    expect(document.querySelector("h1")?.textContent).toBe("Mouvement de palette");
    expect(document.querySelector('[aria-label="Emplacement destination mouvement"]')).not.toBeNull();
    expect(document.body.textContent).toContain("Une action est en cours");
    await act(async () => { pending.resolve(movePalletResponse()); await Promise.resolve(); });
    await waitForText("déplacée vers"); await clickButton("Accueil");
    expect(document.querySelector("h1")?.textContent).toBe("Accueil");
  });

  /** Une réponse perdue conserve le même écran et la même clé ; la session peut toujours être verrouillée immédiatement. */
  it("bloque la navigation après une réponse incertaine sans empêcher la déconnexion", async () => {
    queueBusinessResponse(scanPalletResponse(), scanLocationResponse(), new TypeError("Failed to fetch"));
    await renderApp(); await clickButton("Mouvement de palette");
    await changeInput("Code palette a deplacer", "PAL-2026-000001"); await clickButton("Charger palette");
    await waitForText("Palette PAL-2026-000001 chargee.");
    await changeInput("Emplacement destination mouvement", EMPTY_SUGGESTED_LOCATION);
    await clickButton("Préparer le mouvement"); await clickButton("Confirmer le mouvement");
    await clickButton("Consulter le stock");
    expect(document.querySelector("h1")?.textContent).toBe("Mouvement de palette");
    expect(document.body.textContent).toContain("Le résultat n'est pas confirmé");
    expect(readBusinessFetchCalls()).toHaveLength(3);
    await clickButton("Déconnexion"); await waitForText("Connexion");
    expect(document.querySelector('[aria-label="Emplacement destination mouvement"]')).toBeNull();
    expect(findFetchCall("http://127.0.0.1:3000/auth/logout", "POST")).toBeDefined();
  });

  /** Le verrou reçu d'un autre onglet doit aussi retirer l'ancien garde, sans laisser son POST tardif affecter la nouvelle session. */
  it("réinitialise la protection après une déconnexion interonglet pendant un mouvement", async () => {
    const pending = createDeferredResponse();
    queueBusinessResponse(scanPalletResponse(), scanLocationResponse(), pending.promise);
    await renderApp(); await clickButton("Mouvement de palette");
    await waitForText("Déplacement contrôlé");
    await changeInput("Code palette a deplacer", "PAL-2026-000001"); await clickButton("Charger palette");
    await waitForText("Palette PAL-2026-000001 chargee.");
    await changeInput("Emplacement destination mouvement", EMPTY_SUGGESTED_LOCATION);
    await clickButton("Préparer le mouvement"); await clickButton("Confirmer le mouvement");
    await act(async () => {
      const value = JSON.stringify({ operationId: "other-tab", status: "SIGNED_OUT" });
      window.localStorage.setItem("rsp.browser-logout.v1", value);
      window.dispatchEvent(new StorageEvent("storage", { key: "rsp.browser-logout.v1", newValue: value }));
      await Promise.resolve();
    });
    await waitForText("Connexion");
    await changeInput("Utilisateur", "dev.admin"); await changeInput("Mot de passe", "secret-test");
    await clickButton("Se connecter"); await waitForText("Déplacement contrôlé");
    await clickButton("Scanner");
    expect(document.querySelector("h1")?.textContent).toBe("Scanner");
    await waitForText("Code scanné");
    expect(document.querySelector(".navigation-protection-message")).toBeNull();
    await act(async () => { pending.resolve(movePalletResponse()); await Promise.resolve(); });
    expect(document.querySelector("h1")?.textContent).toBe("Scanner");
  });

  it("affiche une erreur metier de mouvement sans perdre la destination preparee", async () => {
    queueBusinessResponse(
      scanPalletResponse(),
      scanLocationResponse(),
      new Response(
        JSON.stringify({
          code: "LOCATION_ALREADY_OCCUPIED",
          message: "Impossible : l'emplacement USINE1-STOCK-E-30-N1-P05 est deja occupe.",
        }),
        { status: 409, headers: { "Content-Type": "application/json" } },
      ),
    );

    await renderApp();
    await clickButton("Mouvement de palette");
    await changeInput("Code palette a deplacer", "PAL-2026-000001");
    await clickButton("Charger palette");
    await waitForText("Palette PAL-2026-000001 chargee.");
    await changeInput("Emplacement destination mouvement", EMPTY_SUGGESTED_LOCATION);
    await clickButton("Préparer le mouvement");
    await clickButton("Confirmer le mouvement");
    await waitForText("Impossible : l'emplacement USINE1-STOCK-E-30-N1-P05 est deja occupe.");

    expect(document.querySelector<HTMLInputElement>('[aria-label="Emplacement destination mouvement"]')?.value).toBe(
      EMPTY_SUGGESTED_LOCATION,
    );
    expect(document.body.textContent).not.toContain("ConflictException");
  });

  it("ouvre la composition libre depuis le menu sans produit ou support impose", async () => {
    await renderApp();
    await clickButton("Ajouter une palette");
    expect(document.querySelector<HTMLSelectElement>('[aria-label="Produit ligne 1"]')?.value).toBe("");
    expect(document.querySelector<HTMLSelectElement>('[aria-label="Support palette"]')?.value).toBe("");
    expect(document.querySelector<HTMLSelectElement>('[aria-label="Rack"]')?.value).toBe("");
    expectBusinessFetchCalls(0);
  });

  it("navigue vers Consulter le stock et rend les palettes", async () => {
    queueBusinessResponse(stockResponse(stockPallets));

    await renderApp();
    await clickButton("Consulter le stock");
    await waitForText("PAL-2026-000001");

    expect(document.body.textContent).toContain("Consulter le stock");
    expect(document.body.textContent).toContain("USINE1-STOCK-E-02-N1-P05");
    expect(document.body.textContent).toContain("Support test");
    expect(document.body.textContent).toContain("520 kg brut / 500 kg net");
    expect(document.body.textContent).toContain("Blanc");
  });

  it("navigue vers Calcul sortie palette et appelle l'API serveur", async () => {
    mockWebGlUnavailable();
    queueBusinessResponse(palletExitResponse(), rackMapResponse());

    await renderApp();
    await clickButton("Calcul sortie palette");
    await waitForText("La liste de prélèvement apparaîtra ici");
    await changeSelect("Produit a sortir", "product-default");
    await submitForm();
    await waitForText("PAL-2026-000010");
    await clickButton("Afficher la carte d'aide");
    await waitForFetchUrl("rack-map?siteCode=USINE1&zoneCode=STOCK");

    expect(readFetchUrl(0)).toBe(
      "http://127.0.0.1:3000/pallets/exit-proposals",
    );
    expect(readFetchUrl(1)).toBe("http://127.0.0.1:3000/storage-locations/rack-map?siteCode=USINE1&zoneCode=STOCK");
    expect(document.body.textContent).toContain("Plan recommandé");
    expect(document.body.textContent).toContain("Où aller chercher");
    expect(document.body.textContent).toContain("USINE1-STOCK-F-03-N1-P10");
    expect(document.body.textContent).toContain("Blanc");
    expect(document.body.textContent).toContain("Direct");
  });

  it("affiche les etats vide et erreur API de la consultation stock", async () => {
    queueBusinessResponse(
      stockResponse([]),
      new Response(JSON.stringify({ message: "Impossible : le stock n'a pas pu etre consulte." }), {
        status: 500,
        headers: { "Content-Type": "application/json" },
      }),
    );

    await renderApp();
    await clickButton("Consulter le stock");
    await waitForText("Votre stock est vide");

    await clickButton("Ajouter une palette");
    await clickButton("Consulter le stock");
    await waitForText("Impossible : le stock n'a pas pu etre consulte.");
  });

  it("declenche un appel API correct quand les filtres changent", async () => {
    queueBusinessResponse(
      stockResponse(stockPallets),
      stockResponse(stockPallets),
      stockResponse(stockPallets),
      stockResponse(stockPallets),
      stockResponse(stockPallets),
    );

    await renderApp();
    await clickButton("Consulter le stock");
    await waitForText("PAL-2026-000001");

    await changeInput("Recherche stock", "PAL-2026-000002");
    await waitForFetchCalls(2);
    expect(readFetchUrl(1)).toContain("q=PAL-2026-000002");

    await changeSelect("Filtre rack", "F");
    await waitForFetchCalls(3);
    const lastUrl = readFetchUrl(2);
    expect(lastUrl).toContain("q=PAL-2026-000002");
    expect(lastUrl).toContain("aisle=F");

    await changePalletCharacteristic("Blanc", true);
    await waitForText("1 caracteristique : Blanc");
    await waitForFetchCalls(4);
    expect(readFetchUrl(3)).toContain("palletCharacteristicIds=tag-white");

    await changePalletCharacteristic("Blanc", false);
    await waitForText("Aucune caracteristique");
    await waitForFetchCalls(5);
    expect(readFetchUrl(4)).not.toContain("palletCharacteristicIds");
  });

  it("bloque l'appel API stock quand une plage avancee est incoherente", async () => {
    queueBusinessResponse(stockResponse(stockPallets), stockResponse(stockPallets));

    await renderApp();
    await clickButton("Consulter le stock");
    await waitForText("PAL-2026-000001");
    expectBusinessFetchCalls(1);

    await changeInput("Filtre poids brut minimum", "600");
    await waitForFetchCalls(2);
    expect(readFetchUrl(1)).toContain("grossWeightMinKg=600");

    await changeInput("Filtre poids brut maximum", "500");
    await waitForText("Impossible : la plage poids brut est incoherente.");

    expectBusinessFetchCalls(2);
  });

  it("met a jour le panneau detail quand une palette est selectionnee", async () => {
    queueBusinessResponse(stockResponse(stockPallets));

    await renderApp();
    await clickButton("Consulter le stock");
    await waitForText("PAL-2026-000001");
    await clickButton("PAL-2026-000002");

    const detailsPanel = document.querySelector<HTMLElement>('[aria-label="Detail palette"]');

    expect(detailsPanel?.textContent).toContain("PAL-2026-000002");
    expect(detailsPanel?.textContent).toContain("Support test");
    expect(detailsPanel?.textContent).toContain("USINE1-STOCK-F-08-N2-P04");
    expect(detailsPanel?.textContent).toContain("LOT-2027-002");
    expect(detailsPanel?.textContent).toContain("Mal trie");
    expect(detailsPanel?.textContent).toContain("Déplacement");
  });

  it("ouvre la carte 3D ciblee sur le rack et la palette depuis le bouton Voir", async () => {
    mockWebGlUnavailable();
    queueBusinessResponse(stockResponse(stockPallets), rackMapResponse());

    await renderApp();
    await clickButton("Consulter le stock");
    await waitForText("PAL-2026-000001");
    await clickButtonByLabel("Voir PAL-2026-000001 dans la carte 3D");
    await waitForText("Carte racks 3D");
    await waitForFetchUrl("aisle=E");
    await waitForText("USINE1-STOCK-E-02-N1-P05");

    expect(readFetchUrl(1)).toBe(
      "http://127.0.0.1:3000/storage-locations/rack-map?siteCode=USINE1&zoneCode=STOCK&aisle=E&bay=2",
    );
    expect(document.body.textContent).toContain("PAL-2026-000001");
    expect(document.body.textContent).toContain("Détail de l’emplacement");
  });

  it("desactive Voir pour une palette sans emplacement et ne charge pas la carte 3D", async () => {
    const basePallet = stockPallets[0];

    if (!basePallet) {
      throw new Error("Palette de test attendue.");
    }

    const palletWithoutLocation: StockPalletSummary = {
      ...basePallet,
      id: "3",
      code: "PAL-2026-000003",
      currentLocationCode: null,
      aisle: null,
      bay: null,
      level: null,
      depth: null,
    };
    queueBusinessResponse(stockResponse([palletWithoutLocation]));

    await renderApp();
    await clickButton("Consulter le stock");
    await waitForText("PAL-2026-000003");

    const viewButton = document.querySelector<HTMLButtonElement>(
      '[aria-label="Voir PAL-2026-000003 indisponible dans la carte 3D : sans emplacement"]',
    );

    expect(viewButton?.disabled).toBe(true);

    await act(async () => {
      viewButton?.click();
      await Promise.resolve();
    });

    expect(document.body.textContent).not.toContain("Carte racks 3D");
    expectBusinessFetchCalls(1);
  });

  it("garde le bouton Ajouter une palette fonctionnel apres consultation", async () => {
    queueBusinessResponse(stockResponse(stockPallets));

    await renderApp();
    await clickButton("Consulter le stock");
    await waitForText("PAL-2026-000001");
    await clickButton("Ajouter une palette");

    expect(document.body.textContent).not.toContain("Enregistrer une palette dans PostgreSQL");
    expect(document.body.textContent).toContain("Ajouter la palette");
  });

  it("navigue vers Carte racks et charge la carte 3D en lecture seule", async () => {
    mockWebGlUnavailable();
    queueBusinessResponse(rackMapResponse());

    await renderApp();
    await clickButton("Carte racks");
    await waitForText("Carte racks 3D");
    await waitForText("Légende");
    await waitForText("WebGL indisponible");

    expect(readFetchUrl(0)).toBe("http://127.0.0.1:3000/storage-locations/rack-map?siteCode=USINE1&zoneCode=STOCK");
    expect(document.body.textContent).toContain("Plaques");
    expect(document.body.textContent).toContain("Rouleau");
    expect(document.body.textContent).toContain("PAL-2026-000001");
  });

  it("recharge la carte racks quand le filtre allee change", async () => {
    mockWebGlUnavailable();
    queueBusinessResponse(rackMapResponse(), rackMapResponse());

    await renderApp();
    await clickButton("Carte racks");
    await waitForText("Carte racks 3D");
    await changeSelect("Filtre allee carte", "F");
    await waitForFetchUrl("aisle=F");

    expect(readBusinessFetchCalls().map((call) => readFetchUrlFromInput(call[0]))).toContain(
      "http://127.0.0.1:3000/storage-locations/rack-map?siteCode=USINE1&zoneCode=STOCK&aisle=F",
    );
  });

  it("affiche une erreur claire si l'API carte racks n'est pas joignable", async () => {
    mockWebGlUnavailable();
    queueBusinessResponse(new TypeError("Failed to fetch"));

    await renderApp();
    await clickButton("Carte racks");
    await waitForText("Connexion au serveur interrompue.");

    expect(document.body.textContent).toContain(
      "Connexion au serveur interrompue. Vérifiez le réseau et le résultat de la dernière opération avant de réessayer.",
    );
  });

  it("affiche le message API quand PostgreSQL n'est pas configure pour la carte racks", async () => {
    mockWebGlUnavailable();
    queueBusinessResponse(
      new Response(
        JSON.stringify({
          code: "DATABASE_UNAVAILABLE",
          message: "Impossible : PostgreSQL n'est pas configure. Configurez DATABASE_URL puis relancez l'API.",
        }),
        { status: 503, headers: { "Content-Type": "application/json" } },
      ),
    );

    await renderApp();
    await clickButton("Carte racks");
    await waitForText("DATABASE_URL");

    expect(document.body.textContent).toContain(
      "Impossible : PostgreSQL n'est pas configure. Configurez DATABASE_URL puis relancez l'API.",
    );
  });
});

async function renderApp(): Promise<void> {
  await act(async () => {
    appRoot = createRoot(container);
    appRoot.render(<App />);
    await Promise.resolve();
  });
}

async function changeInput(label: string, value: string): Promise<void> {
  const input = document.querySelector<HTMLInputElement | HTMLTextAreaElement>(`[aria-label="${label}"]`);

  if (!input) {
    throw new Error(`Champ ${label} introuvable.`);
  }

  await act(async () => {
    setNativeValue(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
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
  const button = findButton(text);

  if (!button) {
    throw new Error(`Bouton ${text} introuvable.`);
  }

  await act(async () => {
    button.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    await Promise.resolve();
  });
}

function findButton(text: string): HTMLButtonElement | undefined {
  // Un libellé complet est prioritaire sur les descriptions de navigation.
  const buttons = [...document.querySelectorAll<HTMLButtonElement>("button")];
  return buttons.find(button => button.textContent?.trim() === text)
    ?? buttons.find(button => button.textContent?.includes(text));
}

async function clickButtonByLabel(label: string): Promise<void> {
  const button = document.querySelector<HTMLButtonElement>(`[aria-label="${label}"]`);

  if (!button) {
    throw new Error(`Bouton ${label} introuvable.`);
  }

  await act(async () => {
    button.click();
    await Promise.resolve();
  });
}

async function submitForm(selector = "form"): Promise<void> {
  const form = document.querySelector<HTMLFormElement>(selector);

  if (!form) {
    throw new Error("Formulaire introuvable.");
  }

  await act(async () => {
    form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    await Promise.resolve();
  });
}

async function waitForText(text: string): Promise<void> {
  await waitForCondition(() => document.body.textContent?.includes(text) ?? false, `Texte ${text} introuvable.`);
}

async function waitForFetchCalls(count: number): Promise<void> {
  await waitForCondition(
    () => readBusinessFetchCalls().length >= count,
    `Nombre d'appels fetch attendu non atteint : ${count}.`,
  );
}

async function waitForFetchUrl(urlPart: string): Promise<void> {
  await waitForCondition(
    () => readBusinessFetchCalls().some((call) => readFetchUrlFromInput(call[0]).includes(urlPart)),
    `Appel fetch contenant ${urlPart} introuvable.`,
  );
}

async function waitForCondition(predicate: () => boolean, errorMessage: string): Promise<void> {
  for (let attempt = 0; attempt < 400; attempt += 1) {
    if (predicate()) {
      return;
    }

    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 10));
    });
  }

  throw new Error(errorMessage);
}

function setNativeValue(element: HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement, value: string): void {
  const prototype =
    element instanceof HTMLInputElement
      ? HTMLInputElement.prototype
      : element instanceof HTMLTextAreaElement
        ? HTMLTextAreaElement.prototype
        : HTMLSelectElement.prototype;
  const descriptor = Object.getOwnPropertyDescriptor(prototype, "value");

  if (!descriptor?.set) {
    throw new Error("Setter DOM natif introuvable.");
  }

  const setValue = descriptor.set.bind(element) as (nextValue: string) => void;
  setValue(value);
}


function readFetchUrl(callIndex: number): string {
  return readFetchUrlFromInput(readBusinessFetchCalls()[callIndex]?.[0]);
}

function readJsonRequestBody<TPayload>(callIndexOrInit: number | RequestInit | undefined): TPayload {
  const requestInit =
    typeof callIndexOrInit === "number" ? readBusinessFetchCalls()[callIndexOrInit]?.[1] : callIndexOrInit;

  if (typeof requestInit?.body !== "string") {
    throw new Error("Corps de requete attendu en JSON string.");
  }

  return JSON.parse(requestInit.body) as TPayload;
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

function readFetchMethod(input: RequestInfo | URL | undefined, init: RequestInit | undefined): string {
  if (init?.method) {
    return init.method.toUpperCase();
  }

  if (input instanceof Request) {
    return input.method.toUpperCase();
  }

  return "GET";
}

function findFetchCall(url: string, method: string): Parameters<typeof fetch> {
  const normalizedMethod = method.toUpperCase();
  const call = fetchMock.mock.calls.find(
    ([input, init]) => readFetchUrlFromInput(input) === url && readFetchMethod(input, init) === normalizedMethod,
  );

  if (!call) {
    throw new Error(`Appel ${normalizedMethod} ${url} introuvable.`);
  }

  return call;
}

function queueBusinessResponse(...responses: Array<Response | Error | Promise<Response>>): void {
  businessFetchQueue.push(...responses);
}

function readBusinessFetchCalls(): Parameters<typeof fetch>[] {
  return fetchMock.mock.calls.filter((call) => !isInfrastructureFetchUrl(readFetchUrlFromInput(call[0])));
}

function expectBusinessFetchCalls(count: number): void {
  expect(readBusinessFetchCalls()).toHaveLength(count);
}

function isInfrastructureFetchUrl(url: string): boolean {
  return (
    url === "http://127.0.0.1:3000/installation" ||
    url === "http://127.0.0.1:3000/health" ||
    url === "http://127.0.0.1:3000/health/db" ||
    url === "http://127.0.0.1:3000/auth/session" ||
    url === "http://127.0.0.1:3000/auth/login" ||
    url === "http://127.0.0.1:3000/auth/logout" ||
    url.startsWith("http://127.0.0.1:3000/racks") ||
    url.startsWith("http://127.0.0.1:3000/pallet-characteristics")
  );
}

function isPromiseResponse(value: Response | Error | Promise<Response>): value is Promise<Response> {
  return typeof (value as Promise<Response>).then === "function";
}

function createDeferredResponse(): {
  promise: Promise<Response>;
  resolve: (response: Response) => void;
  reject: (error: Error) => void;
} {
  let resolveDeferred: (response: Response) => void = () => undefined;
  let rejectDeferred: (error: Error) => void = () => undefined;
  const promise = new Promise<Response>((resolve, reject) => {
    resolveDeferred = resolve;
    rejectDeferred = reject;
  });

  return {
    promise,
    resolve: resolveDeferred,
    reject: rejectDeferred,
  };
}

function healthResponse(service: string): Response {
  return new Response(
    JSON.stringify({
      service,
      status: "ok",
      timestamp: "2026-06-16T10:00:00.000Z",
    }),
    { status: 200, headers: { "Content-Type": "application/json" } },
  );
}

function authSessionResponse(roles: string[] = ["READ_ONLY", "OPERATOR", "FORKLIFT_DRIVER", "STOCK_MANAGER", "ADMIN"]): Response {
  return jsonResponse({
    csrfToken: "csrf-test",
    user: {
      id: "1",
      username: "dev.admin",
      displayName: "Administrateur",
      roles,
    },
  });
}

function databaseHealthResponse(): Response {
  return new Response(
    JSON.stringify({
      service: "database",
      status: "ok",
      timestamp: "2026-06-16T10:00:00.000Z",
      database: {
        configured: true,
        reachable: true,
        latencyMs: 3,
      },
    }),
    { status: 200, headers: { "Content-Type": "application/json" } },
  );
}

function rackSummary(input: Partial<RackEditorSummary> = {}): RackEditorSummary {
  const levels = input.levels ?? 2;
  const depths = input.depths ?? 3;

  return {
    storageCategoryLabel: "Categorie test", firstLevelOnGround: true, version: input.version ?? 1,
    id: input.id ?? "rack-g-07",
    rackCode: input.rackCode ?? "USINE1-STOCK-G-07",
    siteCode: input.siteCode ?? "USINE1",
    zoneCode: input.zoneCode ?? "STOCK",
    aisle: input.aisle ?? "G",
    bay: input.bay ?? 7,
    status: input.status ?? "AVAILABLE",
    accessMode: input.accessMode ?? "SINGLE_SIDE_LIFO",
    storageCategoryId: input.storageCategoryId ?? "STANDARD",
    maxWeightKg: input.maxWeightKg ?? "4800",
    levels,
    depths,
    totalLocations: input.totalLocations ?? levels * depths,
    activePalletCount: input.activePalletCount ?? 0,
    archivedAt: input.archivedAt ?? null,
    createdAt: input.createdAt ?? "2026-06-14T08:00:00.000Z",
    updatedAt: input.updatedAt ?? "2026-06-14T08:00:00.000Z",
  };
}

function rackDetails(input: Partial<RackEditorSummary> = {}): RackEditorDetails {
  const summary = rackSummary(input);

  return {
    ...summary,
    geometryConfigurationRequired: false,
    geometryDefaults: { levels: summary.levels, depths: summary.depths, locationWidthMm: 1200, locationDepthMm: 1200,
      locationHeightMm: 1600, locationMaxWeightKg: "800", xOriginMm: summary.bay * 1400, yOriginMm: 0, zOriginMm: 0,
      xStepMm: 0, yStepMm: 1300, zStepMm: 1800 },
    locations: Array.from({ length: summary.levels * summary.depths }, (_, index) => {
      const level = Math.floor(index / summary.depths) + 1;
      const depth = (index % summary.depths) + 1;

      return {
        id: `${summary.id}-N${level}-P${depth}`,
        code: `${summary.rackCode}-N${level}-P${depth.toString().padStart(2, "0")}`,
        version: 1,
        localStatus: "AVAILABLE",
        status: "AVAILABLE",
        level,
        depth,
        widthMm: 1200,
        depthMm: 1200,
        heightMm: 1600,
        maxWeightKg: level === 1 ? null : "800",
        xMm: summary.bay * 1400,
        yMm: (depth - 1) * 1300,
        zMm: (level - 1) * 1800,
        isGroundLevel: level === 1,
        palletCode: null,
        geometryOverride: false,
        overrideReason: null,
      };
    }),
  };
}

function rackListResponse(
  racks: RackEditorSummary[] = [
    rackSummary({
firstLevelOnGround: true,
storageCategoryLabel: "Categorie test",
 id: "rack-e-02", rackCode: "USINE1-STOCK-E-02", aisle: "E", bay: 2, levels: 4, depths: 5 }),
    rackSummary({
firstLevelOnGround: true,
storageCategoryLabel: "Categorie test",
 id: "rack-e-03", rackCode: "USINE1-STOCK-E-03", aisle: "E", bay: 3, levels: 4, depths: 5 }),
    rackSummary({
firstLevelOnGround: true,
storageCategoryLabel: "Categorie test",

      id: "rack-e-09",
      rackCode: "USINE1-STOCK-E-09",
      aisle: "E",
      bay: 9,
      levels: 4,
      depths: 5,
      storageCategoryId: "FRAGILE",
    }),
    rackSummary({
firstLevelOnGround: true,
storageCategoryLabel: "Categorie test",

      id: "rack-e-10",
      rackCode: "USINE1-STOCK-E-10",
      aisle: "E",
      bay: 10,
      levels: 4,
      depths: 5,
      storageCategoryId: "DRY",
    }),
    rackSummary({
firstLevelOnGround: true,
storageCategoryLabel: "Categorie test",
 id: "rack-e-30", rackCode: "USINE1-STOCK-E-30", aisle: "E", bay: 30, levels: 4, depths: 5 }),
    rackSummary({
firstLevelOnGround: true,
storageCategoryLabel: "Categorie test",
 id: "rack-f-03", rackCode: "USINE1-STOCK-F-03", aisle: "F", bay: 3, levels: 3, depths: 10 }),
    rackSummary({
firstLevelOnGround: true,
storageCategoryLabel: "Categorie test",
 id: "rack-f-17", rackCode: "USINE1-STOCK-F-17", aisle: "F", bay: 17, levels: 3, depths: 10 }),
    rackSummary({
firstLevelOnGround: true,
storageCategoryLabel: "Categorie test",

      id: "rack-f-18",
      rackCode: "USINE1-STOCK-F-18",
      aisle: "F",
      bay: 18,
      levels: 3,
      depths: 10,
      storageCategoryId: "FRAGILE",
    }),
    rackSummary({
firstLevelOnGround: true,
storageCategoryLabel: "Categorie test",

      id: "rack-f-19",
      rackCode: "USINE1-STOCK-F-19",
      aisle: "F",
      bay: 19,
      levels: 3,
      depths: 10,
      storageCategoryId: "DRY",
    }),
    rackSummary(),
  ],
): Response {
  const payload: ListRacksResponse = {
    racks,
    total: racks.length,
  };

  return jsonResponse(payload);
}

function rackDetailsResponse(input: Partial<RackEditorSummary> = {}): Response {
  return jsonResponse(rackDetails(input));
}

function rackMutationResponse(input: Partial<RackEditorSummary> = {}): Response {
  const payload: RackMutationResponse = {
    rack: rackDetails(input),
    auditLogId: "audit-rack-1",
  };

  return jsonResponse(payload);
}

function rackSimulationResponse(input: Partial<RackEditorSummary> = {}): Response {
  const rack = rackDetails(input);
  const payload: RackSimulationResponse = {
    mode: "create",
    rackVersion: null,
    rackCode: rack.rackCode,
    canApply: true,
    impact: {
      locationsCreated: rack.totalLocations,
      locationsUpdated: 0,
      locationsArchived: 0,
      labelsCancelled: 0,
      activePalletsImpacted: 0,
    },
    issues: [],
    previewLocations: rack.locations,
  };

  return jsonResponse(payload);
}

function rackAuditResponse(): Response {
  const payload: RackAuditResponse = {
    entries: [
      {
        id: "audit-1",
        eventType: "RACK_UPDATED",
        actorUserId: "1",
        entityType: "rack",
        entityId: "USINE1-STOCK-G-07",
        details: {
          reason: "Modification rack test",
        },
        createdAt: "2026-06-20T10:00:00.000Z",
      },
    ],
  };

  return jsonResponse(payload);
}

function rackCsvImportResponse(): Response {
  const payload: RackCsvImportResponse = {
    dryRun: true,
    applied: false,
    canCommit: true,
    summary: {
      rows: 1,
      validRows: 1,
      invalidRows: 0,
      created: 1,
      updated: 0,
      restored: 0,
    },
    rows: [
      {
        rowNumber: 2,
        rackCode: "USINE1-STOCK-G-22",
        action: "create",
        valid: true,
        locationCount: 2,
        errors: [],
      },
    ],
  };

  return jsonResponse(payload);
}

function mockWebGlUnavailable(): void {
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
}

function scanPalletResponse(): Response {
  const pallet = palletDetailsPayload();
  const payload: ScanResolveResponse = {
    kind: "PALLET",
    code: pallet.code,
    pallet,
  };

  return jsonResponse(payload);
}

function scanMovedPalletResponse(): Response {
  const pallet = palletDetailsPayload({
    currentLocationCode: "USINE1-STOCK-E-30-N1-P05",
    bay: 30,
    level: 1,
    depth: 5,
    lastMovementType: "MOVE",
    lastMovementAt: "2026-06-14T10:00:00.000Z",
  });
  const payload: ScanResolveResponse = {
    kind: "PALLET",
    code: pallet.code,
    pallet,
  };

  return jsonResponse(payload);
}

function scanRackResponse(totalNetWeightKg: string | null = "500.000"): Response {
  const rack = { ...rackContentsResponse(), totalNetWeightKg };
  const payload: ScanResolveResponse = {
    kind: "RACK",
    code: rack.rackCode,
    rack,
  };

  return jsonResponse(payload);
}

function scanEmptyRackResponse(): Response {
  const rack = rackContentsResponse();
  const locations = rack.locations.map<RackMapLocation>((location) => ({
    ...location,
    status: location.status === "OCCUPIED" ? "AVAILABLE" : location.status,
    pallet: null,
    isAccessible: true,
    blockedByPalletCodes: [],
  }));
  const payload: ScanResolveResponse = {
    kind: "RACK",
    code: rack.rackCode,
    rack: {
      ...rack,
      occupiedLocations: 0,
      emptyLocations: locations.length,
      availableLocations: locations.filter((location) => location.status === "AVAILABLE").length,
      palletCount: 0,
      inaccessiblePalletCount: 0,
      totalGrossWeightKg: "0.000",
      totalNetWeightKg: "0.000",
      locations,
    },
  };

  return jsonResponse(payload);
}

function scanLocationResponse(): Response {
  const location = rackMapLocation({
    id: "loc-30",
    code: "USINE1-STOCK-E-30-N1-P05",
    bay: 30,
    depth: 5,
    palletCode: null,
    formatId: null,
  });
  const payload: ScanResolveResponse = {
    kind: "LOCATION",
    code: location.code,
    location,
  };

  return jsonResponse(payload);
}

function movePalletResponse(): Response {
  const payload: MovePalletResponse = {
    movementId: "move-1",
    palletId: "1",
    palletCode: "PAL-2026-000001",
    fromLocationId: "loc-1",
    fromLocationCode: "USINE1-STOCK-E-02-N1-P05",
    toLocationId: "loc-30",
    toLocationCode: "USINE1-STOCK-E-30-N1-P05",
  };

  return jsonResponse(payload);
}

function moveSuggestionResponse(): Response {
  const payload: PutawaySuggestionResponse = {
    recommendations: [
      {

        locationCode: EMPTY_SUGGESTED_LOCATION,
        aisle: "E",
        bay: 30,
        level: 1,
        depth: 5,
        rackAccessMode: "SINGLE_SIDE_LIFO",
        score: -100,
        reason: "Emplacement compatible selon la certification, le poids et l'ordre de rangement.",
        warnings: [],
        sameProductPalletCount: 0,
        sameLotPalletCount: 0,
        nearestDlc: null,
      },
    ],
    generatedAt: "2026-06-18T08:00:00.000Z",
    message: null,
  };

  return jsonResponse(payload);
}

function palletDetailsResponse(overrides: Partial<StockPalletDetails> = {}): Response {
  return jsonResponse(palletDetailsPayload(overrides));
}

function correctPalletResponse(overrides: Partial<StockPalletDetails> = {}): Response {
  const payload: CorrectPalletResponse = {
    pallet: palletDetailsPayload(overrides),
    movementId: "correction-1",
    auditLogId: "audit-1",
  };

  return jsonResponse(payload);
}

function palletCharacteristicsResponse(): Response {
  return jsonResponse({
    items: [
      {
        id: "tag-white",
        label: "Blanc",
        archivedAt: null,
        version: 1,
        palletCount: 12,
        createdAt: "2026-06-14T08:00:00.000Z",
        updatedAt: "2026-06-14T08:00:00.000Z",
      },
      {
        id: "tag-grilled",
        label: "Grille",
        archivedAt: null,
        version: 1,
        palletCount: 3,
        createdAt: "2026-06-14T08:00:00.000Z",
        updatedAt: "2026-06-14T08:00:00.000Z",
      },
      {
        id: "tag-mis-sorted",
        label: "Mal trie",
        archivedAt: null,
        version: 1,
        palletCount: 2,
        createdAt: "2026-06-14T08:00:00.000Z",
        updatedAt: "2026-06-14T08:00:00.000Z",
      },
    ],
    total: 3,
  });
}

function palletDetailsPayload(overrides: Partial<StockPalletDetails> = {}): StockPalletDetails {
  const basePallet = requireStockPallet(0);
  const secondItem: StockPalletDetails["items"][number] = {
productId: "product-default",
familyLabel: "Famille test",
formatLabel: "Format test",
quantity: "20.000",
unitId: "unit-kg",
unitLabel: "kg",

    productReference: "FILM-50-M",
    productName: "Film - 50 m",
    familyId: "FILM",
    formatId: "50_M",
    batchLotNumber: "LOT-2026-002",
    dlc: "2026-12-28",
    netWeightKg: "20.000",
    qualityStatus: "OK",
  };

  return {
    ...basePallet,
    sscc: "SSCC-DEMO-001",
    heightMm: 1450,
    version: 4,
    netWeightKg: "520.000",
    items: [...basePallet.items, secondItem],
    isMixed: true,
    ...overrides,
  };
}

function labelPrintJobResponse(
  labelType: "PALLET" | "RACK" | "LOCATION",
  targetCode: string,
  status: LabelPrintJobStatusDto = "REQUESTED",
  options: LabelPrintJobPayloadOptions = {},
): Response {
  return jsonResponse(labelPrintJobPayload(labelType, targetCode, "1", status, options));
}

function labelPrintHistoryResponse(jobs: LabelPrintJobResponse[]): Response {
  const payload: LabelPrintJobHistoryResponse = {
    jobs,
    total: jobs.length,
  };

  return jsonResponse(payload);
}

function labelPrintBatchResponse(jobs: LabelPrintJobResponse[]): Response {
  const payload: LabelPrintBatchResponse = {
    jobs,
    total: jobs.length,
  };

  return jsonResponse(payload);
}

function labelPrintJobPayload(
  labelType: "PALLET" | "RACK" | "LOCATION",
  targetCode: string,
  id = "1",
  status: LabelPrintJobStatusDto = "REQUESTED",
  options: LabelPrintJobPayloadOptions = {},
): LabelPrintJobResponse {
  const template = options.template ?? labelType;
  const codeFormat = options.codeFormat ?? "QR_AND_BARCODE";
  const sizePreset = options.sizePreset ?? "STANDARD_90X50";
  const size = resolveLabelPayloadSize(sizePreset, options.widthMm, options.heightMm);

  return {
    job: {
      id,
      labelType,
      template,
      codeFormat,
      sizePreset,
      widthMm: size.widthMm,
      heightMm: size.heightMm,
      targetCode,
      status,
      printerName: null,
      reason: null,
      createdAt: "2026-06-14T08:00:00.000Z",
      completedAt: status === "REQUESTED" ? null : "2026-06-14T08:01:00.000Z",
    },
    label: {
      title: template === "GENERAL" ? "Étiquette générale" : readLabelTitleForTest(labelType),
      code: targetCode,
      template,
      codeFormat,
      widthMm: size.widthMm,
      heightMm: size.heightMm,
      qrDataUri: codeFormat === "BARCODE_ONLY" ? null : "data:image/svg+xml;base64,PHN2Zy8+",
      barcodeDataUri: codeFormat === "QR_ONLY" ? null : "data:image/svg+xml;base64,PHN2Zy8+",
      textLines: [targetCode],
    },
  };
}

interface LabelPrintJobPayloadOptions {
  readonly template?: LabelTemplateDto;
  readonly codeFormat?: LabelCodeFormatDto;
  readonly sizePreset?: LabelSizePresetDto;
  readonly widthMm?: number;
  readonly heightMm?: number;
}

function resolveLabelPayloadSize(
  sizePreset: LabelSizePresetDto,
  widthMm: number | undefined,
  heightMm: number | undefined,
): { widthMm: number; heightMm: number } {
  if (sizePreset === "COMPACT_60X40") {
    return { widthMm: 60, heightMm: 40 };
  }

  if (sizePreset === "LARGE_100X60") {
    return { widthMm: 100, heightMm: 60 };
  }

  if (sizePreset === "CUSTOM") {
    return { widthMm: widthMm ?? 90, heightMm: heightMm ?? 50 };
  }

  return { widthMm: 90, heightMm: 50 };
}

function readLabelTitleForTest(labelType: "PALLET" | "RACK" | "LOCATION"): string {
  if (labelType === "PALLET") {
    return "Etiquette palette";
  }

  if (labelType === "RACK") {
    return "Etiquette rack";
  }

  return "Etiquette emplacement";
}

function rackContentsResponse(): RackContentsResponse {
  const locations = rackMapResponsePayload().locations.filter((location) => location.aisle === "E" && location.bay === 2);
  const occupiedLocations = locations.filter((location) => location.pallet !== null).length;

  return {
    rackCode: "USINE1-STOCK-E-02",
    label: "Rack E-02",
    aisle: "E",
    bay: 2,
    totalLocations: locations.length,
    occupiedLocations,
    emptyLocations: locations.length - occupiedLocations,
    availableLocations: locations.filter((location) => location.pallet === null && location.status === "AVAILABLE").length,
    blockedLocations: locations.filter((location) =>
      ["BLOCKED", "MAINTENANCE", "DISABLED"].includes(location.status),
    ).length,
    palletCount: occupiedLocations,
    inaccessiblePalletCount: locations.filter((location) => location.pallet !== null && !location.isAccessible).length,
    totalGrossWeightKg: "520.000",
    totalNetWeightKg: "500.000",
    locations,
    generatedAt: "2026-06-14T08:00:00.000Z",
  };
}

function requireStockPallet(index: number): StockPalletSummary {
  const pallet = stockPallets[index];

  if (!pallet) {
    throw new Error("Palette de test introuvable.");
  }

  return pallet;
}

function jsonResponse(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function stockResponse(items: StockPalletSummary[]): Response {
  const payload: ListPalletsResponse = {
    items,
    total: items.length,
    page: 1,
    pageSize: 20,
  };

  return new Response(JSON.stringify(payload), {
    status: 200,
    headers: { "Content-Type": "application/json" },
  });
}

function rackMapResponse(): Response {
  return jsonResponse(rackMapResponsePayload());
}

function rackMapResponsePayload(): RackMapResponse {
  return {
    locations: [
      rackMapLocation({
        id: "loc-1",
        code: "USINE1-STOCK-E-02-N1-P05",
        bay: 2,
        depth: 5,
        palletCode: "PAL-2026-000001",
        formatId: "PLAQUES",
      }),
      rackMapLocation({
        id: "loc-2",
        code: "USINE1-STOCK-F-03-N1-P01",
        aisle: "F",
        bay: 3,
        palletCode: null,
        formatId: null,
      }),
      rackMapLocation({
        id: "loc-3",
        code: EMPTY_SUGGESTED_LOCATION,
        aisle: "E",
        bay: 30,
        depth: 5,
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
        PLAQUES: 1,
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
      aisles: ["E", "F"],
    },
    generatedAt: "2026-06-14T08:00:00.000Z",
  };
}

function palletExitResponse(): Response {
  const selectedPallet = appPalletExitCandidate();
  const payload: CalculatePalletExitResponse = {
    request: {
      productId: "CARTON",
      dlcPreference: "FEFO",
      maxDlcDeltaDays: 90,
      maxDlcDeltaYears: 0.2,
      optimizationMode: "BALANCED",
      maxAlternatives: 5,
    },
    recommendation: appPalletExitPlan("PAL-2026-000010", [selectedPallet]),
    alternatives: [],
    stats: {
      totalMatchingPallets: 1,
      eligiblePallets: 1,
      eligibleQuantity: 48,
      earliestDlc: "2026-12-31",
      latestDlc: "2026-12-31",
      generatedAt: "2026-06-14T08:00:00.000Z",
    },
    strategy: appPalletExitStrategy(),
  };

  return new Response(JSON.stringify(payload), {
    status: 200,
    headers: { "Content-Type": "application/json" },
  });
}

type AppPalletExitPlanFixture = NonNullable<CalculatePalletExitResponse["recommendation"]>;
type AppPalletExitCandidateFixture = AppPalletExitPlanFixture["selectedPallets"][number];

function appPalletExitCandidate(overrides: Partial<AppPalletExitCandidateFixture> = {}): AppPalletExitCandidateFixture {
  return {
productId: "product-default",
familyLabel: "Famille test",
formatLabel: "Format test",
quantity: "48.000",
unitLabel: "kg",
palletSupportLabel: "Support test",
storageCategoryLabel: "Categorie test",

    id: "10",
    code: "PAL-2026-000010",
    status: "IN_STOCK",
    currentLocationCode: "USINE1-STOCK-F-03-N1-P10",
    aisle: "F",
    bay: 3,
    level: 1,
    depth: 10,
    rackKey: "USINE1::STOCK::F::3",
    productReference: "CARTON-PLAQUES",
    productName: "Carton - Plaques",
    familyId: "CARTON",
    formatId: "PLAQUES",
    storageCategoryId: "STANDARD",
    palletSupportId: "EPAL_1_EURO",
    palletCharacteristics: [{ id: "tag-white", label: "Blanc", archivedAt: null }],
    batchLotNumber: "LOT-DEMO-PLAQUES",
    dlc: "2026-12-31",
    grossWeightKg: "510.000",
    netWeightKg: "48.000",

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
        batchLotNumber: "LOT-DEMO-PLAQUES",
        dlc: "2026-12-31",
        netWeightKg: "48.000",

        qualityStatus: "OK",
      },
    ],
    isMixed: false,
    fifoRank: 1,
    dlcDeltaDays: 0,
    latestDlcDeltaDays: 0,
    dlcTargetDeltaDays: null,
    blockingPalletCount: 0,
    blockedByPalletCodes: [],
    depthBlockedByPalletCodes: [],
    heightBlockedByPalletCodes: [],
    accessCost: {
      estimatedSeconds: 215,
      estimatedMinutes: 3.6,
      palletPickSeconds: 90,
      blockerHandlingSeconds: 0,
      depthBlockerHandlingSeconds: 0,
      heightBlockerHandlingSeconds: 0,
      depthTravelSeconds: 100,
      liftSeconds: 0,
      approachTravelSeconds: 25,
      rackManeuverSeconds: 0,
      rackSwitchSeconds: 0,
      fifoPenaltySeconds: 0,
      score: 215,
    },
    selectionScore: {
      total: 215,
      accessScore: 215,
      dlcScore: 0,
      blockerScore: 0,
      reasonCode: "DIRECT_MATCH",
    },
    selectionReason: "DLC courte demandee : meilleure rotation FEFO. Palette directement accessible, temps estime 215 s.",
    ...overrides,
  };
}

function appPalletExitPlan(
  id: string,
  selectedPallets: AppPalletExitCandidateFixture[],
  overrides: Partial<AppPalletExitPlanFixture> = {},
): AppPalletExitPlanFixture {
  const totalNetWeightKg = selectedPallets.reduce((sum, candidate) => sum + Number(candidate.netWeightKg ?? 0), 0);

  return {
    id,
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
    selectionReason: "Plan de sortie conseille : une palette prioritaire selon DLC et accessibilite.",
    warnings: [],
    ...overrides,
  };
}

function appPalletExitStrategy(): CalculatePalletExitResponse["strategy"] {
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

function rackMapLocation(input: {
  id: string;
  code: string;
  aisle?: RackMapLocation["aisle"];
  bay?: number;
  depth?: number;
  palletCode: string | null;
  formatId: string | null;
}): RackMapLocation {
  const aisle = input.aisle ?? "E";

  return {
isGroundLevel: (1) === 1,
storageCategoryLabel: "Categorie test",

    id: input.id,
    code: input.code,
    status: input.palletCode ? "OCCUPIED" : "AVAILABLE",
    siteCode: "USINE1",
    zoneCode: "STOCK",
    aisle,
    bay: input.bay ?? (aisle === "E" ? 2 : 3),
    level: 1,
    depth: input.depth ?? 1,
    rackAccessMode: "SINGLE_SIDE_LIFO",
    rackStatus: "AVAILABLE",
    storageCategoryId: "STANDARD",
    widthMm: 1200,
    depthMm: 1200,
    heightMm: 1600,
    maxWeightKg: null,
    xMm: (input.bay ?? (aisle === "E" ? 2 : 3)) * 1400,
    yMm: aisle === "F" ? 15300 + (input.depth ?? 1) * 1300 : (input.depth ?? 1) * 1300,
    zMm: 0,
    pallet: input.palletCode
      ? {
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
          formatId: input.formatId,
          storageCategoryId: "STANDARD",
          palletSupportId: "EPAL_1_EURO",
          palletCharacteristics: [{ id: "tag-white", label: "Blanc", archivedAt: null }],
          batchLotNumber: "LOT-2026-001",
          dlc: "2026-12-31",
          grossWeightKg: "520.000",
          heightMm: 1450,
          netWeightKg: "500.000",
          items: [
            {
productId: "product-default",
familyLabel: "Famille test",
formatLabel: "Format test",
quantity: "500.000",
unitId: "unit-kg",
unitLabel: "kg",

              productReference: "CARTON-PLAQUES",
              productName: "Carton - Plaques",
              familyId: "CARTON",
              formatId: input.formatId,
              batchLotNumber: "LOT-2026-001",
              dlc: "2026-12-31",
              netWeightKg: "500.000",
              qualityStatus: "OK",
            },
          ],
          isMixed: false,
        }
      : null,
    isAccessible: true,
    blockedByPalletCodes: [],
  };
}



/** Je renseigne explicitement l'entreprise et l'allee pour ne pas retablir de presets dans le logiciel. */
async function fillRackIdentity(): Promise<void> {
  const form = document.querySelector<HTMLFormElement>(".rack-editor-form");
  if (!form) throw new Error("Formulaire rack absent.");
  // Les mesures sont volontairement saisies dans la recette ; le formulaire n'invente plus de charge ou de mécanique.
  for (const [label, value] of [["Site", "USINE1"], ["Zone", "STOCK"], ["Allée", "G"], ["Niveaux", "3"],
    ["Profondeur palettes", "5"], ["Mode terrain", "SINGLE_SIDE_LIFO"], ["Poids max rack kg", "4800"],
    ["Hauteur utile mm", "1600"], ["Capacité emplacement kg", "800"], ["Largeur emplacement mm", "1200"],
    ["Profondeur emplacement mm", "1200"], ["Source du relevé", "Relevé synthétique de la recette du shell"]]) {
    const field = [...form.querySelectorAll("label")].find((node) => node.textContent?.startsWith(label!))?.querySelector<HTMLInputElement | HTMLSelectElement>("input,select");
    if (!field) throw new Error(`Champ rack ${label} absent.`);
    await act(async () => { await Promise.resolve(); setNativeValue(field, value!); field.dispatchEvent(new Event(field instanceof HTMLSelectElement ? "change" : "input", { bubbles: true })); });
  }
  const confirmation = form.querySelector<HTMLInputElement>('input[type="checkbox"]');
  if (confirmation && !confirmation.checked) await act(async () => { confirmation.click(); await Promise.resolve(); });
}
