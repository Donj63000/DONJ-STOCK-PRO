/** Je guide la reprise par ordre de dépendance et je montre toutes les lignes avant la confirmation.
 * Le lot reste consultable après une coupure ; seule sa réponse serveur décide si le stock a été créé. */
import { useEffect, useRef, useState, type ReactElement } from "react";
import type { ActivationEvidenceDto, DataImportJobDto, DataImportKind, InstallationDto } from "@rack-stock-pro/contracts";
import { ApiClientError } from "./apiClient";
import { commitDataImport, getActivationEvidence, getDataImport, listDataImports, previewDataImport } from "./importsApi";
import { UiButton, UiField, UiMessage, UiPanel } from "./ui";
import { useNavigationProtectionReporter, type MainViewKey } from "./uiCapabilities";
const columns: Record<DataImportKind, readonly string[]> = {
  UNIT: ["sourceReference", "label"], SUPPORT: ["sourceReference", "label", "widthMm", "depthMm", "heightMm"], FAMILY: ["sourceReference", "label"], FORMAT: ["sourceReference", "label"], STORAGE_CATEGORY: ["sourceReference", "label"],
  PRODUCT: ["sourceReference", "reference", "name", "unit", "family", "format"],
  OPENING_STOCK: ["sourceReference", "locationCode", "support", "productReference", "quantity", "lotNumber", "expirationDate", "netWeightKg", "grossWeightKg", "heightMm", "storageCategory"],
};
// Je conserve les clés de l'API dans les modèles et les fichiers exportés.
// Les personnes qui font le rapprochement lisent les libellés métier.
const columnNames: Record<string, string> = {
  sourceReference: "Référence source", label: "Libellé", widthMm: "Largeur (mm)", depthMm: "Profondeur (mm)", heightMm: "Hauteur (mm)",
  reference: "Référence produit", name: "Désignation", unit: "Unité", family: "Famille", format: "Format", locationCode: "Position de quai",
  support: "Support", productReference: "Référence produit", quantity: "Quantité", lotNumber: "Lot", expirationDate: "Date limite",
  netWeightKg: "Poids net (kg)", grossWeightKg: "Poids brut (kg)", storageCategory: "Catégorie de stockage",
};
const kindLabels: Record<DataImportKind, string> = { UNIT: "Unités", SUPPORT: "Supports", FAMILY: "Familles (facultatif)", FORMAT: "Formats (facultatif)", STORAGE_CATEGORY: "Catégories de stockage (facultatif)", PRODUCT: "Produits", OPENING_STOCK: "Stock initial au quai" };
export interface ImportViewProps { installation: InstallationDto | null; onNavigate?: (view: MainViewKey) => void; }
export function ImportView({ installation, onNavigate }: ImportViewProps): ReactElement {
  const [kind, setKind] = useState<DataImportKind>("UNIT"), [csv, setCsv] = useState(""), [sourceName, setSourceName] = useState(""), [reason, setReason] = useState(""), [siteId, setSiteId] = useState("");
  const [mapping, setMapping] = useState<Record<string, string>>({}), [job, setJob] = useState<DataImportJobDto | null>(null), [history, setHistory] = useState<DataImportJobDto[]>([]);
  const [busy, setBusy] = useState(false), [uncertain, setUncertain] = useState(false), [message, setMessage] = useState(""), [evidence, setEvidence] = useState<ActivationEvidenceDto | null>(null);
  const reportProtection = useNavigationProtectionReporter();
  const [historyState, setHistoryState] = useState<"loading" | "ready" | "failed">("loading");
  const [reload, setReload] = useState(0);
  const localChanges = useRef(0);
  const response = useRef<HTMLDivElement>(null);
  const report = useRef<HTMLHeadingElement>(null);
  const [errorsOnly, setErrorsOnly] = useState(false);
  // Un fichier déjà repris ne nécessite pas de fausse confirmation. Une
  // seconde source peut en revanche vouloir associer ses propres références.
  const alreadyLinked = job?.status === "READY" && job.rows.length > 0 &&
    job.rows.every(row => row.status === "EXISTING" && row.alreadyLinked);

  // Le résultat se trouve après le formulaire. Je l'amène dans le champ
  // de vision sans masquer le bouton de reprise en cas de réponse perdue.
  useEffect(() => {
    if (busy) return;
    if (message) response.current?.scrollIntoView?.({ block: "start" });
    else if (job) report.current?.scrollIntoView?.({ block: "start" });
  }, [busy, message, job]);

  // L'historique et le premier parcours sont indépendants. Si un aperçu vient
  // d'être confirmé, une ancienne liste ne doit pas le remplacer par sa version précédente.
  useEffect(() => {
    let live = true;
    const generation = localChanges.current;
    setHistoryState("loading");
    void listDataImports().then(jobs => {
      if (!live) return;
      setHistory(current => generation === localChanges.current ? jobs : [
        ...current, ...jobs.filter(job => !current.some(other => other.id === job.id)),
      ].slice(0, 50));
      setHistoryState("ready");
    }).catch(() => { if (live) setHistoryState("failed"); });
    void getActivationEvidence().then(proof => {
      if (live && generation === localChanges.current) setEvidence(proof);
    }).catch(() => undefined);
    return () => { live = false; };
  }, [reload]);

  /** Seul un retour serveur remplace une ligne dans les lots récupérables. */
  function remember(result: DataImportJobDto): void {
    localChanges.current += 1;
    setErrorsOnly(false);
    setJob(result);
    setHistory(previous => [result, ...previous.filter(item => item.id !== result.id)].slice(0, 50));
  }
  useEffect(() => { reportProtection({ pending: busy, uncertain }); return () => reportProtection(null); }, [busy, uncertain, reportProtection]);
  const headers = csvHeaders(csv), locked = busy || uncertain;
  function invalidate(): void { setJob(null); setMessage(""); }
  /** Je borne le fichier avant sa lecture et garde l'ancien lot intact si sa confirmation attend une vérification. */
  async function loadFile(file: File | undefined): Promise<void> {
    if (!file || locked) return;
    // Une lecture refusée ne doit jamais laisser le bouton de confirmation
    // attaché au fichier précédent alors que le nouveau nom est déjà visible.
    invalidate(); setCsv(""); setMapping({});
    if (file.size > 250_000) { setMessage("Le fichier est limité à 250 000 octets. Découpez-le en lots de 200 lignes maximum."); return; }
    setBusy(true);
    try { const content = new TextDecoder("utf-8", { fatal: true }).decode(await file.arrayBuffer()); setCsv(content); setMapping({}); invalidate(); }
    catch { setMessage("Impossible de lire ce fichier. Réessayez avec un CSV UTF-8."); }
    finally { setBusy(false); }
  }
  async function preview(): Promise<void> {
    if (locked) return;
    setBusy(true); setMessage(""); setJob(null);
    try {
      const selected = Object.fromEntries(columns[kind].map(column => [column, mapping[column] ?? column]));
      const result = await previewDataImport({ kind, csv, sourceName, reason, mapping: selected, ...(kind === "OPENING_STOCK" ? { siteId } : {}) });
      remember(result);
    } catch (error) { setMessage(error instanceof Error ? error.message : "La simulation n'a pas abouti."); }
    finally { setBusy(false); }
  }
  /** Une panne de transport garde le même UUID de lot ; le bouton de vérification relit sa preuve sans recréer de palette. */
  async function commit(): Promise<void> {
    if (!job?.canCommit || alreadyLinked || locked) return;
    setBusy(true); setMessage("");
    try {
      const result = await commitDataImport(job.id, { expectedVersion: job.version, fileHash: job.fileHash });
      remember(result); setMessage("Le lot est enregistré. Chaque ligne indique son résultat exact.");
      void getActivationEvidence().then(setEvidence).catch(() => undefined);
    } catch (error) {
      const unknown = !(error instanceof ApiClientError) || error.status >= 500;
      setUncertain(unknown); setMessage(unknown ? "La réponse de confirmation a été perdue. Vérifiez ce même lot avant de poursuivre." : error instanceof Error ? error.message : "Le lot est refusé.");
      if (!unknown) setJob({ ...job, canCommit: false });
    } finally { setBusy(false); }
  }
  async function recover(id: string): Promise<void> {
    if (busy) return;
    setBusy(true); setMessage("");
    try { const result = await getDataImport(id); remember(result); setUncertain(false); setMessage(result.status === "COMPLETED" ? "Le serveur confirme que ce lot est enregistré." : "Le lot n'est pas enregistré. Relisez son rapport avant de confirmer cette même intention."); }
    catch { setMessage("Le résultat reste inconnu. Conservez ce lot et réessayez sa vérification."); }
    finally { setBusy(false); }
  }
  return <section className="workspace import-workspace" aria-label="Reprise contrôlée des données"><UiPanel><h2>Importer vos données</h2>
    <p>Commencez par les unités et les supports, puis ajoutez les produits. Créez les adresses avant de charger le stock.</p>
    <p>Un fichier CSV UTF-8 peut contenir jusqu’à 200 lignes et 250 000 octets. L’aperçu ne modifie aucun stock.</p>
    {kind === "OPENING_STOCK" && <div className="import-help">
      <strong>Une ligne par palette et une place de quai libre par ligne</strong>
      <p>Pour plusieurs produits sur une palette, passez par Réceptions et quais. Laissez les mesures inconnues vides si le quai le permet.
        Contrôlez-les avant le rangement. La quantité commerciale reste distincte du poids.</p>
      {onNavigate && <UiButton disabled={locked} onClick={() => onNavigate("receipts")}>Consulter les quais disponibles</UiButton>}
    </div>}
    <form onSubmit={event => { event.preventDefault(); void preview(); }}>
      <UiField label="Type de données"><select value={kind} disabled={locked} onChange={event => { setKind(event.target.value as DataImportKind); setMapping({}); invalidate(); }}>{Object.entries(kindLabels).map(([value, label]) => <option value={value} key={value}>{label}</option>)}</select></UiField>
      <UiField label="Système source stable"><input value={sourceName} maxLength={80} placeholder="Ex. Gestion du dépôt" disabled={locked} onChange={event => { setSourceName(event.target.value); invalidate(); }} required /></UiField>
      <p>Pour compléter un import, reprenez le même nom de système et les mêmes références. Une ligne déjà enregistrée ne sera pas créée deux fois.</p>
      <UiField label="Motif de reprise"><input value={reason} maxLength={240} disabled={locked} onChange={event => { setReason(event.target.value); invalidate(); }} required /></UiField>
      {kind === "OPENING_STOCK" && <UiField label="Site du stock initial"><select value={siteId} disabled={locked} required onChange={event => { setSiteId(event.target.value); invalidate(); }}><option value="">Choisir le site</option>{installation?.sites.map(site => <option value={site.id} key={site.id}>{site.code} — {site.name}</option>)}</select></UiField>}
      <UiButton disabled={locked} onClick={() => downloadText(`modele-${kind.toLowerCase()}.csv`, `${columns[kind].join(";")}\r\n`)}>Télécharger le modèle vide</UiButton>
      <UiField label="Fichier CSV UTF-8"><input type="file" accept=".csv,text/csv" disabled={locked} onChange={event => void loadFile(event.target.files?.[0])} /></UiField>
      <UiField label="Contenu CSV"><textarea value={csv} disabled={locked} rows={4} spellCheck={false} onChange={event => { setCsv(event.target.value); setMapping({}); invalidate(); }} /></UiField>
      {headers.length > 0 && <fieldset className="import-mapping" disabled={locked}><legend>Relier les colonnes</legend>
        {columns[kind].map(column => <UiField label={columnNames[column] ?? column} key={column}>
          <select value={mapping[column] ?? (headers.includes(column) ? column : "")} required onChange={event => {
            setMapping(previous => ({ ...previous, [column]: event.target.value })); invalidate();
          }}>
            <option value="">Choisir l'en-tête</option>
            {headers.map(header => <option value={header} key={header}>{header}</option>)}
          </select>
        </UiField>)}
      </fieldset>}
      <UiButton type="submit" disabled={locked || !csv.trim() || !sourceName.trim() || !reason.trim()}>Prévisualiser toutes les lignes</UiButton>
    </form>
    {message && <div className="import-focus" ref={response}><UiMessage tone={uncertain || !job ? "warning" : "info"}>{message}</UiMessage></div>}
    {uncertain && job && <UiButton disabled={busy} onClick={() => void recover(job.id)}>Vérifier le résultat de ce lot</UiButton>}
  </UiPanel>
  {job && <UiPanel>
    <h2 className="import-focus" ref={report}>Rapport complet du lot</h2>
    <p>{kindLabels[job.kind]} · {job.sourceName} · {new Date(job.createdAt).toLocaleString("fr-FR")}</p>
    <div className="import-totals" role="status">
      <strong>{job.totals.rows} {job.totals.rows === 1 ? "ligne" : "lignes"}</strong>
      {job.status !== "COMPLETED" && <span>{job.totals.ready} à créer</span>}
      {job.status === "COMPLETED" && <span>{job.totals.applied} {job.totals.applied === 1 ? "création" : "créations"}</span>}
      <span>{job.totals.existing} déjà en base</span>
      <span>{job.totals.errors} à corriger</span>
    </div>
    {job.status === "INVALID" && <UiMessage tone="warning">Aucune ligne métier de ce lot n’a été enregistrée. Corrigez le fichier et relancez l’aperçu.</UiMessage>}
    {job.status === "READY" && !alreadyLinked && !job.canCommit && !uncertain && <UiMessage tone="warning">Ce rapport ne peut plus être confirmé. Vérifiez le fichier et relancez l’aperçu.</UiMessage>}
    {job.totals.errors > 0 && <UiButton onClick={() => setErrorsOnly(value => !value)}>{errorsOnly ? "Voir toutes les lignes" : "Voir seulement les erreurs"}</UiButton>}
    <div className="table-scroll import-lines" tabIndex={0} role="region" aria-label="Lignes examinées">
      <table><thead><tr><th>Ligne</th><th>Référence source</th><th>État</th><th>Valeurs examinées</th><th>Résultat ou erreur</th></tr></thead>
        <tbody>{job.rows.filter(row => !errorsOnly || row.status === "ERROR").map(row => <tr key={row.line}>
          <td>{row.line}</td><td>{row.sourceReference}</td><td>{{ READY: "Prête", ERROR: "À corriger", APPLIED: "Créée", EXISTING: "Déjà présente" }[row.status]}</td>
          <td><dl>{Object.entries(row.values).filter(([key]) => key !== "sourceReference").map(([key, value]) => <div key={key}>
            <dt>{columnNames[key] ?? key}</dt><dd>{value || "Non renseigné"}</dd>
          </div>)}</dl></td>
          <td>{row.errors.join(" — ") || (row.resultCode && job.kind === "OPENING_STOCK" ? row.resultCode :
            row.resultCode ? <details><summary>Identifiant</summary><code>{row.resultCode}</code></details> : "Contrôles réussis")}</td>
        </tr>)}</tbody>
      </table>
    </div>
    <details><summary>Identifiant et empreinte du fichier examiné</summary>
      <p>Lot <code>{job.id}</code></p><p>Empreinte <code>{job.fileHash}</code></p>
    </details>
    <div className="inventory-actions">
      {alreadyLinked && <p role="status">Toutes les lignes ont déjà été reçues. Aucune action nécessaire.</p>}
      {job.status === "READY" && !alreadyLinked && <UiButton disabled={locked || !job.canCommit} onClick={() => void commit()}>
        {job.totals.ready === 0 ? "Associer les références sans créer de doublon" : "Confirmer l'import de ce lot"}</UiButton>}
      <UiButton onClick={() => downloadText(`rapport-import-${job.id}.csv`, reportCsv(job))}>Télécharger le rapport complet</UiButton>
    </div>
  </UiPanel>}
  <UiPanel><h2>Retrouver un lot après une coupure</h2>
    {historyState === "loading" && <p role="status">Lecture des lots en cours…</p>}
    {historyState === "failed" && <>
      <UiMessage tone="warning">Historique indisponible. Vérifiez les lots précédents avant de relancer un import.</UiMessage>
      <UiButton disabled={busy} onClick={() => setReload(count => count + 1)}>Relire les lots</UiButton>
    </>}
    {historyState === "ready" && <p>{history.length > 0
      ? "Vos 50 derniers lots sont consultables sur cette installation."
      : "Aucun lot enregistré sur votre compte."}</p>}
    {history.map(item => <p key={item.id} className="import-history">{kindLabels[item.kind]} · {item.sourceName} · {new Date(item.createdAt).toLocaleString("fr-FR")}
      {" · "}{item.status === "COMPLETED" ? "Enregistré" : item.status === "INVALID" ? "À corriger" : item.canCommit ? "Aperçu" : "Aperçu expiré"}
      <UiButton disabled={busy || (uncertain && job?.id !== item.id)} onClick={() => void recover(item.id)}>Relire {item.id.slice(0, 10)}</UiButton></p>)}
  </UiPanel>
  <UiPanel><h2>{evidence?.complete ? "Premier flux enregistré" : "Valider votre premier flux"}</h2>{evidence?.complete ? <p>Une même palette possède une impression contrôlée par scan puis un mouvement confirmé. Vous pouvez poursuivre l'exploitation.</p> : <>
    <p>Ce guide reste ouvert tant que les preuves serveur ne confirment pas le premier flux complet. Un état inconnu reste à vérifier.</p>
    <ul><li>Première palette : {evidence ? evidence.firstPallet ? "enregistrée" : "à réaliser" : "non vérifié"}</li><li>Impression : {evidence?.printedLabel ? "confirmée" : "à vérifier"}</li><li>Scan de contrôle : {evidence?.verifiedScan ? "enregistré" : "à vérifier"}</li><li>Mouvement après le contrôle de cette palette : {evidence?.complete ? "enregistré" : "à réaliser"}</li></ul>
    {onNavigate && <><UiButton onClick={() => onNavigate("installation")}>Préparer les adresses</UiButton><UiButton onClick={() => onNavigate("labels")}>Imprimer et contrôler</UiButton><UiButton onClick={() => onNavigate("pallet-movement")}>Déplacer la palette</UiButton></>}
    <UiButton disabled={busy || uncertain} onClick={() => void getActivationEvidence().then(setEvidence).catch(() => setEvidence(null))}>Vérifier le premier flux</UiButton>
  </>}</UiPanel></section>;
}
/** Je protège le téléchargement CSV contre l'interprétation d'une référence non fiable comme formule de tableur. */
export function reportCsv(job: DataImportJobDto): string {
  const escape = (value: string): string => `"${(/^[=+\-@]/u.test(value.trimStart()) || /^[\t\r\n]/u.test(value) ? `'${value}` : value).replace(/"/gu, '""')}"`;
  const valueColumns = [...new Set(job.rows.flatMap(row => Object.keys(row.values)))];
  return [["ligne", "reference_source", "statut", "resultat", "erreurs", ...valueColumns], ...job.rows.map(row => [String(row.line), row.sourceReference, row.status, row.resultCode ?? "", row.errors.join(" | "), ...valueColumns.map(column => row.values[column] ?? "")])].map(row => row.map(escape).join(";")).join("\r\n");
}
function downloadText(name: string, content: string): void { const url = URL.createObjectURL(new Blob(["\uFEFF", content], { type: "text/csv;charset=utf-8" })); const anchor = document.createElement("a"); anchor.href = url; anchor.download = name; anchor.click(); URL.revokeObjectURL(url); }
function csvHeaders(csv: string): string[] { const line = csv.replace(/^\uFEFF/u, "").split(/\r?\n/u)[0] ?? ""; const separator = line.includes(";") ? ";" : ","; return [...new Set(line.split(separator).map(value => value.trim().replace(/^"|"$/gu, "")).filter(Boolean))]; }
