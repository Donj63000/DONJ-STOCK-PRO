/** Je reproduis les changements de source et les réponses perdues : une confirmation doit rester liée à une seule palette. */
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { RackMapLocation, ScanResolveResponse, StockPalletDetails } from "@rack-stock-pro/contracts";
import * as api from "./apiClient";
import * as storage from "./stockMutationIntent";
import { ScanView } from "./ScanView";
import { MovePalletView } from "./MovePalletView";
import type { NavigationProtection } from "./uiCapabilities";

const cameraDecoder = vi.hoisted(() => ({ decodeFromConstraints: vi.fn(), decodeFromVideoDevice: vi.fn() }));
vi.mock("@zxing/browser", () => ({ BrowserMultiFormatReader: class {
  decodeFromConstraints = cameraDecoder.decodeFromConstraints;
  decodeFromVideoDevice = cameraDecoder.decodeFromVideoDevice;
} }));
vi.mock("./apiClient", () => ({ ApiClientError: class extends Error { constructor(message: string, readonly status: number) { super(message); } },
  resolveScannedCode: vi.fn(), movePallet: vi.fn(), getMoveProof: vi.fn(), getPalletDetails: vi.fn(), suggestMoveLocations: vi.fn(), getRackMap: vi.fn() }));
vi.mock("./stockMutationIntent", () => ({
  loadStockMutationIntent: vi.fn(), saveStockMutationIntent: vi.fn(), removeStockMutationIntent: vi.fn(),
}));
vi.mock("./RackMapCanvas", () => ({ RackMapCanvas: () => null }));
vi.mock("./rackMapContext", () => ({ RackMapContextSelector: () => null, readRackMapContext: () => null,
  useProvidedInstallation: () => null,
  useRackMapContext: () => ({ context: null, choices: [], chooseContext: () => undefined, error: null }) }));
vi.mock("./installationApi", () => ({ getInstallation: () => Promise.resolve({ companyName: null, version: 0, sites: [] }) }));
let root: Root;
let container: HTMLDivElement;
const palletA = "PAL-2026-000001";
const palletB = "PAL-2026-000002";
const destination = "SITE-ZONE-A1-02-N1-P01";
const scope = "11111111-1111-4111-8111-111111111111:cariste";
const movementResult = { movementId: "1", palletId: "1", palletCode: palletA,
  fromLocationId: "1", fromLocationCode: "SITE-ZONE-A1-01-N1-P01", toLocationId: "2", toLocationCode: destination };
function pallet(code: string): StockPalletDetails {
  return { id: code, code, status: "IN_STOCK", productReference: null, productName: null, productId: null,
    familyId: null, familyLabel: null, formatId: null, formatLabel: null, batchLotNumber: null, dlc: null,
    storageCategoryId: null, storageCategoryLabel: null, palletSupportId: "1", palletSupportLabel: "Support",
    palletCharacteristics: [], grossWeightKg: "100", netWeightKg: null, items: [], isMixed: false,
    currentLocationCode: "SITE-ZONE-A1-01-N1-P01", aisle: "A1", bay: 1, level: 1, depth: 1,
    lastMovementType: null, lastMovementAt: null, createdAt: "2026-01-01T00:00:00Z", updatedAt: "2026-01-01T00:00:00Z",
    sscc: null, heightMm: 1000, version: 1 };
}
function resolved(code: string): ScanResolveResponse { return { kind: "PALLET", code, pallet: pallet(code) }; }
/** Je simule une réponse du serveur historique, sans indicateur séparé sur le passage. */
function resolvedDestination(overrides: Partial<RackMapLocation> = {}): ScanResolveResponse {
  return { kind: "LOCATION", code: destination, location: {
    id: "destination", code: destination, status: "AVAILABLE", siteCode: "SITE", zoneCode: "ZONE", aisle: "A1", bay: 2,
    isGroundLevel: false, level: 1, depth: 1, rackAccessMode: "FREE", rackStatus: "AVAILABLE", storageCategoryId: null,
    storageCategoryLabel: null, widthMm: 1200, depthMm: 1000, heightMm: 2000, maxWeightKg: "1000", xMm: 0, yMm: 0, zMm: 0,
    pallet: null, isAccessible: true, blockedByPalletCodes: [], ...overrides,
  } };
}
beforeEach(() => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  container = document.createElement("div"); document.body.appendChild(container); root = createRoot(container);
  vi.mocked(storage.loadStockMutationIntent).mockResolvedValue(null);
  vi.mocked(storage.saveStockMutationIntent).mockResolvedValue(undefined);
  vi.mocked(storage.removeStockMutationIntent).mockResolvedValue(undefined);
  vi.mocked(api.resolveScannedCode).mockImplementation(({ code }) => Promise.resolve(code === destination ? resolvedDestination() : resolved(code)));
  vi.mocked(api.getPalletDetails).mockImplementation(code => Promise.resolve(pallet(code)));
  vi.mocked(api.movePallet).mockResolvedValue(movementResult);
  Object.defineProperty(navigator, "mediaDevices", { configurable: true, value: { getUserMedia: vi.fn() } });
  cameraDecoder.decodeFromConstraints.mockResolvedValue({ stop: vi.fn() });
});
afterEach(async () => { await act(async () => { root.unmount(); await Promise.resolve(); }); container.remove(); vi.resetAllMocks(); vi.useRealTimers(); });
async function change(label: string, value: string): Promise<void> {
  await act(async () => {
    const input = container.querySelector<HTMLInputElement>(`[aria-label="${label}"]`);
    if (!input) throw new Error(`Champ absent : ${label}`);
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
    await Promise.resolve();
  });
}
function button(text: string): HTMLButtonElement {
  const found = [...container.querySelectorAll("button")].find(value => value.textContent?.trim() === text);
  if (!found) throw new Error(`Bouton absent : ${text}`);
  return found;
}
async function click(text: string): Promise<void> { await act(async () => { button(text).click(); await Promise.resolve(); }); }

describe.each(["scan", "move"] as const)("intention de déplacement %s", mode => {
  const sourceLabel = mode === "scan" ? "Code scan manuel" : "Code palette a deplacer";
  const targetLabel = mode === "scan" ? "Emplacement destination" : "Emplacement destination mouvement";
  const load = mode === "scan" ? "Lire le code" : "Charger palette";
  const prepare = mode === "scan" ? "Préparer" : "Préparer le mouvement";
  const retry = "Réessayer la même demande";
  const confirm = mode === "scan" ? "Confirmer" : "Confirmer le mouvement";
  const next = mode === "scan" ? "Scanner la palette suivante" : "Nouvelle palette";
  async function mount(moveScope: string, canMovePallet = true, onNavigationProtectionChange?: (value: NavigationProtection | null) => void): Promise<void> {
    const props = { moveScope, capabilities: { canMovePallet }, ...(onNavigationProtectionChange ? { onNavigationProtectionChange } : {}) };
    await act(async () => {
      root.render(mode === "scan"
        ? <ScanView key={moveScope} {...props} onViewRackMap={() => undefined} onMovePallet={() => undefined} />
        : <MovePalletView key={moveScope} {...props} />);
      await Promise.resolve();
    });
  }
  async function render(canMovePallet = true, onNavigationProtectionChange?: (value: NavigationProtection | null) => void): Promise<void> {
    await mount(scope, canMovePallet, onNavigationProtectionChange);
    await change(sourceLabel, palletA); await click(load);
  }
  async function prepareDestination(): Promise<void> { await change(targetLabel, destination); await click(prepare); }

  /** Le même contrôle couvre le formulaire principal et la destination saisie sur le scanner. */
  it("explique une destination déjà prise avant de proposer la confirmation", async () => {
    await render();
    vi.mocked(api.resolveScannedCode).mockResolvedValueOnce(resolvedDestination({ status: "OCCUPIED" }));
    await prepareDestination();
    expect(container.textContent).toContain("Emplacement occupé");
    expect(container.querySelector(".operator-confirmation")).toBeNull();
    expect(api.movePallet).not.toHaveBeenCalled();
  });

  it("ignore une vérification d’adresse qui revient après la correction du cariste", async () => {
    await render();
    let finish: (value: ScanResolveResponse) => void = () => undefined;
    vi.mocked(api.resolveScannedCode).mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    await prepareDestination();
    expect(button(confirm).disabled).toBe(true);
    await change(targetLabel, "SITE-ZONE-A1-02-N1-P02");
    await act(async () => { finish(resolvedDestination()); await Promise.resolve(); });
    expect(container.querySelector(".operator-confirmation")).toBeNull();
    expect(button(confirm).disabled).toBe(true);
    expect(api.movePallet).not.toHaveBeenCalled();
  });

  /** Une étiquette avec un statut de stock valide peut être physiquement inaccessible. */
  it("nomme la palette devant le départ et son adresse dès la lecture", async () => {
    vi.mocked(api.resolveScannedCode).mockResolvedValueOnce({ kind: "PALLET", code: palletA, pallet: pallet(palletA),
      sourceAccess: { status: "OBSTRUCTED", blockingPallets: [{ palletCode: palletB, locationCode: destination }] } });
    await render();
    expect(container.textContent).toContain(`${palletB} en ${destination}`);
    expect(container.querySelector(".operator-confirmation")).toBeNull();
    expect([...container.querySelectorAll("button")].some(b => b.textContent?.trim() === prepare)).toBe(false);
    expect(api.movePallet).not.toHaveBeenCalled();
  });

  /** Une panne d'écriture locale doit précéder et empêcher tout mouvement réseau. */
  it("attend le stockage durable et suspend l'envoi s'il est bloqué", async () => {
    await render(); await prepareDestination();
    let reject: (error: Error) => void = () => undefined;
    vi.mocked(storage.saveStockMutationIntent).mockImplementationOnce(() => new Promise((_resolve, fail) => { reject = fail; }));
    await click(confirm);
    expect(api.movePallet).not.toHaveBeenCalled();
    await act(async () => { reject(new Error("quota")); await Promise.resolve(); });
    expect(container.textContent).toContain("Envoi suspendu");
    expect(button(confirm).disabled).toBe(true);
    expect(api.movePallet).not.toHaveBeenCalled();
    await click("Relire les confirmations"); await click(confirm);
    expect(api.movePallet).toHaveBeenCalledOnce();
  });

  /** La session doit fournir la portée réelle. Un compte non identifié ne peut pas partager le stockage d'un autre. */
  it("refuse un contexte incomplet et une confirmation d'un autre opérateur", async () => {
    await mount("undefined:inconnu");
    await mount("00000000-0000-0000-0000-000000000000:cariste");
    expect(storage.loadStockMutationIntent).not.toHaveBeenCalled();
    expect(container.textContent).toContain("Installation ou compte non identifié");
    vi.mocked(storage.loadStockMutationIntent).mockResolvedValueOnce({
      scope, kind: "MOVE", entityCode: palletB, request: { idempotencyKey: crypto.randomUUID() },
    });
    await mount(scope + "2");
    expect(container.textContent).not.toContain(palletB);
    expect(container.textContent).toContain("Stockage des déplacements indisponible");
    expect(api.getMoveProof).not.toHaveBeenCalled();
    expect(api.movePallet).not.toHaveBeenCalled();
  });

  /** Les installations antérieures ont parfois une identité attribuée sans la convention v4 du nouveau mouvement. */
  it("accepte une installation identifiée par un autre UUID valide", async () => {
    const legacy = "10000000-0000-0000-0000-000000000000:cariste";
    await mount(legacy);
    expect(storage.loadStockMutationIntent).toHaveBeenCalledWith(legacy, "MOVE");
    expect(container.textContent).not.toContain("Installation ou compte non identifié");
  });

  /** Je rouvre le poste comme après une fermeture forcée. Aucun POST n'est reconstruit, même après une erreur 404. */
  it("retrouve sur demande la preuve historique et la position actuelle après coupure", async () => {
    await render(); await prepareDestination();
    vi.mocked(api.movePallet).mockRejectedValueOnce(new Error("réseau coupé"));
    await click(confirm);
    const saved = vi.mocked(storage.saveStockMutationIntent).mock.calls[0]![0];
    const key = vi.mocked(api.movePallet).mock.calls[0]![1].idempotencyKey;
    expect(saved).toEqual({ scope, kind: "MOVE", entityCode: palletA, request: { idempotencyKey: key } });
    expect(storage.removeStockMutationIntent).not.toHaveBeenCalled();
    await mount(scope + "2");
    expect(container.textContent).not.toContain(palletA);
    vi.mocked(storage.loadStockMutationIntent).mockResolvedValueOnce(saved);
    await mount(scope);
    expect(container.textContent).toContain("Déplacement à vérifier");
    expect(api.getMoveProof).not.toHaveBeenCalled();
    vi.mocked(api.getMoveProof).mockRejectedValueOnce(new api.ApiClientError("absent", 404, null))
      .mockRejectedValueOnce(new api.ApiClientError("refusé", 403, null))
      .mockRejectedValueOnce(new Error("hors ligne"));
    await click("Vérifier le déplacement");
    expect(container.textContent).toContain("Aucune preuve disponible");
    await click("Vérifier le déplacement"); await click("Vérifier le déplacement");
    expect(container.textContent).toContain("Vérification impossible");
    expect(storage.removeStockMutationIntent).not.toHaveBeenCalled();
    vi.mocked(api.getMoveProof).mockResolvedValueOnce({ result: { ...movementResult, palletCode: palletB }, currentVersion: 4, currentLocationCode: destination })
      .mockResolvedValueOnce({ result: movementResult, currentVersion: 5, currentLocationCode: "SITE-ZONE-C1-04-N1-P01" });
    await click("Vérifier le déplacement");
    expect(storage.removeStockMutationIntent).not.toHaveBeenCalled();
    await click("Vérifier le déplacement");
    expect(api.getMoveProof).toHaveBeenLastCalledWith(key);
    expect(container.textContent).toContain(`Déplacement confirmé pour ${palletA} vers ${destination}`);
    expect(container.textContent).toContain("Position actuelle : SITE-ZONE-C1-04-N1-P01 (version 5)");
    expect(container.textContent).not.toContain("Déplacement à vérifier");
    expect(storage.removeStockMutationIntent).toHaveBeenCalledWith(scope, "MOVE", key);
    expect(api.movePallet).toHaveBeenCalledOnce();
  });

  /** Un premier refus explicite libère l'intention. Un refus ultérieur ne tranche pas un premier envoi incertain. */
  it("distingue un refus initial de la perte de droits après une coupure", async () => {
    await render(); await prepareDestination();
    vi.mocked(api.movePallet).mockRejectedValueOnce(new api.ApiClientError("Emplacement occupé", 409, null));
    await click(confirm);
    expect(storage.removeStockMutationIntent).toHaveBeenCalledOnce();
    expect(container.querySelector(".operator-confirmation")).toBeNull();
    await click(prepare);
    vi.mocked(api.movePallet).mockRejectedValueOnce(new Error("réseau coupé"))
      .mockRejectedValueOnce(new api.ApiClientError("refusé", 403, null));
    await click(confirm); await click(retry);
    expect(storage.removeStockMutationIntent).toHaveBeenCalledOnce();
    expect(container.textContent).toContain("Déplacement à vérifier");
    expect(button(next).disabled).toBe(true);
  });

  it("place l'identité et la destination avant les détails secondaires repliés", async () => {
    await render();
    const details = container.querySelector<HTMLDetailsElement>(".operator-secondary-details");
    const form = container.querySelector(mode === "scan" ? ".scan-move-form" : ".move-pallet-destination-panel");
    if (!details || !form) throw new Error("Le geste et ses détails sont absents");
    expect(details?.open).toBe(false);
    expect(form.compareDocumentPosition(details) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(details?.textContent).toContain("Dernier mouvement");
    const address = container.querySelector(".location-address");
    expect(address?.textContent).toContain("SITE-ZONE-A1-01-N1-P01");
    expect(address?.textContent).toContain("Profondeur");
  });

  it("invalide immédiatement la confirmation à l'édition d'un nouveau code", async () => {
    await render(); await prepareDestination();
    expect(container.querySelector(".operator-confirmation")).not.toBeNull();
    await change(sourceLabel, palletB);
    expect(container.querySelector(".operator-confirmation")).toBeNull();
    expect(button(prepare).disabled).toBe(true);
    expect(container.textContent).toContain(`Code à identifier : ${palletB}`);
    if (mode === "move") {
      expect(container.querySelector('[aria-label="Palette chargee"]')).toBeNull();
      expect(container.querySelector<HTMLInputElement>(`[aria-label="${targetLabel}"]`)?.value).toBe("");
    }
    await click(prepare); await click(confirm);
    expect(api.movePallet).not.toHaveBeenCalled();
  });

  it("prépare par Entrée dans la destination sans enregistrer de mouvement", async () => {
    await render(); await change(targetLabel, destination);
    await act(async () => {
      container.querySelector<HTMLInputElement>(`[aria-label="${targetLabel}"]`)?.form?.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
      await Promise.resolve();
    });
    expect(container.querySelector(".operator-confirmation")?.textContent).toContain(destination);
    expect(button(confirm).type).toBe("button");
    expect(api.movePallet).not.toHaveBeenCalled();
  });

  it("commence une palette suivante sans POST et redonne le focus au code", async () => {
    vi.useFakeTimers();
    await render(); await prepareDestination(); await click(next);
    await act(async () => { await vi.runAllTimersAsync(); });
    const input = container.querySelector<HTMLInputElement>(`[aria-label="${sourceLabel}"]`);
    expect(input?.value).toBe("");
    expect(document.activeElement).toBe(input);
    expect(container.querySelector(".operator-confirmation")).toBeNull();
    expect(container.querySelector(".operator-secondary-details")).toBeNull();
    expect(api.movePallet).not.toHaveBeenCalled();
  });

  it("ignore une lecture reçue après le démarrage de la palette suivante", async () => {
    await render();
    let finish: (value: ScanResolveResponse) => void = () => undefined;
    vi.mocked(api.resolveScannedCode).mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    await change(sourceLabel, palletB); await click(load); await click(next);
    await act(async () => { finish(resolved(palletB)); await Promise.resolve(); });
    expect(container.querySelector<HTMLInputElement>(`[aria-label="${sourceLabel}"]`)?.value).toBe("");
    expect(container.querySelector(".operator-secondary-details")).toBeNull();
    expect(api.movePallet).not.toHaveBeenCalled();
  });

  it("annule une lecture dès l'édition suivante, avant même une autre soumission", async () => {
    await render();
    let finish: (value: ScanResolveResponse) => void = () => undefined;
    vi.mocked(api.resolveScannedCode).mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    await change(sourceLabel, palletB); await click(load);
    await change(sourceLabel, "PAL-2026-000003");
    await act(async () => { finish(resolved(palletB)); await Promise.resolve(); });
    expect(container.querySelector<HTMLInputElement>(`[aria-label="${sourceLabel}"]`)?.value).toBe("PAL-2026-000003");
    expect(container.textContent).toContain("Code à identifier : PAL-2026-000003");
    expect(button(prepare).disabled).toBe(true);
    expect(api.movePallet).not.toHaveBeenCalled();
  });

  if (mode === "scan") {
    /** Un retour réseau dans l’ordre inverse ne doit pas perdre la source ni écrire le stock. */
    it("associe la destination à la palette encore en cours de lecture", async () => {
      await mount(scope);
      let finish: (value: ScanResolveResponse) => void = () => undefined;
      vi.mocked(api.resolveScannedCode).mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
      await change(sourceLabel, palletA); await click(load);
      await change(sourceLabel, destination); await click(load);
      expect(container.querySelector(".operator-confirmation")).toBeNull();
      await act(async () => { finish(resolved(palletA)); await Promise.resolve(); });
      expect(container.querySelector('[aria-label="Detail palette scannee"]')?.textContent).toContain(palletA);
      expect(container.querySelector<HTMLInputElement>('[aria-label="Emplacement destination"]')?.value).toBe(destination);
      expect(button(confirm).disabled).toBe(true);
      expect(api.movePallet).not.toHaveBeenCalled();
    });

    it("conserve la palette lors de la lecture de sa destination, sans confirmation automatique", async () => {
      await render(); await prepareDestination();
      vi.mocked(api.resolveScannedCode).mockResolvedValueOnce(resolvedDestination());
      await change(sourceLabel, destination);
      expect(button(prepare).disabled).toBe(true);
      expect(container.querySelector(".operator-confirmation")).toBeNull();
      await click(load);
      expect(container.querySelector('[aria-label="Detail palette scannee"]')?.textContent).toContain(palletA);
      expect(container.querySelector<HTMLInputElement>(`[aria-label="${targetLabel}"]`)?.value).toBe(destination);
      expect(button(prepare).disabled).toBe(false);
      expect(button(confirm).disabled).toBe(true);
      expect(api.movePallet).not.toHaveBeenCalled();
    });

    /** L'ancien serveur pouvait signaler le passage libre sur un rack fermé. */
    it("distingue l'état du rack de la présence d'une palette sur la fiche scannée", async () => {
      await render(); await click(next);
      vi.mocked(api.resolveScannedCode).mockResolvedValueOnce(resolvedDestination({ rackStatus: "BLOCKED" }));
      await change(sourceLabel, destination); await click(load);
      const details = container.querySelector('[aria-label="Detail emplacement scanne"]');
      expect(details?.textContent).toContain("Rack bloqué");
      expect(details?.textContent).not.toContain("Passage dégagé");
    });

    /** Si la seconde destination est interdite, la première ne doit plus pouvoir être confirmée. */
    it.each([
      { overrides: { status: "MAINTENANCE" }, warning: "Emplacement en maintenance" },
      { overrides: { isPathClear: false, isAccessible: false, blockedByPalletCodes: [palletB] }, warning: palletB },
    ] as const)("annule la préparation et explique le refus $warning", async ({ overrides, warning }) => {
      await render(); await prepareDestination();
      vi.mocked(api.resolveScannedCode).mockResolvedValueOnce(resolvedDestination({
        ...overrides, blockedByPalletCodes: "blockedByPalletCodes" in overrides ? [...overrides.blockedByPalletCodes] : [],
      }));
      await change(sourceLabel, destination); await click(load);
      expect(container.textContent).toContain(warning);
      expect(container.querySelector<HTMLInputElement>(`[aria-label="${targetLabel}"]`)?.value).toBe("");
      expect(container.querySelector(".operator-confirmation")).toBeNull();
      expect(button(prepare).disabled).toBe(true);
      expect(api.movePallet).not.toHaveBeenCalled();
    });

    /** La palette transportée libérera sa propre position. Le serveur arbitrera lors de la confirmation. */
    it("laisse préparer le rangement derrière la seule palette transportée", async () => {
      await render();
      vi.mocked(api.resolveScannedCode).mockResolvedValueOnce(resolvedDestination({
        rackAccessMode: "SINGLE_SIDE_LIFO", isAccessible: false, isPathClear: false, blockedByPalletCodes: [palletA],
      }));
      await change(sourceLabel, destination); await click(load);
      expect(container.querySelector<HTMLInputElement>(`[aria-label="${targetLabel}"]`)?.value).toBe(destination);
      expect(api.movePallet).not.toHaveBeenCalled();
    });

    it("ne force pas le clavier manuel après une lecture caméra", async () => {
      vi.useFakeTimers();
      await render();
      const cameraButton = button("Caméra arrière"); cameraButton.focus();
      await click("Caméra arrière");
      const callback = cameraDecoder.decodeFromConstraints.mock.calls[0]?.[2] as (result: { getText: () => string }, error: unknown, controls: { stop: () => void }) => void;
      await act(async () => { callback({ getText: () => palletB }, undefined, { stop: vi.fn() }); await Promise.resolve(); });
      await act(async () => { await vi.runAllTimersAsync(); });
      expect(container.querySelector('[aria-label="Detail palette scannee"]')?.textContent).toContain(palletB);
      expect(document.activeElement).toBe(cameraButton);
      expect(api.movePallet).not.toHaveBeenCalled();
    });

    it("ne reprend pas le focus à un motif commencé pendant une lecture", async () => {
      vi.useFakeTimers();
      await render();
      let finish: (value: ScanResolveResponse) => void = () => undefined;
      vi.mocked(api.resolveScannedCode).mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
      await change(sourceLabel, palletB); await click(load);
      const reasonInput = container.querySelector<HTMLInputElement>('[aria-label="Motif deplacement"]');
      reasonInput?.focus();
      await act(async () => { finish(resolved(palletB)); await Promise.resolve(); await vi.runAllTimersAsync(); });
      expect(document.activeElement).toBe(reasonInput);
      expect(api.movePallet).not.toHaveBeenCalled();
    });
  }

  it("permet d'identifier une palette sans exposer de mouvement au rôle de consultation", async () => {
    await render(false);
    expect(container.textContent).toContain(palletA);
    expect(container.querySelector(`[aria-label="${targetLabel}"]`)).toBeNull();
    expect(container.querySelector(".scan-print-secondary")).toBeNull();
    expect([...container.querySelectorAll("button")].some(value => value.textContent?.trim() === confirm)).toBe(false);
    expect(api.movePallet).not.toHaveBeenCalled();
  });

  it("montre la capture avant le bouton et signale POST en attente puis résultat incertain", async () => {
    const protection = vi.fn<(value: NavigationProtection | null) => void>();
    await render(true, protection); await prepareDestination();
    const summary = container.querySelector(".operator-confirmation");
    expect(summary?.textContent).toContain(palletA);
    expect(summary?.textContent).toContain(destination);
    expect((summary?.compareDocumentPosition(button(confirm)) ?? 0) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(api.movePallet).not.toHaveBeenCalled();
    let reject: (error: Error) => void = () => undefined;
    vi.mocked(api.movePallet).mockImplementationOnce(() => new Promise((_resolve, rejectRequest) => { reject = rejectRequest; }));
    await click(confirm);
    expect(protection).toHaveBeenLastCalledWith({ pending: true, uncertain: false });
    expect(button(next).disabled).toBe(true);
    await act(async () => { reject(new api.ApiClientError("Délai HTTP dépassé", 408, null)); await Promise.resolve(); });
    expect(protection).toHaveBeenLastCalledWith({ pending: false, uncertain: true });
    expect(button(next).disabled).toBe(true);
    await click(retry);
    expect(protection).toHaveBeenLastCalledWith({ pending: false, uncertain: false });
    expect(vi.mocked(api.movePallet).mock.calls[1]).toEqual(vi.mocked(api.movePallet).mock.calls[0]);
  });

  it("empêche une préparation pendant le chargement de B et annule toute confirmation de A", async () => {
    await render();
    let finish: (value: ScanResolveResponse) => void = () => undefined;
    vi.mocked(api.resolveScannedCode).mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    await change(sourceLabel, palletB); await click(load); await change(targetLabel, destination);
    expect(button(prepare).disabled).toBe(true);
    await click(prepare);
    await act(async () => { finish(resolved(palletB)); await Promise.resolve(); });
    expect(button(confirm).disabled).toBe(true);
    await click(confirm); expect(api.movePallet).not.toHaveBeenCalled();
  });

  it("conserve le même corps et la même clé après une réponse POST perdue", async () => {
    await render(); await prepareDestination();
    vi.mocked(api.movePallet).mockRejectedValueOnce(new Error("réseau coupé"));
    await click(confirm);
    expect(container.querySelector<HTMLInputElement>(`[aria-label="${sourceLabel}"]`)?.disabled).toBe(true);
    expect(container.querySelector<HTMLInputElement>(`[aria-label="${targetLabel}"]`)?.disabled).toBe(true);
    await click(retry);
    expect(vi.mocked(api.movePallet).mock.calls[1]).toEqual(vi.mocked(api.movePallet).mock.calls[0]);
  });

  it("conserve l'intention et sa clé après un timeout HTTP 408 potentiellement émis par le proxy", async () => {
    await render(); await prepareDestination();
    vi.mocked(api.movePallet).mockRejectedValueOnce(new api.ApiClientError("Délai HTTP dépassé", 408, null));
    await click(confirm);
    expect(container.querySelector<HTMLInputElement>(`[aria-label="${sourceLabel}"]`)?.disabled).toBe(true);
    expect(container.querySelector<HTMLInputElement>(`[aria-label="${targetLabel}"]`)?.disabled).toBe(true);
    expect([...container.querySelectorAll("button")].some(b => b.textContent?.trim() === confirm)).toBe(false);
    expect(button(retry).disabled).toBe(false);
    expect(button(next).disabled).toBe(true);
    await click(retry);
    expect(api.movePallet).toHaveBeenCalledTimes(2);
    expect(vi.mocked(api.movePallet).mock.calls[1]).toEqual(vi.mocked(api.movePallet).mock.calls[0]);
  });

  it("ignore une ancienne résolution reçue après la nouvelle source", async () => {
    await render();
    let finish: (value: ScanResolveResponse) => void = () => undefined;
    vi.mocked(api.resolveScannedCode).mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    await change(sourceLabel, palletB); await click(load);
    await change(sourceLabel, "PAL-2026-000003");
    // Une résolution caméra ou une nouvelle cible de navigation peut arriver pendant la lecture précédente.
    await act(async () => { container.querySelector("form")?.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })); await Promise.resolve(); });
    await act(async () => { finish(resolved(palletB)); await Promise.resolve(); });
    expect(container.querySelector<HTMLInputElement>(`[aria-label="${sourceLabel}"]`)?.value).toBe("PAL-2026-000003");
    expect(button(confirm).disabled).toBe(true);
  });

  if (mode === "move") it("ignore une suggestion calculée pour l'ancienne palette", async () => {
    await render();
    let finish: (value: Awaited<ReturnType<typeof api.suggestMoveLocations>>) => void = () => undefined;
    vi.mocked(api.suggestMoveLocations).mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    await click("Suggerer un emplacement"); await change(sourceLabel, palletB); await click(load);
    await act(async () => { finish({ recommendations: [], generatedAt: "2026-01-01T00:00:00Z", message: "Suggestion ancienne A" }); await Promise.resolve(); });
    expect(container.textContent).not.toContain("Suggestion ancienne A");
  });

  it("n'annonce pas un déplacement échoué lorsque seule la lecture après succès échoue", async () => {
    await render(); await prepareDestination();
    if (mode === "scan") vi.mocked(api.resolveScannedCode).mockRejectedValueOnce(new Error("lecture indisponible"));
    else vi.mocked(api.getPalletDetails).mockRejectedValueOnce(new Error("lecture indisponible"));
    await click(confirm);
    expect(container.textContent).toContain(`Palette ${palletA} déplacée vers ${destination}.`);
    const confirmButton = [...container.querySelectorAll("button")].find(value => value.textContent?.trim() === confirm);
    expect(!confirmButton || confirmButton.disabled).toBe(true);
    expect(api.movePallet).toHaveBeenCalledOnce();
  });
});
