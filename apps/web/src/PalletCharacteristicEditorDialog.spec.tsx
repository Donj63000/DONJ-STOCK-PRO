/**
 * Je vérifie le clavier et la conservation du brouillon dans la gestion des caractéristiques.
 * Le dialogue ne disparaît jamais pendant une écriture et ne donne aucun droit implicite.
 */
import {act} from "react";
import {createRoot,type Root} from "react-dom/client";
import {afterEach,beforeEach,describe,expect,it,vi} from "vitest";
import {PalletCharacteristicEditorDialog} from "./PalletCharacteristicEditorDialog";
import * as api from "./apiClient";
vi.mock("./apiClient",()=>({archivePalletCharacteristic:vi.fn(),createPalletCharacteristic:vi.fn(),listPalletCharacteristics:vi.fn(),restorePalletCharacteristic:vi.fn(),updatePalletCharacteristic:vi.fn()}));
let root:Root;let container:HTMLDivElement;
beforeEach(()=>{
  (globalThis as typeof globalThis & {IS_REACT_ACT_ENVIRONMENT?:boolean}).IS_REACT_ACT_ENVIRONMENT=true;
  container=document.createElement("div");document.body.append(container);root=createRoot(container);
  vi.mocked(api.listPalletCharacteristics).mockResolvedValue({items:[],total:0});
});
afterEach(async()=>{await act(async()=>{root.unmount();await Promise.resolve();});container.remove();vi.clearAllMocks();});
describe("dialogue de caractéristiques",()=>{
  it("interdit les écritures sans capacité et ferme au clavier hors enregistrement",async()=>{
    const onClose=vi.fn();await act(async()=>{root.render(<PalletCharacteristicEditorDialog open onClose={onClose}/>);await Promise.resolve();});
    expect(document.querySelector<HTMLFieldSetElement>('fieldset[aria-label="Gestion des caractéristiques"]')?.disabled).toBe(true);
    await act(async()=>{document.querySelector('[role="dialog"]')!.dispatchEvent(new KeyboardEvent("keydown",{key:"Escape",bubbles:true}));await Promise.resolve();});
    expect(onClose).toHaveBeenCalledOnce();expect(api.createPalletCharacteristic).not.toHaveBeenCalled();
  });
  it("bloque Escape et les fermetures pendant la mutation puis conserve le texte refusé",async()=>{
    let rejectRequest:(reason:Error)=>void=()=>undefined;
    vi.mocked(api.createPalletCharacteristic).mockImplementation(()=>new Promise((_,reject)=>{rejectRequest=reject;}));
    const onClose=vi.fn();const protection=vi.fn();
    await act(async()=>{root.render(<PalletCharacteristicEditorDialog open canManage onClose={onClose} onNavigationProtectionChange={protection}/>);await Promise.resolve();});
    const input=document.querySelector<HTMLInputElement>('.characteristic-editor-create input')!;
    await act(async()=>{Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,"value")?.set?.call(input,"Caractéristique atelier");input.dispatchEvent(new Event("input",{bubbles:true}));await Promise.resolve();});
    await act(async()=>{document.querySelector("form")!.dispatchEvent(new Event("submit",{bubbles:true,cancelable:true}));await Promise.resolve();});
    expect(protection).toHaveBeenLastCalledWith({pending:true,uncertain:false});
    expect(document.querySelector<HTMLButtonElement>('[aria-label="Fermer l\'editeur de caracteristiques"]')?.disabled).toBe(true);
    await act(async()=>{document.querySelector('[role="dialog"]')!.dispatchEvent(new KeyboardEvent("keydown",{key:"Escape",bubbles:true}));document.querySelector(".characteristic-editor-backdrop")!.dispatchEvent(new MouseEvent("mousedown",{bubbles:true}));await Promise.resolve();});
    expect(onClose).not.toHaveBeenCalled();
    await act(async()=>{rejectRequest(new Error("Une autre personne a modifié le catalogue."));await Promise.resolve();});
    expect(input.value).toBe("Caractéristique atelier");expect(document.querySelector('[role="alert"]')?.textContent).toContain("Une autre personne");
    expect(protection).toHaveBeenLastCalledWith({pending:false,uncertain:false});
  });
});
