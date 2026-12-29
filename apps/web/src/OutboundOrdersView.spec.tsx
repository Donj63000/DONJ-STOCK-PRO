/** Je vérifie les quantités visibles et la reprise de la confirmation exacte d'un départ.
 * Une réponse perdue ne doit ni recréer un UUID ni envoyer une action au chargement de l'écran.
 */
import {act} from 'react';
import {createRoot,type Root} from 'react-dom/client';
import {afterEach,beforeEach,describe,expect,it,vi} from 'vitest';
import type {OutboundOrderDetailsDto} from '@rack-stock-pro/contracts';
import {OutboundOrdersView} from './OutboundOrdersView';
import {MissionPreparationConfirmation} from './MissionPreparationConfirmation';
import * as api from './apiClient';
import * as store from './stockMutationIntent';
import {UiCapabilitiesContext,NavigationProtectionContext,getUiCapabilities} from './uiCapabilities';
import type * as ApiModule from './apiClient';
vi.mock('./apiClient',async original=>({...await original<typeof ApiModule>(),apiRequest:vi.fn()}));
vi.mock('./stockMutationIntent',()=>({loadStockMutationIntent:vi.fn(),saveStockMutationIntent:vi.fn(),removeStockMutationIntent:vi.fn()}));
vi.mock('./ProductSelector',()=>({ProductSelector:()=> <div>Produit libre</div>}));
const scope='12345678-1234-4123-8123-123456789012:1';
const installation={instanceId:scope.split(':')[0]!,companyName:'Recette',version:1,sites:[{id:'1',code:'DEPOT',name:'Dépôt',zones:[{id:'2',code:'STOCK',name:'Stock'}]}]};
const document:OutboundOrderDetailsDto={id:'3',code:'OUT-2026-000001',siteId:'1',siteCode:'DEPOT',externalReference:'COM1',sourceSystem:'ERP',destination:'Client de recette',requestedDepartureAt:null,status:'OPEN',version:5,allocationCount:1,preparedCount:1,shippedCount:0,createdAt:'2026-10-17',lines:[{id:'4',productId:'5',productReference:'PIECE',productName:'Pièce',unitId:'6',unitLabel:'cartons',quantity:'10.000',allocatedQuantity:'12.000',shippedQuantity:'0',missingQuantity:'0',surplusQuantity:'2.000'}],allocations:[{id:'7',palletCode:'PAL-2026-000001',state:'LOADED',positionCode:'POS-DEPOT-STOCK-S01',missionId:'8',missionCode:'MISSION-2026-000001',missionStatus:'CLOSED',currentLocationCode:'POS-DEPOT-STOCK-S01',version:3,items:[{productId:'5',productReference:'PIECE',unitLabel:'cartons',quantity:'12.000'}]}]};
let root:Root,container:HTMLDivElement;const report=vi.fn();
beforeEach(()=>{
 (globalThis as typeof globalThis&{IS_REACT_ACT_ENVIRONMENT?:boolean}).IS_REACT_ACT_ENVIRONMENT=true;container=window.document.createElement('div');window.document.body.append(container);root=createRoot(container);
 vi.mocked(store.loadStockMutationIntent).mockResolvedValue(null);vi.mocked(store.saveStockMutationIntent).mockResolvedValue();vi.mocked(store.removeStockMutationIntent).mockResolvedValue();
 vi.mocked(api.apiRequest).mockImplementation(path=>Promise.resolve(path.startsWith('/outbound-orders?')?{orders:[document],total:1}:path.startsWith('/shipping-positions?')?[]:document));
});
afterEach(async()=>{await act(async()=>{root.unmount();await Promise.resolve();});container.remove();vi.resetAllMocks();});
async function render(readOnly=false):Promise<void>{await act(async()=>{root.render(<UiCapabilitiesContext.Provider value={getUiCapabilities(readOnly?['READ_ONLY']:['ADMIN'])}><NavigationProtectionContext.Provider value={report}><OutboundOrdersView installation={installation} contextScope={scope} onOpenMission={vi.fn()}/></NavigationProtectionContext.Provider></UiCapabilitiesContext.Provider>);await Promise.resolve();});}
async function click(label:string):Promise<void>{const button=[...container.querySelectorAll('button')].find(value=>value.textContent===label)!;if(!button)throw new Error(label);await act(async()=>{button.click();await Promise.resolve();});}
describe('demandes et confirmations de départ',()=>{
 it('affiche le surplus entier et la présence chargée sans autoriser une mutation en consultation',async()=>{
  await render(true);const button=[...container.querySelectorAll('button')].find(value=>value.textContent?.startsWith(document.code))!;await act(async()=>{button.click();await Promise.resolve();});
  expect(container.textContent).toContain('Surplus entier : 2.000');expect(container.textContent).toContain('Chargement confirmé');expect(container.textContent).toContain('POS-DEPOT-STOCK-S01');expect(container.textContent).not.toContain('Confirmer le départ de ces palettes');
 });
 it('restaure une intention sans POST puis reprend exactement son UUID et ses scans après timeout',async()=>{
  const value:store.StoredStockMutationIntent<'WORKFLOW'>={scope:`${scope}:outbounds`,kind:'WORKFLOW',entityCode:'3',request:{path:'/outbound-orders/3/depart',idempotencyKey:'12345678-1234-4123-8123-123456789011',body:{expectedVersion:5,idempotencyKey:'12345678-1234-4123-8123-123456789011',reason:'Départ vérifié',verifications:[{mode:'SCAN',palletCode:'PAL-2026-000001',locationCode:'POS-DEPOT-STOCK-S01'}]}}};
  vi.mocked(store.loadStockMutationIntent).mockResolvedValue(value);let attempts=0;
  vi.mocked(api.apiRequest).mockImplementation((path,init)=>{if(init?.method==='POST'){attempts++;return attempts===1?Promise.reject(new api.ApiClientError('Réponse perdue',0,null)):Promise.resolve({...document,status:'CLOSED'});}return Promise.resolve(path.startsWith('/outbound-orders?')?{orders:[document],total:1}:path.startsWith('/shipping-positions?')?[]:document);});
  await render();expect(attempts).toBe(0);await click('Vérifier cette confirmation de commande');expect(store.removeStockMutationIntent).not.toHaveBeenCalled();expect(report).toHaveBeenCalledWith({pending:false,uncertain:true});
  await click('Vérifier cette confirmation de commande');const posts=vi.mocked(api.apiRequest).mock.calls.filter(([,init])=>init?.method==='POST');expect(posts).toHaveLength(2);expect(posts[1]).toEqual(posts[0]);expect(posts[0]?.[1]?.body).toBe(JSON.stringify(value.request.body));expect(store.removeStockMutationIntent).toHaveBeenCalledWith(value.scope,'WORKFLOW',value.request.idempotencyKey);
 });
 it('garde une preuve locale invalide sans envoyer son chemin arbitraire',async()=>{
  vi.mocked(store.loadStockMutationIntent).mockResolvedValue({scope:`${scope}:outbounds`,kind:'WORKFLOW',entityCode:'1',request:{idempotencyKey:'12345678-1234-4123-8123-123456789011',path:'/users/1/delete',body:{idempotencyKey:'12345678-1234-4123-8123-123456789011'}}});await render();expect(container.querySelector('[role="alert"]')?.textContent).toContain('confirmation locale de commande est invalide');expect(vi.mocked(api.apiRequest).mock.calls.some(([,init])=>init?.method==='POST')).toBe(false);expect(store.removeStockMutationIntent).not.toHaveBeenCalled();
 });
 it('interdit tout POST lorsque la conservation durable échoue',async()=>{
  vi.mocked(store.saveStockMutationIntent).mockRejectedValue(new Error('Disque indisponible'));await render();await act(async()=>{container.querySelector('form')!.dispatchEvent(new Event('submit',{bubbles:true,cancelable:true}));await Promise.resolve();});expect(container.textContent).toContain('Disque indisponible');expect(vi.mocked(api.apiRequest).mock.calls.some(([,init])=>init?.method==='POST')).toBe(false);
 });
 /** Deux validations dans le même rendu ne doivent produire qu'une écriture locale puis un seul POST. */
 it("absorbe un double clic avant même la fin de la sauvegarde locale",async()=>{
  await render();
  const form=container.querySelector("form")!;
  await act(async()=>{
   for(let n=0;n<2;n++)form.dispatchEvent(new Event("submit",{bubbles:true,cancelable:true}));
   await Promise.resolve();
  });
  expect(store.saveStockMutationIntent).toHaveBeenCalledTimes(1);
  expect(vi.mocked(api.apiRequest).mock.calls.filter(([,init])=>init?.method==="POST")).toHaveLength(1);
 });
});
/** La prise et la pose portent deux preuves distinctes ; la première lecture ne déclenche aucun déplacement. */
it('demande source et destination avant de confirmer une préparation',async()=>{
 const confirm=vi.fn();await act(async()=>{root.render(<MissionPreparationConfirmation palletCode="PAL-2026-000001" positionCode="POS-DEPOT-STOCK-S01" disabled={false} allowManual={false} onConfirm={confirm}/>);await Promise.resolve();});
 async function scan(location:string):Promise<void>{await act(async()=>{const inputs=[...container.querySelectorAll('input')];for(const [index,value]of ['PAL-2026-000001',location].entries()){Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value')!.set!.call(inputs[index],value);inputs[index]!.dispatchEvent(new Event('input',{bubbles:true}));}await Promise.resolve();});await act(async()=>{container.querySelector('form')!.dispatchEvent(new Event('submit',{bubbles:true,cancelable:true}));await Promise.resolve();});}
 await scan('DEPOT-STOCK-A1-01-N1-P01');expect(confirm).not.toHaveBeenCalled();await scan('POS-DEPOT-STOCK-S01');expect(confirm).toHaveBeenCalledWith({mode:'SCAN',palletCode:'PAL-2026-000001',locationCode:'DEPOT-STOCK-A1-01-N1-P01'},{mode:'SCAN',palletCode:'PAL-2026-000001',locationCode:'POS-DEPOT-STOCK-S01'});
});
