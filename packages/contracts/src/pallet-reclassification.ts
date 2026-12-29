/** Je décris un reclassement de qualité sans mouvement physique et sans création de quantité. */
import type { OperationScopeInput } from "./operation-scope";
import type { PalletItemQualityStatusDto } from "./pallet";

/** L'identifiant de ligne est une précondition courante ; le résultat garde sa filiation immuable. */
export interface PalletReclassificationLine {
    id: string;
    productId: string;
    productReference: string;
    productName: string;
    batchId: string | null;
    lotNumber: string | null;
    dlc: string | null;
    qualityStatus: PalletItemQualityStatusDto;
    effectiveQualityStatus: PalletItemQualityStatusDto;
    quantity: string;
    unitLabel: string;
    netWeightKg: string | null;
}
export interface PalletReclassificationDetails {
    palletCode: string;
    version: number;
    lines: PalletReclassificationLine[];
}
export interface ReclassifyPalletRequest extends OperationScopeInput {
    idempotencyKey: string;
    expectedVersion: number;
    sourceLineId: string;
    quantity: string;
    targetQualityStatus: PalletItemQualityStatusDto;
    /** Masse réellement mesurée de la partie reclassée, exigée si la ligne possède une masse connue. */
    targetNetWeightKg?: string;
    reason: string;
}
export interface ReclassifyPalletResponse extends PalletReclassificationDetails {
    idempotencyKey: string;
    sourceLineId: string;
    destinationLineId: string;
    movementId: string;
    auditLogId: string;
}
