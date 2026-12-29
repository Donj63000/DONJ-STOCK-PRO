/**
 * Je présente le même diagnostic sur la carte, le scanner et le choix d'une destination.
 * Une allée dégagée ne donne pas le droit de manipuler un rack en maintenance.
 * Le serveur recontrôle toujours le mouvement réel lors de la confirmation.
 */
import type { RackMapLocation } from "@rack-stock-pro/contracts";

const statusLabels: Record<RackMapLocation["status"], string> = {
  AVAILABLE: "Disponible",
  OCCUPIED: "Occupé",
  RESERVED: "Réservé",
  BLOCKED: "Bloqué",
  MAINTENANCE: "Maintenance",
  DISABLED: "Désactivé",
};

/** Le statut reste visible en toutes lettres, même sans les couleurs de la carte. */
export function formatLocationStatus(status: RackMapLocation["status"]): string {
  return statusLabels[status];
}

/** Je précise si la restriction touche la travée entière ou uniquement la case. */
export function locationRestriction(location: RackMapLocation): string | null {
  const rackRestricted = location.rackStatus !== "AVAILABLE" && location.rackStatus !== "OCCUPIED";
  const status = rackRestricted ? location.rackStatus : location.status;
  if (status === "AVAILABLE" || status === "OCCUPIED") return null;
  const reason = status === "MAINTENANCE" ? "en maintenance" : formatLocationStatus(status).toLowerCase();
  return `${rackRestricted ? "Rack" : "Emplacement"} ${reason}`;
}

/** L'ancien serveur ne détaille pas le passage et peut annoncer une case vide accessible malgré son état. */
export function isReachable(location: RackMapLocation): boolean {
  return !locationRestriction(location) && location.isAccessible && location.isPathClear !== false
    && location.blockedByPalletCodes.length === 0;
}

/** Je signale séparément l'état et les palettes devant la cible, y compris si elle est vide. */
export function formatLocationAccessibility(location: RackMapLocation): string {
  const restriction = locationRestriction(location);
  const obstacles = location.blockedByPalletCodes;
  if (obstacles.length) {
    return `${restriction ? restriction + ". " : ""}Passage bloqué par ${obstacles.join(", ")}`;
  }
  if (restriction) return restriction;
  if (location.isPathClear === false) return "Passage bloqué";
  return location.isAccessible ? "Passage dégagé" : "Non accessible avec le mode ou l’état actuel du rack";
}

/** La palette prise par le cariste ne sera plus devant la cible au moment du rangement.
 * Je laisse le serveur vérifier ce cas lors du déplacement dans la même travée. */
export function destinationIssue(location: RackMapLocation, movingPalletCode: string | null): string | null {
  const restriction = locationRestriction(location);
  if (restriction) return restriction;
  if (location.pallet || location.status !== "AVAILABLE") return "Emplacement occupé";
  const obstacles = location.blockedByPalletCodes;
  if (obstacles.length === 1 && obstacles[0] === movingPalletCode) return null;
  return isReachable(location) ? null : formatLocationAccessibility(location);
}
