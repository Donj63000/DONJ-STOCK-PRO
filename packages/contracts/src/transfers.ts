/** Je distingue la réservation au départ, le transport sans case occupée et la réception physique au site destinataire.
 * Le transfert garde l'identité de chaque palette et ses quantités ; aucune marchandise n'est disponible deux fois.
 */
import type {PalletExitMissionScanVerification} from './pallet-exit-mission';
export type StockTransferStatusDto='OPEN'|'IN_TRANSIT'|'PARTIALLY_RECEIVED'|'RECEIVED'|'CANCELLED'|'EXCEPTION';
export type StockTransferPalletStateDto='PLANNED'|'IN_TRANSIT'|'RECEIVED'|'MISSING'|'DAMAGED'|'CANCELLED';
export interface StockTransferPalletDto{awaitingPutaway?:boolean;id:string;palletId:string;palletCode:string;palletVersion:number;state:StockTransferPalletStateDto;sourceLocationCode:string;destinationLocationCode:string|null;currentLocationCode:string|null;grossWeightKg:string|null;heightMm:number|null;status:string;items:Array<{productReference:string;quantity:string;unitLabel:string}>;}
export interface StockTransferSummaryDto{id:string;code:string;sourceSiteId:string;sourceSiteCode:string;destinationSiteId:string;destinationSiteCode:string;externalReference:string|null;sourceSystem:string;status:StockTransferStatusDto;version:number;palletCount:number;inTransitCount:number;receivedCount:number;exceptionCount:number;createdAt:string;}
export interface StockTransferDetailsDto extends StockTransferSummaryDto{pallets:StockTransferPalletDto[];}
export interface CreateStockTransferRequest{sourceSiteId:string;destinationSiteId:string;palletCodes:string[];externalReference?:string|null;sourceSystem?:string;reason:string;idempotencyKey:string;}
export interface DispatchStockTransferRequest{expectedVersion:number;items:Array<{palletCode:string;expectedPalletVersion:number;verification:PalletExitMissionScanVerification}>;reason:string;idempotencyKey:string;}
export interface ReceiveStockTransferRequest{expectedVersion:number;palletCode:string;expectedPalletVersion:number;verification:PalletExitMissionScanVerification;condition:'OK'|'DAMAGED';grossWeightKg:string|null;heightMm:number|null;reason:string;idempotencyKey:string;}
export interface MeasureStockTransferPalletRequest{expectedVersion:number;palletCode:string;expectedPalletVersion:number;grossWeightKg:string;heightMm:number;reason:string;idempotencyKey:string;}
export interface ReportMissingStockTransferPalletRequest{expectedVersion:number;palletCode:string;expectedPalletVersion:number;reason:string;idempotencyKey:string;}
export interface CancelStockTransferRequest{expectedVersion:number;reason:string;idempotencyKey:string;}
export interface AcknowledgeStockTransferExceptionRequest{expectedVersion:number;reason:string;idempotencyKey:string;}
