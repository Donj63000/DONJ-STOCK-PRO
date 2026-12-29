/** Je vérifie le transport sans fausse sortie client, les preuves de scan réelles, les mesures inconnues et la reprise exacte après perte de réponse. */
import{act}from"react";
import{createRoot,type Root}from"react-dom/client";
import{afterEach,beforeEach,expect,it,vi}from"vitest";
import type{ReceivingPositionDto,StockTransferDetailsDto,UserRoleDto}from"@rack-stock-pro/contracts";
import{TransfersView}from"./TransfersView";
import*as api from"./apiClient";
import*as store from"./stockMutationIntent";
import{UiCapabilitiesContext,NavigationProtectionContext,getUiCapabilities}from"./uiCapabilities";
import type*as ApiModule from"./apiClient";
vi.mock("./apiClient",async original=>({...await original<typeof ApiModule>(),apiRequest:vi.fn()}));
vi.mock("./stockMutationIntent",()=>({loadStockMutationIntent:vi.fn(),saveStockMutationIntent:vi.fn(),removeStockMutationIntent:vi.fn()}));
const scope="12345678-1234-4234-8234-123456789012:1",palletCode="PAL-2026-000001",sourceCode="NORD-STOCK-A1-01-N1-P01",dockCode="POS-SUD-STOCK-T01";
const installation={instanceId:scope.split(":")[0]!,companyName:"Recette",version:1,sites:[{id:"1",code:"NORD",name:"Nord",zones:[{id:"3",code:"STOCK",name:"Stock"}]},{id:"2",code:"SUD",name:"Sud",zones:[{id:"4",code:"STOCK",name:"Stock"}]}]};
const document:StockTransferDetailsDto={id:"5",code:"TRF-2026-000001",sourceSiteId:"1",sourceSiteCode:"NORD",destinationSiteId:"2",destinationSiteCode:"SUD",externalReference:null,sourceSystem:"MANUAL",status:"OPEN",version:7,palletCount:1,inTransitCount:0,receivedCount:0,exceptionCount:0,createdAt:"2026-10-17",pallets:[{id:"6",palletId:"7",palletCode,palletVersion:9,state:"PLANNED",sourceLocationCode:sourceCode,destinationLocationCode:null,currentLocationCode:sourceCode,grossWeightKg:"100.000",heightMm:1000,status:"IN_STOCK",items:[{productReference:"PRODUIT",quantity:"12.125",unitLabel:"pièces"}]}]};
const dock:ReceivingPositionDto={id:"8",code:dockCode,kind:"TRANSFER_DOCK",siteId:"2",siteCode:"SUD",zoneId:"4",zoneCode:"STOCK",label:"Quai transport",version:1,status:"AVAILABLE",isGroundLevel:true,maxWeightKg:null,heightMm:null,palletCode:null};
let root:Root,container:HTMLDivElement,current:StockTransferDetailsDto;const report=vi.fn();
beforeEach(()=>{(globalThis as typeof globalThis&{IS_REACT_ACT_ENVIRONMENT?:boolean}).IS_REACT_ACT_ENVIRONMENT=true;container=window.document.createElement("div");window.document.body.append(container);root=createRoot(container);current=structuredClone(document);
 vi.mocked(store.loadStockMutationIntent).mockResolvedValue(null);vi.mocked(store.saveStockMutationIntent).mockResolvedValue();vi.mocked(store.removeStockMutationIntent).mockResolvedValue();
 vi.mocked(api.apiRequest).mockImplementation(path=>Promise.resolve(path.startsWith("/transfers?")?{transfers:[current],total:1}:path.startsWith("/transfer-positions?")?[dock]:current));
});
afterEach(async()=>{await act(async()=>{root.unmount();await Promise.resolve();});container.remove();vi.resetAllMocks();});
async function render(roles:UserRoleDto[]=["ADMIN"],initialTransferId?:string){await act(async()=>{root.render(<UiCapabilitiesContext.Provider value={getUiCapabilities(roles)}><NavigationProtectionContext.Provider value={report}><TransfersView installation={installation} contextScope={scope} initialTransferId={initialTransferId} onMovePallet={vi.fn()}/></NavigationProtectionContext.Provider></UiCapabilitiesContext.Provider>);await Promise.resolve();});}
async function change(label:string,value:string){const field=container.querySelector<HTMLInputElement|HTMLSelectElement|HTMLTextAreaElement>(`[aria-label="${label}"]`)!;if(!field)throw new Error(`Champ absent : ${label}`);await act(async()=>{const prototype=field instanceof HTMLSelectElement?HTMLSelectElement.prototype:field instanceof HTMLTextAreaElement?HTMLTextAreaElement.prototype:HTMLInputElement.prototype;Object.getOwnPropertyDescriptor(prototype,"value")!.set!.call(field,value);field.dispatchEvent(new Event(field instanceof HTMLSelectElement?"change":"input",{bubbles:true}));await Promise.resolve();});}
async function click(label:string){const button=[...container.querySelectorAll("button")].find(value=>value.textContent===label);if(!button)throw new Error(`Bouton absent : ${label}`);await act(async()=>{button.click();await Promise.resolve();});}
async function open(){await change("Site de consultation du transfert","1");const button=[...container.querySelectorAll("button")].find(value=>value.textContent?.startsWith(document.code))!;await act(async()=>{button.click();await Promise.resolve();});}
async function scan(location:string){const form=container.querySelector<HTMLFormElement>(".mission-scan-confirmation")!;await act(async()=>{const fields=[...form.querySelectorAll<HTMLInputElement>('input:not([type="checkbox"])')];for(const[index,value]of[palletCode,location].entries()){Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,"value")!.set!.call(fields[index],value);fields[index]!.dispatchEvent(new Event("input",{bubbles:true}));}await Promise.resolve();});await act(async()=>{form.dispatchEvent(new Event("submit",{bubbles:true,cancelable:true}));await Promise.resolve();});}

it("affiche l'unité et le transit en consultation, sans donner au rôle OPERATOR les gestes de cariste",async()=>{
 current={...current,status:"IN_TRANSIT",inTransitCount:1,pallets:current.pallets.map(pallet=>({...pallet,state:"IN_TRANSIT",currentLocationCode:null,status:"IN_TRANSIT"}))};await render(["OPERATOR"]);await open();
 expect(container.textContent).toContain("12.125 pièces");expect(container.textContent).toContain("Aucune position confirmée pendant le transit");expect(container.textContent).not.toContain("Nouveau transfert");expect(container.querySelector(".mission-scan-confirmation")).toBeNull();
});
it("ne fait aucun départ au simple scan et garde palette, source et versions dans la confirmation finale",async()=>{
 await render();await open();expect([...container.querySelectorAll<HTMLInputElement>(".mission-scan-confirmation input")].every(input=>input.value===""||input.type==="checkbox")).toBe(true);
 await scan(sourceCode);expect(vi.mocked(api.apiRequest).mock.calls.some(([,init])=>init?.method==="POST")).toBe(false);
 const field=[...container.querySelectorAll<HTMLInputElement>("input")].find(input=>input.parentElement?.textContent?.includes("Motif du départ en transfert"))!;
 await act(async()=>{Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,"value")!.set!.call(field,"Transport vérifié");field.dispatchEvent(new Event("input",{bubbles:true}));await Promise.resolve();});
 await click("Confirmer le départ en transfert de ces palettes");const intent=vi.mocked(store.saveStockMutationIntent).mock.calls[0]![0];
 expect(intent.scope).toBe(`${scope}:transfers`);expect(intent.request).toMatchObject({path:"/transfers/5/dispatch",body:{expectedVersion:7,items:[{palletCode,expectedPalletVersion:9,verification:{mode:"SCAN",palletCode,locationCode:sourceCode}}]}});
 expect(vi.mocked(store.saveStockMutationIntent).mock.invocationCallOrder[0]!).toBeLessThan(vi.mocked(api.apiRequest).mock.invocationCallOrder.find((_,index)=>vi.mocked(api.apiRequest).mock.calls[index]?.[1]?.method==="POST")!);
});
it("reçoit au quai réel avec condition explicite et NULL pour une mesure non constatée",async()=>{
 current={...current,status:"IN_TRANSIT",inTransitCount:1,pallets:current.pallets.map(pallet=>({...pallet,state:"IN_TRANSIT",currentLocationCode:null,status:"IN_TRANSIT"}))};await render();await open();
 await change(`État constaté de ${palletCode}`,"DAMAGED");await change(`Motif de réception de ${palletCode}`,"Avarie constatée à l'arrivée");await scan(dockCode);
 const intent=vi.mocked(store.saveStockMutationIntent).mock.calls[0]![0];expect(intent.request).toMatchObject({path:"/transfers/5/receive",body:{palletCode,expectedVersion:7,expectedPalletVersion:9,condition:"DAMAGED",grossWeightKg:null,heightMm:null,verification:{mode:"SCAN",palletCode,locationCode:dockCode}}});
});
it("restaure sans POST et rejoue strictement la même confirmation après une réponse perdue",async()=>{
 const intent:store.StoredStockMutationIntent<"WORKFLOW">={scope:`${scope}:transfers`,kind:"WORKFLOW",entityCode:"5",request:{path:"/transfers/5/dispatch",idempotencyKey:"12345678-1234-4234-8234-123456789011",body:{expectedVersion:7,idempotencyKey:"12345678-1234-4234-8234-123456789011",items:[{palletCode,expectedPalletVersion:9,verification:{mode:"SCAN",palletCode,locationCode:sourceCode}}],reason:"Départ contrôlé"}}};
 vi.mocked(store.loadStockMutationIntent).mockResolvedValue(intent);let attempts=0;vi.mocked(api.apiRequest).mockImplementation((path,init)=>{if(init?.method==="POST"){attempts++;return attempts===1?Promise.reject(new api.ApiClientError("Accusé perdu",0,null)):Promise.resolve(current);}return Promise.resolve(path.startsWith("/transfers?")?{transfers:[current],total:1}:path.startsWith("/transfer-positions?")?[dock]:current);});
 await render();expect(attempts).toBe(0);await click("Vérifier cette confirmation de transfert");expect(store.removeStockMutationIntent).not.toHaveBeenCalled();expect(report).toHaveBeenCalledWith({pending:false,uncertain:true});
 await click("Vérifier cette confirmation de transfert");const posts=vi.mocked(api.apiRequest).mock.calls.filter(([,init])=>init?.method==="POST");expect(posts).toHaveLength(2);expect(posts[1]).toEqual(posts[0]);expect(store.removeStockMutationIntent).toHaveBeenCalledWith(intent.scope,"WORKFLOW",intent.request.idempotencyKey);
 expect(container.querySelector<HTMLSelectElement>('[aria-label="Site de consultation du transfert"]')?.value).toBe("2");expect(container.querySelector("h3")?.textContent).toContain("Transferts enregistrés");expect(container.textContent).toContain(document.code);
});
it("garde une intention invalide et ne transforme pas un ancien document reçu en bouton de rangement courant",async()=>{
 vi.mocked(store.loadStockMutationIntent).mockResolvedValue({scope:`${scope}:transfers`,kind:"WORKFLOW",entityCode:"5",request:{path:"/users/1/archive",idempotencyKey:"12345678-1234-4234-8234-123456789011",body:{idempotencyKey:"12345678-1234-4234-8234-123456789011"}}});await render();expect(container.querySelector('[role="alert"]')?.textContent).toContain("invalide");expect(vi.mocked(api.apiRequest).mock.calls.some(([,init])=>init?.method==="POST")).toBe(false);expect(store.removeStockMutationIntent).not.toHaveBeenCalled();
});
it("ne propose contrôle et rangement que lorsque le serveur annonce encore l'attente de ce transfert",async()=>{
 current={...current,status:"RECEIVED",receivedCount:1,pallets:current.pallets.map(pallet=>({...pallet,state:"RECEIVED",currentLocationCode:dockCode,awaitingPutaway:false}))};await render();await open();expect(container.textContent).not.toContain("Préparer le rangement local");expect(container.textContent).not.toContain("Contrôler les mesures avant rangement");
});
it("ouvre un transfert ciblé une fois dans son site destinataire sans confirmer aucun geste",async()=>{
 await render(["ADMIN"],"5");expect(container.textContent).toContain(document.code);expect(container.querySelector<HTMLSelectElement>('[aria-label="Site de consultation du transfert"]')?.value).toBe("2");
 await render(["ADMIN"],"5");expect(vi.mocked(api.apiRequest).mock.calls.filter(([path])=>path==="/transfers/5")).toHaveLength(1);expect(vi.mocked(api.apiRequest).mock.calls.some(([,init])=>init?.method==="POST")).toBe(false);
});
it("efface les lectures de départ lorsque la version serveur change",async()=>{
 await render();await open();await scan(sourceCode);expect(container.textContent).toContain("Palettes relues");current={...current,version:8};await click("Actualiser les transferts");
 expect(container.textContent).not.toContain("Palettes relues");expect([...container.querySelectorAll<HTMLInputElement>('.mission-scan-confirmation input:not([type="checkbox"])')].every(field=>field.value==="")).toBe(true);
});
