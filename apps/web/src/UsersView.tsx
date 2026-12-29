/** Je donne au responsable une gestion courte et nominative de son équipe, avec confirmation et motif des changements. */
import { useEffect, useState, type ReactElement } from "react";
import type { ListTeamUsersResponse, TeamUserDto, UserAccessLinkResponse, UserRoleDto } from "@rack-stock-pro/contracts";
import { inviteTeamUser, issueUserRecovery, listTeamUsers, renewUserInvitation, resetUserMfa, revokeUserSessions, updateTeamUser } from "./usersApi";
import { UiButton, UiField, UiMessage, UiPagination, UiPanel } from "./ui";
import { useNavigationProtectionReporter } from "./uiCapabilities";

const availableRoles: readonly [UserRoleDto, string][] = [["READ_ONLY", "Consultation"], ["OPERATOR", "Opérateur"], ["FORKLIFT_DRIVER", "Cariste"], ["STOCK_MANAGER", "Responsable stock"], ["ADMIN", "Administrateur"]];
export function UsersView(): ReactElement {
  const [data, setData] = useState<ListTeamUsersResponse | null>(null);
  const [page, setPage] = useState(1);
  const [revision, setRevision] = useState(0);
  const [selected, setSelected] = useState<TeamUserDto | null>(null);
  const [username, setUsername] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [roles, setRoles] = useState<UserRoleDto[]>(["OPERATOR"]);
  const [password, setPassword] = useState("");
  const [reason, setReason] = useState("");
  const [pending, setPending] = useState(false);
  const [link, setLink] = useState<UserAccessLinkResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const reportProtection = useNavigationProtectionReporter();
  useEffect(() => { let current = true; void listTeamUsers(page).then(result => { if (current) setData(result); }).catch((failure: unknown) => { if (current) setError(failure instanceof Error ? failure.message : "Impossible : équipe indisponible."); }); return () => { current = false; }; }, [page, revision]);
  useEffect(() => { reportProtection({ pending, uncertain: false }); return () => reportProtection(null); }, [pending, reportProtection]);

  /** Je n'envoie qu'une commande explicitement confirmée ; les secrets du responsable sont vidés après chaque réponse. */
  async function run(action: () => Promise<unknown>): Promise<void> {
    setPending(true); setError(null); setNotice(null); setLink(null);
    try {
      const result = await action();
      if (typeof result === "object" && result !== null && "token" in result) setLink(result as UserAccessLinkResponse);
      else setNotice("La modification d'accès est enregistrée. Les sessions concernées sont fermées.");
      setRevision(value => value + 1); setSelected(null);
    } catch (failure) { setError(failure instanceof Error ? failure.message : "Impossible : modification refusée. Rechargez l'équipe avant de réessayer."); }
    finally { setPending(false); setPassword(""); }
  }
  const credentials = { password, reason };
  const linkUrl = link ? `${window.location.origin}${window.location.pathname}#access=${encodeURIComponent(link.token)}` : "";
  return <div className="view-stack"><UiPanel><h2>Équipe et accès</h2><p>Chaque personne utilise son propre compte. Une suspension ou un changement de rôle ferme ses sessions et annule ses liens en attente.</p>
    {data?.items.map(user => <article key={user.id} className="ui-panel"><h3>{user.displayName} · {user.username}</h3>
      <p>{user.activationPending ? "Activation en attente" : user.status === "ACTIVE" ? "Actif" : "Suspendu"} · {user.roles.map(role => availableRoles.find(([value]) => value === role)?.[1]).join(", ")} · {user.activeSessions} session(s) · MFA {user.mfaEnabled ? "actif" : "non activé"}</p>
      <UiButton disabled={pending} onClick={() => { setSelected(user); setRoles(user.roles); setLink(null); setNotice(null); }}>Gérer {user.username}</UiButton>
    </article>)}
    {data && <UiPagination page={page} pageSize={data.pageSize} total={data.total} pending={pending} onPrevious={() => setPage(value => value - 1)} onNext={() => setPage(value => value + 1)} />}
  </UiPanel>
  <UiPanel><h2>{selected ? `Modifier ${selected.username}` : "Inviter une personne"}</h2><form className="form-grid" onSubmit={event => {
    event.preventDefault();
    void run(() => selected ? updateTeamUser(selected.id, { ...credentials, expectedVersion: selected.version, roles, status: selected.status === "ACTIVE" ? "ACTIVE" : "DISABLED" }) : inviteTeamUser({ ...credentials, username, displayName, roles }));
  }}>
    {!selected && <><UiField label="Identifiant de connexion"><input autoComplete="off" required maxLength={80} value={username} disabled={pending} onChange={event => setUsername(event.currentTarget.value)} /></UiField>
      <UiField label="Nom affiché"><input required maxLength={120} value={displayName} disabled={pending} onChange={event => setDisplayName(event.currentTarget.value)} /></UiField></>}
    <fieldset disabled={pending}><legend>Rôles autorisés</legend>{availableRoles.map(([role, label]) => <label key={role} className="checkbox-field"><input type="checkbox" checked={roles.includes(role)} onChange={event => setRoles(current => event.currentTarget.checked ? [...current, role] : current.filter(value => value !== role))} />{label}</label>)}</fieldset>
    <UiField label="Motif de la modification"><input required minLength={3} maxLength={500} value={reason} disabled={pending} onChange={event => setReason(event.currentTarget.value)} /></UiField>
    <UiField label="Votre mot de passe administrateur" help="Confirmation nécessaire pour chaque modification d'accès."><input type="password" autoComplete="current-password" required value={password} disabled={pending} onChange={event => setPassword(event.currentTarget.value)} /></UiField>
    <UiButton type="submit" variant="primary" disabled={pending || roles.length === 0}>{selected ? "Confirmer les rôles" : "Créer l'invitation"}</UiButton>
    {selected && <>
      {!selected.activationPending && <UiButton variant="danger" disabled={pending || !password || reason.length < 3} onClick={() => void run(() => updateTeamUser(selected.id, { ...credentials, roles: selected.roles, expectedVersion: selected.version, status: selected.status === "ACTIVE" ? "DISABLED" : "ACTIVE" }))}>{selected.status === "ACTIVE" ? "Confirmer la suspension" : "Confirmer la réactivation"}</UiButton>}
      <UiButton disabled={pending || !password || reason.length < 3} onClick={() => void run(() => revokeUserSessions(selected.id, credentials))}>Fermer ses sessions et annuler ses liens</UiButton>
      <UiButton disabled={pending || !password || reason.length < 3 || (!selected.activationPending && selected.status !== "ACTIVE")} onClick={() => void run(() => selected.activationPending ? renewUserInvitation(selected.id, { ...credentials, expectedVersion: selected.version }) : issueUserRecovery(selected.id, { ...credentials, expectedVersion: selected.version }))}>{selected.activationPending ? "Remplacer l'invitation" : "Créer un lien de récupération"}</UiButton>
      {selected.mfaEnabled && <UiButton disabled={pending || !password || reason.length < 3} onClick={() => void run(() => resetUserMfa(selected.id, { ...credentials, expectedVersion: selected.version }))}>Confirmer la récupération de son authentificateur</UiButton>}
      <UiButton disabled={pending} onClick={() => { setSelected(null); setRoles(["OPERATOR"]); setPassword(""); }}>Revenir aux invitations</UiButton>
    </>}
  </form></UiPanel>
  {link && <UiPanel><h2>Lien à remettre une seule fois</h2><p>Remettez ce lien à la personne après vérification de son identité, par un canal sécurisé. Aucun envoi de courriel automatique n'est configuré. Expiration : {new Date(link.expiresAt).toLocaleString("fr-FR")}.</p>
    <UiField label="Lien secret d'accès"><textarea readOnly value={linkUrl} autoComplete="off" /></UiField><UiButton onClick={() => setLink(null)}>Masquer le lien</UiButton></UiPanel>}
  {error && <UiMessage tone="error">{error}</UiMessage>}{notice && <UiMessage tone="success">{notice}</UiMessage>}
  </div>;
}
