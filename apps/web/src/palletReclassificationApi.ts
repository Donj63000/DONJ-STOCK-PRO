/** Je garde les nouvelles décisions de qualité dans le transport authentifié commun (session, CSRF et délai). */
import type { CorrectPalletResponse, PalletReclassificationDetails, ReclassifyPalletRequest, ReclassifyPalletResponse } from "@rack-stock-pro/contracts";
import { apiRequest } from "./apiClient";

export function getReclassificationDetails(code: string): Promise<PalletReclassificationDetails> {
    return apiRequest(`/pallets/${encodeURIComponent(code)}/reclassification-lines`);
}
export function reclassifyPallet(code: string, request: ReclassifyPalletRequest): Promise<ReclassifyPalletResponse> {
    return apiRequest(`/pallets/${encodeURIComponent(code)}/reclassifications`, { method: "POST", body: JSON.stringify(request) });
}
export function getReclassificationResult(code: string, key: string): Promise<ReclassifyPalletResponse | null> {
    return apiRequest(`/pallets/${encodeURIComponent(code)}/reclassification-intents/${encodeURIComponent(key)}`);
}
export function getPalletCorrectionResult(code: string, key: string): Promise<CorrectPalletResponse | null> {
    return apiRequest(`/pallets/${encodeURIComponent(code)}/correction-intents/${encodeURIComponent(key)}`);
}
