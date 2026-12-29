/** Je décris un export privé versionné ; les décimaux et identifiants restent des textes exacts. */
export interface BusinessExportJob {
  id: string;
  format: "RACKPRO_BUSINESS_JSON_V2";
  status: "READY" | "EXPIRED";
  createdAt: string;
  expiresAt: string;
  byteLength: number;
  sha256: string;
  rowCounts: Record<string, number>;
}
export interface BusinessExportPackage {
  format: "RACKPRO_BUSINESS_JSON_V2";
  snapshot: { capturedAt: string; transactionSnapshot: string; isolation: "REPEATABLE READ"; installationId: string; migrations: Array<{ id: string; checksum: string }> };
  dictionary: Record<string, Array<{ name: string; type: string; nullable: boolean; reference?: { table: string; column: string } }>>;
  tables: Record<string, Array<Record<string, unknown>>>;
  omissions: string[];
}
