/** Je transporte les décisions de lot par le client authentifié existant, sans nouvel accès direct au stock. */
import type { BatchQualityImpacts, BatchQualityMovementImpact, BatchQualityPalletImpact, DecideBatchQualityRequest, DecideBatchQualityResponse, ListBatchQualityResponse } from "@rack-stock-pro/contracts";
import { apiRequest } from "./apiClient";
/** Le filtre exact par numéro retrouve un rappel même si le produit est inconnu.
 * Une valeur vide ne se transforme jamais en identifiant de produit. */
export function listBatchQuality(productId: string, page = 1, lotNumber = ""): Promise<ListBatchQualityResponse> {
  const params = new URLSearchParams({ page: String(page), pageSize: "20" });
  if (productId) params.set("productId", productId);
  if (lotNumber.trim()) params.set("lotNumber", lotNumber.trim());
  return apiRequest(`/batch-quality?${params.toString()}`);
}
export function getBatchPalletImpacts(id: string, page = 1): Promise<BatchQualityImpacts<BatchQualityPalletImpact>> { return apiRequest(`/batch-quality/${encodeURIComponent(id)}/pallets?page=${page}&pageSize=20`); }
export function getBatchMovementImpacts(id: string, page = 1): Promise<BatchQualityImpacts<BatchQualityMovementImpact>> { return apiRequest(`/batch-quality/${encodeURIComponent(id)}/movements?page=${page}&pageSize=20`); }
export function decideBatchQuality(id: string, request: DecideBatchQualityRequest): Promise<DecideBatchQualityResponse> { return apiRequest(`/batch-quality/${encodeURIComponent(id)}/decisions`, { method: "POST", body: JSON.stringify(request) }); }
export function getBatchQualityResult(id: string, key: string): Promise<DecideBatchQualityResponse | null> { return apiRequest(`/batch-quality/${encodeURIComponent(id)}/decision-intents/${encodeURIComponent(key)}`); }
