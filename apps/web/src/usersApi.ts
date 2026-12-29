/** Je réutilise le transport session/CSRF pour l'équipe et ne conserve aucun mot de passe ou lien dans le stockage. */
import type { AcceptUserAccessRequest, BeginMfaRequest, ChangeOwnPasswordRequest, ConfirmMfaRequest, InviteUserRequest,
  IssueUserRecoveryRequest, ListTeamUsersResponse, MfaEnrollmentResponse, ReauthenticateRequest, TeamUserDto,
  UpdateTeamUserRequest, UserAccessLinkResponse } from "@rack-stock-pro/contracts";
import { apiRequest } from "./apiClient";

export const listTeamUsers = (page = 1): Promise<ListTeamUsersResponse> => apiRequest(`/users?page=${page}`);
export const inviteTeamUser = (input: InviteUserRequest): Promise<UserAccessLinkResponse> => post("/users/invitations", input);
export const updateTeamUser = (id: string, input: UpdateTeamUserRequest): Promise<TeamUserDto> => apiRequest(`/users/${encodeURIComponent(id)}`, { method: "PATCH", body: JSON.stringify(input) });
export const issueUserRecovery = (id: string, input: IssueUserRecoveryRequest): Promise<UserAccessLinkResponse> => post(`/users/${encodeURIComponent(id)}/recovery`, input);
export const renewUserInvitation = (id: string, input: IssueUserRecoveryRequest): Promise<UserAccessLinkResponse> => post(`/users/${encodeURIComponent(id)}/renew-invitation`, input);
export const revokeUserSessions = (id: string, input: ReauthenticateRequest): Promise<{ revoked: true }> => post(`/users/${encodeURIComponent(id)}/revoke-sessions`, input);
export const resetUserMfa = (id: string, input: IssueUserRecoveryRequest): Promise<{ reset: true }> => post(`/users/${encodeURIComponent(id)}/reset-mfa`, input);
export const changeOwnPassword = (input: ChangeOwnPasswordRequest): Promise<{ changed: true }> => post("/users/me/password", input);
export const beginOwnMfa = (input: BeginMfaRequest): Promise<MfaEnrollmentResponse> => post("/users/me/mfa/begin", input);
export const confirmOwnMfa = (input: ConfirmMfaRequest): Promise<{ enabled: true }> => post("/users/me/mfa/confirm", input);
/** L'activation publique suit le même contrôle d'origine explicite que la connexion. */
export const acceptUserAccess = (input: AcceptUserAccessRequest): Promise<{ accepted: true }> => apiRequest("/users/accept-access", {
  method: "POST", headers: { "X-RackPro-Login": "1" }, body: JSON.stringify(input),
});
function post<T>(path: `/${string}`, input: unknown): Promise<T> { return apiRequest(path, { method: "POST", body: JSON.stringify(input) }); }
