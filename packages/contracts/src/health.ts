/**
 * Commentaire pedagogique :
 * Ce fichier concerne les contrats API partages entre backend et frontend.
 * Le fichier garde une responsabilite limitee pour que le projet reste maintenable.
 * Je commente ce code pour rendre l intention lisible et eviter les modifications futures dangereuses.
 * Les commentaires expliquent l intention metier sans changer le comportement du code.
 */
export type HealthStatus = "ok" | "degraded";

export interface HealthResponse {
  service: string;
  status: HealthStatus;
  timestamp: string;
}

export interface DatabaseHealthResponse extends HealthResponse {
  database: {
    configured: boolean;
    reachable: boolean;
    latencyMs?: number;
    message?: string;
  };
}

export function createHealthResponse(service: string, status: HealthStatus = "ok"): HealthResponse {
  return {
    service,
    status,
    timestamp: new Date().toISOString(),
  };
}
