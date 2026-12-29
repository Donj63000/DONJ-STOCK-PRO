/**
 * Je sépare la file de travail, le signalement manuel et la décision sur
 * une preuve. Un changement de compte ferme la fiche et efface les saisies.
 */
import { useEffect, useRef, useState, type FormEvent } from "react";
import type { InventoryAnomalyDto, InventoryPositionDto } from "@rack-stock-pro/contracts";
import { apiRequest } from "./apiClient";
import { useUiCapabilities } from "./uiCapabilities";
import { useInventoryAction } from "./useInventoryAction";
import { InventoryPending } from "./InventoryPending";
import { AnomalyReview, severityLabels, statusLabels, type Details } from "./AnomalyReview";

export interface AnomalyReportContext { palletCode?: string; locationCode?: string; missionCode?: string }
interface Props {
  contextScope: string | undefined;
  initialContext?: AnomalyReportContext | undefined;
  initialAnomalyId?: string | undefined;
  onRecount: (id: string) => void;
}

export function AnomaliesView(props: Props) {
  return <Workspace key={props.contextScope} {...props} />;
}

/** Les réponses tardives de la page ou de la fiche précédente sont ignorées.
 * Je ne confonds pas une panne de lecture et une liste vide. */
function Workspace({ contextScope, initialContext, initialAnomalyId, onRecount }: Props) {
  const capabilities = useUiCapabilities();
  const action = useInventoryAction(contextScope);
  const frozen = action.busy || Boolean(action.intent) || !action.ready;
  const canReport = capabilities.canCreatePallet || capabilities.canMovePallet || capabilities.canCorrectPallet;
  const [list, setList] = useState<{ items: InventoryAnomalyDto[]; total: number }>();
  const [page, setPage] = useState(1);
  const [status, setStatus] = useState("OPEN");
  const [revision, setRevision] = useState(0);
  const [selectedId, setSelectedId] = useState(initialAnomalyId);
  const [reporting, setReporting] = useState(Boolean(initialContext));
  const [reportContext, setReportContext] = useState(initialContext);
  const [details, setDetails] = useState<Details>();
  const [position, setPosition] = useState<InventoryPositionDto>();
  const [people, setPeople] = useState<Array<{ id: string; displayName: string }>>([]);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const top = useRef<HTMLHeadingElement>(null);

  function refresh() { setRevision(value => value + 1); }
  function saved(value: string) {
    setDetails(undefined); setMessage(value); refresh();
  }
  function open(id?: string, manual = false) {
    setSelectedId(id); setReporting(manual); setReportContext(undefined);
    setDetails(undefined); setError(""); setMessage("");
  }

  useEffect(() => {
    if (action.error || action.intent || message || error || selectedId || reporting) {
      top.current?.scrollIntoView?.({ block: "start" });
    }
  }, [selectedId, reporting, action.error, action.intent, message, error]);

  useEffect(() => {
    let active = true;
    setError(""); setList(undefined); setDetails(undefined); setPosition(undefined);
    async function read() {
      if (reporting) return;
      if (!selectedId) {
        const queue = await apiRequest<{ items: InventoryAnomalyDto[]; total: number }>(
          `/anomalies?page=${page}${status ? `&status=${status}` : ""}`,
        );
        if (active && !queue.items.length && page > 1) setPage(value => value - 1);
        else if (active) setList(queue);
        return;
      }
      const result = await apiRequest<Details>(`/anomalies/${selectedId}`);
      if (!active) return;
      const { sessionId, locationCode } = result.anomaly;
      const [rows, users] = await Promise.all([
        sessionId && locationCode ? apiRequest<InventoryPositionDto[]>(
          `/inventory/sessions/${sessionId}/positions?locationCode=${encodeURIComponent(locationCode)}`,
        ) : [],
        capabilities.canCorrectPallet ? apiRequest<Array<{ id: string; displayName: string }>>("/anomalies/assignees") : [],
      ]);
      if (!active) return;
      setPosition(rows.find(row => row.locationCode === locationCode)); setPeople(users); setDetails(result);
    }
    void read().catch(failure => {
      if (active) setError(failure instanceof Error ? failure.message : "Lecture du signalement impossible.");
    });
    return () => { active = false; };
  }, [page, status, revision, selectedId, reporting, capabilities.canCorrectPallet]);

  return <section className="panel inventory-workspace" aria-label="Signalements et écarts">
    <h2 className="anomaly-top" ref={top}>Traiter les écarts terrain</h2>
    <InventoryPending action={action} onResolved={() => {
      open(); saved("Vérification terminée. Consultez le dernier état du dossier avant de poursuivre.");
    }} />
    {error && <div role="alert">{error} <button type="button" disabled={frozen} onClick={refresh}>Recharger les signalements</button></div>}
    {message && <p role="status" className="inventory-result">{message}</p>}
    {reporting || selectedId ? <>
      <button type="button" disabled={frozen} onClick={() => open()}>Retour aux signalements</button>
      {reporting && canReport && <Report initial={reportContext} action={action} frozen={frozen} onSaved={id => {
        open(id); saved("Signalement conservé. La position et le stock restent inchangés.");
      }} />}
      {selectedId && !details && !error && <p role="status">Lecture du signalement…</p>}
      {details && details.anomaly.id === selectedId && <AnomalyReview key={`${selectedId}-${details.anomaly.version}`}
        details={details} position={position} people={people} frozen={frozen} canDecide={capabilities.canCorrectPallet}
        action={action} onSaved={saved} onRecount={onRecount} />}
    </> : <>
      {canReport && <button type="button" disabled={frozen} onClick={() => open(undefined, true)}>Signaler un problème</button>}
      <label className="field">État des signalements<select value={status} disabled={frozen} onChange={event => {
        setStatus(event.target.value); setPage(1);
      }}>
        <option value="">Tous</option><option value="OPEN">Ouverts</option><option value="IN_PROGRESS">Attribués</option>
        <option value="RESOLVED">Résolus</option><option value="CANCELLED">Annulés</option>
      </select></label>
      {!error && !list && <p role="status">Lecture des signalements…</p>}
      {list && !list.total && <p role="status">Aucun signalement pour ce filtre.</p>}
      <ul className="inventory-list">{list?.items.map(item => <li key={item.id}>
        <button type="button" disabled={frozen} onClick={() => open(item.id)}>
          <strong>{item.code} · {item.title}</strong><br />
          {statusLabels[item.status]} · Gravité {severityLabels[item.severity].toLowerCase()}
          {item.locationCode && ` · ${item.locationCode}`}{item.palletCode && ` · ${item.palletCode}`}
        </button>
      </li>)}</ul>
      {list && list.total > 30 && <div className="inventory-actions">
        <button type="button" disabled={page <= 1 || frozen} onClick={() => setPage(value => value - 1)}>Signalements précédents</button>
        <button type="button" disabled={page * 30 >= list.total || frozen} onClick={() => setPage(value => value + 1)}>Signalements suivants</button>
      </div>}
      {!error && <button type="button" disabled={frozen} onClick={refresh}>Actualiser la liste</button>}
    </>}
  </section>;
}

/** Le contexte d'un scan sert une seule fois. Un nouveau signalement manuel
 * ne doit pas hériter du code de la palette ou de la mission précédente. */
function Report({ initial, action, frozen, onSaved }: {
  initial: AnomalyReportContext | undefined;
  action: ReturnType<typeof useInventoryAction>;
  frozen: boolean;
  onSaved: (id: string) => void;
}) {
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [severity, setSeverity] = useState<InventoryAnomalyDto["severity"]>("MEDIUM");
  const [palletCode, setPalletCode] = useState(initial?.palletCode ?? "");
  const [locationCode, setLocationCode] = useState(initial?.locationCode ?? "");
  const [missionCode, setMissionCode] = useState(initial?.missionCode ?? "");
  async function report(event: FormEvent) {
    event.preventDefault();
    const value = await action.run<InventoryAnomalyDto>("/anomalies", {
      title: title.trim(), description: description.trim(), severity,
      ...(palletCode.trim() ? { palletCode: palletCode.trim() } : {}),
      ...(locationCode.trim() ? { locationCode: locationCode.trim() } : {}),
      ...(missionCode.trim() ? { missionCode: missionCode.trim() } : {}),
    });
    if (value) onSaved(value.id);
  }
  return <form className="inventory-counter" onSubmit={event => void report(event)}>
    <fieldset disabled={frozen}><legend>Signaler un problème</legend>
      <label className="field">Titre du signalement<input required minLength={3} maxLength={160} value={title} onChange={event => setTitle(event.target.value)} /></label>
      <label className="field">Description terrain<textarea required minLength={3} maxLength={2000} value={description} onChange={event => setDescription(event.target.value)} /></label>
      <label className="field">Gravité<select aria-label="Gravité" value={severity} onChange={event => setSeverity(event.target.value as InventoryAnomalyDto["severity"])}>
        {Object.entries(severityLabels).map(([code, label]) => <option key={code} value={code}>{label}</option>)}
      </select></label>
      <div className="inventory-codes">
        <label className="field">Palette connue<input value={palletCode} onChange={event => setPalletCode(event.target.value)} /></label>
        <label className="field">Position connue<input value={locationCode} onChange={event => setLocationCode(event.target.value)} /></label>
        <label className="field">Mission concernée<input value={missionCode} onChange={event => setMissionCode(event.target.value)} /></label>
      </div>
      <p>Décrivez les codes inconnus dans le texte. Le signalement conserve le contexte sans modifier le stock.</p>
      <button className="inventory-confirm" type="submit" disabled={title.trim().length < 3 || description.trim().length < 3}>Confirmer le signalement</button>
    </fieldset>
  </form>;
}
