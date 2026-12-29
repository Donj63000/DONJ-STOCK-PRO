/**
 * Commentaire pedagogique :
 * Ce fichier concerne les contrats API partages entre backend et frontend.
 * Le fichier garde une responsabilite limitee pour que le projet reste maintenable.
 * Je commente ce code pour rendre l intention lisible et eviter les modifications futures dangereuses.
 * Les commentaires expliquent l intention metier sans changer le comportement du code.
 */
export interface AuditLogSummary {
  id: string;
  eventType: string;
  actorUsername: string | null;
  entityType: string;
  entityId: string;
  requestId: string | null;
  createdAt: string;
}
