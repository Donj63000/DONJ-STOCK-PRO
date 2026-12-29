/** Je sauvegarde la confirmation avant le réseau. Une coupure garde la même
 * demande sur ce poste. Deux clics ou un changement de compte ne doivent
 * jamais engendrer deux départs. */
import { useEffect, useRef, useState } from "react";
import { ApiClientError, apiRequest } from "./apiClient";
import { loadStockMutationIntent, removeStockMutationIntent, saveStockMutationIntent, type StoredStockMutationIntent } from "./stockMutationIntent";
import { useNavigationProtectionReporter } from "./uiCapabilities";

type Intent = StoredStockMutationIntent<"WORKFLOW">;
const workflows = {
  outbounds: { name: "commande", path: /^\/outbound-orders(?:\/policy|\/[1-9][0-9]*(?:\/(?:allocate|approve|depart|cancel)|\/allocations\/[1-9][0-9]*\/(?:prepare|load)))?$/u },
  transfers: { name: "transfert", path: /^\/transfers(?:\/[1-9][0-9]*\/(dispatch|receive|check|report-missing|cancel|acknowledge-exception))?$/u },
};

/** Un contenu local altéré ne doit pas devenir une requête vers une autre
 * route ou une confirmation au nom du prochain opérateur de ce poste. */
function valid(value: Intent, scope: string | undefined, routes: RegExp): boolean {
  const request = value?.request;
  return !!scope && value.scope === scope && value.kind === "WORKFLOW" && !!request &&
    typeof request.path === "string" && routes.test(request.path) &&
    !!request.body && typeof request.body === "object" && !Array.isArray(request.body) &&
    request.body.idempotencyKey === request.idempotencyKey &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu.test(request.idempotencyKey);
}

/** Je distingue un échec d'envoi d'un échec de relecture après succès.
 * Seul un refus définitif ou une preuve de réussite libère la confirmation. */
export function useWorkflowAction<T>(workflow: keyof typeof workflows, contextScope: string | undefined, onResolved: (result: T) => Promise<void>) {
  const config = workflows[workflow];
  const scope = contextScope ? `${contextScope}:${workflow}` : undefined;
  const report = useNavigationProtectionReporter();
  const current = useRef(scope);
  current.current = scope;
  const gate = useRef<string | null>(null);
  const [pending, setPending] = useState<Intent | null>(null);
  const [busy, setBusy] = useState(false);
  const [ready, setReady] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let active = true;
    setReady(false);
    setPending(null);
    setError(null);
    setBusy(false);
    if (!scope) { setReady(true); return; }
    void loadStockMutationIntent(scope, "WORKFLOW").then(value => {
      if (!active) return;
      if (value && !valid(value, scope, config.path)) {
        throw new Error(`La confirmation locale de ${config.name} est invalide. Conservez sa preuve et faites vérifier le poste.`);
      }
      setPending(value);
      setReady(true);
    }).catch(cause => {
      if (active) setError(cause instanceof Error ? cause.message : "Vérification des confirmations impossible.");
    });
    return () => { active = false; };
  }, [scope, config]);
  useEffect(() => {
    report({ pending: busy, uncertain: pending !== null });
    return () => report(null);
  }, [busy, pending, report]);

  /** Le verrou synchrone précède le premier await et donc aussi le rendu
   * React qui grise le bouton. Un rejeu ne crée jamais de nouvelle clé. */
  async function send(intent: Intent, first: boolean): Promise<void> {
    if (!scope || scope !== current.current || gate.current === scope || !ready || !valid(intent, scope, config.path)) return;
    gate.current = scope;
    setBusy(true);
    setError(null);
    const { path, body, idempotencyKey } = intent.request;
    try {
      if (first) {
        await saveStockMutationIntent(intent);
        if (scope !== current.current) return;
        setPending(intent);
      }
      let result: T;
      try {
        result = await apiRequest<T>(path as `/${string}`, { method: "POST", body: JSON.stringify(body) });
      } catch (failure) {
        if (scope === current.current && failure instanceof ApiClientError &&
            [400, 404, 409].includes(failure.status) && failure.code !== "IDEMPOTENCY_KEY_CONFLICT") {
          await removeStockMutationIntent(scope, "WORKFLOW", idempotencyKey);
          if (scope === current.current) setPending(null);
        }
        throw failure;
      }
      if (scope !== current.current) return;
      await removeStockMutationIntent(scope, "WORKFLOW", idempotencyKey);
      if (scope !== current.current) return;
      setPending(null);
      try {
        await onResolved(result);
      } catch {
        if (scope === current.current) setError("Action enregistrée. Actualisez la fiche pour voir le résultat avant de poursuivre.");
      }
    } catch (failure) {
      if (scope === current.current) setError(failure instanceof Error ? failure.message : "La confirmation n'a pas pu être vérifiée. Conservez sa preuve.");
    } finally {
      if (gate.current === scope) gate.current = null;
      if (scope === current.current) setBusy(false);
    }
  }

  async function confirm(path: `/${string}`, body: Record<string, unknown>, entityCode: string): Promise<void> {
    if (!scope || pending || busy || !ready || gate.current === scope) return;
    if (!config.path.test(path)) { setError("Chemin de confirmation invalide."); return; }
    const idempotencyKey = crypto.randomUUID();
    await send({ scope, kind: "WORKFLOW", entityCode, request: { path, body: { ...body, idempotencyKey }, idempotencyKey } }, true);
  }
  return { pending, busy, ready, error, setError, confirm, retry: () => pending ? send(pending, false) : Promise.resolve(), frozen: busy || pending !== null || !ready };
}
