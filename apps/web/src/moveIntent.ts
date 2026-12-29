/** Je conserve la confirmation exacte d'un déplacement, y compris sa palette source, pour rendre les reprises réseau sûres. */
import { ApiClientError } from "./apiClient";

export interface PendingMoveIntent {
  readonly palletCode: string;
  readonly sourceLocationCode: string | null;
  readonly sourceVersion: number;
  readonly toLocationCode: string;
  readonly reason: string | null;
  readonly idempotencyKey: string;
}

/** Un refus métier connu termine la demande ; le timeout HTTP 408 et les pannes peuvent masquer une écriture déjà enregistrée. */
export function isMoveResultUncertain(error: unknown): boolean {
  return !(error instanceof ApiClientError && error.status >= 400 && error.status < 500 && error.status !== 408);
}
