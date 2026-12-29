/**
 * Je vérifie que l'éditeur conserve ses saisies et son accès clavier sans exiger de rendu 3D.
 * Les droits et le verrou de navigation protègent une configuration en cours d'enregistrement.
 */
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { RackEditorView } from "./RackEditorView";
import * as api from "./apiClient";
import { getInstallation } from "./installationApi";
import type { RackCsvImportResponse, RackEditorDetails } from "@rack-stock-pro/contracts";
vi.mock("./apiClient",async(importOriginal)=>({ApiClientError:(await importOriginal<typeof api>()).ApiClientError,resolveRackLocationArchive:vi.fn(),archiveRack:vi.fn(),createLocationLabelPrintBatch:vi.fn(),createLocationLabelPrintJob:vi.fn(),createRack:vi.fn(),createRackLabelPrintJob:vi.fn(),exportRacksCsv:vi.fn(),getRackAudit:vi.fn(),getRackDetails:vi.fn(),importRacksCsv:vi.fn(),listRacks:vi.fn(),restoreRack:vi.fn(),simulateCreateRack:vi.fn(),simulateUpdateRack:vi.fn(),updateRack:vi.fn(),updateRackLocation:vi.fn()}));
vi.mock("./installationApi",()=>({getInstallation:vi.fn()}));
vi.mock("./CatalogueEntrySelector",()=>({CatalogueEntrySelector:({label}:{label:string})=><label>{label}<select><option>Choisir</option></select></label>}));
vi.mock("./RackMapCanvas",()=>({RackMapCanvas:()=><div aria-label="Aperçu 3D simulé"/>}));
let root:Root;let container:HTMLDivElement;
beforeEach(()=>{
  (globalThis as typeof globalThis & {IS_REACT_ACT_ENVIRONMENT?:boolean}).IS_REACT_ACT_ENVIRONMENT=true;
  container=document.createElement("div");document.body.append(container);root=createRoot(container);
  vi.mocked(api.listRacks).mockResolvedValue({racks:[],total:0});
  vi.mocked(getInstallation).mockResolvedValue({companyName:"Test",version:1,sites:[]});
});
afterEach(async()=>{await act(async()=>{root.unmount();await Promise.resolve();});container.remove();vi.clearAllMocks();});
async function click(text:string){const button=[...container.querySelectorAll("button")].find(item=>item.textContent?.includes(text));if(!button)throw new Error(`Bouton ${text} absent.`);await act(async()=>{button.click();await Promise.resolve();});}
async function render(){await act(async()=>{root.render(<RackEditorView capabilities={{canManageRacks:true,canPrintLabels:true}}/>);await Promise.resolve();});}

/** Je reproduis une saisie réelle dans le panneau CSV, pour vérifier que toute retouche annule l'aperçu précédent. */
async function editCsv(value: string): Promise<HTMLTextAreaElement> {
  const field = container.querySelector<HTMLTextAreaElement>(".rack-editor-csv-textarea");
  if (!field) throw new Error("Champ CSV absent.");
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set?.call(field, value);
    field.dispatchEvent(new Event("input", { bubbles: true }));
    await Promise.resolve();
  });
  return field;
}

/** Cette réponse simulée ne crée aucun rack ; elle représente uniquement l'accord serveur sur un aperçu de test. */
function csvPreview(token = "11111111-1111-4111-8111-111111111111"): RackCsvImportResponse {
  return {
    dryRun: true, applied: false, canCommit: true, previewToken: token,
    previewExpiresAt: "2026-10-15T12:30:00Z",
    summary: { rows: 1, validRows: 1, invalidRows: 0, created: 0, updated: 1, restored: 0 },
    rows: [{ rowNumber: 2, rackCode: "DEPOT-STOCK-A1-01", action: "update", valid: true, locationCount: 1, errors: [] }],
  };
}
describe("présentation de l'éditeur de rack",()=>{
  /** L'accès direct conserve ses trois adresses. Je vérifie aussi que le choix
   * du mode seul ne remplace ni les profondeurs saisies ni les pas de mesure. */
  it("réserve la flèche P01 aux seules files LIFO de plusieurs positions", async () => {
    const base = locationRack();
    const rack: RackEditorDetails = { ...base, depths: 3, totalLocations: 3,
      geometryDefaults: { ...base.geometryDefaults!, depths: 3 },
      locations: [1, 2, 3].map(depth => ({ ...base.locations[0]!, id: String(depth), depth,
        code: base.rackCode + "-N1-P0" + depth, yMm: 1300 * (depth - 1) })),
    };
    vi.mocked(api.listRacks).mockResolvedValueOnce({ racks: [rack], total: 1 });
    vi.mocked(api.getRackDetails).mockResolvedValueOnce(rack);
    await render();
    const checkEntry = (expected: boolean) => {
      const sketch = container.querySelector(".editor-sketch")!;
      expect(sketch.textContent?.includes("Entrée côté allée · P01")).toBe(expected);
      expect(Boolean(sketch.querySelector('path[stroke="#04785d"]'))).toBe(expected);
      if (expected) {
        // Le schéma d'une file profonde garde deux flancs sans grille transversale.
        expect(sketch.querySelectorAll("svg > g")).toHaveLength(2);
        expect(sketch.querySelector('path[stroke="#dc6917"]')).toBeNull();
      }
    };
    checkEntry(false);
    await click(rack.rackCode);
    checkEntry(false);
    const typeLabel = () => container.querySelector(".rack-editor-kind-card.active strong")?.textContent;
    expect(typeLabel()).toBe("Accès direct");
    await click("Accès direct");
    const depths = container.querySelector<HTMLInputElement>(".rack-editor-depth-field input")!;
    expect(depths.value).toBe("3");
    const modes = container.querySelector('option[value="SINGLE_SIDE_LIFO"]')!.closest("select")!;
    const choose = (value: string) => act(() => {
      modes.value = value;
      modes.dispatchEvent(new Event("change", { bubbles: true }));
    });
    const setDepths = (value: string) => act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(depths, value);
      depths.dispatchEvent(new Event("input", { bubbles: true }));
    });
    choose("");
    checkEntry(false);
    choose("SINGLE_SIDE_LIFO");
    expect(typeLabel()).toBe("Rack en profondeur");
    checkEntry(true);
    setDepths("1");
    checkEntry(false);
    setDepths("");
    checkEntry(false);
    setDepths("3");
    checkEntry(true);
    choose("FREE");
    expect(typeLabel()).toBe("Accès direct");
    expect(depths.value).toBe("3");
    checkEntry(false);
    vi.mocked(api.updateRack).mockResolvedValueOnce({ rack, auditLogId: "1" });
    await click("Enregistrer");
    expect(api.updateRack).toHaveBeenCalledWith(rack.rackCode, { expectedVersion: 1, reason: "Modification rack" });
  });

  /** Je valide le rack existant sans le recréer. Un changement de source ou
   * une modification concurrente impose une nouvelle confirmation explicite. */
  it("permet de valider la travée de démonstration après relecture de ses mesures", async () => {
    vi.stubEnv("VITE_DONJ_RUST_DEMO", "1");
    try {
      const rack = locationRack();
      vi.mocked(api.listRacks).mockResolvedValue({racks: [rack], total: 1});
      vi.mocked(api.getRackDetails).mockResolvedValue(rack);
      vi.mocked(api.updateRack).mockRejectedValueOnce(new api.ApiClientError("Relecture requise",409,"RACK_VERSION_CONFLICT"));
      await render();
      await click(rack.rackCode);
      const getInput = (selector: string) => {
        const field = container.querySelector<HTMLInputElement>(".rack-attestation " + selector);
        if (!field) throw new Error("Champ de validation manquant");
        return field;
      };
      const editSource = (value: string) => act(() => {
        const input = getInput("[name=source]");
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,"value")?.set?.call(input,value);
        input.dispatchEvent(new Event("input",{bubbles:true}));
      });
      editSource("Relevé initial");
      act(() => getInput("[type=checkbox]").click());
      editSource("Relevé corrigé");
      expect(getInput("[type=checkbox]").checked).toBe(false);
      await click("Valider les mesures");
      expect(api.updateRack).not.toHaveBeenCalled();
      act(() => getInput("[type=checkbox]").click());
      await click("Valider les mesures");
      expect(api.updateRack).toHaveBeenCalledWith(rack.rackCode, {
        expectedVersion: 1, reason: "Validation des mesures de la travée",
        measurementAttestation: {source:"Relevé corrigé"},
      });
      vi.mocked(api.getRackDetails).mockResolvedValue({...rack,version:2});
      await click("Relire la travée avant validation");
      expect(getInput("[name=source]").value).toBe("");
      expect(api.createRack).not.toHaveBeenCalled();
    } finally { vi.unstubAllEnvs(); }
  });
  /** Le brouillon ancien reste visible ; même après relecture, une décision humaine et un nouvel enregistrement sont nécessaires. */
  it("conserve le brouillon du rack et exige une relecture explicite avant d'envoyer une nouvelle version", async () => {
    const details = { ...locationRack(), version: 4 };
    vi.mocked(api.listRacks).mockResolvedValue({ racks: [details], total: 1 });
    vi.mocked(api.getRackDetails).mockResolvedValue(details);
    vi.mocked(api.updateRack).mockRejectedValueOnce(new api.ApiClientError("Le rack a changé.", 409, "RACK_VERSION_CONFLICT"));
    await render(); await click(details.rackCode);
    const weight = [...container.querySelectorAll('label')].find(value => value.firstChild?.textContent?.trim() === "Poids max rack kg")?.querySelector('input');
    if (!weight) throw new Error("Champ charge du rack absent.");
    await act(async () => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(weight, '1100'); weight.dispatchEvent(new Event('input', { bubbles: true })); await Promise.resolve(); });
    await click("Enregistrer");
    expect(api.updateRack).toHaveBeenLastCalledWith(details.rackCode, { expectedVersion: 4, maxWeightKg: "1100", reason: "Modification rack" });
    expect(weight.value).toBe("1100");
    expect([...container.querySelectorAll('button')].find(button => button.textContent?.trim() === "Enregistrer")?.disabled).toBe(true);
    const current = { ...details, version: 5, maxWeightKg: "900", status: "MAINTENANCE" as const };
    vi.mocked(api.getRackDetails).mockResolvedValue(current);
    await click("Relire les valeurs actuelles du rack");
    expect(weight.value).toBe("1100");
    expect(container.querySelector('[aria-label="Conflit de version du rack"]')?.textContent).toContain("900 kg");
    expect(api.updateRack).toHaveBeenCalledTimes(1);
    await click("J’ai relu, reprendre mon brouillon");
    expect(weight.value).toBe("1100");
    expect(api.updateRack).toHaveBeenCalledTimes(1);
    vi.mocked(api.updateRack).mockResolvedValue({ rack: { ...current, version: 6, maxWeightKg: "1100" }, auditLogId: "2" });
    await click("Enregistrer");
    expect(api.updateRack).toHaveBeenLastCalledWith(details.rackCode, { expectedVersion: 5, maxWeightKg: "1100", reason: "Modification rack" });
  });

  /** Une simulation refusée pour écran périmé suit la même procédure et ne peut valider une ancienne projection. */
  it("suspend aussi la simulation après un conflit de version du rack", async () => {
    const details = locationRack();
    vi.mocked(api.listRacks).mockResolvedValue({ racks: [details], total: 1 });
    vi.mocked(api.getRackDetails).mockResolvedValue(details);
    vi.mocked(api.simulateUpdateRack).mockRejectedValueOnce(new api.ApiClientError("Le rack a changé.", 409, "RACK_VERSION_CONFLICT"));
    await render(); await click(details.rackCode); await click("Simuler et vérifier");
    expect(api.simulateUpdateRack).toHaveBeenLastCalledWith(details.rackCode, { expectedVersion: 1, reason: "Modification rack" });
    expect(container.textContent).toContain("Votre brouillon est conservé");
    expect(api.updateRack).not.toHaveBeenCalled();
  });
  /** Le message de fin doit permettre d'enchaîner la navigation, même si la liste met du temps à se relire après le commit. */
  it("annonce le succès seulement lorsque le rafraîchissement et le garde de navigation sont terminés", async () => {
    const details = locationRack(); const protection = vi.fn();
    vi.mocked(api.listRacks).mockResolvedValue({ racks: [details], total: 1 });
    vi.mocked(api.getRackDetails).mockResolvedValue(details);
    vi.mocked(api.updateRack).mockResolvedValue({ rack: details, auditLogId: "1" });
    await act(async () => { root.render(<RackEditorView capabilities={{ canManageRacks: true }} onNavigationProtectionChange={protection} />); await Promise.resolve(); });
    await click(details.rackCode);
    let finishRefresh: () => void = () => undefined;
    vi.mocked(api.listRacks).mockImplementationOnce(() => new Promise(resolve => { finishRefresh = () => resolve({ racks: [details], total: 1 }); }));
    await click("Enregistrer");
    expect(protection).toHaveBeenLastCalledWith({ pending: true, uncertain: false });
    expect(container.textContent).not.toContain(`Rack ${details.rackCode} enregistré.`);
    await act(async () => { finishRefresh(); await Promise.resolve(); });
    expect(container.textContent).toContain(`Rack ${details.rackCode} enregistré.`);
    expect(protection).toHaveBeenLastCalledWith({ pending: false, uncertain: false });
  });
  /** Je reproduis le passage formulaire → HTTP de R05 et refuse toute reprise automatique après maintenance concurrente. */
  it("envoie un PATCH ciblé avec la version lue puis exige une nouvelle lecture après conflit", async () => {
    const details = locationRack();
    vi.mocked(api.listRacks).mockResolvedValue({ racks: [details], total: 1 });
    vi.mocked(api.getRackDetails).mockResolvedValue(details);
    vi.mocked(api.updateRackLocation).mockRejectedValueOnce(new api.ApiClientError("L'emplacement a changé.", 409, "RACK_LOCATION_VERSION_CONFLICT"));
    await render(); await click(details.rackCode); await click("Emplacements"); await click("N1 P01");
    const height = [...container.querySelectorAll('label')].find(value => value.firstChild?.textContent?.trim() === "Hauteur mm")?.querySelector('input');
    if (!height) throw new Error("Champ hauteur absent.");
    await act(async () => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(height, '2100'); height.dispatchEvent(new Event('input', { bubbles: true })); await Promise.resolve(); });
    await click("Enregistrer emplacement");
    expect(api.updateRackLocation).toHaveBeenLastCalledWith(details.rackCode, details.locations[0]!.code,
      { expectedVersion: 1, heightMm: 2100, reason: "Modification emplacement rack" });
    expect([...container.querySelectorAll('button')].find(value => value.textContent?.includes("Enregistrer emplacement"))?.disabled).toBe(true);
    const maintained = structuredClone(details);
    maintained.locations[0]!.version = 2; maintained.locations[0]!.status = "MAINTENANCE"; maintained.locations[0]!.localStatus = "MAINTENANCE";
    vi.mocked(api.getRackDetails).mockResolvedValue(maintained);
    await click("Relire les valeurs actuelles");
    expect(container.querySelector<HTMLSelectElement>('.rack-editor-location-form select')?.value).toBe("MAINTENANCE");
    expect(api.updateRackLocation).toHaveBeenCalledTimes(1);
    expect(container.textContent).toContain("Vérifiez votre modification");
    expect(height.value).toBe("2100");
    expect(container.querySelector(".form-message.error")).toBeNull();
  });

  /** La déclaration d'une ancienne archive est motivée, versionnée et distincte de sa restauration. */
  it("déclare une archive inconnue en maintenance sans remettre le rack en service", async () => {
    const details = locationRack();
    details.archivedAt = "2026-10-01T00:00:00Z"; details.status = "DISABLED";
    details.archivedLocations = [{ ...details.locations[0]!, status: "DISABLED", archivedAt: details.archivedAt, archiveOrigin: "UNKNOWN", previousLocalStatus: null }];
    details.locations = [];
    vi.mocked(api.listRacks).mockResolvedValue({ racks: [details], total: 1 });
    vi.mocked(api.getRackDetails).mockResolvedValue(details);
    vi.mocked(api.resolveRackLocationArchive).mockResolvedValue({ rack: details, auditLogId: "1" });
    await render(); await click(details.rackCode); await click("Emplacements");
    const reason = container.querySelector<HTMLTextAreaElement>('.rack-editor-archives textarea')!;
    await act(async () => { Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set?.call(reason, 'Contrôle physique nécessaire'); reason.dispatchEvent(new Event('input', { bubbles: true })); await Promise.resolve(); });
    await click("Déclarer l'état vérifié");
    expect(api.resolveRackLocationArchive).toHaveBeenCalledWith(details.rackCode, details.archivedLocations[0]!.code,
      { expectedVersion: 1, localStatus: "MAINTENANCE", reason: "Contrôle physique nécessaire" });
    expect(api.restoreRack).not.toHaveBeenCalled();
    expect(container.textContent).toContain("reste archivée");
  });
  /** Je distingue les lieux homonymes et n'envoie que les codes réellement sélectionnés au serveur. */
  it("propose les zones du site choisi avec leurs codes et réinitialise la zone quand le site change", async () => {
    vi.mocked(getInstallation).mockResolvedValue({ companyName: "Test", version: 1, sites: [
      { id: "north", code: "NORD", name: "Dépôt", zones: [{ id: "north-zone", code: "RESERVE", name: "Réserve" }, { id: "north-dock", code: "QUAI", name: "Quai nord" }] },
      { id: "south", code: "SUD", name: "Dépôt", zones: [{ id: "south-zone", code: "RESERVE", name: "Réserve" }] },
    ] });
    await render();
    const filters = container.querySelector('.rack-editor-filter-grid')!;
    const findSelect = (text: string): HTMLSelectElement => {
      const label = [...filters.querySelectorAll('label')].find(candidate => candidate.firstChild?.textContent === text);
      const field = label?.querySelector('select');
      if (!field) throw new Error(`Sélection ${text} absente.`);
      return field;
    };
    const site = findSelect("Site");
    expect(site.textContent).toContain("NORD — Dépôt");
    expect(site.textContent).toContain("SUD — Dépôt");
    await act(async () => { Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value")?.set?.call(site, "NORD"); site.dispatchEvent(new Event("change", { bubbles: true })); await Promise.resolve(); });
    const zone = findSelect("Zone");
    expect(zone.textContent).toContain("QUAI — Quai nord");
    await act(async () => { Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value")?.set?.call(zone, "QUAI"); zone.dispatchEvent(new Event("change", { bubbles: true })); await Promise.resolve(); });
    await click("Filtrer");
    expect(api.listRacks).toHaveBeenLastCalledWith({ siteCode: "NORD", zoneCode: "QUAI" });
    await act(async () => { Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value")?.set?.call(site, "SUD"); site.dispatchEvent(new Event("change", { bubbles: true })); await Promise.resolve(); });
    expect(findSelect("Zone").value).toBe("");
    expect(findSelect("Zone").textContent).not.toContain("Quai nord");
    await click("Filtrer");
    expect(api.listRacks).toHaveBeenLastCalledWith({ siteCode: "SUD" });
  });

  /** Le filtre zone seul reste disponible pour une entreprise qui possède plusieurs sites. */
  it("regroupe les codes de zones homonymes sans ajouter un site au filtre global", async () => {
    vi.mocked(getInstallation).mockResolvedValue({ companyName: "Test", version: 1, sites: [
      { id: "north", code: "NORD", name: "Dépôt", zones: [{ id: "north-zone", code: "RESERVE", name: "Réserve" }] },
      { id: "south", code: "SUD", name: "Dépôt", zones: [{ id: "south-zone", code: "RESERVE", name: "Réserve" }] },
    ] });
    await render();
    const zone = [...container.querySelectorAll<HTMLSelectElement>('.rack-editor-filter-grid select')].find(select => select.querySelector('option[value="RESERVE"]'))!;
    expect(zone.querySelectorAll('option[value="RESERVE"]')).toHaveLength(1);
    expect(zone.textContent).toContain("Réserve (NORD)");
    expect(zone.textContent).toContain("Réserve (SUD)");
    await act(async () => { Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value")?.set?.call(zone, "RESERVE"); zone.dispatchEvent(new Event("change", { bubbles: true })); await Promise.resolve(); });
    await click("Filtrer");
    expect(api.listRacks).toHaveBeenLastCalledWith({ zoneCode: "RESERVE" });
  });

  it("ne présente aucune modification sans droit administrateur",async()=>{
    await act(async()=>{root.render(<RackEditorView/>);await Promise.resolve();});
    expect(container.querySelector("form")).toBeNull();expect(api.createRack).not.toHaveBeenCalled();expect(api.importRacksCsv).not.toHaveBeenCalled();
  });
  it("permet les onglets clavier et ne monte l'aperçu que sur demande",async()=>{
    await render();expect(container.querySelector('[aria-label="Aperçu 3D simulé"]')).toBeNull();
    const tabs=[...container.querySelectorAll<HTMLButtonElement>('[role="tab"]')];
    await act(async()=>{tabs[0]!.focus();tabs[0]!.dispatchEvent(new KeyboardEvent("keydown",{key:"End",bubbles:true}));await Promise.resolve();});
    expect(document.activeElement).toBe(tabs[4]);expect(container.querySelector('[role="tabpanel"]')?.getAttribute("aria-labelledby")).toBe(tabs[4]?.id);
    // Le dernier onglet présente l'aide CSV. La simulation appartient au formulaire.
    expect(container.querySelector(".ui-preview-toggle")).toBeNull();
    await act(async()=>{tabs[4]!.dispatchEvent(new KeyboardEvent("keydown",{key:"Home",bubbles:true}));await Promise.resolve();});
    expect(document.activeElement).toBe(tabs[0]);
    await click("Afficher l’aperçu 3D (facultatif)");expect(container.querySelector('[aria-label="Aperçu 3D simulé"]')).not.toBeNull();
    await click("Masquer l’aperçu 3D");expect(container.querySelector('[aria-label="Aperçu 3D simulé"]')).toBeNull();
    expect(tabs[0]?.getAttribute("aria-selected")).toBe("true");
  });
  /** La lecture d'un fichier incomplet ne doit jamais laisser le bouton
   * d'application actif sur le fichier valide chargé juste avant. */
  it("invalide le CSV précédent dès la sélection d’un fichier trop grand ou illisible", async () => {
    vi.mocked(api.importRacksCsv).mockReset().mockResolvedValue(csvPreview());
    await render();
    await click("Import/Export");
    const file = container.querySelector<HTMLInputElement>('.rack-file input')!;
    const choose = async (data: { size: number; arrayBuffer?: () => Promise<ArrayBuffer> }) => {
      Object.defineProperty(file, "files", { configurable: true, value: [data] });
      await act(async () => { file.dispatchEvent(new Event("change", { bubbles: true })); await Promise.resolve(); });
    };
    const field = await editCsv("Premier fichier");
    await click("Vérifier le fichier");
    const apply = [...container.querySelectorAll("button")].find(button => button.textContent?.includes("Appliquer l’import"))!;
    expect(apply.disabled).toBe(false);
    await choose({ size: 250_001 });
    expect(apply.disabled).toBe(true);
    expect(field.value).toBe("");
    expect(container.textContent).toContain("Découpez le fichier");
    await choose({ size: 4, arrayBuffer: () => Promise.resolve(new Uint8Array([0xff]).buffer) });
    expect(container.textContent).toContain("Fichier illisible");
    await choose({ size: 8, arrayBuffer: () => Promise.resolve(new TextEncoder().encode("un;autre").buffer) });
    expect(field.value).toBe("un;autre");
    expect(apply.disabled).toBe(true);
    expect(api.importRacksCsv).toHaveBeenCalledTimes(1);
  });


  it("garde le CSV et le panneau visibles pendant une réponse et après un refus",async()=>{
    let rejectRequest:(reason:Error)=>void=()=>undefined;
    vi.mocked(api.importRacksCsv).mockImplementation(()=>new Promise((_,reject)=>{rejectRequest=reject;}));
    const protection=vi.fn();
    await act(async()=>{root.render(<RackEditorView capabilities={{canManageRacks:true}} onNavigationProtectionChange={protection}/>);await Promise.resolve();});
    await click("Import/Export");const csv=container.querySelector<HTMLTextAreaElement>(".rack-editor-csv-textarea")!;
    await act(async()=>{Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,"value")?.set?.call(csv,"configuration à vérifier");csv.dispatchEvent(new Event("input",{bubbles:true}));await Promise.resolve();});
    await click("Vérifier le fichier");
    expect(protection).toHaveBeenLastCalledWith({pending:true,uncertain:false});
    expect(csv.disabled).toBe(true);expect([...container.querySelectorAll<HTMLButtonElement>('[role="tab"]')].every(tab=>tab.disabled)).toBe(true);
    await act(async()=>{rejectRequest(new Error("Configuration refusée."));await Promise.resolve();});
    expect(csv.value).toBe("configuration à vérifier");expect(csv.disabled).toBe(false);expect(container.querySelector('[role="alert"]')?.textContent).toContain("Configuration refusée");
    expect(protection).toHaveBeenLastCalledWith({pending:false,uncertain:false});
  });

  /** Un refus métier reste visible même si HTTP réussit : je n'annonce jamais une application que le serveur n'a pas faite. */
  it("affiche Import non appliqué sans bannière de succès et conserve le CSV ainsi que les erreurs du serveur", async () => {
    const refusal: RackCsvImportResponse = {
      ...csvPreview(), dryRun: false, applied: false, canCommit: false,
      summary: { rows: 1, validRows: 0, invalidRows: 1, created: 0, updated: 0, restored: 0 },
      rows: [{ rowNumber: 2, rackCode: "DEPOT-STOCK-A1-01", action: "update", valid: false, locationCount: 1, errors: ["La capacité est devenue incompatible."] }],
    };
    vi.mocked(api.importRacksCsv).mockReset().mockResolvedValueOnce(csvPreview()).mockResolvedValueOnce(refusal);
    await render(); await click("Import/Export");
    const field = await editCsv("CSV à conserver après refus");
    await click("Vérifier le fichier"); await click("Appliquer l’import");
    expect(container.querySelector(".form-message.success")).toBeNull();
    expect(container.querySelector('[role="alert"]')?.textContent).toContain("Import non appliqué");
    expect(container.querySelector(".rack-editor-csv-result")?.textContent).toContain("La capacité est devenue incompatible.");
    expect(field.value).toBe("CSV à conserver après refus");
    expect([...container.querySelectorAll("button")].find(button => button.textContent?.includes("Appliquer l’import"))?.disabled).toBe(true);
    expect(api.listRacks).toHaveBeenCalledTimes(1);
    expect(api.importRacksCsv).toHaveBeenLastCalledWith({
      csv: field.value, dryRun: false, reason: "Import CSV racks", previewToken: csvPreview().previewToken,
    });
  });

  /** Le jeton correspond au texte relu et au motif ; modifier le texte impose un autre aperçu avant toute écriture. */
  it("invalide l'aperçu après une retouche du CSV puis confirme seulement le nouveau jeton", async () => {
    const secondToken = "22222222-2222-4222-8222-222222222222";
    vi.mocked(api.importRacksCsv).mockReset()
      .mockResolvedValueOnce(csvPreview())
      .mockResolvedValueOnce(csvPreview(secondToken))
      .mockResolvedValueOnce({ ...csvPreview(), dryRun: false, applied: true, canCommit: false });
    await render(); await click("Import/Export");
    await editCsv("Premier CSV"); await click("Vérifier le fichier");
    expect(api.importRacksCsv).toHaveBeenLastCalledWith({ csv: "Premier CSV", dryRun: true, reason: "Import CSV racks" });
    await editCsv("CSV modifié");
    const commit = [...container.querySelectorAll("button")].find(button => button.textContent?.includes("Appliquer l’import"))!;
    expect(commit.disabled).toBe(true);
    expect(container.querySelector(".rack-editor-csv-result")).toBeNull();
    await click("Appliquer l’import");
    expect(api.importRacksCsv).toHaveBeenCalledTimes(1);
    await click("Vérifier le fichier"); await click("Appliquer l’import");
    expect(api.importRacksCsv).toHaveBeenLastCalledWith({ csv: "CSV modifié", dryRun: false, reason: "Import CSV racks", previewToken: secondToken });
    expect(container.querySelector(".form-message.success")?.textContent).toContain("Import CSV appliqué.");
    expect(commit.disabled).toBe(true);
    expect(api.listRacks).toHaveBeenCalledTimes(2);
  });

  /** Le conflit ne rejoue ni simulation ni écriture : l'administrateur doit relire un nouvel aperçu et confirmer lui-même. */
  it("conserve le CSV après un aperçu périmé et bloque une nouvelle application automatique", async () => {
    vi.mocked(api.importRacksCsv).mockReset().mockResolvedValueOnce(csvPreview())
      .mockRejectedValueOnce(new api.ApiClientError("L'aperçu est périmé. Relancez la simulation.", 409, "RACK_IMPORT_PREVIEW_STALE"));
    await render(); await click("Import/Export");
    const field = await editCsv("CSV dont le rack a changé");
    await click("Vérifier le fichier"); await click("Appliquer l’import");
    expect(field.value).toBe("CSV dont le rack a changé");
    expect(container.querySelector('[role="alert"]')?.textContent).toContain("L'aperçu est périmé");
    expect(container.querySelector(".form-message.success")).toBeNull();
    expect([...container.querySelectorAll("button")].find(button => button.textContent?.includes("Appliquer l’import"))?.disabled).toBe(true);
    await click("Appliquer l’import");
    expect(api.importRacksCsv).toHaveBeenCalledTimes(2);
    expect(api.listRacks).toHaveBeenCalledTimes(1);
  });

  /** Une réponse sans accord serveur ne doit jamais rendre la confirmation disponible, même si son compteur semble valide. */
  it("n'autorise pas l'application d'un aperçu qui ne contient aucun jeton", async () => {
    const withoutToken = csvPreview();
    delete withoutToken.previewToken;
    vi.mocked(api.importRacksCsv).mockReset().mockResolvedValueOnce(withoutToken);
    await render(); await click("Import/Export");
    await editCsv("CSV sans jeton"); await click("Vérifier le fichier");
    expect([...container.querySelectorAll("button")].find(button => button.textContent?.includes("Appliquer l’import"))?.disabled).toBe(true);
    await click("Appliquer l’import");
    expect(api.importRacksCsv).toHaveBeenCalledTimes(1);
  });

  /** Une réponse tardive ne rend pas son ancien accord si le contexte d'autorisation a changé pendant l'aperçu. */
  it("ignore un aperçu reçu après le retrait puis le retour des droits administrateur", async () => {
    let finishPreview: (response: RackCsvImportResponse) => void = () => undefined;
    vi.mocked(api.importRacksCsv).mockReset().mockImplementationOnce(() => new Promise(resolve => { finishPreview = resolve; }));
    await render(); await click("Import/Export");
    await editCsv("CSV avant changement de droits"); await click("Vérifier le fichier");
    await act(async () => { root.render(<RackEditorView capabilities={{ canManageRacks: false }} />); await Promise.resolve(); });
    await act(async () => { root.render(<RackEditorView capabilities={{ canManageRacks: true }} />); await Promise.resolve(); });
    await act(async () => { finishPreview(csvPreview()); await Promise.resolve(); });
    expect(container.querySelector<HTMLTextAreaElement>(".rack-editor-csv-textarea")?.value).toBe("CSV avant changement de droits");
    expect(container.querySelector(".rack-editor-csv-result")).toBeNull();
    expect([...container.querySelectorAll("button")].find(button => button.textContent?.includes("Appliquer l’import"))?.disabled).toBe(true);
    expect(api.importRacksCsv).toHaveBeenCalledTimes(1);
  });
});

/** Cette fixture ne décrit qu'une lecture API contrôlée, jamais un stock ajouté au démarrage. */
function locationRack(): RackEditorDetails {
  return { version: 1, id: "1", rackCode: "DEPOT-STOCK-A1-01", siteCode: "DEPOT", zoneCode: "STOCK", aisle: "A1", bay: 1,
    status: "AVAILABLE", accessMode: "FREE", storageCategoryId: null, storageCategoryLabel: null, firstLevelOnGround: false,
    maxWeightKg: "800", levels: 1, depths: 1, totalLocations: 1, activePalletCount: 0, archivedAt: null,
    createdAt: "2026-10-01T00:00:00Z", updatedAt: "2026-10-01T00:00:00Z", geometryConfigurationRequired: false,
    geometryDefaults: { levels: 1, depths: 1, locationWidthMm: 1200, locationDepthMm: 1000, locationHeightMm: 2000,
      locationMaxWeightKg: "800", xOriginMm: 0, yOriginMm: 0, zOriginMm: 0, xStepMm: 0, yStepMm: 1300, zStepMm: 2500 },
    locations: [{ id: "1", code: "DEPOT-STOCK-A1-01-N1-P01", version: 1, status: "AVAILABLE", localStatus: "AVAILABLE",
      level: 1, depth: 1, isGroundLevel: false, widthMm: 1200, depthMm: 1000, heightMm: 2000, maxWeightKg: "800",
      xMm: 0, yMm: 0, zMm: 0, palletCode: null, geometryOverride: false, overrideReason: null }] };
}
