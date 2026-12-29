/** Je relie la demande commerciale, les palettes entières réservées, leur préparation réelle et le départ.
 * Une palette préparée reste présente et réservée ; seul le départ crée le mouvement SHIP immuable.
 */
import type {CalculatePalletExitResponse} from './pallet-exit';
import type {PalletExitMissionScanVerification} from './pallet-exit-mission';
export type OutboundOrderStatusDto='OPEN'|'PARTIALLY_SHIPPED'|'CLOSED'|'CANCELLED';
export type OutboundAllocationStateDto='ALLOCATED'|'PREPARED'|'LOADED'|'SHIPPED'|'RELEASED';
export interface OutboundOrderLineDto {id:string;productId:string;productReference:string;productName:string;unitId:string;unitLabel:string;quantity:string;allocatedQuantity:string;shippedQuantity:string;missingQuantity:string;surplusQuantity:string;}
export interface OutboundAllocationDto {id:string;palletCode:string;state:OutboundAllocationStateDto;positionCode:string;missionId:string|null;missionCode:string|null;missionStatus?:string|null;currentLocationCode:string|null;version:number;items:Array<{productId:string;productReference:string;unitLabel:string;quantity:string}>;}
export interface OutboundOrderSummaryDto {id:string;code:string;siteId:string;siteCode:string;externalReference:string|null;sourceSystem:string;destination:string;requestedDepartureAt:string|null;status:OutboundOrderStatusDto;version:number;allocationCount:number;preparedCount:number;shippedCount:number;createdAt:string;}
/** Je conserve l'unité avec la référence pour ne jamais confondre quantité et masse. */
export interface OrderBalanceRow {
  productId:string; productReference:string; unitId:string; unitLabel:string;
  ordered:string; selected:string; delta:string; unrequested:boolean;
}
export interface OutboundPolicy {
  version:number; surplus:"FORBID"|"TOLERANCE"|"MANAGER"; unrequested:"FORBID"|"MANAGER";
  tolerances:Array<{productId:string; productReference:string; unitId:string; unitLabel:string; quantity:string}>;
}
export interface OutboundConsent {policyVersion:number; surplusReason?:string; unrequestedReason?:string;}
export interface OutboundPreview {policy:OutboundPolicy; balance:OrderBalanceRow[];}
export interface OutboundOrderDetailsDto extends OutboundOrderSummaryDto {balance?:OrderBalanceRow[];approvedPolicyVersion?:number|null;lines:OutboundOrderLineDto[];allocations:OutboundAllocationDto[];}
export interface CreateOutboundOrderRequest {siteId:string;externalReference?:string|null;sourceSystem?:string;destination:string;requestedDepartureAt?:string|null;reason:string;lines:Array<{productId:string;quantity:string}>;idempotencyKey:string;}
export interface OutboundAllocationPlanRequest {lineId:string;proposalId:string;planId?:string;selectedPalletCodes:string[];}
export interface AllocateOutboundOrderRequest {consent?:OutboundConsent;expectedVersion:number;plans:OutboundAllocationPlanRequest[];destinations:Array<{palletCode:string;positionCode:string}>;reason:string;idempotencyKey:string;}
export interface PrepareOutboundAllocationRequest {expectedVersion:number;idempotencyKey:string;}
export interface LoadOutboundAllocationRequest {expectedVersion:number;verification:PalletExitMissionScanVerification;idempotencyKey:string;}
export interface DepartOutboundOrderRequest {expectedVersion:number;verifications:PalletExitMissionScanVerification[];reason:string;idempotencyKey:string;}
export interface CancelOutboundOrderRequest {expectedVersion:number;reason:string;idempotencyKey:string;}
export interface OutboundOrderSuggestionsDto {line:OutboundOrderLineDto;calculation:CalculatePalletExitResponse;}
export interface PrepareOutboundAllocationResponse {order:OutboundOrderDetailsDto;missionCode:string;}
export interface ShippingPositionDto {id:string;code:string;kind:'SHIPPING_DOCK';siteId:string;siteCode:string;zoneId:string;zoneCode:string;label:string;status:string;isGroundLevel:boolean;maxWeightKg:string|null;heightMm:number|null;palletCode:string|null;reservedForPalletCode:string|null;}
