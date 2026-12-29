/** Je montre les droits techniques et le nouveau secret une seule fois ; la reprise d'un flux garde le même client. */
import { useEffect, useRef, useState, type FormEvent } from "react";
import type { CreateManagedIntegrationRequest, IntegrationPermission, ManagedIntegrationClient, ManagedIntegrationSecret } from "@rack-stock-pro/contracts";
import { apiRequest, ApiClientError } from "./apiClient";
import { useNavigationProtectionReporter } from "./uiCapabilities";
const permissions: Array<{ value: IntegrationPermission; label: string }> = [
  { value: "health:read", label: "Tester la connexion" }, { value: "stock:read", label: "Lire le stock" },
  { value: "sync:read", label: "Rattraper les changements" }, { value: "stock:write", label: "Créer, déplacer et sortir des palettes" }, { value: "stock:correct", label: "Corriger le stock" },
];
/** J'explique les droits en français. Le logiciel tiers reçoit toujours le
 * code technique de la portée, indépendant de sa traduction dans l'interface. */
function statusLabel(status: string): string {
  switch (status) {
    case "ACTIVE": return "Actif";
    case "SUSPENDED": return "Suspendu";
    case "ARCHIVED": return "Archivé";
    case "EXPIRED": return "Expirée";
    case "REVOKED": return "Révoquée";
    default: return "À vérifier";
  }
}

/** Tant que la disponibilité du service n'est pas établie, le formulaire
 * de mot de passe n'est pas présenté à l'utilisateur. */
export function IntegrationsView() {
  const [clients, setClients] = useState<ManagedIntegrationClient[]>([]), [page, setPage] = useState(1), [total, setTotal] = useState(0);
  const [name, setName] = useState(""), [keyName, setKeyName] = useState("");
  const [scopes, setScopes] = useState<IntegrationPermission[]>(["health:read", "stock:read", "sync:read"]);
  const [rate, setRate] = useState(1200), [quota, setQuota] = useState(10_000), [days, setDays] = useState(90);
  const [password, setPassword] = useState(""), [reason, setReason] = useState("");
  const [secret, setSecret] = useState<ManagedIntegrationSecret | null>(null), [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false), [refresh, setRefresh] = useState(0);
  const [service, setService] = useState<"loading" | "ready" | "disabled" | "unavailable">("loading");
  const writing = useRef(false);
  const report = useNavigationProtectionReporter();
  useEffect(() => {
    let active = true;
    apiRequest<{ items: ManagedIntegrationClient[]; total: number }>(`/integrations/admin/clients?page=${page}`)
      .then(result => {
        if (!active) return;
        setClients(result.items); setTotal(result.total); setService("ready");
      })
      .catch(error => {
        if (!active) return;
        if (error instanceof ApiClientError && error.status === 404) {
          setService("disabled"); setPassword(""); setSecret(null); setClients([]);
        } else {
          setService("unavailable");
          setMessage(error instanceof Error ? error.message : "La liste est indisponible.");
        }
      });
    return () => { active = false; };
  }, [page, refresh]);
  useEffect(() => { report({ pending: busy, uncertain: false }); return () => report(null); }, [busy, report]);
  /** Après une réponse perdue, je recharge la liste ; une création de clé n'est jamais rejouée automatiquement. */
  async function run(path: `/${string}`, body: unknown) {
    if (busy || writing.current || service !== "ready") return;
    writing.current = true;
    setBusy(true); setSecret(null); setMessage("");
    try {
      const value = await apiRequest<ManagedIntegrationSecret | { revoked: true }>(path, { method: "POST", body: JSON.stringify(body) });
      if ("rawKey" in value) { setSecret(value); setMessage("Copiez le nouveau secret dans l'outil autorisé. Il ne sera plus affiché après fermeture de cette vue."); }
      else setMessage("Clé révoquée. Son historique et le raccordement sont conservés.");
    } catch (error) { setMessage(`${error instanceof Error ? error.message : "Impossible : la réponse est inconnue."} Consultez la liste avant de créer une autre clé. Un secret perdu doit être remplacé par rotation.`); }
    finally { writing.current = false; setPassword(""); setBusy(false); setRefresh(value => value + 1); }
  }
  function create(event: FormEvent) {
    event.preventDefault();
    const body: CreateManagedIntegrationRequest = { clientName: name, keyName, scopes, rateLimitPerMinute: rate, dailyQuota: quota, expiresInDays: days, password, reason };
    void run("/integrations/admin/clients", body);
  }
  if (service === "disabled") return <section className="panel" aria-label="Intégrations de mon entreprise">
    <h2>Raccordements désactivés</h2>
    <p>Cette installation n’accepte pas les connexions de logiciels tiers. Les raccordements sont disponibles sur un serveur web configuré par l’administrateur.</p>
    <button type="button" onClick={() => setRefresh(value => value + 1)}>Vérifier la disponibilité</button>
  </section>;
  if (service === "loading") return <p role="status">Vérification des raccordements…</p>;
  return <section className="panel" aria-label="Intégrations de mon entreprise">
    <h2>Raccorder un logiciel</h2><p>Chaque raccordement possède des droits et quotas limités. La clé utilise l'en-tête X-API-Key de l'API /integrations/v1. Conservez son secret dans le coffre de l'outil autorisé.</p>
    {message && <p role="status">{message}</p>}
    {secret && <aside aria-label="Secret unique de la nouvelle clé"><p>Secret de la clé {secret.keyId}</p><code style={{ overflowWrap: "anywhere", userSelect: "all" }}>{secret.rawKey}</code><button type="button" onClick={() => setSecret(null)}>Masquer le secret copié</button></aside>}
    <fieldset disabled={busy || service !== "ready"}><legend>Confirmer l’administration</legend>
      <label>Mot de passe actuel<input type="password" autoComplete="current-password" value={password} onChange={event => setPassword(event.target.value)} /></label>
      <label>Motif<textarea value={reason} onChange={event => setReason(event.target.value)} maxLength={500} /></label>
    </fieldset>
    <form onSubmit={create}><fieldset disabled={busy || service !== "ready"}><legend>Nouveau raccordement</legend>
      <p className="ui-help">Cochez uniquement les opérations utiles à ce logiciel. Le remplacement de la clé conserve les droits, la date d’expiration et les quotas.</p>
      <label>Nom du logiciel<input required value={name} maxLength={120} onChange={event => setName(event.target.value)} /></label>
      <label>Nom de la clé<input required value={keyName} maxLength={120} onChange={event => setKeyName(event.target.value)} /></label>
      {permissions.map(permission => <label key={permission.value}><input type="checkbox" checked={scopes.includes(permission.value)} onChange={event => setScopes(previous => event.target.checked ? [...previous, permission.value] : previous.filter(value => value !== permission.value))} />{permission.label}</label>)}
      <label>Requêtes par minute<input required type="number" min={60} max={10_000} value={rate} onChange={event => setRate(Number(event.target.value))} /></label>
      <label>Quota quotidien<input required type="number" min={1} max={10_000_000} value={quota} onChange={event => setQuota(Number(event.target.value))} /></label>
      <label>Validité en jours<input required type="number" min={1} max={365} value={days} onChange={event => setDays(Number(event.target.value))} /></label>
      <button type="submit" disabled={!password || reason.trim().length < 3 || !scopes.length}>Créer le raccordement et afficher le secret</button>
    </fieldset></form>
    <h3>Raccordements existants</h3><button type="button" disabled={busy} onClick={() => setRefresh(value => value + 1)}>Actualiser les accès</button>
    {clients.map(client => <article key={client.id}><h4>{client.name} · {statusLabel(client.status)}</h4><p>{client.rateLimitPerMinute}/minute · {client.dailyQuota ?? "sans quota quotidien"}/jour</p><ul>
      {client.keys.map(key => <li key={key.id}>{key.name} · {key.status === "ACTIVE" ? "Active" : statusLabel(key.status)} · {key.scopes.map(scope => permissions.find(item => item.value === scope)?.label ?? scope).join(", ")} · échéance {key.expiresAt ? new Date(key.expiresAt).toLocaleDateString("fr-FR") : "non définie"}
        <button type="button" disabled={busy || service !== "ready" || !password || reason.trim().length < 3 || key.status !== "ACTIVE" || client.status !== "ACTIVE"} onClick={() => void run(`/integrations/admin/keys/${key.id}/rotate`, { password, reason })}>Remplacer le secret de {key.name}</button>
        <button type="button" disabled={busy || service !== "ready" || !password || reason.trim().length < 3 || key.status === "REVOKED"} onClick={() => void run(`/integrations/admin/keys/${key.id}/revoke`, { password, reason })}>Révoquer {key.name}</button>
      </li>)}</ul></article>)}
    <button type="button" disabled={busy || page <= 1} onClick={() => setPage(value => value - 1)}>Page précédente</button><span>Page {page}</span><button type="button" disabled={busy || page * 50 >= total} onClick={() => setPage(value => value + 1)}>Page suivante</button>
  </section>;
}
