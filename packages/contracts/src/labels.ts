/**
 * Commentaire pedagogique :
 * Ce fichier concerne les contrats API partages entre backend et frontend.
 * Le fichier garde une responsabilite limitee pour que le projet reste maintenable.
 * Je commente ce code pour rendre l intention lisible et eviter les modifications futures dangereuses.
 * Les commentaires expliquent l intention metier sans changer le comportement du code.
 */
export type LabelTypeDto = "PALLET" | "LOCATION" | "RACK";
export type LabelPrintJobStatusDto = "REQUESTED" | "PRINTED" | "FAILED" | "CANCELLED";
export type LabelTemplateDto = "GENERAL" | "PALLET" | "LOCATION" | "RACK";
export type LabelCodeFormatDto = "QR_AND_BARCODE" | "QR_ONLY" | "BARCODE_ONLY";
export type LabelSizePresetDto = "STANDARD_90X50" | "COMPACT_60X40" | "LARGE_100X60" | "CUSTOM";

/**
 * Un job d'impression est une trace auditable, pas seulement un fichier a imprimer.
 * Son statut permet de savoir si l'etiquette a ete demandee, controlee, echouee ou annulee.
 */
export interface LabelPrintJobSummary {
  id: string;
  labelType: LabelTypeDto;
  template: LabelTemplateDto;
  codeFormat: LabelCodeFormatDto;
  sizePreset: LabelSizePresetDto;
  widthMm: number;
  heightMm: number;
  targetCode: string;
  status: LabelPrintJobStatusDto;
  printerName: string | null;
  reason: string | null;
  createdAt: string;
  completedAt: string | null;
}

/**
 * L'asset imprimable contient les images QR/code-barres et les lignes lisibles.
 * Il est derive du code cible stable, jamais d'une position saisie librement.
 */
export interface PrintableLabelAsset {
  title: string;
  code: string;
  template: LabelTemplateDto;
  codeFormat: LabelCodeFormatDto;
  widthMm: number;
  heightMm: number;
  qrDataUri: string | null;
  barcodeDataUri: string | null;
  textLines: string[];
}

export interface LabelPrintJobResponse {
  job: LabelPrintJobSummary;
  label: PrintableLabelAsset;
}

export interface LabelPrintJobHistoryResponse {
  jobs: LabelPrintJobResponse[];
  total: number;
}

export interface BaseCreateLabelPrintJobRequest {
  printerName?: string;
  reason?: string;
  template?: LabelTemplateDto;
  codeFormat?: LabelCodeFormatDto;
}

/**
 * Le format CUSTOM impose largeur et hauteur, tandis qu'un preset interdit ces champs.
 * Ce typage evite les demandes ambigues avant meme la validation backend.
 */
export type CreateLabelPrintJobRequest =
  | (BaseCreateLabelPrintJobRequest & {
      sizePreset?: Exclude<LabelSizePresetDto, "CUSTOM">;
      widthMm?: never;
      heightMm?: never;
    })
  | (BaseCreateLabelPrintJobRequest & {
      sizePreset: "CUSTOM";
      widthMm: number;
      heightMm: number;
    });

export type CreateLocationLabelPrintJobRequest = CreateLabelPrintJobRequest;

/**
 * Les routes first-print-job réutilisent CreateLabelPrintJobRequest et ConfirmLabelPrintJobRequest.
 * Leur réponse porte le même job stable lors d'une reprise ; elles ne créent jamais une seconde palette.
 * La capacité de première impression ne donne aucun droit de réimpression générale.
 */

/**
 * Le batch emplacement imprime une plage physique de rack.
 * Le serveur reverifie que chaque adresse existe avant de creer les jobs.
 */
export type CreateLocationLabelPrintBatchRequest = CreateLabelPrintJobRequest & {
  siteCode: string;
  zoneCode: string;
  aisle: string;
  bayFrom: number;
  bayTo: number;
  levels: number[];
  depths: number[];
};

export interface LabelPrintBatchResponse {
  jobs: LabelPrintJobResponse[];
  total: number;
}

export interface ConfirmLabelPrintJobRequest {
  /** Statut final declare apres tentative d'impression. */
  status?: Extract<LabelPrintJobStatusDto, "PRINTED" | "FAILED" | "CANCELLED">;
  /** Motif obligatoire quand l'impression echoue ou est annulee. */
  reason?: string;
  /** Code relu par scan pour prouver que l'etiquette imprimee correspond a la cible. */
  verifiedCode?: string;
}

export interface ConfirmLabelPrintJobBatchItem {
  jobId: string;
  verifiedCode: string;
}

export interface ConfirmLabelPrintJobBatchRequest {
  jobIds: string[];
  status?: Extract<LabelPrintJobStatusDto, "PRINTED" | "FAILED" | "CANCELLED">;
  reason?: string;
  verifiedCodes?: ConfirmLabelPrintJobBatchItem[];
}

export interface LabelPrintJobBatchConfirmationResponse {
  jobs: LabelPrintJobResponse[];
  total: number;
  requiredVerificationJobIds: string[];
}
