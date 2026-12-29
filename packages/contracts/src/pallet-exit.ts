/**
 * Commentaire pedagogique :
 * Ce fichier concerne les contrats API partages entre backend et frontend.
 * Le fichier garde une responsabilite limitee pour que le projet reste maintenable.
 * Je commente ce code pour rendre l intention lisible et eviter les modifications futures dangereuses.
 * Les commentaires expliquent l intention metier sans changer le comportement du code.
 */
import type {
  PalletStatusDto,
  StockPalletItemSummary,
} from "./pallet";
import type { PalletCharacteristicReferenceDto } from "./pallet-characteristic";
import type { OperationScopeInput } from "./operation-scope";

export type PalletExitDlcPreferenceDto =
  | "FEFO"
  | "SHORTEST_DLC"
  | "LONGEST_DLC"
  | "TARGET_DATE"
  | "DATE_WINDOW"
  | "IGNORE_DLC";

export type PalletExitOptimizationModeDto = "BALANCED" | "DLC_PRIORITY" | "ACCESS_FIRST" | "FEFO_STRICT";

export interface CalculatePalletExitRequest extends OperationScopeInput {
  productId: string;
  storageCategoryId?: string;
  palletCharacteristicIds?: string[];
  aisle?: string;
  lotNumber?: string;

  /** Je compte le produit choisi dans son unité, sans conversion implicite en masse. */
  targetQuantity?: number;

  dlcPreference?: PalletExitDlcPreferenceDto;
  targetDlc?: string;
  dlcFrom?: string;
  dlcTo?: string;
  maxDlcDeltaDays?: number;
  maxDlcDeltaYears?: number;
  optimizationMode?: PalletExitOptimizationModeDto;
  maxAlternatives?: number;
}

export interface ConfirmPalletExitRequest {
  /** Je confirme une preuve serveur précise, jamais une simple liste de codes recalculée. */
  proposalId: string;
  request: CalculatePalletExitRequest;
  selectedPalletCodes: string[];
  planId?: string;
  reason?: string;
  idempotencyKey?: string;
}

export interface ConfirmPalletExitMovement {
  movementId: string;
  palletId: string;
  palletCode: string;
  fromLocationId: string | null;
  fromLocationCode: string | null;
}

export interface ConfirmPalletExitResponse {
  operationId: string;
  planId: string;
  palletCount: number;
  palletCodes: string[];
  totalQuantity: number;
  unitLabel: string;
  targetQuantity: number | null;
  missingQuantity: number;
  surplusQuantity: number;
  requiresSurplusHandling: boolean;
  movements: ConfirmPalletExitMovement[];
  completedAt: string;
  message: string;
}

export interface PalletExitAccessCost {
  estimatedSeconds: number;
  estimatedMinutes: number;
  palletPickSeconds: number;
  blockerHandlingSeconds: number;
  depthBlockerHandlingSeconds: number;
  heightBlockerHandlingSeconds: number;
  depthTravelSeconds: number;
  liftSeconds: number;
  approachTravelSeconds: number;
  rackManeuverSeconds: number;
  rackSwitchSeconds: number;
  fifoPenaltySeconds: number;
  score: number;
}

export interface PalletExitSelectionScore {
  total: number;
  accessScore: number;
  dlcScore: number;
  blockerScore: number;
  reasonCode:
    | "FEFO_STRICT"
    | "BALANCED_SCORE"
    | "ACCESS_FIRST"
    | "DLC_PRIORITY"
    | "DIRECT_MATCH"
    | "MISSING_DLC";
}

export interface PalletExitPlanScore {
  total: number;
  accessScore: number;
  dlcScore: number;
  quantityScore: number;
  routeScore: number;
  blockerScore: number;
  palletCountScore: number;
  reasonCode:
    | "TARGET_REACHED"
    | "TARGET_CLOSEST"
    | "TARGET_PARTIAL_STOCK"
    | "NO_TARGET_SINGLE"
    | "FEFO_STRICT"
    | "ACCESS_FIRST"
    | "DLC_PRIORITY"
    | "BALANCED_SCORE";
}

export interface PalletExitCandidate {
  id: string;
  code: string;
  status: PalletStatusDto;
  currentLocationCode: string;
  aisle: string;
  bay: number;
  level: number;
  depth: number;
  rackKey: string;
  productReference: string | null;
  productName: string | null;
  productId: string;
  familyId: string | null;
  familyLabel: string | null;
  formatId: string | null;
  formatLabel: string | null;
  storageCategoryId: string | null;
  storageCategoryLabel: string | null;
  palletSupportId: string;
  palletSupportLabel: string;
  palletCharacteristics: PalletCharacteristicReferenceDto[];
  batchLotNumber: string | null;
  dlc: string | null;
  grossWeightKg: string | null;
  netWeightKg: string | null;
  quantity: string | null;
  unitLabel: string | null;
  /** Les nouvelles projections portent l'ID SQL ; seuls les plans historiques peuvent en être dépourvus. */
  matchingItems: Array<StockPalletItemSummary & { id?: string }>;
  /** Chaque ligne figure exactement une fois ; ce champ est absent seulement dans les anciens plans archivés. */
  accompanyingItems?: PalletExitContentItem[];
  contentPartitionVersion?: 1;
  isMixed: boolean;
  fifoRank: number;
  dlcDeltaDays: number | null;
  latestDlcDeltaDays: number | null;
  dlcTargetDeltaDays: number | null;
  blockingPalletCount: number;
  blockedByPalletCodes: string[];
  depthBlockedByPalletCodes: string[];
  heightBlockedByPalletCodes: string[];
  accessCost: PalletExitAccessCost;
  selectionScore: PalletExitSelectionScore;
  selectionReason: string;
}

export interface PalletExitPlan {
  id: string;
  /** Une préparation persiste cette preuve pendant trente minutes ; un calcul consultatif n'en possède pas. */
  proposalId?: string;
  expiresAt?: string;
  selectedPallets: PalletExitCandidate[];
  palletCount: number;
  totalQuantity: number;
  unitLabel: string;
  targetQuantity: number | null;
  quantityGap: number | null;
  missingQuantity: number;
  surplusQuantity: number;
  quantityCoveragePercent: number | null;
  uniqueRackCount: number;
  rackKeys: string[];
  blockedByPalletCodes: string[];
  depthBlockedByPalletCodes: string[];
  heightBlockedByPalletCodes: string[];
  accessCost: PalletExitAccessCost;
  selectionScore: PalletExitPlanScore;
  selectionReason: string;
  warnings: string[];
}

/** L'identifiant SQL distingue deux lots ou dates d'un même produit sans inventer une conversion de quantité. */
export interface PalletExitContentItem extends StockPalletItemSummary {
  id: string;
}

export interface PalletExitStrategy {
  mode: PalletExitOptimizationModeDto;
  dlcPreference: PalletExitDlcPreferenceDto;
  maxDlcDeltaDays: number;
  maxDlcDeltaYears: number;
  timingModel: {
    palletPickSeconds: number;
    blockerMoveSeconds: number;
    heightBlockerMoveSeconds: number;
    depthStepSeconds: number;
    levelLiftSeconds: number;
    rackManeuverSeconds: number;
    rackSwitchSeconds: number;
    travelMmPerSecond: number;
  };
  quantityModel: {
    unit: string;
    resolution: number;
    beamWidth: number;
    maxSelectedPallets: number;
    maxOveragePercent: number;
    maxOverage: number;
  };
  scoringWeights: {
    accessMultiplier: number;
    dlcDayPenaltySeconds: number;
    blockerPenaltySeconds: number;
    missingDlcPenaltySeconds: number;
    missingQuantityPenaltySeconds: number;
    surplusQuantityPenaltySeconds: number;
    rackSpreadPenaltySeconds: number;
    palletCountPenaltySeconds: number;
  };
}

export interface CalculatePalletExitResponse {
  request: {
    siteId?: string;
    zoneId?: string;
    productId: string;
      storageCategoryId?: string;
    palletCharacteristicIds?: string[];
    aisle?: string;
    lotNumber?: string;
    targetQuantity?: number;
    dlcPreference: PalletExitDlcPreferenceDto;
    targetDlc?: string;
    dlcFrom?: string;
    dlcTo?: string;
    /** Je restitue la tolérance dans l'unité demandée pour conserver son sens lors de la confirmation. */
    maxDlcDeltaDays?: number;
    maxDlcDeltaYears?: number;
    optimizationMode: PalletExitOptimizationModeDto;
    maxAlternatives: number;
  };
  recommendation: PalletExitPlan | null;
  alternatives: PalletExitPlan[];
  stats: {
    totalMatchingPallets: number;
    /** Un seul motif par palette, pour rapprocher les quantités sans doubler une exclusion. */
    exclusions?: Array<{ reason: string; count: number }>;
    eligiblePallets: number;
    eligibleQuantity: number;
    earliestDlc: string | null;
    latestDlc: string | null;
    generatedAt: string;
  };
  strategy: PalletExitStrategy;
}
