/**
 * Commentaire pedagogique :
 * Ce fichier concerne les contrats API partages entre backend et frontend.
 * Le fichier garde une responsabilite limitee pour que le projet reste maintenable.
 * Je commente ce code pour rendre l intention lisible et eviter les modifications futures dangereuses.
 * Les commentaires expliquent l intention metier sans changer le comportement du code.
 */
import type {
  PalletStatusDto,
  StockPalletItemSummary,
} from "./pallet";
import type { PalletCharacteristicReferenceDto } from "./pallet-characteristic";

export type StorageLocationStatusDto =
  | "AVAILABLE"
  | "OCCUPIED"
  | "RESERVED"
  | "BLOCKED"
  | "MAINTENANCE"
  | "DISABLED";

export interface FutureModuleSummary {
  title: string;
  planned: boolean;
}

export interface StorageLocationSummary {
  id: string;
  code: string;
  status: StorageLocationStatusDto;
  isGroundLevel: boolean;
  level: number;
  depth: number;
}

export interface StorageLocationDetails extends StorageLocationSummary {
  siteCode: string;
  zoneCode: string;
  aisleCode: string;
  bay: number;
  maxWeightKg: string | null;
  maxHeightMm: number | null;
  xMm: number | null;
  yMm: number | null;
  zMm: number | null;
}

export type RackAccessModeDto = "SINGLE_SIDE_LIFO" | "DOUBLE_SIDE" | "DRIVE_IN" | "PUSH_BACK" | "FREE";

export type RackMapAisleFilter = string;

export type RackMapProductFormatKey = string;

export interface RackMapQueryDto {
  /** Numéro à partir de 1. Une travée reste toujours dans un seul secteur. */
  sector?: number;
  siteCode?: string;
  zoneCode?: string;
  aisle?: RackMapAisleFilter;
  bay?: number;
}

export interface RackMapPalletSummary {
  id: string;
  code: string;
  status: PalletStatusDto;
  productReference: string | null;
  productName: string | null;
  productId: string | null;
  familyId: string | null;
  familyLabel: string | null;
  formatId: string | null;
  formatLabel: string | null;
  storageCategoryId: string | null;
  storageCategoryLabel: string | null;
  palletSupportId: string;
  palletSupportLabel: string;
  palletCharacteristics: PalletCharacteristicReferenceDto[];
  batchLotNumber: string | null;
  dlc: string | null;
  grossWeightKg: string | null;
  heightMm: number | null;
  netWeightKg: string | null;
  items: StockPalletItemSummary[];
  isMixed: boolean;
}

export interface RackMapLocation {
  id: string;
  code: string;
  status: StorageLocationStatusDto;
  siteCode: string;
  zoneCode: string;
  aisle: RackMapAisleFilter;
  bay: number;
  isGroundLevel: boolean;
  level: number;
  depth: number;
  rackAccessMode: RackAccessModeDto;
  rackStatus: StorageLocationStatusDto;
  storageCategoryId: string | null;
  storageCategoryLabel: string | null;
  widthMm: number | null;
  depthMm: number | null;
  heightMm: number | null;
  maxWeightKg: string | null;
  xMm: number | null;
  yMm: number | null;
  zMm: number | null;
  /** Rust renvoie le centre du volume. Sans repère explicite, l'ancienne API donne sa base. */
  zReference?: "CENTER" | "BASE";
  pallet: RackMapPalletSummary | null;
  /** Le passage peut être dégagé devant une case interdite. L'ancienne API fournit uniquement la liste des obstacles. */
  isPathClear?: boolean;
  /** Indice de consultation. Le serveur revalide les droits et la compatibilité au moment du mouvement. */
  isAccessible: boolean;
  blockedByPalletCodes: string[];
}

export interface RackMapStats {
  /** Ces palettes restent visibles dans Stock/Réceptions, sans case de rack inventée sur la carte. */
  outsideRackPalletCount?:number;
  totalLocations: number;
  occupiedLocations: number;
  availableLocations: number;
  blockedLocations: number;
  palletCount: number;
  byFormat: Record<RackMapProductFormatKey, number>;
}

export interface RackMapOptions {
  aisles: RackMapAisleFilter[];
  /** Ces champs sont fournis ensemble lorsque la zone exige plusieurs lectures. */
  sector?: number;
  sectorCount?: number;
  scopeLocations?: number;
  /** Bornes de toutes les travées du périmètre, sans le détail des palettes. */
  sectors?: {
    sector: number;
    firstRack: string;
    lastRack: string;
    locationCount: number;
  }[];
}

export interface RackMapResponse {
  /** Repère opaque du même instantané, facultatif pour les serveurs sans suivi léger. */
  cursor?: string;
  locations: RackMapLocation[];
  stats: RackMapStats;
  options: RackMapOptions;
  generatedAt: string;
}

export interface RackContentsResponse {
  rackCode: string;
  label: string;
  aisle: RackMapAisleFilter;
  bay: number;
  totalLocations: number;
  occupiedLocations: number;
  emptyLocations: number;
  availableLocations: number;
  blockedLocations: number;
  palletCount: number;
  inaccessiblePalletCount: number;
  totalGrossWeightKg: string;
  totalNetWeightKg: string | null;
  locations: RackMapLocation[];
  generatedAt: string;
}
