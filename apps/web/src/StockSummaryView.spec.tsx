/** Je vérifie que l'interface ouvre le justificatif serveur et ne transforme jamais une erreur de calcul en quantité nulle. */
import { act } from "react";
import { createRoot,type Root } from "react-dom/client";
import { afterEach,beforeEach,expect,it,vi } from "vitest";
import type { StockSummaryGroup } from "@rack-stock-pro/contracts";
import { StockSummaryView } from "./StockSummaryView";
import * as api from "./stockSummaryApi";
vi.mock("./stockSummaryApi",()=>({getStockSummary:vi.fn(),getStockSummaryLines:vi.fn(),getStockAlerts:vi.fn(),getStockAlertPreferences:vi.fn(),saveStockAlertPreferences:vi.fn()}));
vi.mock("./operationScope",()=>({useOperationSites:()=>[],OperationScopeFields:()=>null}));
vi.mock("./ProductSelector",()=>({ProductSelector:()=>null}));
const group:StockSummaryGroup={productId:"1",productReference:"REFERENCE",productName:"Produit",unitId:"2",unitLabel:"pièces",siteId:"3",siteName:"Nord",physical:"1000.125",available:"800.125",preparation:"0",reserved:"150.000",blocked:"100.000",reservedBlocked:"50.000",awaiting:"0",temporary:"0",transit:"0",unknown:"0",expired:"0",expiring:"0"};
let root:Root,container:HTMLDivElement;
beforeEach(()=>{(globalThis as typeof globalThis&{IS_REACT_ACT_ENVIRONMENT?:boolean}).IS_REACT_ACT_ENVIRONMENT=true;container=document.createElement("div");document.body.appendChild(container);root=createRoot(container);
 vi.mocked(api.getStockSummary).mockResolvedValue({items:[group],total:41,page:1,pageSize:20,calculatedAt:"2026-10-17T12:00:00Z",inventoryCoverage:"UNAVAILABLE",unknownContentPalletCount:0});
 vi.mocked(api.getStockAlerts).mockResolvedValue({items:[],total:0,page:1,pageSize:20,calculatedAt:"2026-10-17T12:00:00Z",inventoryCoverage:"UNAVAILABLE"});
 vi.mocked(api.getStockAlertPreferences).mockResolvedValue({expiryDays:30,showDates:true,showBlocked:true,showMissions:true});
 vi.mocked(api.getStockSummaryLines).mockResolvedValue({items:[{palletCode:"PAL-2026-000001",quantity:"150.000",unitLabel:"pièces",status:"RESERVED",locationCode:"SITE-ZONE-A1-01-N1-P01",siteId:"3"}],total:21,page:1,pageSize:20,calculatedAt:"2026-10-17T12:00:00Z"});
});
afterEach(async()=>{await act(async()=>{root.unmount();await Promise.resolve();});container.remove();vi.resetAllMocks();});
async function render(){await act(async()=>{root.render(<StockSummaryView/>);await Promise.resolve();});}
/** Je distingue les quatre grandeurs de tête des huit états complémentaires.
 * La présentation ne doit ni arrondir les mesures ni perdre un justificatif. */
it("présente les quantités essentielles avant le détail et rend les alertes accessibles",async()=>{
 await render();
 const main=container.querySelector(".quantity-card > .quantity-grid");
 expect(main?.querySelectorAll("button")).toHaveLength(4);
 expect(main?.querySelector("button")?.textContent).toContain("800,125 pièces");
 const more=container.querySelector<HTMLDetailsElement>(".quantity-card details");
 expect(more?.open).toBe(false);
 expect(more?.querySelectorAll("button")).toHaveLength(7);
 expect(container.querySelector(".quantity-hints button")?.textContent).toBe("50 pièces");
 expect(container.querySelector(".quantity-hints button")?.getAttribute("aria-label")).toBe("Dont réservé et bloqué REFERENCE Nord");
 expect(container.querySelector(".quantity-physical button")?.textContent).toBe("1\u202f000,125 pièces");
 expect(container.querySelector(".quantity-inventory")?.textContent).toContain("Hors alertes d’inventaire");
 await click("0 alerte");
 expect(document.activeElement).toBe(container.querySelector('[aria-label="Actions urgentes"]'));
 expect(api.getStockSummaryLines).not.toHaveBeenCalled();
});
async function click(label:string){const button=container.querySelector<HTMLButtonElement>(`[aria-label="${label}"]`)??[...container.querySelectorAll("button")].find(item=>item.textContent===label);if(!button)throw new Error(`Bouton absent : ${label}`);await act(async()=>{button.click();await Promise.resolve();});}
it("affiche les totaux du serveur et ouvre l'intersection avec sa portée exacte et sa pagination",async()=>{
 await render();expect(container.textContent).toContain("1\u202f000,125 pièces");expect(container.textContent).toContain("41 groupe(s)");
 await click("Dont réservé et bloqué REFERENCE Nord");
 expect(document.activeElement).toBe(container.querySelector('[aria-label="Justificatifs de quantité"]'));
 expect(api.getStockSummaryLines).toHaveBeenLastCalledWith({scopeMode:"ALL_SITES",productId:"1",unitId:"2",groupSiteId:"3",metric:"reservedBlocked",page:1,pageSize:20});
 expect(container.querySelector('[aria-label="Justificatifs de quantité"]')?.textContent).toContain("PAL-2026-000001");
 await click("Palettes suivants");expect(vi.mocked(api.getStockSummaryLines).mock.calls.at(-1)?.[0].page).toBe(2);
});
it("présente une indisponibilité de calcul sans chiffre confirmé ni faux zéro d'inventaire",async()=>{
 vi.mocked(api.getStockSummary).mockRejectedValue(new Error("Calcul SQL indisponible"));await render();
 expect(container.querySelector('[role="alert"]')?.textContent).toContain("Aucune quantité n'est confirmée");
 expect(container.textContent).not.toContain("1\u202f000,125");expect(container.querySelector('[aria-label^="Présent physiquement"]')).toBeNull();
});
it("annonce explicitement la couverture d'inventaire encore indisponible",async()=>{await render();expect(container.textContent).toContain("Alertes d'inventaire : calcul indisponible");});
it("ouvre le document de transfert et le signalement exact sans préparer de mouvement",async()=>{
 const transfer=vi.fn(),anomaly=vi.fn(),inventory=vi.fn();
 vi.mocked(api.getStockAlerts).mockResolvedValue({items:[
  {id:'transfer:7',type:'TRANSFER_EXCEPTION',title:'TRF-7 : écart',quantity:null,unitLabel:null,productId:null,productReference:null,unitId:null,siteId:'3',metric:null,missionCode:null,transferId:'7'},
  {id:'anomaly:8',type:'INVENTORY_RECOUNT',title:'ANO-8 : recompter',quantity:null,unitLabel:null,productId:null,productReference:null,unitId:null,siteId:'3',metric:null,missionCode:null,anomalyId:'8'},
  {id:'inventory:9',type:'INVENTORY_UNCOUNTED',title:'INV-9 : compter',quantity:null,unitLabel:null,productId:null,productReference:null,unitId:null,siteId:'3',metric:null,missionCode:null,inventorySessionId:'9'}
 ],total:3,page:1,pageSize:20,calculatedAt:'2026-10-17T12:00:00Z',inventoryCoverage:'AVAILABLE'});
 await act(async()=>{root.render(<StockSummaryView onOpenTransfer={transfer} onOpenAnomaly={anomaly} onOpenInventory={inventory}/>);await Promise.resolve();});
 const buttons=[...container.querySelectorAll('button')].filter(button=>['Ouvrir le transfert','Ouvrir le signalement',"Ouvrir l'inventaire"].includes(button.textContent??''));
 await act(async()=>{buttons.forEach(button=>button.click());await Promise.resolve();});
 expect(transfer).toHaveBeenCalledWith('7');expect(anomaly).toHaveBeenCalledWith('8');expect(inventory).toHaveBeenCalledWith('9');
 expect(api.getStockSummaryLines).not.toHaveBeenCalled();
});
