/**
 * Commentaire pedagogique :
 * Ce fichier concerne les contrats API partages entre backend et frontend.
 * Le fichier garde une responsabilite limitee pour que le projet reste maintenable.
 * Je commente ce code pour rendre l intention lisible et eviter les modifications futures dangereuses.
 * Les commentaires expliquent l intention metier sans changer le comportement du code.
 */
import type { RackAccessModeDto, StorageLocationStatusDto } from "./storage-location";

export type RackZoneCodeDto = string;

export interface RackEditorLocationSummary {
  id: string;
  code: string;
  /** Je conserve la version lue et le statut propre à la case, même lorsque le rack la rend indisponible. */
  version: number;
  localStatus: StorageLocationStatusDto;
  status: StorageLocationStatusDto;
  level: number;
  depth: number;
  isGroundLevel: boolean;
  widthMm: number | null;
  depthMm: number | null;
  heightMm: number | null;
  maxWeightKg: string | null;
  xMm: number | null;
  yMm: number | null;
  zMm: number | null;
  /** L'aperçu utilise le même repère vertical que la carte, sans modifier la mesure enregistrée. */
  zReference?: "CENTER" | "BASE";
  palletCode: string | null;
  geometryOverride: boolean;
  overrideReason: string | null;
}

export type RackLocationArchiveOrigin = "RACK_ARCHIVE" | "GEOMETRY_CHANGE" | "ADMIN_RESOLVED" | "UNKNOWN";

/** Je montre les anciennes cases pour résoudre une archive sans effacer ni inventer son histoire. */
export interface RackEditorArchivedLocation extends RackEditorLocationSummary {
  archivedAt: string;
  archiveOrigin: RackLocationArchiveOrigin;
  previousLocalStatus: StorageLocationStatusDto | null;
}

export interface RackEditorSummary {
  id: string;
  /** Je lie l'édition à l'état réellement lu, pour détecter un écran devenu périmé. */
  version: number;
  rackCode: string;
  siteCode: string;
  zoneCode: string;
  aisle: string;
  bay: number;
  status: StorageLocationStatusDto;
  accessMode: RackAccessModeDto;
  storageCategoryId: string | null;
  storageCategoryLabel: string | null;
  firstLevelOnGround: boolean;
  maxWeightKg: string | null;
  levels: number;
  depths: number;
  totalLocations: number;
  activePalletCount: number;
  archivedAt: string | null;
  createdAt: string;
  updatedAt: string;
  /** Une ancienne réponse peut ne pas porter cette preuve ; son absence ne vaut jamais validation physique. */
  measurementAttestation?: RackMeasurementAttestationDto | null;
}

/** Je conserve la source déclarée et l'acteur/date déterminés par le serveur, sans inventer un relevé historique. */
export interface RackMeasurementAttestationDto {
  source: string;
  attestedAt: string;
  attestedBy: string;
}

/** Fournir ce champ signifie que l'administrateur confirme les mesures actuelles du rack et de ses exceptions. */
export interface RackMeasurementAttestationRequest { source: string; }

export interface RackEditorDetails extends RackEditorSummary {
  locations: RackEditorLocationSummary[];
  archivedLocations?: RackEditorArchivedLocation[];
  geometryDefaults: RackGeometryDefaultsDto | null;
  geometryConfigurationRequired: boolean;
}

/** Je transporte les paramètres enregistrés du rack : une exception d'emplacement ne peut jamais devenir le défaut de toute la structure. */
export interface RackGeometryDefaultsDto {
  levels: number;
  depths: number;
  locationWidthMm: number;
  locationDepthMm: number;
  locationHeightMm: number;
  locationMaxWeightKg: string | null;
  xOriginMm: number;
  yOriginMm: number;
  zOriginMm: number;
  xStepMm: number;
  yStepMm: number;
  zStepMm: number;
}

export interface ListRacksQuery {
  q?: string;
  siteCode?: string;
  zoneCode?: RackZoneCodeDto;
  aisle?: string;
  status?: StorageLocationStatusDto;
  storageCategoryId?: string;
  includeArchived?: boolean;
}

export interface ListRacksResponse {
  racks: RackEditorSummary[];
  total: number;
}

export interface RackGeometryRequest {
  firstLevelOnGround: boolean;
  levels: number;
  depths: number;
  locationWidthMm: number;
  locationDepthMm: number;
  locationHeightMm: number;
  locationMaxWeightKg: string | null;
  xOriginMm?: number | null;
  yOriginMm?: number | null;
  zOriginMm?: number | null;
  xStepMm?: number | null;
  yStepMm?: number | null;
  zStepMm?: number | null;
}

/**
 * La creation d'un rack decrit la structure physique qui generera les emplacements.
 * Le backend calcule ensuite les codes et refuse les collisions.
 */
export interface CreateRackRequest extends RackGeometryRequest {
  measurementAttestation?: RackMeasurementAttestationRequest;
  siteCode: string;
  zoneCode: RackZoneCodeDto;
  aisle: string;
  bay: number;
  status?: StorageLocationStatusDto;
  accessMode: RackAccessModeDto;
  storageCategoryId: string | null;
  maxWeightKg?: string | null;
  reason?: string | null;
}

/**
 * La modification de rack est plus sensible qu'une creation : elle peut impacter des palettes deja en place.
 * Le motif obligatoire rend la decision explicable dans l'audit.
 */
export interface UpdateRackRequest extends Partial<RackGeometryRequest> {
  measurementAttestation?: RackMeasurementAttestationRequest;
  expectedVersion: number;
  status?: StorageLocationStatusDto;
  accessMode?: RackAccessModeDto;
  storageCategoryId?: string | null;
  maxWeightKg?: string | null;
  reason: string;
}

export interface ArchiveRackRequest {
  /** J’empêche le retrait d’une autre version que celle affichée. */
  expectedVersion?: number;
  reason?: string | null;
}

export interface RestoreRackRequest {
  expectedVersion?: number;
  reason?: string | null;
}

export interface UpdateRackLocationRequest {
  expectedVersion: number;
  status?: StorageLocationStatusDto;
  widthMm?: number | null;
  depthMm?: number | null;
  heightMm?: number | null;
  maxWeightKg?: string | null;
  xMm?: number | null;
  yMm?: number | null;
  zMm?: number | null;
  reason: string;
}

/** Une résolution administrative déclare l'état constaté, mais ne réactive pas elle-même la case. */
export interface ResolveRackLocationArchiveRequest {
  expectedVersion: number;
  localStatus: Exclude<StorageLocationStatusDto, "OCCUPIED" | "RESERVED">;
  reason: string;
}

export interface RackMutationResponse {
  rack: RackEditorDetails;
  auditLogId: string;
}

export type RackSimulationMode = "create" | "update";
export type RackSimulationIssueSeverity = "info" | "warning" | "blocking";

/**
 * La simulation annonce les problemes avant d'appliquer une modification de rack.
 * Elle permet de bloquer une operation qui casserait des emplacements occupes ou incoherents.
 */
export interface RackSimulationIssue {
  severity: RackSimulationIssueSeverity;
  code: string;
  message: string;
}

export interface RackSimulationImpact {
  locationsCreated: number;
  locationsUpdated: number;
  locationsArchived: number;
  labelsCancelled: number;
  activePalletsImpacted: number;
}

export interface RackSimulationResponse {
  mode: RackSimulationMode;
  /** La simulation d'une modification reste liée au rack lu ; une création n'a pas encore de version. */
  rackVersion: number | null;
  rackCode: string;
  canApply: boolean;
  impact: RackSimulationImpact;
  issues: RackSimulationIssue[];
  previewLocations: RackEditorLocationSummary[];
}

export interface RackAuditEntry {
  id: string;
  eventType: string;
  actorUserId: string | null;
  entityType: string;
  entityId: string;
  details: Record<string, unknown>;
  createdAt: string;
}

export interface RackAuditResponse {
  entries: RackAuditEntry[];
}

export type RackCsvImportAction = "create" | "update" | "restore";

export interface RackCsvImportRowResult {
  rowNumber: number;
  rackCode: string | null;
  action: RackCsvImportAction | null;
  valid: boolean;
  locationCount: number;
  /** La grille issue du tableur ne vaut jamais confirmation de ses cotes. */
  measurementsRequired?: boolean;
  automaticCoordinates?: boolean;
  errors: string[];
}

export interface RackCsvImportSummary {
  rows: number;
  validRows: number;
  invalidRows: number;
  created: number;
  updated: number;
  restored: number;
}

export interface RackCsvImportRequest {
  /** Contenu CSV envoye par l'interface ; il reste non fiable et doit etre valide cote API. */
  csv: string;
  /** En dry-run, le serveur mémorise l'état examiné sans modifier les racks. */
  dryRun: boolean;
  reason?: string | null;
  /** Jeton de l'aperçu serveur, obligatoire à la confirmation du même CSV et du même motif. */
  previewToken?: string;
}

export interface RackCsvImportResponse {
  dryRun: boolean;
  applied: boolean;
  canCommit: boolean;
  summary: RackCsvImportSummary;
  rows: RackCsvImportRowResult[];
  /** Présents uniquement lorsqu'un aperçu valide peut être confirmé par le même administrateur. */
  previewToken?: string;
  previewExpiresAt?: string;
}
