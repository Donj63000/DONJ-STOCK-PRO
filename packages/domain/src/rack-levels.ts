/**
 * Commentaire pedagogique :
 * Ce fichier concerne les regles metier pures partagees entre backend et frontend.
 * Le fichier garde une responsabilite limitee pour que le projet reste maintenable.
 * Je commente ce code pour rendre l intention lisible et eviter les modifications futures dangereuses.
 * Les commentaires expliquent l intention metier sans changer le comportement du code.
 */
export const groundStorageLevel = 1;

/** Je lis le choix physique enregistre : le premier niveau peut etre sur lisses. */
export function isGroundStorageLevel(isGroundLevel: boolean): boolean {
  return isGroundLevel;
}

/** Je controle toute capacite renseignee, y compris celle d'une position au sol. */
export function doesStorageLocationWeightLimitApply(maxWeightKg: string | null): boolean {
  return maxWeightKg !== null;
}

/** Je conserve la capacite configuree ; aucun numero de niveau ne permet de l'ignorer. */
export function readEffectiveLocationMaxWeightKg(maxWeightKg: string | null): string | null {
  return maxWeightKg;
}
