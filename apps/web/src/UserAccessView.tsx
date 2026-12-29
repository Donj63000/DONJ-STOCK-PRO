/** Je traite le lien secret reçu en mémoire ; le fragment d'URL est retiré avant toute lecture métier. */
import { useState, type ReactElement } from "react";
import { acceptUserAccess } from "./usersApi";
import { ProductBrand } from "./ProductBrand";
import { UiButton, UiField, UiMessage } from "./ui";

export function UserAccessView({ token, onComplete }: { token: string; onComplete: () => void }): ReactElement {
  const [password, setPassword] = useState("");
  const [confirmation, setConfirmation] = useState("");
  const [pending, setPending] = useState(false);
  const [accepted, setAccepted] = useState(false);
  const [error, setError] = useState<string | null>(null);
  return <main className="auth-layout"><section className="login-panel"><ProductBrand /><h1>Activer ou récupérer mon accès</h1>
    {accepted ? <><UiMessage tone="success">Votre mot de passe est enregistré. Connectez-vous avec votre identifiant nominatif.</UiMessage><UiButton onClick={onComplete}>Revenir à la connexion</UiButton></> :
      <form className="login-form" onSubmit={event => {
        event.preventDefault(); setError(null);
        if (password !== confirmation) { setError("Les deux mots de passe doivent être identiques."); return; }
        setPending(true);
        void acceptUserAccess({ token, newPassword: password }).then(() => { setAccepted(true); setPassword(""); setConfirmation(""); })
          .catch((failure: unknown) => setError(failure instanceof Error ? failure.message : "Impossible : demandez un nouveau lien au responsable."))
          .finally(() => setPending(false));
      }}>
        <UiField label="Nouveau mot de passe" help="12 à 128 caractères."><input type="password" autoComplete="new-password" required minLength={12} maxLength={128} value={password} disabled={pending} onChange={event => setPassword(event.currentTarget.value)} /></UiField>
        <UiField label="Confirmer le mot de passe"><input type="password" autoComplete="new-password" required value={confirmation} disabled={pending} onChange={event => setConfirmation(event.currentTarget.value)} /></UiField>
        <UiButton type="submit" variant="primary" disabled={pending}>{pending ? "Enregistrement…" : "Enregistrer mon mot de passe"}</UiButton>
      </form>}
    {error && <UiMessage tone="error">{error}</UiMessage>}
    <p>Un lien expiré ou déjà utilisé doit être remplacé par votre responsable. Aucun compte n'est choisi à partir d'une donnée libre de ce formulaire.</p>
  </section></main>;
}
