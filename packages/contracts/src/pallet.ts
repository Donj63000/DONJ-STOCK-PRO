/**
 * Commentaire pedagogique :
 * Ce fichier concerne les contrats API partages entre backend et frontend.
 * Le fichier garde une responsabilite limitee pour que le projet reste maintenable.
 * Je commente ce code pour rendre l intention lisible et eviter les modifications futures dangereuses.
 * Les commentaires expliquent l intention metier sans changer le comportement du code.
 */
import type { MovementTypeDto } from "./movement";
import type { OperationScopeInput, StockReadScopeInput } from "./operation-scope";

import type { PalletCharacteristicReferenceDto } from "./pallet-characteristic";

export type PalletStatusDto =
  | "CREATED"
  | "IN_STOCK"
  | "RESERVED"
  | "PICKING"
  | "LOADED"
  | "IN_TRANSIT"
  | "SHIPPED"
  | "BLOCKED"
  | "QUARANTINE"
  | "DAMAGED"
  | "MISSING"
  | "ARCHIVED";

/**
 * Je garde ce resume volontairement court : il sert aux listes et aux recherches rapides.
 * Les details sensibles comme les lots complets sont charges par les endpoints de detail.
 */
export interface PalletSummary {
  id: string;
  code: string;
  status: PalletStatusDto;
  currentLocationCode: string | null;
  expectedWeightKg: string | null;
  heightMm: number | null;
}

export interface PalletItemSummary {
  productReference: string;
  batchLotNumber: string | null;
  quantity: string;
  unit: string;
  qualityStatus: "OK" | "QUARANTINE" | "DAMAGED" | "BLOCKED";
}

/** Je sépare quantité commerciale et masse ; un lot et sa date restent facultatifs. */
export interface CreatePalletItemRequest {
  productId: string;
  quantity: string;
  lotNumber?: string | null;
  dlc?: string | null;
  netWeightKg?: string | null;
}

export type PalletItemQualityStatusDto = "OK" | "QUARANTINE" | "DAMAGED" | "BLOCKED";

/**
 * Ce contrat de creation transporte l'intention de l'operateur.
 * Le backend reste responsable de verifier emplacement, poids, hauteur et audit.
 */
export interface CreatePalletRequest extends OperationScopeInput {
  /** Je garde le même identifiant de réception jusqu'à savoir si le serveur l'a enregistrée. */
  idempotencyKey: string;
  grossWeightKg: string | null;
  heightMm: number | null;
  receiptId?: string;
  expectedReceiptVersion?: number;
  palletSupportId: string;
  palletCharacteristicIds?: string[];
  locationCode: string;
  storageCategoryId?: string | null;
  items: CreatePalletItemRequest[];
}

export interface PutawaySuggestionRequest extends OperationScopeInput {
  grossWeightKg: string;
  heightMm: number;
  palletSupportId: string;
  storageCategoryId?: string | null;
  items: CreatePalletItemRequest[];
  limit?: number;
}

/**
 * Une suggestion de rangement est une aide non bloquante : elle explique ou ranger,
 * mais elle ne reserve pas l'emplacement et ne remplace pas la transaction finale.
 */
export interface PutawaySuggestion {
  locationCode: string;
  aisle: string;
  bay: number;
  level: number;
  depth: number;
  rackAccessMode: "SINGLE_SIDE_LIFO" | "DOUBLE_SIDE" | "DRIVE_IN" | "PUSH_BACK" | "FREE";
  score: number;
  reason: string;
  warnings: string[];
  sameProductPalletCount: number;
  sameLotPalletCount: number;
  nearestDlc: string | null;
}

export interface PutawaySuggestionResponse {
  recommendations: PutawaySuggestion[];
  generatedAt: string;
  message: string | null;
}

export interface MovePalletSuggestionRequest extends OperationScopeInput {
  limit?: number;
}

export type MovePalletSuggestionResponse = PutawaySuggestionResponse;

export interface CreatedPalletItemDto extends StockPalletItemSummary {
  lotNumber: string | null;
}

export interface CreatedPalletDto {
  id: string;
  code: string;
  status: "IN_STOCK";
  currentLocationCode: string;
  storageCategoryId: string | null;
  palletSupportId: string;
  palletSupportLabel: string;
  storageCategoryLabel: string | null;
  palletCharacteristics: PalletCharacteristicReferenceDto[];
  grossWeightKg: string | null;
  heightMm: number | null;
  netWeightKg: string | null;
  productReference: string;
  productName: string;
  productId: string;
  familyId: string | null;
  familyLabel: string | null;
  formatId: string | null;
  formatLabel: string | null;
  lotNumber: string | null;
  dlc: string | null;
  items: CreatedPalletItemDto[];
  isMixed: boolean;
}

export interface CreatePalletResponse {
  pallet: CreatedPalletDto;
  movementId: string;
  auditLogId: string;
}

export interface ListPalletsQuery extends StockReadScopeInput {
  q?: string;
  status?: PalletStatusDto;
  productId?: string;
  familyId?: string;
  formatId?: string;
  storageCategoryId?: string;
  palletSupportId?: string;
  palletCharacteristicIds?: string[];
  lotNumber?: string;
  dlcFrom?: string;
  dlcTo?: string;
  grossWeightMinKg?: string;
  grossWeightMaxKg?: string;
  netWeightMinKg?: string;
  netWeightMaxKg?: string;
  heightMinMm?: number;
  heightMaxMm?: number;
  isMixed?: boolean;
  aisle?: string;
  page?: number;
  pageSize?: number;
}

export interface StockPalletItemSummary {
  productReference: string;
  productName: string;
  productId: string;
  familyId: string | null;
  familyLabel: string | null;
  formatId: string | null;
  formatLabel: string | null;
  batchLotNumber: string | null;
  dlc: string | null;
  netWeightKg: string | null;
  quantity: string;
  unitId: string;
  unitLabel: string;
  /** Le statut effectif reste fourni par le serveur. Les deux origines
   * facultatives aident le responsable à traiter la bonne cause. */
  qualityStatus: PalletItemQualityStatusDto;
  batchId?: string | null;
  lineQualityStatus?: PalletItemQualityStatusDto;
  batchQualityStatus?: PalletItemQualityStatusDto | null;
}

export interface StockPalletSummary {
  /** Je réutilise le périmètre physique fourni par le serveur, y compris au quai. */
  siteId?: string | null;
  zoneId?: string | null;
  transferCode?:string|null;
  transferState?:"NONE"|"PLANNED"|"IN_TRANSIT"|"ARRIVED"|"PUTAWAY";
  /** La présence physique au quai reste distincte de la disponibilité pour la sortie. */
  receiptState?: "NONE"|"WAITING_CHECK"|"READY_FOR_PUTAWAY"|"PUTAWAY";
  /** Le bon de transfert indique où finir le contrôle au quai destinataire. */
  transferId?: string | null;
  missionReserved?: boolean;
  locationKind?: "RACK_SLOT"|"RECEIVING_DOCK"|"SHIPPING_DOCK"|"TRANSFER_DOCK"|null;
  id: string;
  code: string;
  status: PalletStatusDto;
  productReference: string | null;
  productName: string | null;
  productId: string | null;
  familyId: string | null;
  familyLabel: string | null;
  formatId: string | null;
  formatLabel: string | null;
  batchLotNumber: string | null;
  dlc: string | null;
  storageCategoryId: string | null;
  palletSupportId: string;
  palletSupportLabel: string;
  storageCategoryLabel: string | null;
  palletCharacteristics: PalletCharacteristicReferenceDto[];
  grossWeightKg: string | null;
  netWeightKg: string | null;

  items: StockPalletItemSummary[];
  isMixed: boolean;
  currentLocationCode: string | null;
  aisle: string | null;
  bay: number | null;
  level: number | null;
  depth: number | null;
  lastMovementType: MovementTypeDto | null;
  lastMovementAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface StockPalletDetails extends StockPalletSummary {
  sscc: string | null;
  heightMm: number | null;
  /**
   * Version optimiste envoyee lors d'une correction pour refuser l'ecrasement
   * d'une modification plus recente.
   */
  version: number;
}

export interface ListPalletsResponse {
  items: StockPalletSummary[];
  total: number;
  page: number;
  pageSize: number;
}

export type CorrectablePalletStatusDto = Extract<
  PalletStatusDto,
  "IN_STOCK" | "RESERVED" | "BLOCKED" | "QUARANTINE" | "DAMAGED"
>;

export interface CorrectPalletItemRequest extends CreatePalletItemRequest {
  qualityStatus: PalletItemQualityStatusDto;
}

export interface CorrectPalletRequest extends OperationScopeInput {
  /** Un UUID explicite permet de consulter le résultat après une réponse perdue. */
  idempotencyKey?: string;
  expectedVersion: number;
  reason: string;
  sscc?: string | null;
  grossWeightKg: string;
  heightMm: number;
  palletSupportId: string;
  palletCharacteristicIds: string[];
  storageCategoryId: string | null;
  status: CorrectablePalletStatusDto;
  items: CorrectPalletItemRequest[];
}

export interface CorrectPalletResponse {
  pallet: StockPalletDetails;
  movementId: string;
  auditLogId: string;
}
