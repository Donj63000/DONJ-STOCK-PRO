/**
 * Je rends une adresse de rack lisible au premier regard sur un poste ou un téléphone.
 * Le code complet reste visible : cette présentation ne remplace ni l'identité ni le contrôle serveur.
 * Je n'interprète jamais N1 comme le sol et je ne déduis aucune accessibilité d'une adresse.
 */
import type { ReactElement } from "react";
import { parseScannedCode } from "@rack-stock-pro/domain";

interface LocationAddressProps {
  code: string | null | undefined;
  label?: string;
  compact?: boolean;
}

/** Le code seul ne donne ni le mode de chargement ni la longueur de la file.
 * P01 reste ici une adresse, même lorsqu'un autre écran connaît le sens du rack. */
export function LocationAddress({ code, label, compact = false }: LocationAddressProps): ReactElement {
  const parsed = parseScannedCode(code).parsedCode;
  const address = parsed?.kind === "LOCATION" ? parsed : null;
  return <div className={`location-address${compact ? " location-address-compact" : ""}`}>
    {label && <span className="location-address-label">{label}</span>}
    <span className="location-address-code">{code || "Sans emplacement"}</span>
    {address && <span className="location-address-landmarks">
      <span>Site <strong>{address.siteCode}</strong> · Zone <strong>{address.zoneCode}</strong></span>
      <span>Allée <strong>{address.aisle}</strong> · Travée <strong>{String(address.bay).padStart(2, "0")}</strong></span>
      <span>Niveau <strong>{address.level}</strong> · Profondeur <strong>{String(address.depth).padStart(2, "0")}</strong></span>
    </span>}
  </div>;
}
