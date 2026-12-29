/**
 * Je décris les référentiels propres à chaque installation : aucune valeur métier n'est imposée.
 * Les identifiants restent stables ; le libellé d'une unité quantitative devient immuable après usage.
 */
export type CatalogueEntryKind = "UNIT" | "FAMILY" | "FORMAT" | "SUPPORT" | "STORAGE_CATEGORY";
export interface CatalogueEntryDto {
    id: string;
    kind: CatalogueEntryKind;
    label: string;
    widthMm: number | null;
    depthMm: number | null;
    heightMm: number | null;
    version: number;
    archivedAt: string | null;
}
export interface ProductDto {
    id: string;
    reference: string;
    name: string;
    unitId: string;
    unitLabel: string;
    familyId: string | null;
    familyLabel: string | null;
    formatId: string | null;
    formatLabel: string | null;
    version: number;
    archivedAt: string | null;
    unitLockedAt: string | null;
}
export interface ListCatalogueEntriesQuery {
    kind?: CatalogueEntryKind;
    q?: string;
    includeArchived?: boolean;
    page?: number;
    pageSize?: number;
}
export type ListProductsQuery = Omit<ListCatalogueEntriesQuery, "kind">;
export interface ListCatalogueEntriesResponse {
    items: CatalogueEntryDto[];
    total: number;
    page: number;
    pageSize: number;
}
export interface ListProductsResponse {
    items: ProductDto[];
    total: number;
    page: number;
    pageSize: number;
}
export interface CreateCatalogueEntryRequest {
    kind: CatalogueEntryKind;
    label: string;
    widthMm?: number | null;
    depthMm?: number | null;
    heightMm?: number | null;
}
export interface UpdateCatalogueEntryRequest extends Omit<CreateCatalogueEntryRequest, "kind"> {
    expectedVersion: number;
}
export interface CreateProductRequest {
    reference: string;
    name: string;
    unitId: string;
    familyId?: string | null;
    formatId?: string | null;
}
export interface UpdateProductRequest extends CreateProductRequest {
    expectedVersion: number;
}
export interface ArchiveCatalogueRequest {
    expectedVersion: number;
    reason: string;
}
export interface RestoreCatalogueRequest {
    expectedVersion: number;
    reason: string;
}
export interface CatalogueEntryMutationResponse {
    entry: CatalogueEntryDto;
    auditLogId: string;
}
export interface ProductMutationResponse {
    product: ProductDto;
    auditLogId: string;
}
