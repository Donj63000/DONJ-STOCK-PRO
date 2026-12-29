/** Je décris des lots CSV bornés et durables : l'aperçu complet reste la preuve à confirmer avant toute reprise de stock. */
export type DataImportKind = "UNIT" | "SUPPORT" | "FAMILY" | "FORMAT" | "STORAGE_CATEGORY" | "PRODUCT" | "OPENING_STOCK";
export interface DataImportPreviewRequest {
  kind: DataImportKind;
  csv: string;
  sourceName: string;
  reason: string;
  siteId?: string;
  /** Je relie chaque colonne métier à un en-tête du fichier, sans exécuter de formule ou de script. */
  mapping?: Record<string, string>;
}
export interface DataImportRowDto {
  line: number;
  sourceReference: string;
  /** Je garde les cellules examinées pour qu'une reprise de lot affiche son vrai contenu, même après rechargement. */
  values: Record<string, string>;
  status: "READY" | "ERROR" | "APPLIED" | "EXISTING";
  errors: string[];
  /** Une ligne liée au même système et à la même référence peut être ignorée en toute sécurité. */
  alreadyLinked?: boolean;
  resultCode: string | null;
}
export interface DataImportJobDto {
  id: string;
  instanceId: string;
  version: number;
  kind: DataImportKind;
  sourceName: string;
  fileHash: string;
  status: "INVALID" | "READY" | "COMPLETED";
  expiresAt: string;
  createdAt: string;
  rows: DataImportRowDto[];
  totals: { rows: number; ready: number; errors: number; applied: number; existing: number };
  canCommit: boolean;
}
export interface CommitDataImportRequest { expectedVersion: number; fileHash: string; }
/** Ces preuves proviennent des opérations enregistrées ; un bouton coché ne suffit jamais à masquer le guide. */
export interface ActivationEvidenceDto { firstPallet: boolean; printedLabel: boolean; verifiedScan: boolean; confirmedMovement: boolean; complete: boolean; }
