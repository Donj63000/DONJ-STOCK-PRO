/** Je décris la réception physique avant rangement : chaque palette garde une position individualisée.
 * Les mesures inconnues restent NULL au quai d'attente ; la confirmation puis l'admission en rack restent explicites.
 */
import type { CreatePalletItemRequest } from "./pallet";

export type ReceiptStatusDto="OPEN"|"CLOSED";
export type PalletReceiptStateDto="NONE"|"WAITING_CHECK"|"READY_FOR_PUTAWAY"|"PUTAWAY";

/** Une position de réception n'est pas un faux rack et ne porte aucun niveau/profondeur inventé. */
export interface ReceivingPositionDto {
  id:string;
  code:string;
  kind:"RECEIVING_DOCK"|"SHIPPING_DOCK"|"TRANSFER_DOCK";
  siteId:string;
  siteCode:string;
  zoneId:string;
  zoneCode:string;
  label:string;
  version:number;
  status:"AVAILABLE"|"OCCUPIED"|"BLOCKED"|"MAINTENANCE"|"DISABLED"|"RESERVED";
  isGroundLevel:boolean;
  maxWeightKg:string|null;
  heightMm:number|null;
  palletCode:string|null;
}

export interface CreateReceivingPositionRequest {
  zoneId:string;
  positionCode:string;
  label:string;
  isGroundLevel:boolean;
  maxWeightKg:string|null;
  heightMm:number|null;
  reason:string;
}

export interface ReceiptPalletDto {
  id:string;
  code:string;
  version:number;
  receiptState:PalletReceiptStateDto;
  currentLocationCode:string|null;
  locationKind:"RACK_SLOT"|"RECEIVING_DOCK"|"SHIPPING_DOCK"|"TRANSFER_DOCK"|null;
  grossWeightKg:string|null;
  heightMm:number|null;
  palletSupportId:string;
  productSummary:string;
}

export interface ReceiptSummaryDto {
  id:string;
  code:string;
  siteId:string;
  siteCode:string;
  externalReference:string|null;
  sourceSystem:string;
  status:ReceiptStatusDto;
  version:number;
  palletCount:number;
  waitingCount:number;
  createdAt:string;
  createdByDisplayName:string;
}

export interface ReceiptDetailsDto extends ReceiptSummaryDto { pallets:ReceiptPalletDto[]; }

export interface CreateReceiptRequest {
  siteId:string;
  externalReference?:string|null;
  sourceSystem?:string;
  reason:string;
  idempotencyKey:string;
}

/** La réception utilise une intention de palette stable ; elle ne confirme jamais le rangement en rack. */
export interface ReceivePalletRequest {
  expectedReceiptVersion:number;
  idempotencyKey:string;
  locationCode:string;
  palletSupportId:string;
  storageCategoryId?:string|null;
  grossWeightKg:string|null;
  heightMm:number|null;
  items:CreatePalletItemRequest[];
}

export interface CheckReceivedPalletRequest {
  expectedPalletVersion:number;
  grossWeightKg:string;
  heightMm:number;
  reason:string;
  idempotencyKey:string;
}

export interface CloseReceiptRequest { expectedVersion:number;reason:string;idempotencyKey:string; }
