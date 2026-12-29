/**
 * Je compare l'encombrement du support aux dimensions utiles de la case.
 * La largeur et la profondeur gardent leur sens physique : je ne tourne jamais
 * une palette implicitement pour faire accepter une position trop petite.
 */
export interface PalletFootprint {
  widthMm: number | null;
  depthMm: number | null;
}

export type PalletFootprintCompatibility =
  | "COMPATIBLE"
  | "SUPPORT_DIMENSIONS_UNKNOWN"
  | "LOCATION_DIMENSIONS_UNKNOWN"
  | "SUPPORT_TOO_WIDE"
  | "SUPPORT_TOO_DEEP";

/** Je refuse une mesure inconnue ou invalide avant de comparer les deux axes. */
export function inspectPalletFootprint(support: PalletFootprint, location: PalletFootprint): PalletFootprintCompatibility {
  if (!isKnownDimension(support.widthMm) || !isKnownDimension(support.depthMm)) return "SUPPORT_DIMENSIONS_UNKNOWN";
  if (!isKnownDimension(location.widthMm) || !isKnownDimension(location.depthMm)) return "LOCATION_DIMENSIONS_UNKNOWN";
  if (support.widthMm > location.widthMm) return "SUPPORT_TOO_WIDE";
  if (support.depthMm > location.depthMm) return "SUPPORT_TOO_DEEP";
  return "COMPATIBLE";
}

/** Je fournis le même résultat simple aux filtres et aux contrôles métier. */
export function isPalletFootprintCompatible(support: PalletFootprint, location: PalletFootprint): boolean {
  return inspectPalletFootprint(support, location) === "COMPATIBLE";
}

/** Une dimension physique exploitable est un nombre entier strictement positif en millimètres. */
function isKnownDimension(value: number | null): value is number {
  return value !== null && Number.isSafeInteger(value) && value > 0;
}
