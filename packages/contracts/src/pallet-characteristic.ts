/**
 * Commentaire pedagogique :
 * Ce fichier concerne les contrats API partages entre backend et frontend.
 * Le fichier garde une responsabilite limitee pour que le projet reste maintenable.
 * Je commente ce code pour rendre l intention lisible et eviter les modifications futures dangereuses.
 * Les commentaires expliquent l intention metier sans changer le comportement du code.
 */
export interface PalletCharacteristicReferenceDto {
  id: string;
  label: string;
  archivedAt: string | null;
}

export interface PalletCharacteristicSummaryDto extends PalletCharacteristicReferenceDto {
  version: number;
  palletCount: number;
  createdAt: string;
  updatedAt: string;
}

export interface ListPalletCharacteristicsQuery {
  q?: string;
  includeArchived?: boolean;
}

export interface ListPalletCharacteristicsResponse {
  items: PalletCharacteristicSummaryDto[];
  total: number;
}

export interface CreatePalletCharacteristicRequest {
  label: string;
}

export interface UpdatePalletCharacteristicRequest {
  expectedVersion: number;
  label: string;
}

export interface ArchivePalletCharacteristicRequest {
  expectedVersion: number;
  reason?: string | null;
}

export interface RestorePalletCharacteristicRequest {
  reason?: string | null;
}

export interface PalletCharacteristicMutationResponse {
  characteristic: PalletCharacteristicSummaryDto;
  auditLogId: string;
}
