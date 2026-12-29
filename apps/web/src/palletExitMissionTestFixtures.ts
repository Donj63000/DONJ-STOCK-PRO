/** Je fournis des missions isolées aux tests d'interface ; ces données ne sont jamais importées dans une base métier. */
import type { PalletExitMissionDetails, PalletExitMissionRestackSuggestion, PalletExitMissionPallet } from "@rack-stock-pro/contracts";

/** Une destination complète permet de vérifier ce que l'opérateur confirme réellement. */
export function restackDestination(palletCode = "PAL-BLOCK-A", toLocationCode = "SITE-ZONE-A1-02-N1-P01"): PalletExitMissionRestackSuggestion {
  return { palletCode, toLocationId: toLocationCode, toLocationCode, rackLabel: "SITE / ZONE A1 02", aisle: "A1", bay: 2, level: 1, depth: 1, reason: "Compatible", warnings: [] };
}
function outsidePallet(code: string): PalletExitMissionPallet {
  return { id: code, code, role: "BLOCKER", currentStatus: "IN_STOCK", currentLocationCode: null, initialStatus: "IN_STOCK",
    initialLocationId: `${code}-source`, initialLocationCode: "SITE-ZONE-A1-01-N1-P01", initialRackId: "source", initialRackLabel: "SITE / ZONE A1 01",
    aisle: "A1", bay: 1, level: 1, depth: 1, isRemoved: true, isShipped: false, isRestacked: false };
}
/** La mission possède deux palettes dehors afin de tester le choix alternatif et la reprise supervisée. */
export function missionFixture(overrides: Partial<PalletExitMissionDetails> = {}): PalletExitMissionDetails {
  return { id: "mission", code: "RPM-2026-000001", version: 7, stopRequestedAt: null, stopReason: null, requiresReplanning: false,
    status: "WAITING_RESTACK", currentAction: "RESTACK", targetPalletCodes: ["PAL-TARGET"], blockerPalletCodes: ["PAL-BLOCK-A", "PAL-BLOCK-B"],
    removedPalletCodes: ["PAL-BLOCK-A", "PAL-BLOCK-B"], shippedPalletCodes: ["PAL-TARGET"], restackedPalletCodes: [], totalPalletCount: 3, blockerCount: 2,
    rackLabels: ["SITE / ZONE A1 01"], reason: null, createdByDisplayName: "Responsable", createdAt: "2026-01-01T00:00:00Z", updatedAt: "2026-01-01T00:00:00Z",
    request: { productId: "product" }, plan: { id: "plan", selectedPallets: [], palletCount: 1, totalQuantity: 1, unitLabel: "pièce",
      targetQuantity: 1, quantityGap: 0, missingQuantity: 0, surplusQuantity: 0, quantityCoveragePercent: 100, uniqueRackCount: 1,
      rackKeys: ["SITE::ZONE::A1::1"], blockedByPalletCodes: ["PAL-BLOCK-A", "PAL-BLOCK-B"], depthBlockedByPalletCodes: [], heightBlockedByPalletCodes: [],
      accessCost: { estimatedSeconds: 0, estimatedMinutes: 0, palletPickSeconds: 0, blockerHandlingSeconds: 0, depthBlockerHandlingSeconds: 0,
        heightBlockerHandlingSeconds: 0, depthTravelSeconds: 0, liftSeconds: 0, approachTravelSeconds: 0, rackManeuverSeconds: 0, rackSwitchSeconds: 0, fifoPenaltySeconds: 0, score: 0 },
      selectionScore: { total: 0, accessScore: 0, dlcScore: 0, quantityScore: 0, routeScore: 0, blockerScore: 0, palletCountScore: 0, reasonCode: "BALANCED_SCORE" },
      selectionReason: "Test", warnings: [] }, pallets: [outsidePallet("PAL-BLOCK-A"), outsidePallet("PAL-BLOCK-B")], unavailableLocationCodes: [],
    nextInstruction: { action: "RESTACK", title: "Remettre la palette", description: "Remettez à l'adresse confirmée", palletCode: "PAL-BLOCK-A",
      destination: restackDestination(), availablePalletCodes: ["PAL-BLOCK-A", "PAL-BLOCK-B"] }, ...overrides };
}
