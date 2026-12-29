/**
 * Je vérifie la carte auprès du serveur même quand le mouvement est fait
 * depuis un autre poste. Seul le dernier secteur demandé peut remplacer
 * l'affichage. Une panne conserve la dernière lecture avec un avertissement.
 */
import { useEffect, useRef, useState } from "react";
import type { RackMapQueryDto, RackMapResponse } from "@rack-stock-pro/contracts";
import { ApiClientError, getRackMap, getRackMapCursor } from "./apiClient";

// Sur une carte visible, seule la lecture légère du curseur est fréquente.
// Une erreur ralentit les tentatives et un ancien serveur sans curseur garde
// une minute entre deux cartes complètes pour ne pas saturer le réseau.
const checkPeriod = 5_000;
const errorPeriod = 30_000;
const fullMapPeriod = 60_000;
const offlineMessage = "Connexion interrompue. La carte sera vérifiée au retour du réseau.";

interface MapReading {
  scope: string;
  data: RackMapResponse | null;
  checkedAt: string | null;
  busy: boolean;
  offline: boolean;
  error: string | null;
}

/** Une autre adresse repart sans données. Je ne laisse jamais les chiffres
 * du site précédent sous le nouveau titre, même avant le premier effet React. */
function initialReading(scope: string): MapReading {
  return { scope, data: null, checkedAt: null, busy: Boolean(scope), offline: false, error: null };
}

/** Les quatre codes d'adresse et le secteur composent le périmètre réseau.
 * La recherche locale, la caméra et la sélection n'en font pas partie. */
export function useRackMapRefresh(query: RackMapQueryDto | null) {
  const scope = query ? JSON.stringify(query) : "";
  const [reading, setReading] = useState(() => initialReading(scope));
  const manual = useRef<(() => void) | null>(null);

  useEffect(() => {
    let current = initialReading(scope);
    setReading(current);
    if (!query) return;
    const address = query;
    let active: AbortController | null = null;
    let timer: number | undefined;
    let online = navigator.onLine;
    let changedDuringRead = false;
    let lastCheck = 0;

    // L'état local appartient à une seule adresse. Un contrôle léger sans
    // changement conserve l'objet de carte et donc la scène 3D existante.
    function publish(patch: Partial<MapReading>): void {
      current = { ...current, ...patch };
      setReading(current);
    }

    // Je ne superpose pas deux requêtes. Après une modification pendant la
    // lecture, une seule nouvelle vérification suffit pour tout le groupe.
    async function read(forceMap = false): Promise<void> {
      if (active || !online || document.hidden) return;
      window.clearTimeout(timer);
      const request = new AbortController();
      active = request;
      const { signal } = request;
      publish({ busy: true });
      try {
        if (!forceMap && current.data?.cursor) {
          const check = await getRackMapCursor(signal);
          if (signal.aborted) return;
          if (check.cursor === current.data.cursor) {
            publish({ checkedAt: check.checkedAt, error: null });
            return;
          }
          publish({ error: "Le stock a changé. Mise à jour en cours." });
        }
        const result = await getRackMap(address, signal);
        if (signal.aborted) return;
        if (!Number.isFinite(Date.parse(result.generatedAt))) {
          throw new Error("La date de la carte est indisponible.");
        }
        // J'écarte toute travée homonyme d'une autre zone, y compris dans les aperçus.
        const locations = result.locations.filter(location =>
          location.siteCode === address.siteCode && location.zoneCode === address.zoneCode);
        publish({ data: { ...result, locations }, checkedAt: result.generatedAt, error: null });
      } catch (error) {
        if (signal.aborted) return;
        // Un refus d'accès ne doit jamais laisser le stock visible depuis
        // une ancienne session sur un poste partagé.
        if (error instanceof ApiClientError && (error.status === 401 || error.status === 403)) {
          publish({ data: null, checkedAt: null, error: "Accès à la carte refusé. Vérifiez votre session." });
        } else {
          publish({ error: error instanceof Error ? error.message : "Impossible de vérifier la carte." });
        }
      } finally {
        if (active === request) {
          active = null;
          lastCheck = Date.now();
          publish({ busy: false });
          // Une carte sans curseur est plus coûteuse à relire sur un ancien serveur.
          const period = current.error ? errorPeriod : current.data?.cursor ? checkPeriod : fullMapPeriod;
          if (online && !document.hidden) {
            timer = window.setTimeout(() => void read(), changedDuringRead ? 250 : period);
          }
          changedDuringRead = false;
        }
      }
    }

    // Une coupure annule aussi la réponse en transit. Elle ne pourra pas
    // faire disparaître l'avertissement après le passage hors connexion.
    function offline(): void {
      online = false;
      window.clearTimeout(timer);
      active?.abort();
      active = null;
      publish({ busy: false, offline: true, error: offlineMessage });
    }
    // Même si le navigateur retrouve le réseau, je garde l'avertissement
    // jusqu'à la confirmation effective par le serveur de l'entreprise.
    function reconnect(): void {
      online = true;
      publish({ offline: false });
      void read();
    }
    // Le signal du poste courant n'emporte aucune donnée de palette.
    function stockChanged(): void {
      if (active) changedDuringRead = true;
      else void read();
    }
    // Un retour d'onglet peut aussi produire un événement de focus. Je
    // regroupe les deux et ne vérifie rien en arrière-plan.
    function visibility(): void {
      if (document.hidden) {
        window.clearTimeout(timer);
        return;
      }
      if (current.data && !current.error && Date.now() - lastCheck > checkPeriod) {
        publish({ error: "Nouvelle vérification en cours." });
      }
      void read();
    }
    // Le retour d'une autre fenêtre visible peut également exiger une relecture.
    function focus(): void {
      if (Date.now() - lastCheck >= 5_000) void read();
    }

    manual.current = () => void read(true);
    window.addEventListener("online", reconnect);
    window.addEventListener("offline", offline);
    window.addEventListener("rackpro:stock-changed", stockChanged);
    window.addEventListener("focus", focus);
    document.addEventListener("visibilitychange", visibility);
    if (online) void read();
    else offline();
    return () => {
      window.clearTimeout(timer);
      active?.abort();
      active = null;
      manual.current = null;
      window.removeEventListener("online", reconnect);
      window.removeEventListener("offline", offline);
      window.removeEventListener("rackpro:stock-changed", stockChanged);
      window.removeEventListener("focus", focus);
      document.removeEventListener("visibilitychange", visibility);
    };
  }, [scope]);

  const visible = reading.scope === scope ? reading : initialReading(scope);
  return {
    ...visible,
    isLoading: !visible.data && visible.busy,
    refresh: () => manual.current?.(),
  };
}
