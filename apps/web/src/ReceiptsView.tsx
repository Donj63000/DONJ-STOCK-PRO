/** Je suis les arrivées par document et par vrai quai individualisé, puis le contrôle et le rangement.
 * Les mesures inconnues restent visibles au quai ; toute confirmation conserve son UUID avant le réseau et reprend après panne.
 */
import {useCallback,useEffect,useRef,useState,type FormEvent,type ReactElement} from "react";
import type {CreatePalletRequest,InstallationDto,ReceiptDetailsDto,ReceiptPalletDto,ReceiptSummaryDto,ReceivingPositionDto} from "@rack-stock-pro/contracts";
import {ApiClientError,apiRequest,createPallet,getPalletCreationResult} from "./apiClient";
import {DecimalInput} from "./DecimalInput";
import {PalletCompositionFields} from "./PalletCompositionFields";
import {compositionItemRequest,emptyComposition,validateComposition} from "./palletComposition";
import {loadPalletCreationIntent,removePalletCreationIntent,savePalletCreationIntent,type PalletCreationIntent} from "./palletCreationIntent";
import {FieldResult, revealFieldResult} from "./MoveReview";
import {loadStockMutationIntent,removeStockMutationIntent,saveStockMutationIntent,type StoredStockMutationIntent} from "./stockMutationIntent";
import {ReceptionLabelActions} from "./ReceptionLabelActions";
import {useNavigationProtectionReporter,useUiCapabilities,type NavigationProtection} from "./uiCapabilities";

type DocumentIntent=StoredStockMutationIntent<"RECEIPT_CREATE">|StoredStockMutationIntent<"RECEIPT_CHECK">|StoredStockMutationIntent<"RECEIPT_CLOSE">;
interface Props {installation:InstallationDto;contextScope?:string|undefined;onMovePallet?:(code:string)=>void;}
const stateLabels={NONE:'Hors réception',WAITING_CHECK:'À contrôler',READY_FOR_PUTAWAY:'Prête à ranger',PUTAWAY:'Rangée'};
const message=(error:unknown)=>error instanceof Error?error.message:'Impossible : le résultat ne peut pas être vérifié.';

/** Les listes sont relues après chaque commit ; elles ne fabriquent ni position, ni quantité, ni capacité. */
export function ReceiptsView({installation,contextScope,onMovePallet}:Props):ReactElement {
 const capabilities=useUiCapabilities(),report=useNavigationProtectionReporter();
 const [siteId,setSiteId]=useState(installation.sites.length===1?installation.sites[0]!.id:'');
 const [documents,setDocuments]=useState<ReceiptSummaryDto[]>([]),[page,setPage]=useState(1),[total,setTotal]=useState(0);
 const [positions,setPositions]=useState<ReceivingPositionDto[]>([]),[document,setDocument]=useState<ReceiptDetailsDto|null>(null);
 const [error,setError]=useState<string|null>(null),[status,setStatus]=useState(''),[busy,setBusy]=useState(false),[restored,setRestored]=useState(false);
 const [creation,setCreation]=useState<PalletCreationIntent|null>(null),[intentions,setIntentions]=useState<DocumentIntent[]>([]);
 const [labelCode,setLabelCode]=useState<string|null>(null),[labelProtection,setLabelProtection]=useState<NavigationProtection|null>(null);
 const [reference,setReference]=useState(''),[sourceSystem,setSourceSystem]=useState('MANUAL'),[reason,setReason]=useState('');
 const [composition,setComposition]=useState(emptyComposition),[locationCode,setLocationCode]=useState('');
 const [zoneId,setZoneId]=useState(''),[positionCode,setPositionCode]=useState(''),[positionLabel,setPositionLabel]=useState('');
 const [ground,setGround]=useState(false),[capacity,setCapacity]=useState(''),[ceiling,setCeiling]=useState(''),[positionReason,setPositionReason]=useState('');
 const [checkCode,setCheckCode]=useState(''),[weight,setWeight]=useState(''),[height,setHeight]=useState(''),[checkReason,setCheckReason]=useState(''),[closeReason,setCloseReason]=useState('');
 const checkRef=useRef<HTMLFormElement>(null), labelRef=useRef<HTMLDivElement>(null);
 const selectedLabel=document?.pallets.find(item=>item.code===labelCode);
 // Le contrôle physique suit la palette sélectionnée, même après une réimpression.
 useEffect(()=>{ if(checkCode)revealFieldResult(checkRef.current); },[checkCode]);
 useEffect(()=>{ if(labelCode)revealFieldResult(labelRef.current); },[labelCode]);
 const generation=useRef(0),mounted=useRef(true);
 const uncertain=Boolean(creation?.request.receiptId)||intentions.length>0;
 const frozen=busy||uncertain||!restored||Boolean(labelProtection?.pending||labelProtection?.uncertain);
 const canReceive=capabilities.canCreatePallet||capabilities.canMovePallet;
 const onLabelProtection=useCallback((value:NavigationProtection|null)=>setLabelProtection(value),[]);
 useEffect(()=>{report({pending:busy||Boolean(labelProtection?.pending),uncertain:uncertain||Boolean(labelProtection?.uncertain)});return()=>report(null);},[busy,uncertain,labelProtection,report]);
 useEffect(()=>{mounted.current=true;return()=>{mounted.current=false;generation.current++;};},[]);
 /** Relire les confirmations locales ne les envoie jamais ; l'opérateur choisit explicitement leur reprise. */
 useEffect(()=>{let active=true;setRestored(false);if(!contextScope){setRestored(true);return;}
  Promise.all([loadPalletCreationIntent(contextScope),loadStockMutationIntent(contextScope,'RECEIPT_CREATE'),loadStockMutationIntent(contextScope,'RECEIPT_CHECK'),loadStockMutationIntent(contextScope,'RECEIPT_CLOSE')])
   .then(([pending,...actions])=>{if(active){setCreation(pending);setIntentions(actions.filter((value):value is DocumentIntent=>value!==null));setRestored(true);}})
   .catch(failure=>{if(active)setError(message(failure));});return()=>{active=false;};},[contextScope]);
 async function refresh(id?:string):Promise<void>{
  if(!siteId)return;const ticket=++generation.current;
  const [list,quays,detail]=await Promise.all([apiRequest<{receipts:ReceiptSummaryDto[];total:number}>(`/receipts?siteId=${siteId}&page=${page}`),apiRequest<ReceivingPositionDto[]>(`/receiving-positions?siteId=${siteId}`),id?apiRequest<ReceiptDetailsDto>(`/receipts/${id}`):Promise.resolve(null)]);
  if(!mounted.current||ticket!==generation.current)return;setDocuments(list.receipts);setTotal(list.total);setPositions(quays);if(detail)setDocument(detail);
 }
 useEffect(()=>{setDocument(null);setCheckCode('');setDocuments([]);setTotal(0);setPositions([]);setError(null);setStatus('');setLocationCode('');setZoneId('');setLabelCode(null);void refresh().catch(failure=>setError(message(failure)));},[siteId,page]);
 async function open(id:string):Promise<void>{
   const ticket=++generation.current;
   setError(null); setStatus("");
   try {
     const next=await apiRequest<ReceiptDetailsDto>(`/receipts/${id}`);
     if(!mounted.current||ticket!==generation.current)return;
     setDocument(next);setCheckCode('');setLabelCode(null);
   }catch(failure){if(mounted.current&&ticket===generation.current)setError(message(failure));}
 }
 /** Un rejet métier reçu après rollback libère le formulaire ; une panne conserve exactement le même UUID et contenu. */
 async function sendDocument(intent:DocumentIntent):Promise<void>{
  setBusy(true);setError(null);try{
   const path:intentPath=intent.kind==='RECEIPT_CREATE'?'/receipts':intent.kind==='RECEIPT_CLOSE'?`/receipts/${intent.entityCode}/close`:`/receipts/${intent.entityCode.split(':')[0]}/pallets/${intent.entityCode.split(':')[1]}/check`;
   const result=await apiRequest<ReceiptDetailsDto>(path,{method:'POST',body:JSON.stringify(intent.request)});
   await removeStockMutationIntent(intent.scope,intent.kind,intent.request.idempotencyKey);setIntentions(values=>values.filter(value=>value.request.idempotencyKey!==intent.request.idempotencyKey));
   setDocument(result);setStatus(`Réception ${result.code} actualisée.`);setReason('');setCheckCode('');await refresh(result.id);
  }catch(failure){if(failure instanceof ApiClientError&&[400,404,409].includes(failure.status)&&failure.code!=='IDEMPOTENCY_KEY_CONFLICT'){
    await removeStockMutationIntent(intent.scope,intent.kind,intent.request.idempotencyKey);setIntentions(values=>values.filter(value=>value.request.idempotencyKey!==intent.request.idempotencyKey));
   }setError(message(failure));}finally{setBusy(false);}
 }
 async function submitIntent(intent:DocumentIntent):Promise<void>{
  setError(null);try{await saveStockMutationIntent(intent);setIntentions(values=>[...values,intent]);await sendDocument(intent);}catch(failure){setError(message(failure));}
 }
 async function createDocument(event:FormEvent):Promise<void>{event.preventDefault();if(!contextScope||!siteId)return;
  await submitIntent({scope:contextScope,kind:'RECEIPT_CREATE',entityCode:siteId,request:{siteId,externalReference:reference||null,sourceSystem,reason,idempotencyKey:crypto.randomUUID()}});
 }
 /** Le résultat de création est consulté avant tout rejeu ; la palette et le document utilisent le même commit serveur. */
 async function sendCreation(intent:PalletCreationIntent):Promise<void>{
  setBusy(true);setError(null);try{
   const response=await getPalletCreationResult(intent.request.idempotencyKey)??await createPallet(intent.request);
   await removePalletCreationIntent(intent.scope,intent.request.idempotencyKey);setCreation(null);setComposition(emptyComposition());setLocationCode('');setLabelCode(response.pallet.code);setStatus(`Palette ${response.pallet.code} reçue au quai. Contrôlez ses mesures avant rangement.`);
   if(intent.request.receiptId)await refresh(intent.request.receiptId);
  }catch(failure){if(failure instanceof ApiClientError&&failure.creationRejectedKey===intent.request.idempotencyKey){await removePalletCreationIntent(intent.scope,intent.request.idempotencyKey);setCreation(null);}setError(message(failure));}finally{setBusy(false);}
 }
 async function receive(event:FormEvent):Promise<void>{event.preventDefault();if(!contextScope||!document)return;
  const invalid=validateComposition(composition,{allowUnknownPhysical:true});if(invalid){setError(invalid);return;}if(!locationCode){setError('Impossible : choisissez une position de quai réelle.');return;}
  const request:CreatePalletRequest={siteId:document.siteId,receiptId:document.id,expectedReceiptVersion:document.version,idempotencyKey:crypto.randomUUID(),locationCode,
   palletSupportId:composition.palletSupportId,storageCategoryId:composition.storageCategoryId||null,grossWeightKg:composition.grossWeightKg.trim()||null,heightMm:composition.heightMm.trim()?Number(composition.heightMm):null,items:composition.items.map(compositionItemRequest)};
  const intent={scope:contextScope,request};setError(null);try{await savePalletCreationIntent(intent);setCreation(intent);await sendCreation(intent);}catch(failure){setError(message(failure));}
 }
 async function check(event:FormEvent):Promise<void>{event.preventDefault();if(!contextScope||!document)return;const pallet=document.pallets.find(value=>value.code===checkCode);if(!pallet)return;
  // Je ne mémorise aucune demande si la mesure n'est pas utilisable par le serveur.
  if (!/^\d{1,9}(?:\.\d{1,3})?$/u.test(weight) || Number(weight) <= 0) {
   setError("Saisissez un poids positif avec au plus trois décimales.");return;
  }
  await submitIntent({scope:contextScope,kind:'RECEIPT_CHECK',entityCode:`${document.id}:${pallet.code}`,request:{expectedPalletVersion:pallet.version,grossWeightKg:weight,heightMm:Number(height),reason:checkReason,idempotencyKey:crypto.randomUUID()}});
 }
 async function close():Promise<void>{if(!contextScope||!document)return;await submitIntent({scope:contextScope,kind:'RECEIPT_CLOSE',entityCode:document.id,request:{expectedVersion:document.version,reason:closeReason,idempotencyKey:crypto.randomUUID()}});}
 /** Une position est créée par l'administrateur, avec sol et limites explicites ; un doublon réseau garde le même code unique. */
 async function createPosition(event:FormEvent):Promise<void>{event.preventDefault();setBusy(true);setError(null);try{
  await apiRequest('/receiving-positions',{method:'POST',body:JSON.stringify({zoneId,positionCode,label:positionLabel,isGroundLevel:ground,maxWeightKg:capacity||null,heightMm:ceiling?Number(ceiling):null,reason:positionReason})});
  setStatus('Position de quai créée.');await refresh(document?.id);
 }catch(failure){setError(message(failure));}finally{setBusy(false);}}
 function prepareCheck(pallet:ReceiptPalletDto):void{setCheckCode(pallet.code);setWeight(pallet.grossWeightKg??'');setHeight(pallet.heightMm?.toString()??'');setCheckReason('');}
 return <section className="view-stack receipts-view" aria-label="Réceptions et quais"><h2>Réceptions et quais</h2>
  <p>Chaque palette reçue occupe une position réelle et unique. Une mesure inconnue reste inconnue jusqu'au contrôle ; l'expédition attend le rangement.</p>
  {error&&<FieldResult error className="error-message">{error}</FieldResult>}
  {status&&!labelCode&&<FieldResult className="form-message success">{status}</FieldResult>}
  {!contextScope&&<p>Le contexte de cette installation doit être disponible pour enregistrer une réception.</p>}
  <label className="field"><span>Site de réception</span><select aria-label="Site de réception" value={siteId} disabled={frozen} onChange={event=>{setSiteId(event.target.value);setPage(1);}}><option value="">Choisir un site</option>{installation.sites.map(site=><option key={site.id} value={site.id}>{site.code} — {site.name}</option>)}</select></label>
  {creation&&<section className="form-section"><h3>Réception conservée à résoudre</h3><p>{creation.request.receiptId?'Vérifiez cette même réception avant toute nouvelle arrivée.':'Une création directe attend sa résolution dans Nouvelle palette.'}</p>{creation.request.receiptId&&<button disabled={busy} onClick={()=>void sendCreation(creation)}>Vérifier la réception de palette</button>}</section>}
  {intentions.map(intent=><section className="form-section" key={intent.request.idempotencyKey}><p>{intent.kind==="RECEIPT_CREATE"?"Ouverture de réception":intent.kind==="RECEIPT_CHECK"?"Contrôle de palette":"Clôture de réception"} à vérifier</p><button disabled={busy} onClick={()=>void sendDocument(intent)}>Reprendre cette confirmation</button></section>)}
  {siteId&&<>
   <section className="form-section"><h3>Documents de réception</h3><p>{total} document(s), page {page}. Les documents fermés gardent leurs palettes encore au quai.</p><ul>{documents.map(value=><li key={value.id}><button type="button" disabled={frozen} onClick={()=>void open(value.id)}>{value.code} — {value.externalReference??'Sans référence externe'} — {value.status==='OPEN'?'Ouverte':'Fermée'} — {value.waitingCount} palette(s) à ranger</button></li>)}</ul><button disabled={frozen||page===1} onClick={()=>setPage(value=>value-1)}>Page précédente</button><button disabled={frozen||page*50>=total} onClick={()=>setPage(value=>value+1)}>Page suivante</button></section>
   {canReceive&&contextScope&&<details className="form-section"><summary>Ouvrir une réception</summary><form onSubmit={event=>void createDocument(event)}><fieldset disabled={frozen}><label className="field"><span>Référence externe (facultative)</span><input value={reference} maxLength={120} onChange={event=>setReference(event.target.value)}/></label><label className="field"><span>Système source</span><input required minLength={1} maxLength={60} value={sourceSystem} onChange={event=>setSourceSystem(event.target.value)}/></label><label className="field"><span>Motif d'ouverture</span><input required minLength={3} maxLength={240} value={reason} onChange={event=>setReason(event.target.value)}/></label><button>Confirmer l'ouverture de réception</button></fieldset></form></details>}
   {capabilities.canManageRacks&&<details className="form-section"><summary>Créer une position de quai</summary><form onSubmit={event=>void createPosition(event)}><fieldset disabled={frozen}><label className="field"><span>Zone du quai</span><select required value={zoneId} onChange={event=>setZoneId(event.target.value)}><option value="">Choisir la zone</option>{installation.sites.find(site=>site.id===siteId)?.zones.map(zone=><option key={zone.id} value={zone.id}>{zone.code} — {zone.name}</option>)}</select></label><label className="field"><span>Code de position (1 à 12 lettres/chiffres)</span><input required pattern="[A-Z][A-Z0-9]{0,11}" value={positionCode} onChange={event=>setPositionCode(event.target.value.toUpperCase())}/></label><label className="field"><span>Nom du quai</span><input required minLength={3} maxLength={120} value={positionLabel} onChange={event=>setPositionLabel(event.target.value)}/></label><label><input type="checkbox" checked={ground} onChange={event=>setGround(event.target.checked)}/>Je déclare cette position au sol</label><label className="field"><span>Charge maximale (kg, obligatoire hors sol)</span><input type="number" min="0.001" step="0.001" required={!ground} value={capacity} onChange={event=>setCapacity(event.target.value)}/></label><label className="field"><span>Hauteur limitée (mm, facultative)</span><input type="number" min="1" value={ceiling} onChange={event=>setCeiling(event.target.value)}/></label><label className="field"><span>Motif de création du quai</span><input required minLength={3} maxLength={240} value={positionReason} onChange={event=>setPositionReason(event.target.value)}/></label><button>Confirmer la position de quai</button></fieldset></form></details>}
   {document&&<section className="form-section"><h3>{document.code} — {document.status==='OPEN'?'Ouverte':'Fermée'}</h3><p>{document.palletCount} palette(s), {document.waitingCount} encore à ranger. Limite : 500 palettes par document.</p>
    <ul>{document.pallets.map(pallet=><li key={pallet.id}><strong>{pallet.code}</strong> — {stateLabels[pallet.receiptState]} — {pallet.currentLocationCode??'Position temporaire suivie par mission'}<p>{pallet.productSummary} · Poids brut {pallet.grossWeightKg??'inconnu'} {pallet.grossWeightKg?'kg':''} · Hauteur {pallet.heightMm??'inconnue'} {pallet.heightMm?'mm':''}</p>
     {canReceive&&pallet.locationKind==='RECEIVING_DOCK'&&<button disabled={frozen} onClick={()=>prepareCheck(pallet)}>Contrôler {pallet.code}</button>}
     {capabilities.canPrintFirstPalletLabel&&<button disabled={frozen} onClick={()=>setLabelCode(pallet.code)}>Étiquette de {pallet.code}</button>}
     {capabilities.canMovePallet&&pallet.receiptState==='READY_FOR_PUTAWAY'&&onMovePallet&&<button disabled={frozen} onClick={()=>onMovePallet(pallet.code)}>Ranger {pallet.code}</button>}</li>)}</ul>
    {checkCode&&<form ref={checkRef} onSubmit={event=>void check(event)}><fieldset disabled={frozen}><legend>Mesures vérifiées de {checkCode}</legend><label className="field"><span>Poids brut mesuré (kg)</span><DecimalInput required value={weight} onValue={setWeight}/></label><label className="field"><span>Hauteur mesurée (mm)</span><input required type="number" min="1" max="100000" value={height} onChange={event=>setHeight(event.target.value)}/></label><label className="field"><span>Motif du contrôle</span><input required minLength={3} maxLength={240} value={checkReason} onChange={event=>setCheckReason(event.target.value)}/></label><button>Confirmer les mesures de la palette</button></fieldset></form>}
    {document.status==='OPEN'&&canReceive&&contextScope&&<form onSubmit={event=>void receive(event)}><fieldset disabled={frozen||Boolean(creation)}><legend>Recevoir une palette au quai</legend><label className="field"><span>Position réelle du quai</span><select required value={locationCode} onChange={event=>setLocationCode(event.target.value)}><option value="">Choisir un quai libre</option>{positions.filter(value=>!value.palletCode&&value.status==='AVAILABLE').map(value=><option key={value.id} value={value.code}>{value.code} — {value.label}</option>)}</select></label><p>Poids et hauteur peuvent rester vides seulement si les limites du quai permettent ce stockage en attente. Le contrôle est obligatoire avant rangement.</p><PalletCompositionFields value={composition} onChange={setComposition} disabled={frozen}/><button>Confirmer l'arrivée de cette palette</button></fieldset></form>}
    {document.status==='OPEN'&&capabilities.canCorrectPallet&&<div><label className="field"><span>Motif de clôture</span><input disabled={frozen} minLength={3} maxLength={240} value={closeReason} onChange={event=>setCloseReason(event.target.value)}/></label><button disabled={frozen||closeReason.trim().length<3} onClick={()=>void close()}>Clôturer les arrivées de ce document</button></div>}
   </section>}
   {labelCode&&capabilities.canPrintFirstPalletLabel&&<div ref={labelRef}>
    {status&&<p role="status" className="form-message success">{status}</p>}
    <ReceptionLabelActions key={labelCode} palletCode={labelCode} onProtectionChange={onLabelProtection}
      {...(selectedLabel?.receiptState==="WAITING_CHECK" && canReceive ? {
        placement:"WAITING_CHECK" as const, onCheck:()=>{setStatus("");prepareCheck(selectedLabel);}
      }:{})}
      {...(selectedLabel?.receiptState==="READY_FOR_PUTAWAY" && capabilities.canMovePallet && onMovePallet ? {
        placement:"READY_FOR_PUTAWAY" as const, onMove:onMovePallet
      }:{})}
      onNext={()=>{setLabelCode(null);setStatus("");}}/>
   </div>}
  </>}
 </section>;
}
type intentPath=`/${string}`;
