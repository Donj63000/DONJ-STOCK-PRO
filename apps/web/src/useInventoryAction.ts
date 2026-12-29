/** Je garde l'intention avant envoi ; après une panne, seule une action explicite vérifie puis reprend le même UUID. */
import { useCallback, useEffect, useRef, useState } from "react";
import { apiRequest, ApiClientError } from "./apiClient";
import { loadStockMutationIntent, saveStockMutationIntent, removeStockMutationIntent, type StoredStockMutationIntent } from "./stockMutationIntent";
import { useNavigationProtectionReporter } from "./uiCapabilities";
export function useInventoryAction(scope: string | undefined) {
  const [intent, setIntent] = useState<StoredStockMutationIntent<"WORKFLOW"> | null>(null), [ready, setReady] = useState(false), [busy, setBusy] = useState(false), [error, setError] = useState("");
  const [rejected, setRejected] = useState(false);
  const currentScope = useRef(scope), mounted = useRef(true), report = useNavigationProtectionReporter();
  // Entre deux pressions rapides, IndexedDB peut encore enregistrer le premier
  // geste. Je réserve le poste avant cette attente, en plus du verrou serveur.
  const saving = useRef(false);
  currentScope.current = scope;
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  useEffect(() => { let active = true; setReady(false); setIntent(null); setRejected(false);
    if (!scope) { setError("Impossible : l'identité de l'installation et de l'opérateur est nécessaire pour conserver les confirmations."); return; }
    // Au changement d'identité, j'efface l'alerte précédente. Seule la lecture du nouveau contexte peut réactiver les confirmations.
    setError("");
    loadStockMutationIntent(`${scope}:inventory`, "WORKFLOW").then(value => { if (active) { setIntent(value); setReady(true); } }).catch(failure => { if (active) setError(message(failure)); }); return () => { active = false; };
  }, [scope]);
  useEffect(() => { report({ pending: busy, uncertain: Boolean(intent) }); return () => report(null); }, [busy, intent, report]);
  async function send<T>(saved: StoredStockMutationIntent<"WORKFLOW">, recover: boolean): Promise<T | null> {
    const actorScope = scope; if (!actorScope) return null;
    if (!/^\/(?:inventory\/sessions(?:\/[1-9]\d*\/(?:observations|close))?|anomalies(?:\/[1-9]\d*\/(?:assign|decide))?)$/u.test(saved.request.path)) { setError("Impossible : la confirmation locale doit être rapprochée par le responsable."); return null; }
    setBusy(true); setRejected(false); setError("");
    let posting = false;
    try {
      const found = recover ? await apiRequest<T | null>(`/inventory/intents/${saved.request.idempotencyKey}`) : null;
      if (!mounted.current || currentScope.current !== actorScope) return null;
      // Un refus de consultation ne prouve jamais que le premier POST a échoué.
      // Seul le refus du POST courant peut autoriser l'acquittement d'une demande non exécutée.
      posting = found === null;
      const result = found ?? await apiRequest<T>(saved.request.path as `/${string}`, { method: "POST", body: JSON.stringify(saved.request.body) });
      await removeStockMutationIntent(`${actorScope}:inventory`, "WORKFLOW", saved.request.idempotencyKey);
      if (mounted.current && currentScope.current === actorScope) setIntent(null);
      if (typeof result === "object" && result !== null && "abandoned" in result && result.abandoned === true) return null;
      return result;
    } catch (failure) {
      if (mounted.current && currentScope.current === actorScope) {
        setError(message(failure));
        setRejected(posting && failure instanceof ApiClientError && failure.status >= 400 && failure.status < 500 && ![408, 429].includes(failure.status) && !failure.code?.endsWith("INTENT_CONFLICT"));
      }
      return null;
    } finally { if (mounted.current && currentScope.current === actorScope) setBusy(false); }
  }
  async function run<T>(path: `/${string}`, body: Record<string, unknown>): Promise<T | null> {
    if (!scope || !ready || busy || intent || saving.current) return null;
    const idempotencyKey = crypto.randomUUID(), saved: StoredStockMutationIntent<"WORKFLOW"> = { scope: `${scope}:inventory`, kind: "WORKFLOW", entityCode: path, request: { idempotencyKey, path, body: { ...body, idempotencyKey } } };
    saving.current = true;
    setBusy(true);
    try {
      await saveStockMutationIntent(saved);
      if (!mounted.current || currentScope.current !== scope) return null;
      setIntent(saved);
      return await send<T>(saved, false);
    } catch (failure) {
      if (mounted.current && currentScope.current === scope) setError(message(failure));
      return null;
    } finally {
      saving.current = false;
      if (mounted.current && currentScope.current === scope) setBusy(false);
    }
  }
  const abandonRejected = useCallback(async () => {
    if (!scope || !intent || busy || !rejected) return false;
    setBusy(true);
    try {
      const result = await apiRequest<{ state: "ABANDONED"|"COMMITTED" }>(`/inventory/intents/${intent.request.idempotencyKey}/abandon`, { method: "POST", body: "{}" });
      await removeStockMutationIntent(`${scope}:inventory`, "WORKFLOW", intent.request.idempotencyKey);
      if (mounted.current && currentScope.current === scope) {
        setIntent(null); setRejected(false);
        setError(result.state === "COMMITTED" ? "La confirmation avait déjà été appliquée. Son résultat a été retrouvé, sans nouvelle opération." : "");
      }
      return true;
    } catch (failure) { if (mounted.current && currentScope.current === scope) setError(message(failure)); return false; }
    finally { if (mounted.current && currentScope.current === scope) setBusy(false); }
  }, [scope, intent, busy, rejected]);
  return { run, resume: <T,>() => intent && !busy ? send<T>(intent, true) : Promise.resolve(null), abandonRejected, intent, ready, busy, error, rejected };
}
function message(error: unknown): string { return error instanceof Error ? error.message : "Impossible : le résultat doit être vérifié avec la même intention."; }
