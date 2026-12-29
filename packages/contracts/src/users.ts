/** Je partage les commandes de gestion d'équipe sans exposer les hashes, secrets MFA ou jetons de session. */
import type { UserRoleDto } from "./auth";

export interface TeamUserDto {
  id: string; username: string; displayName: string; status: "ACTIVE" | "DISABLED" | "ARCHIVED";
  roles: UserRoleDto[]; version: number; mfaEnabled: boolean; activeSessions: number; activationPending: boolean;
}
export interface ListTeamUsersResponse { items: TeamUserDto[]; page: number; pageSize: number; total: number }
export interface ReauthenticateRequest { password: string; reason: string }
export interface InviteUserRequest extends ReauthenticateRequest { username: string; displayName: string; roles: UserRoleDto[] }
export interface UpdateTeamUserRequest extends ReauthenticateRequest {
  expectedVersion: number; roles: UserRoleDto[]; status: "ACTIVE" | "DISABLED";
}
export interface IssueUserRecoveryRequest extends ReauthenticateRequest { expectedVersion: number }
/** Le jeton apparaît une seule fois pour remise manuelle sécurisée ; il n'est jamais conservé dans un journal. */
export interface UserAccessLinkResponse { token: string; expiresAt: string; purpose: "INVITE" | "RECOVERY"; userId: string }
export interface AcceptUserAccessRequest { token: string; newPassword: string }
export interface ChangeOwnPasswordRequest { currentPassword: string; newPassword: string }
export interface BeginMfaRequest { password: string }
export interface ConfirmMfaRequest { password: string; otpCode: string }
export interface MfaEnrollmentResponse { secret: string; provisioningUri: string; expiresAt: string }
