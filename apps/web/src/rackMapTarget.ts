/**
 * Commentaire pedagogique :
 * Ce fichier concerne l interface utilisateur React utilisee sur PC et mobile.
 * Le fichier garde une responsabilite limitee pour que le projet reste maintenable.
 * Je commente ce code car la carte 2D/3D doit rester une projection visuelle, jamais la verite metier.
 * Les commentaires expliquent l intention metier sans changer le comportement du code.
 */
import type { RackMapTarget } from "./RackMapView";

export interface RackMapTargetPallet {
  readonly code: string;
  readonly currentLocationCode: string | null;
  readonly aisle?: RackMapTarget["aisle"] | null;
  readonly bay?: number | null;
  readonly level?: number | null;
  readonly depth?: number | null;
}

export function buildRackMapTargetFromPallet(pallet: RackMapTargetPallet): RackMapTarget | null {
  if (!pallet.currentLocationCode) {
    return null;
  }

  const target: RackMapTarget = {
    palletCode: pallet.code,
    locationCode: pallet.currentLocationCode,
  };

  if (pallet.aisle) {
    target.aisle = pallet.aisle;
  }

  if (pallet.bay !== null && pallet.bay !== undefined) {
    target.bay = pallet.bay;
  }

  if (pallet.level !== null && pallet.level !== undefined) {
    target.level = pallet.level;
  }

  if (pallet.depth !== null && pallet.depth !== undefined) {
    target.depth = pallet.depth;
  }

  return target;
}
