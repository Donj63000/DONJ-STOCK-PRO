/**
 * Je garde un seul site et une seule zone par carte : chaque zone possède sa propre origine physique.
 * Le contexte préféré facilite la consultation, tandis qu'une adresse complète reste toujours prioritaire.
 */
import { createContext, useContext, useEffect, useMemo, useState, type ReactElement, type ReactNode } from "react";
import type { InstallationDto } from "@rack-stock-pro/contracts";
import { parseScannedCode } from "@rack-stock-pro/domain";
import { getInstallation } from "./installationApi";

export interface RackMapContext { readonly siteCode: string; readonly zoneCode: string; }
interface ContextChoice extends RackMapContext { readonly label: string; }
interface MapPreferences {
  readonly installation: InstallationDto | null;
  readonly preferredContext: RackMapContext | null;
  readonly onContextChange: (context: RackMapContext) => void;
}
const Preferences = createContext<MapPreferences | null>(null);

/** Je réutilise la configuration déjà chargée par le shell pour éviter une lecture par formulaire. */
export function useProvidedInstallation(): InstallationDto | null { return useContext(Preferences)?.installation ?? null; }

/** Je partage uniquement une préférence d'affichage, sans en faire une règle de rangement. */
export function RackMapContextProvider({ children, ...preferences }: MapPreferences & { readonly children: ReactNode }): ReactElement {
  return <Preferences.Provider value={preferences}>{children}</Preferences.Provider>;
}

export function rackMapContextKey(context: RackMapContext): string { return `${context.siteCode}::${context.zoneCode}`; }

/** Je tire le périmètre de l'adresse stable, afin d'éviter toute ambiguïté entre allées homonymes. */
export function readRackMapContext(code: string | null | undefined): RackMapContext | null {
  if (!code) return null;
  const parsed = parseScannedCode(code).parsedCode;
  return parsed && (parsed.kind === "RACK" || parsed.kind === "LOCATION")
    ? { siteCode: parsed.siteCode, zoneCode: parsed.zoneCode } : null;
}

/** Je propose toutes les zones configurées sans jamais juxtaposer leurs coordonnées sur un même canvas. */
export function useRackMapContext(initialContext: RackMapContext | null): {
  context: RackMapContext | null;
  choices: readonly ContextChoice[];
  error: string | null;
  chooseContext: (context: RackMapContext) => void;
} {
  const preferences = useContext(Preferences);
  const [installation, setInstallation] = useState<InstallationDto | null>(null);
  const [context, setContext] = useState<RackMapContext | null>(initialContext ?? preferences?.preferredContext ?? null);
  const [error, setError] = useState<string | null>(null);
  const initialKey = initialContext ? rackMapContextKey(initialContext) : null;
  useEffect(() => {
    if (initialContext) setContext(initialContext);
  }, [initialKey]);
  useEffect(() => {
    // L'application fournit déjà l'installation. Le chargement local sert aux vues utilisées seules.
    if (preferences?.installation || initialContext) return;
    let current = true;
    void getInstallation().then(value => { if (current) setInstallation(value); })
      .catch(() => { if (current) setError("Impossible : les sites et zones de la carte n'ont pas pu être chargés."); });
    return () => { current = false; };
  }, [preferences?.installation, initialKey]);
  const configured = preferences?.installation ?? installation;
  const choices = useMemo<ContextChoice[]>(() => configured?.sites.flatMap(site => site.zones.map(zone => ({
    siteCode: site.code, zoneCode: zone.code, label: `${site.name} (${site.code}) / ${zone.name} (${zone.code})`,
  }))) ?? [], [configured]);
  useEffect(() => {
    if (!configured) return;
    if (initialContext && context && rackMapContextKey(initialContext) === rackMapContextKey(context)) return;
    if (context && choices.some(choice => rackMapContextKey(choice) === rackMapContextKey(context))) return;
    const preferred = preferences?.preferredContext;
    setContext((preferred && choices.find(choice => rackMapContextKey(choice) === rackMapContextKey(preferred))) ??
      (choices.length === 1 ? choices[0] ?? null : null));
  }, [choices, configured, context, initialKey, preferences?.preferredContext]);
  function chooseContext(value: RackMapContext): void {
    setContext(value);
    preferences?.onContextChange(value);
  }
  return { context, choices, error, chooseContext };
}

/** Le choix est explicite lorsque plusieurs zones existent ; je ne choisis pas arbitrairement la première. */
export function RackMapContextSelector({ context, choices, onChange, label = "Site et zone de la carte", compact = false }: {
  readonly context: RackMapContext | null;
  readonly choices: readonly ContextChoice[];
  readonly onChange: (context: RackMapContext) => void;
  readonly label?: string;
  readonly compact?: boolean;
}): ReactElement {
  const selectedKey = context ? rackMapContextKey(context) : "";
  // Sur une carte étroite je montre les deux codes, pour ne jamais tronquer le nom de la zone seule.
  const selectedLabel = choices.find(choice => rackMapContextKey(choice) === selectedKey)?.label;
  return <label className="field"><span>{label}</span><select aria-label={label} title={selectedLabel} value={selectedKey}
    onChange={event => { const choice = choices.find(value => rackMapContextKey(value) === event.target.value); if (choice) onChange(choice); }}>
    <option value="">Choisir un site et une zone</option>
    {context && !choices.some(choice => rackMapContextKey(choice) === selectedKey) && <option value={selectedKey}>{context.siteCode} / {context.zoneCode}</option>}
    {choices.map(choice => <option key={rackMapContextKey(choice)} value={rackMapContextKey(choice)} title={choice.label}>
      {compact && choices.length === 1 ? choice.siteCode + " / " + choice.zoneCode : choice.label}
    </option>)}
  </select></label>;
}
