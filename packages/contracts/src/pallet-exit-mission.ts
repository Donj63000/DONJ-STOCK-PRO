/**
 * Commentaire pedagogique :
 * Ce fichier concerne les contrats API partages entre backend et frontend.
 * Le fichier garde une responsabilite limitee pour que le projet reste maintenable.
 * Je commente ce code pour rendre l intention lisible et eviter les modifications futures dangereuses.
 * Les commentaires expliquent l intention metier sans changer le comportement du code.
 */
import type { ConfirmPalletExitRequest, PalletExitPlan } from "./pallet-exit";
import type { PalletStatusDto } from "./pallet";

export type PalletExitMissionStatusDto =
  | "READY"
  | "IN_PROGRESS"
  | "WAITING_RESTACK"
  | "CLOSED"
  | "ABORTED"
  | "NEEDS_RECOUNT";

export type PalletExitMissionActionKindDto =
  | "START"
  | "REMOVE_BLOCKER"
  | "SHIP_TARGET"
  | "PREPARE_TARGET"
  | "RESTACK"
  | "CLOSE"
  | "NEEDS_RECOUNT";

export type PalletExitMissionPalletRoleDto = "TARGET" | "BLOCKER";

export type PalletExitMissionLocationRejectionReasonDto =
  | "OCCUPIED"
  | "DAMAGED_RACK"
  | "ACCESS_BLOCKED"
  | "PALLET_TOO_HIGH"
  | "PALLET_TOO_HEAVY"
  | "UNSTABLE"
  | "SAFETY_ORDER"
  | "OTHER";

export interface CreatePalletExitMissionRequest extends ConfirmPalletExitRequest {
  deviceLabel?: string;
  idempotencyKey: string;
}

export interface PalletExitMissionSummary {
  operatorDisplayName?: string | null;
  expiresAt?: string;
  purpose?:"DIRECT_SHIP"|"ORDER_PREPARATION";
  outboundOrderId?:string|null;
  preparationPositionCode?:string|null;
  preparedPalletCodes?:string[];
  id: string;
  code: string;
  version: number;
  stopRequestedAt: string | null;
  stopReason: string | null;
  requiresReplanning: boolean;
  status: PalletExitMissionStatusDto;
  currentAction: PalletExitMissionActionKindDto;
  targetPalletCodes: string[];
  blockerPalletCodes: string[];
  removedPalletCodes: string[];
  shippedPalletCodes: string[];
  restackedPalletCodes: string[];
  totalPalletCount: number;
  blockerCount: number;
  rackLabels: string[];
  reason: string | null;
  createdByDisplayName: string | null;
  updatedAt: string;
  createdAt: string;
}

export interface ListPalletExitMissionsResponse {
  page: number;
  pageSize: number;
  total: number;
  missions: PalletExitMissionSummary[];
  generatedAt: string;
}

/** La lecture terrain commence par les missions ouvertes ; l'historique peut être filtré et paginé. */
export interface ListPalletExitMissionsQuery {
  page?: number | string;
  pageSize?: number | string;
  status?: PalletExitMissionStatusDto | "OPEN" | "ALL";
}

export interface PalletExitMissionPallet {
  id: string;
  code: string;
  role: PalletExitMissionPalletRoleDto;
  currentStatus: PalletStatusDto;
  currentLocationCode: string | null;
  initialStatus: PalletStatusDto;
  initialLocationId: string | null;
  initialLocationCode: string | null;
  initialRackId: string | null;
  initialRackLabel: string | null;
  aisle: string | null;
  bay: number | null;
  level: number | null;
  depth: number | null;
  isRemoved: boolean;
  isShipped: boolean;
  isPrepared?:boolean;
  isRestacked: boolean;
}

export interface PalletExitMissionRestackSuggestion {
  palletCode: string;
  toLocationId: string;
  toLocationCode: string;
  rackLabel: string;
  aisle: string;
  bay: number;
  level: number;
  depth: number;
  reason: string;
  warnings: string[];
}

export interface PalletExitMissionInstruction {
  action: PalletExitMissionActionKindDto;
  title: string;
  description: string;
  palletCode: string | null;
  destination: PalletExitMissionRestackSuggestion | null;
  availablePalletCodes: string[];
}

export interface PalletExitMissionDetails extends PalletExitMissionSummary {
  request: CreatePalletExitMissionRequest["request"];
  plan: PalletExitPlan;
  pallets: PalletExitMissionPallet[];
  unavailableLocationCodes: string[];
  nextInstruction: PalletExitMissionInstruction;
}

export interface CreatePalletExitMissionResponse {
  mission: PalletExitMissionDetails;
  message: string;
}

export interface PalletExitMissionMutationResponse {
  mission: PalletExitMissionDetails;
  message: string;
}

export interface StartPalletExitMissionRequest {
  expectedMissionVersion: number;
  idempotencyKey: string;
}

export interface RemovePalletExitMissionPalletRequest {
  verification?: PalletExitMissionScanVerification;
  palletCode: string;
  expectedMissionVersion: number;
  idempotencyKey: string;
}

export interface ShipPalletExitMissionTargetRequest {
  destinationVerification?:PalletExitMissionScanVerification;
  verification?: PalletExitMissionScanVerification;
  palletCode: string;
  expectedMissionVersion: number;
  idempotencyKey: string;
}

export interface RestackPalletExitMissionPalletRequest {
  verification?: PalletExitMissionScanVerification;
  palletCode: string;
  toLocationCode: string;
  expectedMissionVersion: number;
  idempotencyKey: string;
}

/** Les champs scannés sont distincts des objets proposés ; le serveur résout et compare les deux avant le geste.
 * Le secours manuel est réservé aux responsables et exige un motif conservé dans l'audit.
 * Le champ reste optionnel à la lecture des anciens contrats, mais toute nouvelle mutation l'exige côté serveur.
 */
export interface PalletExitMissionScanVerification {
  mode: "SCAN" | "MANUAL";
  palletCode: string;
  locationCode: string;
  manualReason?: string;
}

export interface RejectPalletExitMissionLocationRequest {
  locationCode: string;
  reason: PalletExitMissionLocationRejectionReasonDto;
  expectedMissionVersion: number;
  idempotencyKey: string;
}

export interface AbortPalletExitMissionRequest {
  reason: "OPERATOR_CANCELLED" | "PALLET_NOT_FOUND" | "RACK_MISMATCH" | "SAFETY_STOP" | "OTHER";
  expectedMissionVersion: number;
  idempotencyKey: string;
}

/** Je prépare une destination visible sans réserver ni déplacer le stock. */
export interface PalletExitMissionRestackSuggestionResponse {
  missionVersion: number;
  palletCode: string;
  destination: PalletExitMissionRestackSuggestion | null;
}

/** Un responsable confirme le contrôle terrain avant de reprendre uniquement les remises interrompues. */
export interface RecoverPalletExitMissionRestackRequest {
  expectedMissionVersion: number;
  reason: string;
  confirmedOutsidePalletCodes: string[];
  idempotencyKey: string;
}
