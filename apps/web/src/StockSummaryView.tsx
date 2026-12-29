/**
 * Je rends chaque quantité vérifiable depuis ses palettes, avec les unités séparées et un site explicite.
 * Une panne efface les chiffres confirmables : elle ne devient jamais un stock nul. Les décisions restent dans leurs écrans métier.
 */
import { formatMeasure } from "./formatMeasure";
import { palletStatusLabels } from "./productLabels";
import { useEffect, useMemo, useRef, useState, type ReactElement } from "react";
import { Bell, Boxes, ChevronRight, CircleCheck, Info, MapPin, Package, RefreshCw, ShieldAlert, X } from "lucide-react";
import type { OperationScopeInput, StockAlert, StockAlertPreferences, StockAlertsResponse, StockSummaryGroup, StockSummaryLines, StockSummaryMetric, StockSummaryQuery, StockSummaryResponse } from "@rack-stock-pro/contracts";
import { OperationScopeFields, useOperationSites } from "./operationScope";
import { ProductSelector } from "./ProductSelector";
import * as api from "./stockSummaryApi";
import "./styles/operations.css";
const METRICS:Record<StockSummaryMetric,string>={physical:"Présent physiquement",available:"Disponible immédiatement",preparation:"Préparation physique nécessaire",reserved:"Réservé",blocked:"Bloqué",reservedBlocked:"Dont réservé et bloqué",awaiting:"Attente réception hors réservé/bloqué",temporary:"Sorti temporairement",transit:"En transit entre sites",unknown:"Présence inconnue",expired:"Date dépassée",expiring:"Date proche"};
interface Detail{group:Pick<StockSummaryGroup,"productId"|"unitId"|"siteId"|"productReference"|"unitLabel">;metric:StockSummaryMetric;}
const mainMetrics = ["available", "physical", "reserved", "blocked"] as const;
const extraMetrics = ["preparation", "reservedBlocked", "awaiting", "temporary", "transit", "unknown", "expired", "expiring"] as const;

/** Un groupe reste indivisible. J'affiche les quantités décimales du serveur
 * telles quelles, sans additionner des sites, des unités ou des états qui se recoupent. */
function SummaryCard({ group, open }: { group: StockSummaryGroup; open: (group: Detail["group"], metric: StockSummaryMetric) => void }): ReactElement {
  const site = group.siteName ?? "Site inconnu";
  // Le repère signale les quantités non nulles sans recalculer la disponibilité.
  // Par exemple, le cariste retrouve immédiatement les unités à préparer.
  const relevant = extraMetrics.filter(metric => /[1-9]/u.test(group[metric]));
  const others = extraMetrics.filter(metric => !relevant.includes(metric));
  /** Tous les chiffres, y compris les zéros, ouvrent les mêmes justificatifs. */
  function metricButton(metric: StockSummaryMetric) {
    return <div key={metric} className={`quantity-cell quantity-${metric}`}>
      <span>{METRICS[metric]}</span>
      <button type="button" className="quantity-open"
        aria-label={`${METRICS[metric]} ${group.productReference} ${site}`}
        aria-description={`${formatMeasure(group[metric])} ${group.unitLabel}. Ouvrir les palettes concernées.`}
        onClick={() => open(group,metric)}>
        <strong>{formatMeasure(group[metric])} <small>{group.unitLabel}</small></strong>
        <ChevronRight size={15} aria-hidden="true" />
      </button>
    </div>;
  }
  return <article className="quantity-card">
    <header>
      <div><Package size={19} aria-hidden="true"/><h2>{group.productReference} <span>— {group.productName}</span></h2></div>
      <span><MapPin size={15} aria-hidden="true"/>{group.siteName ?? "Site d'origine inconnu"}</span>
    </header>
    <div className="quantity-grid">{mainMetrics.map(metricButton)}</div>
    {relevant.length>0&&<div className="quantity-hints">{relevant.map(metricButton)}</div>}
    {others.length>0&&<details>
      <summary>Voir les autres états et dates</summary>
      <div className="quantity-grid">{others.map(metricButton)}</div>
    </details>}
  </article>;
}

/** Le périmètre et les alertes restent visibles au-dessus des quantités.
 * La méthode de calcul est consultable sans repousser les premières palettes. */
export function StockSummaryView({canManage=false,onOpenPallet,onOpenMission,onOpenAnomaly,onOpenInventory,onOpenTransfer}:{canManage?:boolean;onOpenPallet?:(code:string)=>void;onOpenMission?:(code:string)=>void;onOpenAnomaly?:(id:string)=>void;onOpenInventory?:(id:string)=>void;onOpenTransfer?:(id:string)=>void}):ReactElement{
 const alertsPanel=useRef<HTMLElement>(null), detailPanel=useRef<HTMLElement>(null);
 const sites=useOperationSites(),[scope,setScope]=useState<OperationScopeInput>({}),[productId,setProductId]=useState(""),[page,setPage]=useState(1),[alertPage,setAlertPage]=useState(1),[revision,setRevision]=useState(0);
 const [summary,setSummary]=useState<StockSummaryResponse|null>(null),[alerts,setAlerts]=useState<StockAlertsResponse|null>(null),[preferences,setPreferences]=useState<StockAlertPreferences|null>(null),[error,setError]=useState<string|null>(null),[busy,setBusy]=useState(false);
 const [detail,setDetail]=useState<Detail|null>(null),[detailPage,setDetailPage]=useState(1),[lines,setLines]=useState<StockSummaryLines|null>(null),[detailError,setDetailError]=useState<string|null>(null);
 const query=useMemo<StockSummaryQuery>(()=>({...scope,scopeMode:scope.siteId?"SITE":"ALL_SITES",...(productId?{productId}:{}),page,pageSize:20}),[scope,productId,page]);
 /** Chaque changement de portée invalide les anciennes réponses ; aucune réponse lente ne remplace la sélection récente. */
 useEffect(()=>{let current=true;setSummary(null);setAlerts(null);setError(null);setBusy(true);
  void Promise.all([api.getStockSummary(query),api.getStockAlerts({...query,page:alertPage}),api.getStockAlertPreferences()]).then(([next,nextAlerts,prefs])=>{
   if(!Array.isArray(next.items)||!Array.isArray(nextAlerts.items))throw new Error("Le calcul reçu est invalide.");
   if(current){setSummary(next);setAlerts(nextAlerts);setPreferences(prefs);}
  }).catch((failure:unknown)=>{if(current)setError(message(failure));}).finally(()=>{if(current)setBusy(false);});return()=>{current=false;};
 },[query,alertPage,revision]);
 useEffect(()=>{setDetail(null);setLines(null);},[scope,productId]);
 // Le justificatif est commun aux vingt groupes. Le focus accompagne aussi
 // un lecteur qui l'ouvre à partir de la dernière ligne de la page.
 useEffect(()=>{if(detail)detailPanel.current?.focus();},[detail]);
 useEffect(()=>{if(!detail)return;let current=true;setLines(null);setDetailError(null);
  void api.getStockSummaryLines({...query,productId:detail.group.productId,unitId:detail.group.unitId,groupSiteId:detail.group.siteId??"UNKNOWN",metric:detail.metric,page:detailPage}).then(value=>{if(!Array.isArray(value.items))throw new Error("Les palettes reçues sont invalides.");if(current)setLines(value);}).catch((failure:unknown)=>{if(current)setDetailError(message(failure));});return()=>{current=false;};
 },[query,detail,detailPage,revision]);
 function open(group:Detail["group"],metric:StockSummaryMetric){setDetail({group,metric});setDetailPage(1);}
 function openAlert(alert:StockAlert){if(alert.transferId){onOpenTransfer?.(alert.transferId);return;}if(alert.anomalyId){onOpenAnomaly?.(alert.anomalyId);return;}if(alert.inventorySessionId){onOpenInventory?.(alert.inventorySessionId);return;}if(alert.missionCode){onOpenMission?.(alert.missionCode);return;}if(alert.productId&&alert.unitId&&alert.metric)open({productId:alert.productId,productReference:alert.productReference??"Produit",unitId:alert.unitId,unitLabel:alert.unitLabel??"",siteId:alert.siteId},alert.metric);}
 async function save(){if(!preferences)return;setBusy(true);setError(null);try{await api.saveStockAlertPreferences(preferences);setRevision(value=>value+1);}catch(failure){setError(message(failure));setBusy(false);}}
 return <section className="stock-page ops-summary" aria-label="Synthèse du stock">
  <div className="quantity-filters">
    <OperationScopeFields value={scope} sites={sites} allowAll onChange={value=>{setScope(value);setPage(1);setAlertPage(1);}} />
    <ProductSelector label="Produit de la synthèse" value={productId} optional onChange={value=>{setProductId(value);setPage(1);setAlertPage(1);}} />
    <button className="secondary-button" type="button" aria-label="Actualiser les quantités" disabled={busy} onClick={()=>setRevision(value=>value+1)}><RefreshCw size={17} aria-hidden="true"/>Actualiser</button>
  </div>
  {busy&&<p role="status">Calcul serveur en cours…</p>}{error&&<p role="alert">{error} Aucune quantité n'est confirmée.</p>}
  {summary&&alerts&&<><div className="quantity-meta">
    <span><Boxes size={18} aria-hidden="true"/><strong>{summary.total} groupe(s)</strong> · {new Date(summary.calculatedAt).toLocaleString("fr-FR")}</span>
    {summary.inventoryCoverage==="UNAVAILABLE"&&<span className="quantity-inventory"><Info size={15} aria-hidden="true"/>Hors alertes d’inventaire</span>}
    <button type="button" className="quantity-alert-link" data-urgent={alerts.total>0} onClick={()=>alertsPanel.current?.focus()}>
     <Bell size={17} aria-hidden="true"/>{alerts.total} {alerts.total>1?"alertes":"alerte"}<ChevronRight size={16} aria-hidden="true"/>
    </button>
   </div>
   {summary.unknownContentPalletCount>0&&<p role="status">{summary.unknownContentPalletCount} palette(s) sans contenu connu. La quantité commerciale reste inconnue.</p>}
  </>}
  {detail&&<aside ref={detailPanel} tabIndex={-1} className="summary-panel quantity-proof" aria-label="Justificatifs de quantité"><h2>{METRICS[detail.metric]} — {detail.group.productReference}</h2>
   <p>Le détail est recalculé à l'ouverture. Un mouvement concurrent peut faire évoluer le résultat depuis la synthèse.</p>
   <button className="secondary-button" type="button" onClick={()=>setDetail(null)}><X size={16} aria-hidden="true"/>Fermer les justificatifs</button>{detailError&&<p role="alert">{detailError}</p>}
   {!lines&&!detailError&&<p role="status">Lecture des palettes…</p>}{lines&&<><ul>{lines.items.map(line=><li key={line.palletCode}><button type="button" disabled={!onOpenPallet} onClick={()=>onOpenPallet?.(line.palletCode)}>{line.palletCode}</button> — {formatMeasure(line.quantity)} {line.unitLabel} — {line.locationCode??"Hors emplacement courant"} — {palletStatusLabels[line.status as keyof typeof palletStatusLabels] ?? "État à vérifier"}</li>)}</ul><Pagination label="Palettes" page={detailPage} total={lines.total} size={lines.pageSize} change={setDetailPage}/></>}
  </aside>}
  {summary&&<>
   {summary.items.length===0?<p>Aucun contenu dans ce périmètre.</p>:summary.items.map(group=><SummaryCard key={`${group.productId}:${group.unitId}:${group.siteId??"UNKNOWN"}`} group={group} open={open}/>)}
   <Pagination label="Groupes" page={page} total={summary.total} size={summary.pageSize} change={setPage}/>
   <details className="quantity-notes"><summary>Comment lire les quantités ?</summary>
     <p>Chaque groupe correspond à un produit, une unité et un site. Cliquez sur un chiffre pour retrouver les palettes concernées.</p>
     <p>Le stock présent comprend le disponible, la préparation, les réservations, les blocages et l’attente de réception. Une palette à la fois réservée et bloquée compte une seule fois dans le total physique.</p>
     <p>Les sorties temporaires, le transit et les présences inconnues restent séparés. Les dates déclenchent des alertes. Le serveur vérifie chaque sortie.</p>
   </details>
  </>}
  {alerts&&<section className="quantity-alerts" ref={alertsPanel} tabIndex={-1} aria-label="Actions urgentes"><h2><ShieldAlert size={20} aria-hidden="true"/>Actions urgentes</h2>
   <p className="quantity-coverage"><Info size={16} aria-hidden="true"/>{summary?.inventoryCoverage==="UNAVAILABLE"?"Alertes d'inventaire : calcul indisponible tant que le module d'inventaire n'est pas raccordé.":"Alertes d'inventaire raccordées."}</p>
   {alerts.items.length===0?<p className="quantity-coverage"><CircleCheck size={17} aria-hidden="true"/>Aucune alerte selon vos règles courantes.</p>:<ul>{alerts.items.map(alert=><li key={alert.id}><strong>{alert.title}</strong> {alert.productReference} {alert.quantity!==null?`${formatMeasure(alert.quantity)} ${alert.unitLabel??""}`:""} {alert.missionCode}
    <button type="button" disabled={!!alert.missionCode&&!onOpenMission || !!alert.anomalyId&&!onOpenAnomaly || !!alert.inventorySessionId&&!onOpenInventory || !!alert.transferId&&!onOpenTransfer} onClick={()=>openAlert(alert)}>{alert.transferId?"Ouvrir le transfert":alert.anomalyId?"Ouvrir le signalement":alert.inventorySessionId?"Ouvrir l'inventaire":alert.missionCode?"Ouvrir la mission":"Voir les palettes concernées"}</button></li>)}</ul>}
   {(alerts.total>alerts.pageSize||alertPage>1)&&<Pagination label="Alertes" page={alertPage} total={alerts.total} size={alerts.pageSize} change={setAlertPage}/>}
  </section>}
  {canManage&&preferences&&<details><summary>Préférences des alertes</summary><label>Dates proches dans les <input aria-label="Fenêtre des dates proches" type="number" min={0} max={365} value={preferences.expiryDays} onChange={event=>setPreferences({...preferences,expiryDays:Number(event.target.value)})}/> jours</label>
   {([['showDates','Afficher les alertes de dates'],['showBlocked','Afficher le stock bloqué'],['showMissions','Afficher les missions à traiter']]as const).map(([key,label])=><label key={key}><input type="checkbox" checked={preferences[key]} onChange={event=>setPreferences({...preferences,[key]:event.target.checked})}/>{label}</label>)}
   <button type="button" disabled={busy} onClick={()=>void save()}>Enregistrer mes règles d'alerte</button></details>}
 </section>;
}
function Pagination({label,page,total,size,change}:{label:string;page:number;total:number;size:number;change:(page:number)=>void}):ReactElement{return <div className="pagination" aria-label={`Pagination ${label}`}><button type="button" disabled={page===1} onClick={()=>change(page-1)}>{label} précédents</button><span>Page {page} — {total} élément(s)</span><button type="button" disabled={page*size>=total} onClick={()=>change(page+1)}>{label} suivants</button></div>;}
function message(error:unknown):string{return error instanceof Error?error.message:"Calcul du stock indisponible.";}
