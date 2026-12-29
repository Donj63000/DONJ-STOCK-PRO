/**
 * Je sépare la gestion des sessions du comptage terrain. L’opérateur accède
 * au scanner avant la liste, même quand son périmètre contient 10 000 cases.
 */
import { useEffect, useRef, useState, type FormEvent } from "react";
import type { InventorySessionDto, InventoryPositionDto, InventoryObservationDto, OperationScopeInput } from "@rack-stock-pro/contracts";
import { apiRequest } from "./apiClient";
import { OperationScopeFields, useOperationSites } from "./operationScope";
import { useUiCapabilities } from "./uiCapabilities";
import { useInventoryAction } from "./useInventoryAction";
import { InventoryPending } from "./InventoryPending";
import { InventoryCounter } from "./InventoryCounter";

const sessionLabel = { OPEN: "Ouvert", CLOSED: "Clôturé", CANCELLED: "Annulé" };
const scanLabel = { CONFIRMED: "Conforme", MISMATCH: "Écart", EMPTY_UNEXPECTED: "Vide inattendu", PALLET_UNKNOWN: "Palette inconnue" };

type Props = { contextScope: string | undefined; initialSessionId?: string | undefined; onOpenAnomalies: () => void };

/** Un changement de compte ne doit conserver ni l’adresse, ni les notes du précédent. */
export function InventoryView(props: Props) {
  return <InventoryWorkspace key={props.contextScope} {...props} />;
}

/** Chaque lecture tardive reste liée à la session et à la page demandées. */
function InventoryWorkspace({ contextScope, initialSessionId, onOpenAnomalies }: Props) {
  const sites = useOperationSites();
  const capabilities = useUiCapabilities();
  const action = useInventoryAction(contextScope);
  const [scope, setScope] = useState<OperationScopeInput>({});
  const [reason, setReason] = useState("");
  const [sessions, setSessions] = useState<InventorySessionDto[]>([]);
  const [sessionId, setSessionId] = useState(initialSessionId);
  const [session, setSession] = useState<InventorySessionDto | null>(null);
  const [positions, setPositions] = useState<InventoryPositionDto[]>([]);
  const [page, setPage] = useState(1);
  const [positionPage, setPositionPage] = useState(1);
  const [total, setTotal] = useState(0);
  const [revision, setRevision] = useState(0);
  const [selection, setSelection] = useState<{ row: InventoryPositionDto | null; key: number }>({ row: null, key: 0 });
  const [listError, setListError] = useState("");
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const frozen = action.busy || Boolean(action.intent) || !action.ready;
  const canCount = capabilities.canCreatePallet || capabilities.canMovePallet || capabilities.canCorrectPallet;

  useEffect(() => {
    let active = true;
    setListError("");
    void apiRequest<{ items: InventorySessionDto[]; total: number }>(`/inventory/sessions?page=${page}${scope.siteId ? `&siteId=${scope.siteId}` : ""}`)
      .then(value => {
        if (active) { setSessions(value.items); setTotal(value.total); }
      }).catch(failure => { if (active) setListError(readError(failure)); });
    return () => { active = false; };
  }, [scope.siteId, page, revision]);

  useEffect(() => {
    if (!sessionId) return;
    let active = true;
    setError("");
    setPositions([]);
    void Promise.all([
      apiRequest<InventorySessionDto>(`/inventory/sessions/${sessionId}`),
      apiRequest<InventoryPositionDto[]>(`/inventory/sessions/${sessionId}/positions?page=${positionPage}`),
    ]).then(([value, rows]) => {
      if (active) { setSession(value); setPositions(rows); }
    }).catch(failure => { if (active) setError(readError(failure)); });
    return () => { active = false; };
  }, [sessionId, positionPage, revision]);

  /** J’écarte toutes les données du relevé précédent en une seule opération. */
  function selectPosition(row: InventoryPositionDto | null) {
    setSelection(previous => ({ row, key: previous.key + 1 }));
    setMessage("");
  }
  function selectSession(value: InventorySessionDto | null) {
    setSessionId(value?.id); setSession(value); setPositions([]); setPositionPage(1);
    setError(""); setReason(""); selectPosition(null);
  }
  function refresh() { setRevision(previous => previous + 1); }
  async function create(event: FormEvent) {
    event.preventDefault();
    const value = await action.run<InventorySessionDto>("/inventory/sessions", { ...scope, reason });
    if (value) {
      selectSession(value); refresh();
      setMessage("Périmètre enregistré. Scannez la première position.");
    }
  }

  /** Une observation certaine libère la douchette. Une mise à jour des compteurs
   * à elle seule ne supprime jamais un relevé déjà commencé. */
  function observed(result: InventoryObservationDto) {
    selectPosition(null);
    const outcome = result.needsRecount ? "À recompter. Vérifiez de nouveau la position."
      : result.result === "CONFIRMED" ? "Observation conforme conservée. Le stock n'a pas été modifié."
      : "Écart conservé et signalé au responsable. Le stock n'a pas été corrigé.";
    setMessage(`${result.locationCode} · ${outcome}`);
    refresh();
  }
  async function close(status: "CLOSED" | "CANCELLED") {
    if (!session) return;
    const value = await action.run<InventorySessionDto>(`/inventory/sessions/${session.id}/close`, { expectedVersion: session.version, status, reason });
    if (value) {
      selectSession(null); refresh();
      setMessage(`${value.code} · ${sessionLabel[value.status]}. Les observations et les écarts sont conservés.`);
    }
  }
  const problem = sessionId ? error : listError;
  const notice = useRef<HTMLDivElement>(null);
  // Je garde le résultat au-dessus de la nouvelle adresse et le focus dans
  // cette adresse. Le cariste lit la réponse sans réarmer sa douchette.
  useEffect(() => {
    if (message || problem || action.error || action.intent) {
      notice.current?.scrollIntoView?.({ block: "start" });
    }
  }, [message, problem, action.error, action.intent, selection.key]);
  return <section className="panel inventory-workspace" aria-label="Inventaires tournants">
    <h2>Compter le stock physique</h2>
    <div ref={notice} className="inventory-notice">
    <InventoryPending action={action} onResolved={() => {
      selectPosition(null); refresh();
      setMessage("Vérification terminée. Consultez le dernier relevé avant de poursuivre.");
    }} />
    {problem && <div role="alert">{problem} <button type="button" onClick={refresh}>Recharger l’inventaire</button></div>}
    {message && <p role="status" className="inventory-result">{message}</p>}
    </div>
    {!sessionId ? <>
      <p>Choisissez une session ou démarrez un comptage. Un relevé ne déplace et ne corrige aucune palette.</p>
      <OperationScopeFields sites={sites} value={scope} disabled={frozen} onChange={value => {
        setScope(value); setPage(1); setSessions([]); setTotal(0); setReason("");
      }} />
      {capabilities.canCorrectPallet && <form onSubmit={event => void create(event)}>
        <label className="field">Motif de démarrage<textarea value={reason} maxLength={500} disabled={frozen} onChange={event => setReason(event.target.value)} /></label>
        <button type="submit" disabled={frozen || reason.trim().length < 3}>Démarrer un inventaire du périmètre</button>
      </form>}
      <ul className="inventory-list">{sessions.map(item => <li key={item.id}>
        <button type="button" disabled={frozen} onClick={() => selectSession(item)}>
          {item.code} · {sessionLabel[item.status]} · {item.observedCount}/{item.locationCount} positions observées · {item.openAnomalyCount} écarts ouverts
        </button>
      </li>)}</ul>
      {total > 30 && <div className="inventory-actions">
        <button type="button" disabled={frozen || page <= 1} onClick={() => setPage(value => value - 1)}>Inventaires précédents</button>
        <button type="button" disabled={frozen || page * 30 >= total} onClick={() => setPage(value => value + 1)}>Inventaires suivants</button>
      </div>}
    </> : <>
      {!session && !error && <p role="status">Lecture de la session…</p>}
      {session && <section aria-label="Comptage en cours">
        <h3>{session.code} · {sessionLabel[session.status]} · {session.observedCount}/{session.locationCount} positions</h3>
        {canCount && session.status === "OPEN" && <InventoryCounter key={selection.key}
          session={session} positions={positions} selected={selection.row} frozen={frozen || !!error}
          action={action} onRecorded={observed} onEdit={() => setMessage("")} />}
        <details className="inventory-positions">
          <summary>Positions à vérifier · page {positionPage}</summary>
          <ul className="inventory-list">{positions.map(position => <li key={position.locationId}>
            <button type="button" disabled={frozen || !canCount || session.status !== "OPEN"} onClick={() => selectPosition(position)}>
              {position.locationCode} · {position.lastScan ? position.lastScan.needsRecount ? "À recompter" : scanLabel[position.lastScan.result] : "À compter"}
            </button>
          </li>)}</ul>
          <div className="inventory-actions">
            <button type="button" disabled={frozen || positionPage <= 1} onClick={() => setPositionPage(value => value - 1)}>Positions précédentes</button>
            <button type="button" disabled={frozen || positionPage * 50 >= session.locationCount} onClick={() => setPositionPage(value => value + 1)}>Positions suivantes</button>
          </div>
        </details>
        {capabilities.canCorrectPallet && session.status === "OPEN" && <details>
          <summary>Clôturer ou annuler la session</summary>
          <label className="field">Motif de clôture ou d’annulation<textarea value={reason} maxLength={500} disabled={frozen} onChange={event => setReason(event.target.value)} /></label>
          <div className="inventory-actions">
            <button type="button" disabled={frozen || reason.trim().length < 3 || session.observedCount < session.locationCount} onClick={() => void close("CLOSED")}>Clôturer les positions comptées</button>
            <button type="button" disabled={frozen || reason.trim().length < 3} onClick={() => void close("CANCELLED")}>Annuler la session en conservant les observations</button>
          </div>
        </details>}
      </section>}
      <button type="button" disabled={frozen} onClick={() => selectSession(null)}>Retour aux inventaires</button>
    </>}
    <button type="button" disabled={frozen} onClick={onOpenAnomalies}>Voir les écarts et signalements</button>
  </section>;
}
function readError(error: unknown): string { return error instanceof Error ? error.message : "Impossible de lire cet inventaire."; }
