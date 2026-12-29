/**
 * Le scanner et l'écran Déplacer partagent une seule confirmation par installation et par opérateur.
 * Avant tout envoi je conserve le code de la palette et l'UUID, jamais la commande à rejouer.
 * Après fermeture du poste, seule une lecture volontaire de la preuve serveur est possible.
 */
import { useEffect, useRef, useState } from "react";
import { ApiClientError, getMoveProof, movePallet, type MoveProof } from "./apiClient";
import { isMoveResultUncertain, type PendingMoveIntent } from "./moveIntent";
import {
  loadStockMutationIntent, removeStockMutationIntent, saveStockMutationIntent, type StoredStockMutationIntent,
} from "./stockMutationIntent";

type Marker = StoredStockMutationIntent<"MOVE">;
// L'installation admet tout UUID non nul. La route de preuve exige précisément un UUID de mouvement v4.
const installationId = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;
const moveKey = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u;
const storageFailure = "Stockage des déplacements indisponible. Vérifiez ce poste avant de confirmer un mouvement.";

/** Un marqueur local n'est jamais une autorisation. Je refuse les données d'un autre compte ou d'un autre domaine. */
function matchesScope(marker: Marker, scope: string): boolean {
  return marker.scope === scope && marker.kind === "MOVE" && typeof marker.entityCode === "string"
    && marker.entityCode.length > 0 && marker.entityCode.length <= 240
    && typeof marker.request?.idempotencyKey === "string" && moveKey.test(marker.request.idempotencyKey)
    && Object.keys(marker.request).length === 1;
}

/** Une réponse incomplète ou concernant une autre palette ne permet pas d'effacer la trace locale. */
function provesMove(proof: MoveProof, marker: Marker): boolean {
  return proof?.result?.palletCode === marker.entityCode
    && typeof proof.result.movementId === "string" && proof.result.movementId.length > 0
    && typeof proof.result.toLocationCode === "string" && proof.result.toLocationCode.length > 0
    && Number.isSafeInteger(proof.currentVersion) && proof.currentVersion > 0
    && (proof.currentLocationCode === null || (typeof proof.currentLocationCode === "string" && proof.currentLocationCode.length > 0));
}

/** J'empêche une confirmation concurrente pendant l'ouverture du stockage ou la recherche d'une preuve.
 * Une panne de stockage laisse la consultation du stock disponible. */
export function useMoveRecovery(
  scope: string | undefined, enabled: boolean, pending: PendingMoveIntent | null,
  sending: boolean, onProved: () => void,
) {
  const [loaded, setLoaded] = useState<string | null>(null);
  const [marker, setMarker] = useState<Marker | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [status, setStatus] = useState<string | null>(null);
  const [checking, setChecking] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const active = useRef<string | null>(null);
  const busy = useRef(false);

  useEffect(() => {
    setLoaded(null); setMarker(null); setError(null); setStatus(null); setChecking(false);
    if (!enabled) return;
    const [instance, actor, extra] = scope?.split(":") ?? [];
    if (!scope || !instance || !installationId.test(instance) || instance === "00000000-0000-0000-0000-000000000000"
      || !/^[a-zA-Z0-9_-]{1,100}$/u.test(actor ?? "") || extra !== undefined) {
      setError("Installation ou compte non identifié. Le déplacement reste désactivé.");
      return;
    }
    active.current = scope;
    let cancelled = false;
    void loadStockMutationIntent(scope, "MOVE").then(saved => {
      if (cancelled) return;
      if (saved && !matchesScope(saved, scope)) throw new Error(storageFailure);
      setMarker(saved); setLoaded(scope);
    }).catch(() => { if (!cancelled) setError(storageFailure); });
    return () => { cancelled = true; active.current = null; };
  }, [scope, enabled, attempt]);

  const ready = enabled && loaded === scope && !error;
  const canSubmit = ready && !checking && (!marker ||
    (marker.request.idempotencyKey === pending?.idempotencyKey && marker.entityCode === pending.palletCode));

  /** Une panne d'effacement ne doit jamais transformer un succès confirmé en invitation à le rejouer. */
  async function retire(saved: Marker): Promise<void> {
    try {
      await removeStockMutationIntent(saved.scope, "MOVE", saved.request.idempotencyKey);
      if (active.current === saved.scope) setMarker(null);
    } catch {
      if (active.current === saved.scope) setError("Résultat reçu. Impossible de retirer le repère local. Faites vérifier ce poste.");
    }
  }

  /** J'attends l'écriture durable avant le POST. Une réponse réseau perdue conserve exactement le même UUID.
   * Même un refus lors d'un second essai ne prouve pas l'échec du premier envoi. */
  async function send(intent: PendingMoveIntent) {
    if (!canSubmit || !scope || active.current !== scope || busy.current) return null;
    const saved: Marker = { scope, kind: "MOVE", entityCode: intent.palletCode, request: { idempotencyKey: intent.idempotencyKey } };
    if (!matchesScope(saved, scope)) { setError("Identifiant de confirmation invalide. Vérifiez la connexion sécurisée du poste."); return null; }
    busy.current = true;
    setStatus(null);
    try {
      try { await saveStockMutationIntent(saved); }
      catch {
        if (active.current === scope) setError("Envoi suspendu. Vérifiez le stockage ou une confirmation en attente dans une autre fenêtre.");
        return null;
      }
      if (active.current !== scope) {
        if (!marker) await retire(saved);
        return null;
      }
      setMarker(saved);
      try {
        const result = await movePallet(intent.palletCode, {
          expectedVersion: intent.sourceVersion, expectedSourceLocationCode: intent.sourceLocationCode,
          toLocationCode: intent.toLocationCode, ...(intent.reason ? { reason: intent.reason } : {}),
          idempotencyKey: intent.idempotencyKey,
        });
        if (!result?.movementId || result.palletCode !== intent.palletCode || result.toLocationCode !== intent.toLocationCode) {
          throw new Error("La réponse du serveur ne confirme pas ce déplacement. Vérifiez sa preuve.");
        }
        if (active.current === scope) await retire(saved);
        return result;
      } catch (failure) {
        if (!marker && !isMoveResultUncertain(failure)) await retire(saved);
        throw failure;
      }
    } finally { busy.current = false; }
  }

  /** Une erreur 404 peut aussi correspondre à un envoi encore en cours. Aucun nouvel envoi n'est déduit de cette lecture. */
  async function verify(): Promise<void> {
    if (!ready || !marker || active.current !== marker.scope || busy.current || sending) return;
    busy.current = true; setChecking(true); setStatus(null);
    try {
      const proof = await getMoveProof(marker.request.idempotencyKey);
      if (active.current !== marker.scope) return;
      if (!provesMove(proof, marker)) throw new Error("Preuve incomplète");
      await retire(marker);
      if (active.current !== marker.scope) return;
      onProved();
      setStatus(`Déplacement confirmé pour ${proof.result.palletCode} vers ${proof.result.toLocationCode}. Position actuelle : ${proof.currentLocationCode ?? "sans emplacement"} (version ${proof.currentVersion}).`);
    } catch (failure) {
      if (active.current === marker.scope) setStatus(failure instanceof ApiClientError && failure.status === 404
        ? "Aucune preuve disponible pour ce compte. Le résultat reste incertain. Vérifiez à nouveau ou contactez le responsable du stock."
        : "Vérification impossible. La confirmation est conservée. Contrôlez la connexion et les droits du compte.");
    } finally {
      busy.current = false;
      if (active.current === marker.scope) setChecking(false);
    }
  }

  const notice = enabled && !sending && (
    error ? <div className="ui-message error" role="alert">{error} <button type="button" onClick={() => setAttempt(value => value + 1)}>Relire les confirmations</button></div>
      : loaded === scope && (marker || status) ? <section className="form-panel" aria-label="Vérification du déplacement">
        {marker && <>
          <strong>Déplacement à vérifier pour {marker.entityCode}</strong>
          <p>Consultez le résultat enregistré avant tout autre déplacement. Cette vérification ne déplace aucune palette.</p>
          <button type="button" disabled={checking} onClick={() => void verify()}>{checking ? "Vérification…" : "Vérifier le déplacement"}</button>
        </>}
        {status && <p role="status">{status}</p>}
      </section> : null
  );
  return { canSubmit, send, notice };
}
