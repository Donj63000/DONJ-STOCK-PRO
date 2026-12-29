/**
 * Commentaire pedagogique :
 * Ce fichier concerne les contrats API partages entre backend et frontend.
 * Le fichier garde une responsabilite limitee pour que le projet reste maintenable.
 * Je commente ce code pour rendre l intention lisible et eviter les modifications futures dangereuses.
 * Les commentaires expliquent l intention metier sans changer le comportement du code.
 */
export type MovementTypeDto =
  | "CREATE"
  | "PUTAWAY"
  | "MOVE"
  | "TRANSFER_DISPATCH"
  | "TRANSFER_RECEIVE"
  | "TRANSFER_MISSING"
  | "RESERVE"
  | "RELEASE"
  | "PICK"
  | "RESTACK"
  | "LOAD"
  | "SHIP"
  | "BLOCK"
  | "UNBLOCK"
  | "QUARANTINE"
  | "DAMAGE"
  | "CORRECTION"
  | "INVENTORY_CONFIRM"
  | "INVENTORY_MISMATCH"
  | "ARCHIVE";

export interface MovementSummary {
  id: string;
  type: MovementTypeDto;
  palletCode: string;
  fromLocationCode: string | null;
  toLocationCode: string | null;
  actorUsername: string | null;
  reason: string | null;
  createdAt: string;
}

export interface MovePalletRequest {
  /** Je confirme l'état réellement présenté à l'opérateur, pas une lecture refaite après son accord. */
  expectedVersion: number;
  expectedSourceLocationCode: string | null;
  toLocationCode: string;
  reason?: string;
  idempotencyKey?: string;
}

export interface MovePalletResponse {
  movementId: string;
  palletId: string;
  palletCode: string;
  fromLocationId: string | null;
  fromLocationCode: string | null;
  toLocationId: string;
  toLocationCode: string;
}
