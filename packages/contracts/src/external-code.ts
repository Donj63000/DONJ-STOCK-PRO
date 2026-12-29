/** Les codes externes donnent une identité explicite à un objet ; ils ne créent aucune action de stock. */
export interface ExternalCodeAliasDto { id: string; codeKind: "ALIAS" | "GS1_SSCC" | "GS1_GTIN"; code: string; siteId: string | null; targetKind: "PALLET" | "LOCATION" | "RACK" | "PRODUCT"; targetCode: string; createdAt: string; archivedAt: string | null }
export interface RegisterExternalCodeRequest { idempotencyKey: string; scannedCode: string; siteId?: string; targetKind: ExternalCodeAliasDto["targetKind"]; targetCode: string; reason: string }
