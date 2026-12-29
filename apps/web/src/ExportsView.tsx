/** Je restitue un état privé à l'entreprise. La liste ne contient que les
 * preuves des fichiers, le contenu ne passe ni dans les URL ni dans le stockage
 * web. Chaque fichier est contrôlé avant sa remise au navigateur. */
import { useEffect, useRef, useState } from "react";
import type { BusinessExportJob } from "@rack-stock-pro/contracts";
import { ApiClientError, apiRequest, downloadBusinessExport } from "./apiClient";
import { UiButton, UiMessage, UiPanel } from "./ui";
import { useNavigationProtectionReporter } from "./uiCapabilities";

type Notice = { tone: "success" | "warning" | "error"; text: string };
const formatDate = (date: string) => new Date(date).toLocaleString("fr-FR");
const history = () => apiRequest<BusinessExportJob[]>("/exports", { cache: "no-store" });

/** Aucun fichier n'est proposé si un seul octet diffère. L'empreinte porte
 * sur la réponse binaire originale, sans arrondir les nombres contenus dedans. */
async function verifiedFile(job: BusinessExportJob): Promise<Blob> {
  const bytes = await downloadBusinessExport(job.id);
  if (!crypto.subtle) throw new Error("Utilisez une connexion sécurisée pour vérifier le fichier.");
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  const actual = [...new Uint8Array(digest)].map(value => value.toString(16).padStart(2, "0")).join("");
  if (actual !== job.sha256 || bytes.byteLength !== job.byteLength) {
    throw new Error("Le fichier reçu diffère de l’original. Aucun téléchargement effectué. Réessayez ou contactez votre responsable.");
  }
  return new Blob([bytes], { type: "application/json;charset=utf-8" });
}

export function ExportsView() {
  const [jobs, setJobs] = useState<BusinessExportJob[]>([]);
  const [listState, setListState] = useState<"loading" | "ready" | "failed">("loading");
  const [refresh, setRefresh] = useState(0);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<Notice | null>(null);
  const intent = useRef<string | null>(null);
  const gate = useRef(false);
  const result = useRef<HTMLDivElement>(null);
  const report = useNavigationProtectionReporter();

  // La liste peut arriver après la création. Je n'autorise une nouvelle
  // demande qu'après le chargement pour éviter d'écraser sa preuve.
  useEffect(() => {
    let active = true;
    setListState("loading");
    void history().then(rows => {
      if (!active) return;
      setJobs(rows);
      setListState("ready");
      const found = rows.find(row => row.id === intent.current);
      if (found) {
        intent.current = null;
        setNotice(found.status === "READY"
          ? { tone: "success", text: "Votre fichier a bien été préparé. Vous pouvez le télécharger." }
          : { tone: "warning", text: "Le fichier de cette demande a expiré. Préparez un nouvel export." });
      }
    }).catch(() => { if (active) setListState("failed"); });
    return () => { active = false; };
  }, [refresh]);
  useEffect(() => { report({ pending: busy, uncertain: false }); return () => report(null); }, [busy, report]);
  useEffect(() => {
    if (notice) result.current?.scrollIntoView?.({ block: "nearest" });
  }, [notice]);

  /** Un retour perdu garde la même clé. Une nouvelle demande n'est possible
   * qu'après une réponse sûre ou une confirmation dans l'historique. */
  async function create() {
    if (gate.current || listState !== "ready") return;
    gate.current = true;
    setBusy(true);
    setNotice(null);
    try {
      intent.current ??= crypto.randomUUID();
      const job = await apiRequest<BusinessExportJob>("/exports", { method: "POST", body: JSON.stringify({ idempotencyKey: intent.current }) });
      setJobs(previous => [job, ...previous.filter(item => item.id !== job.id)].slice(0, 20));
      intent.current = null;
      setNotice(job.status === "READY"
        ? { tone: "success", text: "Export prêt. Choisissez Télécharger pour récupérer le fichier." }
        : { tone: "warning", text: "Ce fichier a expiré. Préparez un nouvel export." });
    } catch (error) {
      if (error instanceof ApiClientError && error.status < 500) {
        intent.current = null;
        setNotice({ tone: "error", text: error.message });
      } else {
        setNotice({ tone: "warning", text: "Réponse interrompue. Vérifiez la liste ou réessayez la même demande pour retrouver votre fichier." });
      }
    } finally { gate.current = false; setBusy(false); }
  }

  /** La durée annoncée est informative. Le serveur revérifie le propriétaire,
   * les droits et la date d'expiration au moment du téléchargement. */
  async function download(job: BusinessExportJob) {
    if (gate.current || job.status !== "READY") return;
    gate.current = true;
    setBusy(true);
    setNotice(null);
    try {
      const file = await verifiedFile(job);
      const url = URL.createObjectURL(file);
      const link = document.createElement("a");
      link.href = url;
      link.download = `rackpro-business-v2-${job.createdAt.slice(0, 10)}.json`;
      document.body.append(link);
      link.click();
      link.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
      setNotice({ tone: "success", text: "Fichier vérifié et transmis au navigateur. Conservez-le dans un emplacement privé de votre entreprise." });
    } catch (error) {
      if (error instanceof ApiClientError && error.status === 410) {
        setJobs(previous => previous.map(item => item.id === job.id ? { ...item, status: "EXPIRED" } : item));
      }
      setNotice({ tone: "error", text: error instanceof Error ? error.message : "Le téléchargement a échoué." });
    } finally { gate.current = false; setBusy(false); }
  }

  const available = jobs.filter(job => job.status === "READY").length;
  return <section className="workspace export-workspace" aria-label="Exports de mon entreprise">
    <UiPanel>
      <h2>Exporter les données métier</h2>
      <p>Récupérez le stock, les catalogues, les mouvements et les documents enregistrés pour tous les sites. Le fichier privé au format JSON contient aussi le dictionnaire des données.</p>
      <p>Un export sert à reprendre vos données. Pour restaurer le serveur après une panne, conservez vos sauvegardes techniques.</p>
      <details>
        <summary>Contenu et limites du fichier</summary>
        <p>Les quantités conservent leurs unités et leur précision. Les mots de passe et les sessions sont exclus. Les identités nécessaires à la traçabilité restent présentes.</p>
        <p>Jusqu’à 100 000 lignes au total et 25 Mio. Au-delà, demandez à votre administrateur une extraction complète sur le serveur. Aucun fichier partiel n’est produit.</p>
      </details>
      <div className="inventory-actions">
        <UiButton variant="primary" disabled={busy || listState !== "ready" || (available >= 5 && !intent.current)} onClick={() => void create()}>
          {intent.current ? "Réessayer la même demande" : "Préparer un export complet"}
        </UiButton>
        <UiButton disabled={busy || listState === "loading"} onClick={() => setRefresh(previous => previous + 1)}>
          {intent.current ? "Vérifier la liste" : "Actualiser mes fichiers"}
        </UiButton>
      </div>
      {listState === "ready" && <p>{available} sur 5 fichiers disponibles pendant 24 heures par responsable.
        {available >= 5 && " Attendez la prochaine expiration puis actualisez la liste."}</p>}
      <div ref={result} className="export-notice">
        {busy && <p role="status">Opération en cours…</p>}
        {notice && <UiMessage tone={notice.tone}>{notice.text}</UiMessage>}
      </div>
    </UiPanel>
    <UiPanel>
      <h2>Mes fichiers récents</h2>
      {listState === "loading" && <p role="status">Lecture en cours…</p>}
      {listState === "failed" && <UiMessage tone="error">La liste de vos fichiers est indisponible. Actualisez-la avant de poursuivre.</UiMessage>}
      {listState === "ready" && !jobs.length && <p>Vous n’avez pas encore demandé d’export.</p>}
      {jobs.map(job => <article key={job.id} className="export-row">
        <div>
          <strong>{formatDate(job.createdAt)} · {job.status === "READY" ? "Prêt" : "Expiré"}</strong>
          <p>{Object.values(job.rowCounts).reduce((sum, value) => sum + value, 0).toLocaleString("fr-FR")} lignes · {Math.ceil(job.byteLength / 1024).toLocaleString("fr-FR")} Kio</p>
          {job.status === "READY" && <p>Disponible jusqu’au {formatDate(job.expiresAt)}</p>}
          <details><summary>Empreinte SHA-256</summary><code>{job.sha256}</code></details>
        </div>
        {job.status === "READY" && <UiButton disabled={busy || listState !== "ready"} aria-label={`Télécharger l'export du ${formatDate(job.createdAt)}`} onClick={() => void download(job)}>Télécharger</UiButton>}
      </article>)}
    </UiPanel>
  </section>;
}
