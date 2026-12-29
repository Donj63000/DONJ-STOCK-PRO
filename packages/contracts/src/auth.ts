/**
 * Commentaire pedagogique :
 * Ce fichier concerne les contrats API partages entre backend et frontend.
 * Le fichier garde une responsabilite limitee pour que le projet reste maintenable.
 * Je commente ce code pour rendre l intention lisible et eviter les modifications futures dangereuses.
 * Les commentaires expliquent l intention metier sans changer le comportement du code.
 */
export type UserRoleDto = "READ_ONLY" | "OPERATOR" | "FORKLIFT_DRIVER" | "STOCK_MANAGER" | "ADMIN";

export interface AuthenticatedUserDto {
  id: string;
  username: string;
  displayName: string;
  roles: UserRoleDto[];
  mfaRequired?: boolean;
}

export interface LoginRequest {
  username: string;
  password: string;
  otpCode?: string;
}

export interface AuthSessionResponse {
  user: AuthenticatedUserDto;
  csrfToken: string;
}
