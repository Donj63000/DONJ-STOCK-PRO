/** Je vérifie que l'assistant démarre vide et conserve une saisie refusée par le serveur. */
import {act} from "react";
import {createRoot,type Root} from "react-dom/client";
import {afterEach,beforeEach,describe,expect,it,vi} from "vitest";
import {InstallationView} from "./InstallationView";
import * as api from "./installationApi";
vi.mock("./installationApi",()=>({getInstallation:vi.fn(),updateInstallation:vi.fn(),createInstallationSite:vi.fn(),createInstallationZone:vi.fn()}));
let root:Root;let container:HTMLDivElement;
beforeEach(()=>{
  (globalThis as typeof globalThis & {IS_REACT_ACT_ENVIRONMENT?:boolean}).IS_REACT_ACT_ENVIRONMENT=true;
  container=document.createElement("div");document.body.append(container);root=createRoot(container);
  vi.mocked(api.getInstallation).mockResolvedValue({companyName:null,version:0,sites:[]});
});
afterEach(async()=>{await act(async()=>{root.unmount();await Promise.resolve();});container.remove();vi.clearAllMocks();});
async function render(){await act(async()=>{root.render(<InstallationView capabilities={{canManageInstallation:true}}/>);await Promise.resolve();});}
describe("première configuration",()=>{
  /** J'explique les codes avant l'envoi, y compris lorsque le navigateur refuse un tiret, un espace ou un accent. */
  it("associe aux codes site et zone une aide de format et des exemples valides", async () => {
    await render();
    const codeFields = [...container.querySelectorAll<HTMLInputElement>('input[name="code"]')];
    expect(codeFields).toHaveLength(2);
    for (const [index, code] of codeFields.entries()) {
      const helpId = code.getAttribute("aria-describedby");
      expect(helpId).toBeTruthy();
      const help = helpId ? document.getElementById(helpId) : null;
      expect(help?.textContent).toContain("1 à 20 lettres sans accent ou chiffres, sans espace ni tiret");
      const example = index === 0 ? "DEPOTNORD" : "STOCK2";
      expect(help?.textContent).toContain(example);
      expect(code.title).toContain("sans espace ni tiret");
      code.value = example;
      expect(code.checkValidity()).toBe(true);
      for (const invalidCode of ["DEPOT-NORD", "STOCK SEC", "DÉPOT"]) {
        code.value = invalidCode;
        expect(code.checkValidity()).toBe(false);
        expect(code.validity.patternMismatch).toBe(true);
      }
    }
    expect(api.createInstallationSite).not.toHaveBeenCalled();
    expect(api.createInstallationZone).not.toHaveBeenCalled();
  });

  /** Je laisse la liste ordonnée numéroter les étapes pour éviter l'affichage « 1. 1. Entreprise ». */
  it("affiche une seule numérotation dans la progression", async () => {
    await render();
    const steps = [...container.querySelectorAll("ol.installation-progress li strong")];
    expect(steps.map(step => step.textContent)).toEqual(["Entreprise", "Sites", "Zones"]);
  });

  /** Je vérifie que chaque étape amène au bon champ sans créer un lieu ni changer de page. */
  it("guide vers les trois champs sans soumettre de formulaire", async () => {
    await render();
    const shortcuts = [...container.querySelectorAll<HTMLButtonElement>(".installation-progress button")];
    expect(shortcuts).toHaveLength(3);
    const targets = container.querySelectorAll("form");
    for (const [index, shortcut] of shortcuts.entries()) {
      shortcut.click();
      const field = targets[index]?.querySelector("input, select");
      expect(document.activeElement).toBe(field);
      expect(shortcut.getAttribute("aria-controls")).toBe(field?.id);
    }
    expect(api.updateInstallation).not.toHaveBeenCalled();
    expect(api.createInstallationSite).not.toHaveBeenCalled();
    expect(api.createInstallationZone).not.toHaveBeenCalled();
  });

  /** Je prépare la zone du site effectivement créé, sans demander de rechercher à nouveau ce site. */
  it("sélectionne le site confirmé dans la réponse pour préparer sa première zone", async () => {
    vi.mocked(api.createInstallationSite).mockResolvedValue({ companyName: null, version: 1, sites: [
      { id: "north", code: "NORD", name: "Dépôt nord", zones: [] },
    ] });
    await render();
    const form = container.querySelectorAll("form")[1]!;
    form.querySelector<HTMLInputElement>('[name="code"]')!.value = "nord";
    form.querySelector<HTMLInputElement>('[name="name"]')!.value = "Dépôt nord";
    await act(async () => { form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })); await Promise.resolve(); });
    const zoneForm = container.querySelectorAll("form")[2]!;
    expect(zoneForm.querySelector("select")?.value).toBe("north");
    expect(zoneForm.querySelector("select")?.textContent).toContain("NORD — Dépôt nord");
    expect(form.querySelector<HTMLInputElement>('[name="code"]')?.value).toBe("");
    expect(api.createInstallationZone).not.toHaveBeenCalled();
  });

  /** Une réponse contenant plusieurs sites nouveaux ne justifie aucun choix inventé dans l'interface. */
  it("ne choisit pas un site si la réponse ne permet pas d'identifier un seul ajout", async () => {
    vi.mocked(api.createInstallationSite).mockResolvedValue({ companyName: null, version: 1, sites: [
      { id: "north", code: "NORD", name: "Dépôt nord", zones: [] },
      { id: "south", code: "SUD", name: "Dépôt sud", zones: [] },
    ] });
    await render();
    const form = container.querySelectorAll("form")[1]!;
    form.querySelector<HTMLInputElement>('[name="code"]')!.value = "NORD";
    form.querySelector<HTMLInputElement>('[name="name"]')!.value = "Dépôt nord";
    await act(async () => { form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })); await Promise.resolve(); });
    expect(container.querySelectorAll("form")[2]?.querySelector("select")?.value).toBe("");
  });

  /** Après la première zone, le site reste choisi pour saisir sa zone suivante sans réattribuer l'adresse. */
  it("conserve le site choisi après création d'une zone et vide uniquement ses champs confirmés", async () => {
    const site = { id: "north", code: "NORD", name: "Dépôt nord", zones: [] };
    vi.mocked(api.getInstallation).mockResolvedValue({ companyName: "Test", version: 1, sites: [site] });
    vi.mocked(api.createInstallationZone).mockResolvedValue({ companyName: "Test", version: 2, sites: [
      { ...site, zones: [{ id: "reserve", code: "RESERVE", name: "Réserve" }] },
    ] });
    await render();
    const form = container.querySelectorAll("form")[2]!;
    const selectedSite = form.querySelector("select")!;
    await act(async () => { Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value")?.set?.call(selectedSite, "north"); selectedSite.dispatchEvent(new Event("change", { bubbles: true })); await Promise.resolve(); });
    form.querySelector<HTMLInputElement>('[name="code"]')!.value = "RESERVE";
    form.querySelector<HTMLInputElement>('[name="name"]')!.value = "Réserve";
    await act(async () => { form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })); await Promise.resolve(); });
    expect(api.createInstallationZone).toHaveBeenCalledWith("north", { code: "RESERVE", name: "Réserve" });
    expect(selectedSite.value).toBe("north");
    expect(form.querySelector<HTMLInputElement>('[name="code"]')?.value).toBe("");
    expect(form.querySelector<HTMLInputElement>('[name="name"]')?.value).toBe("");
  });

  it("désactive les écritures sans droit et propose les étapes autorisées",async()=>{
    const onNavigate=vi.fn();
    await act(async()=>{root.render(<InstallationView capabilities={{canCreatePallet:true}} onNavigate={onNavigate}/>);await Promise.resolve();});
    expect(container.querySelector<HTMLFieldSetElement>("fieldset")?.disabled).toBe(true);
    expect(container.querySelector("h1")).toBeNull();
    const next=[...container.querySelectorAll("button")].find(button=>button.textContent?.includes("palette"))!;
    await act(async()=>{next.click();await Promise.resolve();});
    expect(onNavigate).toHaveBeenCalledWith("add-pallet");
    expect(api.updateInstallation).not.toHaveBeenCalled();
  });
  it("présente des formulaires vides sans créer implicitement un site",async()=>{
    await render();expect(container.textContent).toContain("Aucun site");
    expect([...container.querySelectorAll("input")].every(input=>input.value==="")).toBe(true);
    expect(api.createInstallationSite).not.toHaveBeenCalled();expect(api.updateInstallation).not.toHaveBeenCalled();
  });
  it("conserve le code et le nom en cas de doublon",async()=>{
    vi.mocked(api.createInstallationSite).mockRejectedValue(new Error("Ce code existe déjà."));
    await render();const form=container.querySelectorAll("form")[1]!;
    const code=form.querySelector<HTMLInputElement>('[name="code"]')!;const name=form.querySelector<HTMLInputElement>('[name="name"]')!;
    code.value="NORD";name.value="Dépôt nord";
    await act(async()=>{form.dispatchEvent(new Event("submit",{bubbles:true,cancelable:true}));await Promise.resolve();});
    expect(api.createInstallationSite).toHaveBeenCalledWith({code:"NORD",name:"Dépôt nord"});
    expect(container.querySelector('[role="alert"]')?.textContent).toContain("existe déjà");
    expect(code.value).toBe("NORD");expect(name.value).toBe("Dépôt nord");
  });
});
