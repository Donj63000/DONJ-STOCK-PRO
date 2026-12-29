/** Je transporte les aperçus et leurs preuves par la session/CSRF commune ; aucun fichier ne commande directement une écriture. */
import type { ActivationEvidenceDto, CommitDataImportRequest, DataImportJobDto, DataImportPreviewRequest } from "@rack-stock-pro/contracts";
import { apiRequest } from "./apiClient";
export function listDataImports(): Promise<DataImportJobDto[]> { return apiRequest("/imports"); }
export function getDataImport(id: string): Promise<DataImportJobDto> { return apiRequest(`/imports/${encodeURIComponent(id)}`); }
export function previewDataImport(input: DataImportPreviewRequest): Promise<DataImportJobDto> { return apiRequest("/imports/preview", { method: "POST", body: JSON.stringify(input) }); }
export function commitDataImport(id: string, proof: CommitDataImportRequest): Promise<DataImportJobDto> { return apiRequest(`/imports/${encodeURIComponent(id)}/commit`, { method: "POST", body: JSON.stringify(proof) }); }
export function getActivationEvidence(): Promise<ActivationEvidenceDto> { return apiRequest("/imports/activation-evidence"); }
