/**
 * Je compare les actions d'interface aux rôles réellement acceptés par les contrôleurs API.
 * Les tests couvrent chaque rôle et leur cumul afin qu'un rôle de consultation ne gagne jamais une mutation.
 */
import { describe, expect, it } from "vitest";
import type { UserRoleDto } from "@rack-stock-pro/contracts";
import { getUiCapabilities, type UiCapabilities } from "./uiCapabilities";

const keys: readonly (keyof UiCapabilities)[] = ["canCreatePallet", "canMovePallet", "canCorrectPallet", "canPrintLabels",
  "canPrintFirstPalletLabel", "canManageCatalogue", "canManageRacks", "canManageInstallation", "canCreateExitMission", "canExecuteExitMission", "canSuperviseExitMission"];

describe("capacités de l'interface", () => {
  /** Je rends chaque ligne de la matrice explicite pour détecter une extension de droits accidentelle. */
  it.each<{ role: UserRoleDto; allowed: readonly (keyof UiCapabilities)[] }>([
    { role: "READ_ONLY", allowed: [] },
    { role: "OPERATOR", allowed: ["canCreatePallet", "canPrintFirstPalletLabel", "canCreateExitMission"] },
    { role: "FORKLIFT_DRIVER", allowed: ["canMovePallet", "canCreateExitMission", "canExecuteExitMission"] },
    { role: "STOCK_MANAGER", allowed: ["canCreatePallet", "canMovePallet", "canCorrectPallet", "canPrintLabels", "canPrintFirstPalletLabel", "canManageCatalogue", "canCreateExitMission", "canExecuteExitMission", "canSuperviseExitMission"] },
    { role: "ADMIN", allowed: keys },
  ])("suit les permissions serveur pour $role", ({ role, allowed }) => {
    const capabilities = getUiCapabilities([role]);
    for (const key of keys) expect(capabilities[key], key).toBe(allowed.includes(key));
  });

  it("cumule seulement les droits des rôles reçus et refuse les mutations sans rôle", () => {
    const combined = getUiCapabilities(["OPERATOR", "FORKLIFT_DRIVER"]);
    expect(combined.canCreatePallet).toBe(true);
    expect(combined.canMovePallet).toBe(true);
    expect(combined.canSuperviseExitMission).toBe(false);
    expect(Object.values(getUiCapabilities([]))).toEqual(keys.map(() => false));
  });
});
