/** Je guide les changements personnels de sécurité sans conserver de mot de passe, secret MFA ou session sur disque. */
import { useEffect, useState, type FormEvent, type ReactElement } from "react";
import type { MfaEnrollmentResponse } from "@rack-stock-pro/contracts";
import { beginOwnMfa, changeOwnPassword, confirmOwnMfa } from "./usersApi";
import { UiButton, UiField, UiMessage, UiPanel } from "./ui";
import { useNavigationProtectionReporter } from "./uiCapabilities";

export function UserSecurityView({ required = false, onSessionRevoked }: { required?: boolean; onSessionRevoked: () => void }): ReactElement {
  const [password, setPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [code, setCode] = useState("");
  const [enrollment, setEnrollment] = useState<MfaEnrollmentResponse | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const reportProtection = useNavigationProtectionReporter();
  useEffect(() => { reportProtection({ pending, uncertain: false }); return () => reportProtection(null); }, [pending, reportProtection]);

  /** Je demande une confirmation explicite et referme la session après chaque changement de secret réussi. */
  async function run(action: () => Promise<unknown>, revoke = false): Promise<void> {
    setPending(true); setError(null);
    try { await action(); if (revoke) { setPassword(""); setNewPassword(""); setCode(""); setEnrollment(null); onSessionRevoked(); } }
    catch (failure) { setError(failure instanceof Error ? failure.message : "Impossible : la sécurité du compte n'a pas pu être modifiée."); }
    finally { setPending(false); }
  }
  function submitMfa(event: FormEvent): void {
    event.preventDefault();
    void run(async () => { if (enrollment) await confirmOwnMfa({ password, otpCode: code }); else setEnrollment(await beginOwnMfa({ password })); }, Boolean(enrollment));
  }
  return <div className="view-stack"><UiPanel><h2>Second facteur de connexion</h2>
    {required && <UiMessage tone="warning">Activez votre second facteur avant d'accéder au stock.</UiMessage>}
    <p>Utilisez une application d'authentification compatible TOTP. Le secret n'est conservé que sur cet écran pendant l'enrôlement, valable dix minutes.</p>
    <form onSubmit={submitMfa} className="form-grid">
      <UiField label="Votre mot de passe actuel"><input type="password" autoComplete="current-password" value={password} onChange={event => setPassword(event.currentTarget.value)} required disabled={pending} /></UiField>
      {enrollment && <>
        <UiField label="Clé à saisir dans votre authentificateur" help="Code TOTP à 6 chiffres, renouvelé toutes les 30 secondes. Ne partagez jamais cette clé."><input readOnly value={enrollment.secret} autoComplete="off" /></UiField>
        <UiField label="Code de l'authentificateur"><input inputMode="numeric" autoComplete="one-time-code" pattern="[0-9]{6}" maxLength={6} value={code} onChange={event => setCode(event.currentTarget.value)} required disabled={pending} /></UiField>
        <p>Après confirmation, reconnectez-vous avec un nouveau code. Un code déjà utilisé ne peut pas être rejoué.</p>
      </>}
      <UiButton type="submit" variant="primary" disabled={pending}>{enrollment ? "Confirmer le second facteur" : "Préparer mon authentificateur"}</UiButton>
    </form>
  </UiPanel>
  {!required && <UiPanel><h2>Changer mon mot de passe</h2><form className="form-grid" onSubmit={event => {
    event.preventDefault(); void run(() => changeOwnPassword({ currentPassword: password, newPassword }), true);
  }}>
    <UiField label="Nouveau mot de passe" help="12 à 128 caractères. Toutes vos sessions seront fermées."><input type="password" autoComplete="new-password" minLength={12} maxLength={128} required value={newPassword} onChange={event => setNewPassword(event.currentTarget.value)} disabled={pending} /></UiField>
    <UiButton type="submit" disabled={pending || !password}>Changer et fermer mes sessions</UiButton>
  </form></UiPanel>}
  {error && <UiMessage tone="error">{error}</UiMessage>}
  </div>;
}
