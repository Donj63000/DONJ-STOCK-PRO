/**
 * Commentaire pedagogique :
 * Ce fichier concerne l interface utilisateur React utilisee sur PC et mobile.
 * Le fichier garde une responsabilite limitee pour que le projet reste maintenable.
 * Je commente ce code pour rendre l intention lisible et eviter les modifications futures dangereuses.
 * Les commentaires expliquent l intention metier sans changer le comportement du code.
 */
export interface FutureArea {
  title: string;
  description: string;
}

export const futureAreas: FutureArea[] = [
  {
    title: "Scan",
    description: "Flux mobile avec scan palette et scan emplacement, plus saisie manuelle de secours.",
  },
  {
    title: "Carte 2D",
    description: "Vue operationnelle des allees, travees, niveaux, profondeurs et statuts.",
  },
  {
    title: "Palettes",
    description: "Recherche et consultation des palettes, de leur statut et de leur historique.",
  },
  {
    title: "Emplacements",
    description: "Consultation des adresses physiques, disponibilites et restrictions de stockage.",
  },
];
