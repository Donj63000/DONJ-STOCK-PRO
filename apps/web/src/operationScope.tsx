/**
 * Je fais choisir le site de travail sans confondre cette préférence avec un droit d'accès.
 * Le serveur revalide ces identifiants et refuse les anciens appels ambigus.
 */
import { useEffect, useRef, useState } from "react";
import type { ReactElement } from "react";
import type { InstallationSiteDto, OperationScopeInput } from "@rack-stock-pro/contracts";
import { getInstallation } from "./installationApi";
import { useProvidedInstallation } from "./rackMapContext";

/** Je charge les sites actifs sans créer de données ni envoyer de mouvement à la reconnexion. */
export function useOperationSites(): InstallationSiteDto[] {
  const provided = useProvidedInstallation();
  const [sites, setSites] = useState<InstallationSiteDto[]>([]);
  useEffect(() => {
    if (provided) return;
    let current = true;
    void Promise.resolve().then(() => getInstallation()).then(value => { if (current && Array.isArray(value.sites)) setSites(value.sites); })
      .catch(() => { /* L'action reste revalidée et refusée côté serveur si sa portée ne peut pas être résolue. */ });
    return () => { current = false; };
  }, [provided]);
  return provided?.sites ?? sites;
}

/** Le changement de site retire la zone précédente ; deux zones homonymes ne deviennent jamais interchangeables. */
export function OperationScopeFields({ value, onChange, sites, allowAll = false, disabled = false }: {
  value: OperationScopeInput;
  onChange: (scope: OperationScopeInput) => void;
  sites: InstallationSiteDto[];
  allowAll?: boolean;
  disabled?: boolean;
}): ReactElement {
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;
  useEffect(() => {
    if (!allowAll && !value.siteId && sites.length === 1) onChangeRef.current({ siteId: sites[0]!.id });
  }, [allowAll, sites, value.siteId]);
  const selected = sites.find(site => site.id === value.siteId);
  return <div className="field-grid" aria-label="Périmètre de l'opération">
    <label className="field"><span>Site de travail</span><select aria-label="Site de travail" disabled={disabled} value={value.siteId ?? ""}
      onChange={event => onChange(event.target.value ? { siteId: event.target.value } : {})}>
      <option value="">{allowAll ? "Tous les sites — consultation globale" : "Choisir un site"}</option>
      {sites.map(site => <option key={site.id} value={site.id}>{site.code} — {site.name}</option>)}
    </select></label>
    {selected && <label className="field"><span>Zone de travail</span><select aria-label="Zone de travail" disabled={disabled} value={value.zoneId ?? ""}
      onChange={event => onChange({ siteId: selected.id, ...(event.target.value ? { zoneId: event.target.value } : {}) })}>
      <option value="">Toutes les zones de ce site</option>
      {selected.zones.map(zone => <option key={zone.id} value={zone.id}>{zone.code} — {zone.name}</option>)}
    </select></label>}
    {!sites.length && <p className="ui-help">Sites non chargés. Le serveur accepte un ancien appel sans choix seulement si un unique site actif existe.</p>}
  </div>;
}
