/** Je rends les décisions qualité des lots accessibles, avec versions et impacts sans modifier le stock physique. */
import type { PalletItemQualityStatusDto, PalletStatusDto } from "./pallet";
import type { MovementTypeDto } from "./movement";

export interface BatchQualityDto {
    id: string;
    productId: string;
    productReference: string;
    productName: string;
    unitLabel: string;
    lotNumber: string;
    dlc: string | null;
    qualityStatus: PalletItemQualityStatusDto;
    archivedAt: string | null;
    version: number;
}
export interface ListBatchQualityQuery { productId?: string; lotNumber?: string; page?: number; pageSize?: number; }
export interface ListBatchQualityResponse { items: BatchQualityDto[]; total: number; page: number; pageSize: number; }
export interface DecideBatchQualityRequest {
    idempotencyKey: string;
    expectedVersion: number;
    qualityStatus: PalletItemQualityStatusDto;
    reason: string;
}
export interface DecideBatchQualityResponse { batch: BatchQualityDto; auditLogId: string; idempotencyKey: string; affectedPalletCountAtDecision: number; }
export interface BatchQualityPalletImpact { palletCode: string; status: PalletStatusDto; currentLocationCode: string | null; quantity: string; hasNonConformingLine: boolean; }
export interface BatchQualityMovementImpact { movementId: string; palletCode: string; type: MovementTypeDto; reason: string | null; occurredAt: string; }
export interface BatchQualityImpacts<T> { items: T[]; total: number; page: number; pageSize: number; }
