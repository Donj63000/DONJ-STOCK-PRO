/** Je teste les confirmations terrain : adresse/version exactes, choix alternatif sans mutation et clé stable après une coupure. */
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PalletExitMissionsView } from "./PalletExitMissionsView";
import * as api from "./apiClient";
import { missionFixture, restackDestination } from "./palletExitMissionTestFixtures";
import type { NavigationProtection } from "./uiCapabilities";
vi.mock("./apiClient", () => ({ ApiClientError: class extends Error { constructor(message: string, readonly status: number, readonly code: string | null) { super(message); } },
  getPalletExitMission: vi.fn(), listPalletExitMissions: vi.fn(), startPalletExitMission: vi.fn(), removePalletExitMissionPallet: vi.fn(),
  shipPalletExitMissionTarget: vi.fn(), restackPalletExitMissionPallet: vi.fn(), rejectPalletExitMissionLocation: vi.fn(), abortPalletExitMission: vi.fn(),
  suggestPalletExitMissionRestack: vi.fn(), recoverPalletExitMissionRestack: vi.fn() }));
let root: Root;
let container: HTMLDivElement;
beforeEach(() => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  container = document.createElement("div"); document.body.appendChild(container); root = createRoot(container);
  vi.mocked(api.listPalletExitMissions).mockResolvedValue({ page: 1, pageSize: 25, total: 1, missions: [missionFixture()], generatedAt: "2026-01-01" });
  vi.mocked(api.getPalletExitMission).mockResolvedValue(missionFixture());
  vi.mocked(api.restackPalletExitMissionPallet).mockResolvedValue({ mission: missionFixture({ version: 8 }), message: "Remise enregistrée" });
  vi.mocked(api.suggestPalletExitMissionRestack).mockResolvedValue({ missionVersion: 7, palletCode: "PAL-BLOCK-B", destination: restackDestination("PAL-BLOCK-B", "SITE-ZONE-B1-03-N1-P01") });
});
afterEach(async () => { await act(async () => { root.unmount(); await Promise.resolve(); }); container.remove(); vi.resetAllMocks(); });
async function render(canRecover = false, canExecuteExitMission = true, onNavigationProtectionChange?: (value: NavigationProtection | null) => void): Promise<void> { await act(async () => { root.render(<PalletExitMissionsView capabilities={{ canExecuteExitMission, canSuperviseExitMission: canRecover }} {...(onNavigationProtectionChange ? { onNavigationProtectionChange } : {})} initialMissionCode="RPM-2026-000001" canRecover={canRecover} />); await Promise.resolve(); }); }
async function click(text: string): Promise<void> { const button = [...container.querySelectorAll("button")].find(value => value.textContent?.trim() === text); expect(button).toBeDefined(); await act(async () => { button?.click(); await Promise.resolve(); }); }

/** Je simule deux lectures de douchette ; elles restent distinctes de l'instruction affichée. */
async function scan(palletCode="PAL-BLOCK-A",locationCode="SITE-ZONE-A1-02-N1-P01"):Promise<void> {
  await act(async()=>{
    const inputs=container.querySelectorAll<HTMLInputElement>(".mission-scan-confirmation input:not([type=checkbox])");
    for(const [index,value] of [palletCode,locationCode].entries()) {
      const input=inputs[index];if(!input)throw new Error("Champ de lecture mission absent");
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,"value")?.set?.call(input,value);
      input.dispatchEvent(new Event("input",{bubbles:true}));
    }
    await Promise.resolve();
  });
}

describe("confirmation mission", () => {
  /** En panne, je ne conseille pas une nouvelle préparation. Une actualisation
   * réussie rétablit la liste sans effacer une mission déjà ouverte. */
  it("distingue la liste indisponible du résultat vide même avec un détail chargé", async () => {
    vi.mocked(api.listPalletExitMissions).mockRejectedValueOnce(new Error("Service inaccessible"));
    await render();
    const list = container.querySelector(".pallet-exit-missions-list")!;
    expect(list.textContent).toContain("Liste indisponible");
    expect(list.textContent).not.toMatch(/Aucune mission|0 mission/u);
    expect(list.querySelector('[role="alert"]')?.textContent).toContain("Actualiser");
    await click("Actualiser");
    expect(list.textContent).toContain("1 mission");
    expect(list.querySelector('[role="alert"]')).toBeNull();
    expect(api.listPalletExitMissions).toHaveBeenCalledTimes(2);
  });
  it("garde les lectures vides et interdit un clic qui reprendrait seulement les objets proposés", async () => {
    await render();
    const inputs=container.querySelectorAll<HTMLInputElement>(".mission-scan-confirmation input");
    expect([...inputs].every(input=>input.value==="")).toBe(true);
    await click("Palette remise a cet emplacement");
    expect(api.restackPalletExitMissionPallet).not.toHaveBeenCalled();
    await scan("PAL-BLOCK-A","SITE-ZONE-A1-02-N1-P01");
    await click("Palette remise a cet emplacement");
    expect(api.restackPalletExitMissionPallet).toHaveBeenCalledWith("RPM-2026-000001",expect.objectContaining({
      verification:{mode:"SCAN",palletCode:"PAL-BLOCK-A",locationCode:"SITE-ZONE-A1-02-N1-P01"}}));
    // Une nouvelle version doit exiger de nouvelles lectures, même si l'adresse proposée n'a pas changé.
    expect([...container.querySelectorAll<HTMLInputElement>(".mission-scan-confirmation input")].every(input=>input.value==="")).toBe(true);
  });
  /** Je limite d'abord la liste aux missions ouvertes, puis je consulte l'historique sans perdre le détail choisi. */
  it("pagine les missions ouvertes et recommence à la première page de l'historique", async () => {
    vi.mocked(api.listPalletExitMissions).mockResolvedValue({ page: 1, pageSize: 25, total: 26, missions: [missionFixture()], generatedAt: "2026-01-01" });
    await render();
    expect(api.listPalletExitMissions).toHaveBeenLastCalledWith({ page: 1, pageSize: 25, status: "OPEN" });
    await click("Page suivante");
    expect(api.listPalletExitMissions).toHaveBeenLastCalledWith({ page: 2, pageSize: 25, status: "OPEN" });
    const filter = container.querySelector<HTMLSelectElement>('select[aria-label="État des missions"]');
    expect(filter).not.toBeNull();
    await act(async () => { filter!.value = "ALL"; filter!.dispatchEvent(new Event("change", { bubbles: true })); await Promise.resolve(); });
    expect(api.listPalletExitMissions).toHaveBeenLastCalledWith({ page: 1, pageSize: 25, status: "ALL" });
    expect(container.textContent).toContain("RPM-2026-000001");
    expect(api.restackPalletExitMissionPallet).not.toHaveBeenCalled();
  });
  /** Un filtre vide ne signifie pas que l'historique a disparu après la dernière sortie. */
  it("explique le filtre sans mission ouverte et permet de retrouver une mission terminée", async () => {
    const completed = missionFixture({ status: "CLOSED" });
    vi.mocked(api.listPalletExitMissions).mockImplementation(query => Promise.resolve({ page: 1, pageSize: 25,
      total: query?.status === "ALL" ? 1 : 0, missions: query?.status === "ALL" ? [completed] : [], generatedAt: "2026-01-01" }));
    vi.mocked(api.getPalletExitMission).mockResolvedValue(completed);
    await render();
    const list = container.querySelector('.pallet-exit-missions-list');
    expect(list?.textContent).toContain("Aucune mission non terminée");
    expect(list?.textContent).toContain("Tout l'historique");
    expect(list?.textContent).not.toContain("Lance un calcul");
    const filter = container.querySelector<HTMLSelectElement>('select[aria-label="État des missions"]');
    await act(async () => { filter!.value = "ALL"; filter!.dispatchEvent(new Event("change", { bubbles: true })); await Promise.resolve(); });
    expect(list?.querySelector(".empty-state-text")).toBeNull();
    expect(list?.textContent).toContain(completed.code);
  });

  /** Seul l'historique réellement vide doit proposer de créer la première mission. */
  it("propose un premier calcul seulement quand tout l'historique est vide", async () => {
    vi.mocked(api.listPalletExitMissions).mockResolvedValue({ page: 1, pageSize: 25, total: 0, missions: [], generatedAt: "2026-01-01" });
    await render();
    const filter = container.querySelector<HTMLSelectElement>('select[aria-label="État des missions"]');
    await act(async () => { filter!.value = "ALL"; filter!.dispatchEvent(new Event("change", { bubbles: true })); await Promise.resolve(); });
    const empty = container.querySelector('.pallet-exit-missions-list .empty-state-text');
    expect(empty?.textContent).toContain("Aucune mission dans l'historique");
    expect(empty?.textContent).toContain("Lancez un calcul de sortie palette");
    expect(empty?.textContent).not.toContain("Aucune mission non terminée");
  });

  /** L'état courant expédié prime sur les anciens indicateurs de retrait temporaire. */
  it("décrit une palette expédiée comme sortie définitive sans emplacement", async () => {
    const initial = missionFixture();
    vi.mocked(api.getPalletExitMission).mockResolvedValue(missionFixture({ status: "CLOSED", currentAction: "CLOSE",
      pallets: [{ ...initial.pallets[0]!, code: "PAL-TARGET", role: "TARGET", currentStatus: "SHIPPED", currentLocationCode: null,
        isRemoved: true, isShipped: true, isRestacked: false }],
      nextInstruction: { action: "CLOSE", title: "Mission terminée", description: "Sortie enregistrée", palletCode: null, destination: null, availablePalletCodes: [] } }));
    await render();
    const pallet = container.querySelector('.pallet-exit-mission-pallet-card');
    expect(pallet?.textContent).toContain("sortie définitive du stock");
    expect(pallet?.textContent).toContain("sans emplacement");
    expect(pallet?.textContent).not.toContain("sur fourches");
    expect(pallet?.textContent).not.toContain("sortie temp.");
  });

  /** Le geste et l'adresse priment sur les chiffres secondaires pour éviter que le cariste cherche la consigne. */
  it("présente l'instruction et son adresse avant les métriques et le contenu", async () => {
    await render();
    const action = container.querySelector(".pallet-exit-mission-current-action");
    const metrics = container.querySelector(".pallet-exit-mission-hero");
    const quantities = container.querySelector(".exit-commercial-summary");
    expect((action?.compareDocumentPosition(metrics ?? container) ?? 0) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect((action?.compareDocumentPosition(quantities ?? container) ?? 0) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(action?.querySelector(".mission-next-location")?.textContent).toContain("PAL-BLOCK-A");
    expect(action?.querySelector(".mission-next-location")?.textContent).toContain("SITE-ZONE-A1-02-N1-P01");
    expect(action?.querySelector(".location-address-landmarks")?.textContent).toContain("Site SITE");
    expect(action?.querySelector(".location-address-landmarks")?.textContent).not.toContain("Sol");
  });

  /** Les alternatives explicitent leur écriture et restent dans l'ordre fourni par le serveur. */
  it.each(["REMOVE_BLOCKER", "SHIP_TARGET"] as const)("nomme chaque geste alternatif de %s avec sa palette", async action => {
    const initial = missionFixture();
    const mission = missionFixture({ status: "IN_PROGRESS", currentAction: action,
      nextInstruction: { ...initial.nextInstruction, action, destination: null, palletCode: "PAL-BLOCK-A",
        availablePalletCodes: ["PAL-BLOCK-C", "PAL-BLOCK-A", "PAL-BLOCK-B"] } });
    vi.mocked(api.getPalletExitMission).mockResolvedValue(mission);
    vi.mocked(api.removePalletExitMissionPallet).mockResolvedValue({ mission: { ...mission, version: 8 }, message: "Retrait enregistré" });
    vi.mocked(api.shipPalletExitMissionTarget).mockResolvedValue({ mission: { ...mission, version: 8 }, message: "Sortie enregistrée" });
    await render();
    const verb = action === "REMOVE_BLOCKER" ? "Préparer le retrait de" : "Préparer la sortie de";
    expect([...container.querySelectorAll(".pallet-exit-alternative-buttons button")].map(value => value.textContent?.trim()))
      .toEqual([`${verb} PAL-BLOCK-C`, `${verb} PAL-BLOCK-B`]);
    expect(api.removePalletExitMissionPallet).not.toHaveBeenCalled();
    expect(api.shipPalletExitMissionTarget).not.toHaveBeenCalled();
    await click(`${verb} PAL-BLOCK-C`);
    const handler = action === "REMOVE_BLOCKER" ? api.removePalletExitMissionPallet : api.shipPalletExitMissionTarget;
    expect(handler).not.toHaveBeenCalled();
    await scan("PAL-BLOCK-C");
    await click(action==="REMOVE_BLOCKER" ? "J'ai sorti PAL-BLOCK-C" : "J'ai sorti la cible PAL-BLOCK-C");
    expect(handler).toHaveBeenCalledWith(mission.code, expect.objectContaining({ palletCode: "PAL-BLOCK-C", expectedMissionVersion: 7,
      verification:{mode:"SCAN",palletCode:"PAL-BLOCK-C",locationCode:"SITE-ZONE-A1-02-N1-P01"} }));
  });

  it("affiche les quantités et le geste en français sans action de modification en consultation", async () => {
    await render(false, false);
    expect(container.textContent).toContain("Quantité sélectionnée");
    expect(container.textContent).toContain("Manque"); expect(container.textContent).toContain("Surplus");
    expect(container.querySelector(".pallet-exit-mission-current-action .ui-badge")?.textContent).toBe("Remise en rack");
    expect(container.textContent).not.toContain("Palette remise a cet emplacement");
    expect(container.querySelector('form[aria-label="Reprise supervisée des remises"]')).toBeNull();
    expect(api.restackPalletExitMissionPallet).not.toHaveBeenCalled();
  });

  it("gèle le choix après HTTP 408, signale l'incertitude puis rejoue exactement la même confirmation", async () => {
    const protection = vi.fn<(value: NavigationProtection | null) => void>();
    let reject: (error: Error) => void = () => undefined;
    vi.mocked(api.restackPalletExitMissionPallet).mockImplementationOnce(() => new Promise((_resolve, rejectRequest) => { reject = rejectRequest; }));
    await render(false, true, protection); await scan(); await click("Palette remise a cet emplacement");
    expect(protection).toHaveBeenLastCalledWith({ pending: true, uncertain: false });
    await act(async () => { reject(new api.ApiClientError("Délai HTTP dépassé", 408, null)); await Promise.resolve(); });
    expect(protection).toHaveBeenLastCalledWith({ pending: false, uncertain: true });
    const other = [...container.querySelectorAll("button")].find(value => value.textContent?.trim() === "Préparer la remise de PAL-BLOCK-B");
    expect(other?.disabled).toBe(true);
    await click("Réessayer la même confirmation");
    expect(protection).toHaveBeenLastCalledWith({ pending: false, uncertain: false });
    expect(vi.mocked(api.restackPalletExitMissionPallet).mock.calls[1]).toEqual(vi.mocked(api.restackPalletExitMissionPallet).mock.calls[0]);
  });

  it("demande une destination pour la première palette sans confirmer son déplacement", async () => {
    const mission = missionFixture();
    vi.mocked(api.getPalletExitMission).mockResolvedValue({
      ...mission, operatorDisplayName: "Cariste de jour",
      nextInstruction: { ...mission.nextInstruction, destination: null, availablePalletCodes: ["PAL-BLOCK-A"] },
    });
    vi.mocked(api.suggestPalletExitMissionRestack).mockResolvedValue({
      missionVersion: mission.version, palletCode: "PAL-BLOCK-A",
      destination: restackDestination("PAL-BLOCK-A", "SITE-ZONE-C1-04-N1-P01"),
    });
    await render();
    expect(container.textContent).toContain("Cariste de jour");
    await click("Préparer la remise de PAL-BLOCK-A");
    expect(container.textContent).toContain("PAL-BLOCK-A vers SITE-ZONE-C1-04-N1-P01");
    expect(api.restackPalletExitMissionPallet).not.toHaveBeenCalled();
  });

  it("confirme uniquement la destination et la version visibles", async () => {
    await render(); await scan(); await click("Palette remise a cet emplacement");
    expect(api.restackPalletExitMissionPallet).toHaveBeenCalledWith("RPM-2026-000001", expect.objectContaining({ palletCode: "PAL-BLOCK-A", toLocationCode: "SITE-ZONE-A1-02-N1-P01", expectedMissionVersion: 7 }));
  });

  it("choisit une autre palette par lecture puis confirme son adresse affichée", async () => {
    await render(); await click("Préparer la remise de PAL-BLOCK-B");
    expect(api.suggestPalletExitMissionRestack).toHaveBeenCalledWith("RPM-2026-000001", "PAL-BLOCK-B");
    expect(api.restackPalletExitMissionPallet).not.toHaveBeenCalled();
    expect(container.textContent).toContain("PAL-BLOCK-B vers SITE-ZONE-B1-03-N1-P01");
    expect(container.querySelector(".mission-next-location")?.textContent).toContain("PAL-BLOCK-B");
    expect(container.querySelector(".mission-next-location")?.textContent).toContain("SITE-ZONE-B1-03-N1-P01");
    expect(container.querySelector(".mission-next-location")?.textContent).not.toContain("PAL-BLOCK-A");
    await scan("PAL-BLOCK-B","SITE-ZONE-B1-03-N1-P01"); await click("Palette remise a cet emplacement");
    expect(api.restackPalletExitMissionPallet).toHaveBeenCalledWith("RPM-2026-000001", expect.objectContaining({ palletCode: "PAL-BLOCK-B", toLocationCode: "SITE-ZONE-B1-03-N1-P01", expectedMissionVersion: 7 }));
  });

  it("réutilise la même clé et la même intention après un timeout", async () => {
    vi.mocked(api.restackPalletExitMissionPallet).mockRejectedValueOnce(new Error("réseau coupé"));
    await render(); await scan(); await click("Palette remise a cet emplacement"); await click("Réessayer la même confirmation");
    expect(vi.mocked(api.restackPalletExitMissionPallet).mock.calls[1]).toEqual(vi.mocked(api.restackPalletExitMissionPallet).mock.calls[0]);
  });

  it("recharge un conflit sans rejouer l'action et exige une nouvelle confirmation", async () => {
    vi.mocked(api.restackPalletExitMissionPallet).mockRejectedValueOnce(new api.ApiClientError("La mission a changé.", 409, "VERSION_CONFLICT"));
    await render();
    vi.mocked(api.getPalletExitMission).mockResolvedValue(missionFixture({ version: 8, nextInstruction: { ...missionFixture().nextInstruction, destination: restackDestination("PAL-BLOCK-A", "SITE-ZONE-C1-04-N1-P01") } }));
    await scan(); await click("Palette remise a cet emplacement");
    expect(api.restackPalletExitMissionPallet).toHaveBeenCalledOnce();
    expect(container.textContent).toContain("SITE-ZONE-C1-04-N1-P01");
    expect(container.textContent).toContain("confirmez à nouveau");
    await scan("PAL-BLOCK-A","SITE-ZONE-C1-04-N1-P01"); await click("Palette remise a cet emplacement");
    expect(api.restackPalletExitMissionPallet).toHaveBeenLastCalledWith("RPM-2026-000001", expect.objectContaining({ expectedMissionVersion: 8, toLocationCode: "SITE-ZONE-C1-04-N1-P01" }));
  });

  it("ignore une suggestion préparée sur une autre version de mission", async () => {
    vi.mocked(api.suggestPalletExitMissionRestack).mockResolvedValue({ missionVersion: 8, palletCode: "PAL-BLOCK-B", destination: restackDestination("PAL-BLOCK-B") });
    await render(); await click("Préparer la remise de PAL-BLOCK-B");
    expect(container.textContent).toContain("préparez de nouveau");
    expect(api.restackPalletExitMissionPallet).not.toHaveBeenCalled();
  });

  it("conserve seulement la remise et affiche l'arrêt sûr demandé", async () => {
    vi.mocked(api.getPalletExitMission).mockResolvedValue(missionFixture({ stopRequestedAt: "2026-01-01T00:00:00Z", stopReason: "SAFETY_STOP", requiresReplanning: true }));
    await render();
    expect(container.textContent).toContain("seules les remises");
    expect(container.textContent).not.toContain("J'ai sorti la cible");
    await scan(); await click("Palette remise a cet emplacement");
    expect(api.shipPalletExitMissionTarget).not.toHaveBeenCalled();
  });

  it.each(["NEEDS_RECOUNT", "WAITING_RESTACK"] as const)("exige le contrôle de toutes les palettes et un motif avant la reprise de %s", async status => {
    const mission = missionFixture({ status, stopRequestedAt: "2026-01-01T00:00:00Z", requiresReplanning: true,
      nextInstruction: { ...missionFixture().nextInstruction, action: status === "NEEDS_RECOUNT" ? "NEEDS_RECOUNT" : "RESTACK" } });
    vi.mocked(api.getPalletExitMission).mockResolvedValue(mission);
    vi.mocked(api.recoverPalletExitMissionRestack).mockResolvedValue({ mission: { ...mission, version: 8 }, message: "Remises autorisées" });
    await render(true);
    const submit = [...container.querySelectorAll<HTMLButtonElement>("button")].find(value => value.textContent === "Reprendre les remises contrôlées");
    expect(submit?.disabled).toBe(true);
    await act(async () => {
      container.querySelector<HTMLInputElement>('[aria-label="Palette hors rack contrôlée PAL-BLOCK-A"]')?.click();
      container.querySelector<HTMLInputElement>('[aria-label="Palette hors rack contrôlée PAL-BLOCK-B"]')?.click();
      await Promise.resolve();
    });
    expect(submit?.disabled).toBe(true);
    await act(async () => {
      const input = container.querySelector<HTMLInputElement>('[aria-label="Motif reprise remises"]');
      if (!input) throw new Error("Motif absent");
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(input, "Contrôle physique effectué");
      input.dispatchEvent(new Event("input", { bubbles: true }));
      await Promise.resolve();
    });
    expect(submit?.disabled).toBe(false);
    await act(async () => { container.querySelector('form[aria-label="Reprise supervisée des remises"]')?.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })); await Promise.resolve(); });
    expect(api.recoverPalletExitMissionRestack).toHaveBeenCalledWith(mission.code, expect.objectContaining({ expectedMissionVersion: 7,
      reason: "Contrôle physique effectué", confirmedOutsidePalletCodes: ["PAL-BLOCK-A", "PAL-BLOCK-B"] }));
  });
});
