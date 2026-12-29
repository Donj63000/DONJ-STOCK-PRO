/** Je vérifie les formulaires d'accès, leurs confirmations et la conservation des refus serveur sans secrets persistés. */
import { act, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { UsersView } from "./UsersView";
import { UserAccessView } from "./UserAccessView";
import { UserSecurityView } from "./UserSecurityView";
import * as api from "./usersApi";
vi.mock("./usersApi", () => ({ listTeamUsers: vi.fn(), inviteTeamUser: vi.fn(), updateTeamUser: vi.fn(), issueUserRecovery: vi.fn(),
  renewUserInvitation: vi.fn(), revokeUserSessions: vi.fn(), resetUserMfa: vi.fn(), acceptUserAccess: vi.fn(),
  changeOwnPassword: vi.fn(), beginOwnMfa: vi.fn(), confirmOwnMfa: vi.fn() }));
let root: Root; let container: HTMLDivElement;
beforeEach(() => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  container = document.createElement("div"); document.body.append(container); root = createRoot(container);
  vi.mocked(api.listTeamUsers).mockResolvedValue({ items: [], page: 1, pageSize: 50, total: 0 });
});
afterEach(async () => { await act(async () => { root.unmount(); await Promise.resolve(); }); container.remove(); vi.resetAllMocks(); });
async function render(view: ReactElement): Promise<void> { await act(async () => { root.render(view); await Promise.resolve(); }); }
/** Je passe par les événements natifs comme un opérateur, au lieu d'appeler les méthodes privées du composant. */
async function fill(label: string, value: string): Promise<void> {
  const field = [...container.querySelectorAll("label")].find(item => item.querySelector("span")?.textContent === label)?.querySelector("input");
  if (!field) throw new Error(`Champ absent : ${label}`);
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(field, value);
    field.dispatchEvent(new Event("input", { bubbles: true }));
    field.dispatchEvent(new Event("change", { bubbles: true }));
    await Promise.resolve();
  });
}
async function submit(index = 0): Promise<void> { await act(async () => { container.querySelectorAll("form")[index]!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })); await Promise.resolve(); }); }

describe("parcours équipe et accès", () => {
  it("crée une invitation explicitement confirmée puis n'affiche le lien que dans le résultat courant", async () => {
    vi.mocked(api.inviteTeamUser).mockResolvedValue({ token: "x".repeat(43), purpose: "INVITE", userId: "2", expiresAt: "2027-01-01T12:00:00Z" });
    await render(<UsersView />);
    await fill("Identifiant de connexion", "operator"); await fill("Nom affiché", "Réception");
    await fill("Motif de la modification", "Nouvelle arrivée dans l'équipe"); await fill("Votre mot de passe administrateur", "private-password");
    expect(api.inviteTeamUser).not.toHaveBeenCalled();
    await submit();
    expect(api.inviteTeamUser).toHaveBeenCalledWith({ username: "operator", displayName: "Réception", roles: ["OPERATOR"], password: "private-password", reason: "Nouvelle arrivée dans l'équipe" });
    expect(container.querySelector("textarea")?.value).toContain(`#access=${"x".repeat(43)}`);
    expect(container.textContent).toContain("Aucun envoi de courriel automatique");
    const hide = [...container.querySelectorAll("button")].find(button => button.textContent === "Masquer le lien")!;
    await act(async () => { hide.click(); await Promise.resolve(); });
    expect(container.querySelector("textarea")).toBeNull();
  });
  it("garde le refus du dernier administrateur visible sans inventer un succès local", async () => {
    vi.mocked(api.listTeamUsers).mockResolvedValue({ items: [{ id: "1", username: "admin", displayName: "Responsable", roles: ["ADMIN"], status: "ACTIVE", version: 1, mfaEnabled: true, activeSessions: 1, activationPending: false }], page: 1, pageSize: 50, total: 1 });
    vi.mocked(api.updateTeamUser).mockRejectedValue(new Error("Impossible : conservez au moins un administrateur actif."));
    await render(<UsersView />);
    await act(async () => { [...container.querySelectorAll("button")].find(button => button.textContent === "Gérer admin")!.click(); await Promise.resolve(); });
    await fill("Motif de la modification", "Fin de mission prévue"); await fill("Votre mot de passe administrateur", "private-password");
    const suspend = [...container.querySelectorAll("button")].find(button => button.textContent === "Confirmer la suspension")!;
    await act(async () => { suspend.click(); await Promise.resolve(); });
    expect(container.querySelector('[role="alert"]')?.textContent).toContain("au moins un administrateur actif");
    expect(container.textContent).not.toContain("modification d'accès est enregistrée");
  });
  it("refuse une confirmation de mot de passe différente avant de consommer le lien secret", async () => {
    vi.mocked(api.acceptUserAccess).mockResolvedValue({ accepted: true });
    await render(<UserAccessView token={"t".repeat(43)} onComplete={vi.fn()} />);
    await fill("Nouveau mot de passe", "synthetic-password"); await fill("Confirmer le mot de passe", "different-password");
    await submit(); expect(api.acceptUserAccess).not.toHaveBeenCalled();
    await fill("Confirmer le mot de passe", "synthetic-password"); await submit();
    expect(api.acceptUserAccess).toHaveBeenCalledWith({ token: "t".repeat(43), newPassword: "synthetic-password" });
    expect(container.textContent).toContain("Votre mot de passe est enregistré");
  });
  it("exige une preuve de l'authentificateur et referme la session après activation MFA", async () => {
    const closed = vi.fn();
    vi.mocked(api.beginOwnMfa).mockResolvedValue({ secret: "TESTBASE32", provisioningUri: "otpauth://totp/Test", expiresAt: "2027-01-01T12:00:00Z" });
    vi.mocked(api.confirmOwnMfa).mockResolvedValue({ enabled: true });
    await render(<UserSecurityView required onSessionRevoked={closed} />);
    expect(container.textContent).toContain("avant d'accéder au stock");
    expect(container.textContent).not.toContain("compte administrateur");
    expect(container.textContent).not.toContain("Changer mon mot de passe");
    await fill("Votre mot de passe actuel", "private-password"); await submit();
    expect(api.confirmOwnMfa).not.toHaveBeenCalled();
    await fill("Code de l'authentificateur", "123456"); await submit();
    expect(api.confirmOwnMfa).toHaveBeenCalledWith({ password: "private-password", otpCode: "123456" });
    expect(closed).toHaveBeenCalledOnce();
  });
});
