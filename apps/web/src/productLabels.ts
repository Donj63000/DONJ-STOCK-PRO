/** J'affiche les mêmes états en français dans la liste, la fiche et les impacts qualité. */
import type { MovementTypeDto, PalletCharacteristicReferenceDto, PalletStatusDto } from "@rack-stock-pro/contracts";

export const qualityLabels = { OK: "Conforme", BLOCKED: "Bloqué", QUARANTINE: "Quarantaine", DAMAGED: "Abîmé" } as const;

export const palletStatusLabels: Record<PalletStatusDto, string> = {
  CREATED: "Créée",
  IN_STOCK: "En stock",
  RESERVED: "Réservée",
  PICKING: "Préparation",
  IN_TRANSIT:"En transit entre sites",
  LOADED: "Chargée",
  SHIPPED: "Expédiée",
  BLOCKED: "Bloquée",
  QUARANTINE: "Quarantaine",
  DAMAGED: "Abîmée",
  MISSING: "Manquante",
  ARCHIVED: "Archivée",
};

export const movementTypeLabels: Record<MovementTypeDto, string> = {
  CREATE: "Création",
  PUTAWAY: "Mise en stock",
  TRANSFER_MISSING:"Palette non reçue",
  RESERVE:"Réservation",
  RELEASE:"Fin de réservation",
  TRANSFER_DISPATCH:"Départ en transfert",
  TRANSFER_RECEIVE:"Réception de transfert",
  MOVE: "Déplacement",
  PICK: "Préparation",
  RESTACK: "Remise en rack",
  LOAD: "Chargement",
  SHIP: "Expédition",
  BLOCK: "Blocage",
  UNBLOCK: "Déblocage",
  QUARANTINE: "Quarantaine",
  DAMAGE: "Avarie",
  CORRECTION: "Correction",
  INVENTORY_CONFIRM: "Inventaire confirmé",
  INVENTORY_MISMATCH: "Écart d’inventaire",
  ARCHIVE: "Archivage",
};

export function formatPalletCharacteristics(
  characteristics: readonly PalletCharacteristicReferenceDto[] | null | undefined,
): string {
  if (!characteristics || characteristics.length === 0) {
    return "Aucune caracteristique";
  }

  return characteristics.map(formatPalletCharacteristic).join(", ");
}

export function formatPalletCharacteristic(characteristic: PalletCharacteristicReferenceDto): string {
  return characteristic.archivedAt ? `${characteristic.label} (archivee)` : characteristic.label;
}
