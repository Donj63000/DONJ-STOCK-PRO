/** Je vérifie la consultation des quais et la reprise explicite des confirmations après réponse perdue.
 * Un UUID conservé et un formulaire figé empêchent de recevoir deux fois la même palette après une panne.
 */
import {act} from "react";
import {createRoot,type Root} from "react-dom/client";
import {afterEach,beforeEach,describe,expect,it,vi} from "vitest";
import type {ReceiptDetailsDto,CreatePalletResponse} from "@rack-stock-pro/contracts";
import {ReceiptsView} from "./ReceiptsView";
import * as api from "./apiClient";
import * as creationStore from "./palletCreationIntent";
import * as actionStore from "./stockMutationIntent";
import {UiCapabilitiesContext,NavigationProtectionContext,getUiCapabilities} from "./uiCapabilities";
import type * as ApiModule from "./apiClient";
vi.mock('./apiClient',async original=>({...await original<typeof ApiModule>(),apiRequest:vi.fn(),createPallet:vi.fn(),getPalletCreationResult:vi.fn()}));
vi.mock('./palletCreationIntent',()=>({loadPalletCreationIntent:vi.fn(),savePalletCreationIntent:vi.fn(),removePalletCreationIntent:vi.fn()}));
vi.mock('./stockMutationIntent',()=>({loadStockMutationIntent:vi.fn(),saveStockMutationIntent:vi.fn(),removeStockMutationIntent:vi.fn()}));
vi.mock('./PalletCompositionFields',()=>({PalletCompositionFields:()=> <div>Composition libre</div>}));
vi.mock('./ReceptionLabelActions',()=>({ReceptionLabelActions:({palletCode}:{palletCode:string})=><p>Étiquette {palletCode}</p>}));
const scope='12345678-1234-4123-8123-123456789012:1';
const installation={instanceId:scope.split(':')[0]!,companyName:'Recette',version:1,sites:[{id:'1',code:'DEPOT',name:'Dépôt',zones:[{id:'2',code:'STOCK',name:'Stock'}]}]};
const document:ReceiptDetailsDto={id:'3',code:'RCPT-2026-000001',siteId:'1',siteCode:'DEPOT',externalReference:'BL1',sourceSystem:'MANUAL',status:'OPEN',version:2,palletCount:1,waitingCount:1,createdAt:'2026-10-17',createdByDisplayName:'Opérateur',pallets:[{id:'4',code:'PAL-2026-000001',version:1,receiptState:'WAITING_CHECK',currentLocationCode:'POS-DEPOT-STOCK-Q01',locationKind:'RECEIVING_DOCK',grossWeightKg:null,heightMm:null,palletSupportId:'5',productSummary:'PIECE : 12 cartons'}]};
let root:Root,container:HTMLDivElement;const report=vi.fn();
beforeEach(()=>{
 (globalThis as typeof globalThis&{IS_REACT_ACT_ENVIRONMENT?:boolean}).IS_REACT_ACT_ENVIRONMENT=true;
 container=window.document.createElement('div');window.document.body.append(container);root=createRoot(container);
 vi.mocked(creationStore.loadPalletCreationIntent).mockResolvedValue(null);vi.mocked(actionStore.loadStockMutationIntent).mockResolvedValue(null);
 vi.mocked(creationStore.removePalletCreationIntent).mockResolvedValue();vi.mocked(actionStore.removeStockMutationIntent).mockResolvedValue();vi.mocked(actionStore.saveStockMutationIntent).mockResolvedValue();
 vi.mocked(api.apiRequest).mockImplementation(path=>Promise.resolve(path.startsWith('/receipts?')?{receipts:[document],total:1}:path.startsWith('/receiving-positions?')?[]:document));
});
afterEach(async()=>{await act(async()=>{root.unmount();await Promise.resolve();});container.remove();vi.resetAllMocks();});
async function render(readOnly=false):Promise<void>{await act(async()=>{root.render(<UiCapabilitiesContext.Provider value={getUiCapabilities(readOnly?['READ_ONLY']:['ADMIN'])}><NavigationProtectionContext.Provider value={report}><ReceiptsView installation={installation} contextScope={scope} onMovePallet={vi.fn()}/></NavigationProtectionContext.Provider></UiCapabilitiesContext.Provider>);await Promise.resolve();});}
async function click(label:string):Promise<void>{const button=[...container.querySelectorAll('button')].find(value=>value.textContent===label);if(!button)throw new Error(`Bouton absent : ${label}`);await act(async()=>{button.click();await Promise.resolve();});}
async function open():Promise<void>{const button=[...container.querySelectorAll('button')].find(value=>value.textContent?.startsWith(document.code))!;await act(async()=>{button.click();await Promise.resolve();});}
describe('réceptions au quai',()=>{
 it('montre mesures inconnues, adresse et attente même en consultation sans action de stock',async()=>{
  await render(true);await open();expect(container.textContent).toContain('POS-DEPOT-STOCK-Q01');expect(container.textContent).toContain('À contrôler');expect(container.textContent).toContain('Poids brut inconnu');
  expect(container.textContent).not.toContain('Recevoir une palette au quai');expect(container.textContent).not.toContain('Créer une position de quai');expect(api.createPallet).not.toHaveBeenCalled();
 });
 it('ne rejoue pas à l’ouverture puis conserve le même corps après timeout jusqu’au succès',async()=>{
  const pending={scope,request:{siteId:'1',receiptId:'3',expectedReceiptVersion:1,idempotencyKey:'12345678-1234-4123-8123-123456789011',grossWeightKg:null,heightMm:null,palletSupportId:'5',locationCode:'POS-DEPOT-STOCK-Q01',items:[{productId:'6',quantity:'12'}]}};
  vi.mocked(creationStore.loadPalletCreationIntent).mockResolvedValue(pending);vi.mocked(api.getPalletCreationResult).mockResolvedValue(null);
  vi.mocked(api.createPallet).mockRejectedValueOnce(new api.ApiClientError('Réponse perdue',0,null)).mockResolvedValueOnce({pallet:{code:'PAL-2026-000001'}} as CreatePalletResponse);
  await render();expect(api.createPallet).not.toHaveBeenCalled();expect(api.getPalletCreationResult).not.toHaveBeenCalled();
  await click('Vérifier la réception de palette');expect(creationStore.removePalletCreationIntent).not.toHaveBeenCalled();expect(report).toHaveBeenCalledWith({pending:false,uncertain:true});
  await click('Vérifier la réception de palette');expect(api.createPallet).toHaveBeenCalledTimes(2);expect(api.createPallet).toHaveBeenNthCalledWith(1,pending.request);expect(api.createPallet).toHaveBeenNthCalledWith(2,pending.request);
  expect(creationStore.removePalletCreationIntent).toHaveBeenCalledWith(scope,pending.request.idempotencyKey);expect(container.textContent).toContain('Étiquette PAL-2026-000001');
 });
 it('reprend la correction de mesures avec son UUID et ses valeurs initiales',async()=>{
  const intent:actionStore.StoredStockMutationIntent<'RECEIPT_CHECK'>={scope,kind:'RECEIPT_CHECK',entityCode:'3:PAL-2026-000001',request:{expectedPalletVersion:1,grossWeightKg:'101',heightMm:1100,reason:'Mesures contrôlées',idempotencyKey:'12345678-1234-4123-8123-123456789011'}};
  vi.mocked(actionStore.loadStockMutationIntent).mockImplementation((_scope,kind)=>Promise.resolve(kind==='RECEIPT_CHECK'?intent:null));
  await render();expect(api.apiRequest).not.toHaveBeenCalledWith(expect.stringContaining('/check'),expect.anything());await click('Reprendre cette confirmation');
  expect(api.apiRequest).toHaveBeenCalledWith('/receipts/3/pallets/PAL-2026-000001/check',{method:'POST',body:JSON.stringify(intent.request)});expect(actionStore.removeStockMutationIntent).toHaveBeenCalledWith(scope,'RECEIPT_CHECK',intent.request.idempotencyKey);
 });
 it('refuse tout POST si le stockage durable du document échoue',async()=>{
  vi.mocked(actionStore.saveStockMutationIntent).mockRejectedValue(new Error('Stockage bloqué'));await render();
  await act(async()=>{container.querySelector('form')!.dispatchEvent(new Event('submit',{bubbles:true,cancelable:true}));await Promise.resolve();});
  expect(container.querySelector('[role="alert"]')?.textContent).toBe('Stockage bloqué');expect(vi.mocked(api.apiRequest).mock.calls.some(([,init])=>init?.method==='POST')).toBe(false);
 });
});
