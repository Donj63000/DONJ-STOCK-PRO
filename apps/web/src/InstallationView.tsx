/**
 * Je guide le premier administrateur pour définir son entreprise, ses sites et ses zones.
 * Rien n'est prérempli avec les données d'un autre client et chaque action est validée par le serveur.
 */
import { useEffect, useId, useState, type FormEvent, type ReactElement } from "react";
import { Building2, MapPinned, Warehouse } from "lucide-react";
import type { InstallationDto } from "@rack-stock-pro/contracts";
import { createInstallationSite, createInstallationZone, getInstallation, updateInstallation } from "./installationApi";
import type { NavigationProtection, UiCapabilities } from "./uiCapabilities";

interface InstallationViewProps {
  onSaved?: (installation: InstallationDto) => void;
  onNavigate?: (view: "catalogue" | "rack-editor" | "add-pallet" | "scan") => void;
  capabilities?: Partial<UiCapabilities>;
  onNavigationProtectionChange?: (protection: NavigationProtection | null) => void;
}

export function InstallationView({onSaved,onNavigate,capabilities,onNavigationProtectionChange}:InstallationViewProps):ReactElement {
  // Les raccourcis ne soumettent aucun formulaire et restent propres à cette instance de l'écran.
  const companyId = useId();
  const siteIdAnchor = useId();
  const zoneIdAnchor = useId();
  const siteCodeHelpId = useId();
  const zoneCodeHelpId = useId();
  const [installation,setInstallation]=useState<InstallationDto|null>(null);
  const [companyName,setCompanyName]=useState("");
  const [siteId,setSiteId]=useState("");
  const [error,setError]=useState<string|null>(null);
  const [pending,setPending]=useState(false);
  const [message,setMessage]=useState<string|null>(null);
  const canManage = capabilities?.canManageInstallation === true;
  const zoneCount = installation?.sites.reduce((total,site)=>total+site.zones.length,0) ?? 0;
  useEffect(()=>{onNavigationProtectionChange?.({pending,uncertain:false});return()=>onNavigationProtectionChange?.(null);},[onNavigationProtectionChange,pending]);
  useEffect(()=>{
    let current=true;
    void getInstallation().then(value=>{if(current){setInstallation(value);setCompanyName(value.companyName??"");}}).catch(reason=>{if(current)setError(readError(reason));});
    return ()=>{current=false;};
  },[]);

  /** Je confirme uniquement ce que le serveur a enregistré et je conserve la saisie en cas de conflit. */
  async function save(action:()=>Promise<InstallationDto>,successMessage:string):Promise<InstallationDto|null> {
    if (!canManage || pending) return null;
    setPending(true); setError(null); setMessage(null);
    try { const value=await action(); setInstallation(value);onSaved?.(value);setMessage(successMessage); return value; }
    catch(reason){setError(readError(reason));return null;} finally {setPending(false);}
  }
  function addPlace(event:FormEvent<HTMLFormElement>,kind:"site"|"zone"):void {
    event.preventDefault(); const form=event.currentTarget; const data=new FormData(form);
    const code=data.get("code"); const name=data.get("name");
    const body={code:typeof code==="string"?code:"",name:typeof name==="string"?name:""};
    const knownSiteIds = new Set(installation?.sites.map(site => site.id) ?? []);
    // Je conserve la saisie après un conflit pour permettre une correction sans tout retaper.
    void save(()=>kind==="site"?createInstallationSite(body):createInstallationZone(siteId,body),kind==="site"?"Site créé. Vous pouvez maintenant lui ajouter une zone.":"Zone créée. Vous pouvez poursuivre la configuration des catalogues et des racks.").then(saved=>{
      if (!saved) return;
      // Je vide uniquement les champs confirmés, afin de conserver le site choisi dans le formulaire de zone.
      form.querySelectorAll<HTMLInputElement>('input[name="code"], input[name="name"]').forEach(field => { field.value = ""; });
      if (kind !== "site") return;
      const newSites = saved.sites.filter(site => !knownSiteIds.has(site.id));
      // Je prépare la zone seulement si la réponse prouve un unique site correspondant au code envoyé.
      if (newSites.length === 1 && newSites[0]?.code === body.code.trim().toUpperCase()) setSiteId(newSites[0].id);
    });
  }

  return <section className="workspace installation-view" aria-labelledby="installation-title">
    <header className="workspace-header ui-page-header"><h2 id="installation-title">Configurer mon entreprise</h2>
    <p>Définissez votre entreprise et ses lieux de stockage, puis créez vos catalogues et vos racks.</p>
    </header>
    {error&&<p className="ui-message error form-error" role="alert">{error}</p>}
    {message&&<p className="ui-message success" role="status">{message}</p>}
    {!canManage&&<p className="ui-message info">La configuration de l’entreprise est réservée à un administrateur.</p>}
    {!installation&&!error&&<p role="status">Chargement de la configuration…</p>}
    {installation&&<>
      <ol className="installation-progress ui-step-guide" aria-label="Progression de la configuration">
        <li><button type="button" disabled={pending || !canManage} aria-controls={companyId} onClick={() => document.getElementById(companyId)?.focus()}><Building2 aria-hidden="true" size={20} /><strong>Entreprise</strong>
          <span>{installation.companyName ? "Nom enregistré" : "Nom à renseigner"}</span></button></li>
        <li><button type="button" disabled={pending || !canManage} aria-controls={siteIdAnchor} onClick={() => document.getElementById(siteIdAnchor)?.focus()}><Warehouse aria-hidden="true" size={20} /><strong>Sites</strong>
          <span>{installation.sites.length > 1 ? installation.sites.length + " sites enregistrés" : installation.sites.length ? "1 site enregistré" : "Premier site à créer"}</span></button></li>
        <li><button type="button" disabled={pending || !canManage} aria-controls={zoneIdAnchor} onClick={() => document.getElementById(zoneIdAnchor)?.focus()}><MapPinned aria-hidden="true" size={20} /><strong>Zones</strong>
          <span>{zoneCount > 1 ? zoneCount + " zones enregistrées" : zoneCount ? "1 zone enregistrée" : "Première zone à créer"}</span></button></li>
      </ol>
      {installation.companyName && zoneCount > 0 && capabilities?.canManageCatalogue && onNavigate &&
        <section className="installation-handoff" aria-label="Suite de la configuration">
          <div><strong>Vos lieux de stockage sont enregistrés</strong>
            <p>Vérifiez l’unité, le support et le produit à utiliser pour la première palette.</p>
          </div>
          <button type="button" className="primary-button" disabled={pending} onClick={() => onNavigate("catalogue")}>
            Continuer vers les catalogues
          </button>
        </section>}
      <fieldset className="ui-form-fieldset" disabled={pending||!canManage}>
      <form className="installation-card ui-panel" onSubmit={event=>{event.preventDefault();void save(()=>updateInstallation({companyName,expectedVersion:installation.version}),"Entreprise enregistrée.");}}>
        <h3>1. Entreprise</h3>
        <label>Nom de l'entreprise<input id={companyId} value={companyName} maxLength={160} required onChange={event=>setCompanyName(event.target.value)}/></label>
        <button className="primary-button" type="submit" disabled={pending}>{pending?"Enregistrement...":"Enregistrer l'entreprise"}</button>
      </form>
      <div className="installation-grid">
        <form className="installation-card ui-panel" onSubmit={event=>addPlace(event,"site")}>
          <h3>2. Ajouter un site</h3>
          <label>Code du site<input name="code" id={siteIdAnchor} maxLength={20} pattern="[A-Za-z0-9]+" aria-describedby={siteCodeHelpId} title="1 à 20 lettres sans accent ou chiffres, sans espace ni tiret. Exemple : DEPOTNORD." required/></label>
          <p id={siteCodeHelpId} className="ui-help">1 à 20 lettres sans accent ou chiffres, sans espace ni tiret. Exemple : DEPOTNORD.</p>
          <label>Nom du site<input name="name" maxLength={160} required/></label>
          <button className="primary-button" type="submit" disabled={pending}>Créer le site</button>
        </form>
        <form className="installation-card ui-panel" onSubmit={event=>addPlace(event,"zone")}>
          <h3>3. Ajouter une zone</h3>
          <label>Site de la zone<select id={zoneIdAnchor} value={siteId} required onChange={event=>setSiteId(event.target.value)}><option value="">Choisir un site</option>{installation.sites.map(site=><option key={site.id} value={site.id}>{site.code} — {site.name}</option>)}</select></label>
          <label>Code de la zone<input name="code" maxLength={20} pattern="[A-Za-z0-9]+" aria-describedby={zoneCodeHelpId} title="1 à 20 lettres sans accent ou chiffres, sans espace ni tiret. Exemple : STOCK2." required/></label>
          <p id={zoneCodeHelpId} className="ui-help">1 à 20 lettres sans accent ou chiffres, sans espace ni tiret. Exemple : STOCK2.</p>
          <label>Nom de la zone<input name="name" maxLength={160} required/></label>
          <button className="primary-button" type="submit" disabled={pending||!siteId}>Créer la zone</button>
        </form>
      </div>
      </fieldset>
      <section className="installation-card ui-panel"><h3>Lieux configurés</h3>
        {installation.sites.length===0?<p className="ui-empty-state">Aucun site. Créez votre premier site pour ajouter des racks.</p>:installation.sites.map(site=><div key={site.id}><h4>{site.code} — {site.name}</h4>{site.zones.length?<ul className="ui-list">{site.zones.map(zone=><li className="ui-list-item" key={zone.id}>{zone.code} — {zone.name}</li>)}</ul>:<p className="ui-help">Aucune zone dans ce site.</p>}</div>)}
      </section>
      {onNavigate&&<section className="installation-next-steps ui-panel" aria-label="Poursuivre la mise en service"><h3>Après les lieux de stockage</h3><p>Créez vos unités, supports et produits, puis les racks mesurés sur le terrain.</p><div className="ui-actions">
        {capabilities?.canManageCatalogue&&<button className="secondary-button" type="button" disabled={pending} onClick={()=>onNavigate("catalogue")}>Configurer les catalogues</button>}
        {capabilities?.canManageRacks&&<button className="secondary-button" type="button" disabled={pending} onClick={()=>onNavigate("rack-editor")}>Configurer les racks</button>}
        {capabilities?.canCreatePallet&&<button className="secondary-button" type="button" disabled={pending} onClick={()=>onNavigate("add-pallet")}>Préparer une première palette</button>}
      </div></section>}
    </>}
  </section>;
}
function readError(error:unknown):string { return error instanceof Error?error.message:"La configuration n'a pas pu être enregistrée."; }
