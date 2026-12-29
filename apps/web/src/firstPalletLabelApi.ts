/** Je prépare ou retrouve une première étiquette via le même transport session/CSRF, sans créer de palette. */
import type { ConfirmLabelPrintJobRequest, LabelPrintJobResponse } from "@rack-stock-pro/contracts";
import { apiRequest } from "./apiClient";
export function prepareFirstPalletLabel(code: string): Promise<LabelPrintJobResponse> {
  return apiRequest(`/labels/pallets/${encodeURIComponent(code)}/first-print-job`, { method: "POST", body: "{}" });
}
export function confirmFirstPalletLabel(code: string, input: ConfirmLabelPrintJobRequest): Promise<LabelPrintJobResponse> {
  return apiRequest(`/labels/pallets/${encodeURIComponent(code)}/first-print-job/confirm`, { method: "POST", body: JSON.stringify(input) });
}
