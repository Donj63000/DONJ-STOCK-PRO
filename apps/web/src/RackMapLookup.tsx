/**
 * Je localise un code complet dans toute la zone sans charger les autres
 * secteurs. Seule la position courante lue sur le serveur permet de choisir
 * la travée d'une palette. Ce raccourci ne déclenche aucun mouvement.
 */
import { useEffect, useRef, useState, type ReactElement } from "react";
import { parseScannedCode } from "@rack-stock-pro/domain";
import { getPalletDetails } from "./apiClient";
import type { RackMapTarget } from "./RackMapView";
import type { RackMapContext } from "./rackMapContext";

/** Le parent renouvelle le composant quand la zone ou la saisie change. */
export function RackMapLookup({ query, context, onFound }: {
  query: string;
  context: RackMapContext;
  onFound: (target: RackMapTarget) => void;
}): ReactElement | null {
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const active = useRef(true);
  useEffect(() => {
    active.current = true;
    return () => { active.current = false; };
  }, []);
  const code = parseScannedCode(query).parsedCode;
  if (!code || code.kind === "POSITION") return null;

  /** Une réponse tardive ne doit pas rouvrir le site que l'opérateur a quitté. */
  async function locate(): Promise<void> {
    if (!code || busy) return;
    setBusy(true);
    setMessage("");
    try {
      const palletCode = code.kind === "PALLET" ? code.code : undefined;
      const address = palletCode
        ? parseScannedCode((await getPalletDetails(palletCode)).currentLocationCode).parsedCode
        : code;
      if (!active.current) return;
      if (address?.kind !== "LOCATION" && address?.kind !== "RACK") {
        setMessage("Cette palette n’a pas d’emplacement en rack. Consultez sa fiche dans le stock.");
      } else if (address.siteCode !== context.siteCode || address.zoneCode !== context.zoneCode) {
        setMessage("Cette adresse se trouve dans une autre zone. Vérifiez le site et la zone choisis.");
      } else {
        onFound(address.kind === "RACK" ? { rackCode: address.code }
          : { locationCode: address.code, ...(palletCode ? { palletCode } : {}) });
      }
    } catch {
      if (active.current) setMessage("Impossible de localiser cette palette. Vérifiez le code et la connexion.");
    } finally {
      if (active.current) setBusy(false);
    }
  }

  return <div>
    <button className="secondary-button" type="button" disabled={busy} onClick={() => void locate()}>
      {busy ? "Localisation…" : "Localiser dans toute la zone"}
    </button>
    {message && <p className="form-message error" role="alert">{message}</p>}
  </div>;
}
