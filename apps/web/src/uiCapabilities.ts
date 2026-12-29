/**
 * Je traduis les rôles reçus de l'API en actions visibles dans l'interface.
 * Cette table suit les gardes serveur : elle évite les boutons trompeurs, sans remplacer ses autorisations.
 * Une réponse inconnue ou sans rôle n'accorde aucune action de modification.
 */
import type { UserRoleDto } from "@rack-stock-pro/contracts";
import { createContext, useContext } from "react";

export interface UiCapabilities {
  readonly canCreatePallet: boolean;
  readonly canMovePallet: boolean;
  readonly canCorrectPallet: boolean;
  readonly canPrintLabels: boolean;
  readonly canPrintFirstPalletLabel?: boolean;
  readonly canManageCatalogue: boolean;
  readonly canManageRacks: boolean;
  readonly canManageInstallation: boolean;
  readonly canCreateExitMission: boolean;
  readonly canExecuteExitMission: boolean;
  readonly canSuperviseExitMission: boolean;
}

/** Une action critique ne doit pas perdre sa vue tant que sa réponse serveur reste à attendre ou à vérifier. */
export interface NavigationProtection {
  readonly pending: boolean;
  readonly uncertain: boolean;
}

export type MainViewKey = "home" | "installation" | "catalogue" | "add-pallet" | "scan" | "labels" | "edit-pallet"
  | "stock" | "pallet-movement" | "pallet-exit" | "pallet-exit-missions" | "rack-map" | "rack-editor" | "users" | "security" | "exports" | "integrations" | "receipts" | "external-codes" | "imports" | "inventory" | "anomalies" | "batch-quality" | "stock-summary" | "outbound-orders" | "transfers";

/** Les champs imbriqués reçoivent les mêmes droits que leur écran ; isolés, ils restent en consultation. */
export const UiCapabilitiesContext = createContext<UiCapabilities>(getUiCapabilities([]));
export function useUiCapabilities(): UiCapabilities { return useContext(UiCapabilitiesContext); }
/** Je remonte une mutation imbriquée au shell sans transporter de données ou d'identité métier. */
export const NavigationProtectionContext = createContext<(protection: NavigationProtection | null) => void>(() => undefined);
export function useNavigationProtectionReporter(): (protection: NavigationProtection | null) => void { return useContext(NavigationProtectionContext); }

/** Je regroupe les droits des contrôleurs palettes, étiquettes, catalogues, racks, installation et missions. */
export function getUiCapabilities(roles: readonly UserRoleDto[]): UiCapabilities {
  const allowed = (...required: UserRoleDto[]): boolean => required.some(role => roles.includes(role));
  return {
    canCreatePallet: allowed("OPERATOR", "STOCK_MANAGER", "ADMIN"),
    canMovePallet: allowed("FORKLIFT_DRIVER", "STOCK_MANAGER", "ADMIN"),
    canCorrectPallet: allowed("STOCK_MANAGER", "ADMIN"),
    canPrintLabels: allowed("STOCK_MANAGER", "ADMIN"),
    canPrintFirstPalletLabel: allowed("OPERATOR", "STOCK_MANAGER", "ADMIN"),
    canManageCatalogue: allowed("STOCK_MANAGER", "ADMIN"),
    canManageRacks: allowed("ADMIN"),
    canManageInstallation: allowed("ADMIN"),
    canCreateExitMission: allowed("OPERATOR", "FORKLIFT_DRIVER", "STOCK_MANAGER", "ADMIN"),
    canExecuteExitMission: allowed("FORKLIFT_DRIVER", "STOCK_MANAGER", "ADMIN"),
    canSuperviseExitMission: allowed("STOCK_MANAGER", "ADMIN"),
  };
}
