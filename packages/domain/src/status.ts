/**
 * Commentaire pedagogique :
 * Ce fichier concerne les regles metier pures partagees entre backend et frontend.
 * Le fichier garde une responsabilite limitee pour que le projet reste maintenable.
 * Je commente ce code pour rendre l intention lisible et eviter les modifications futures dangereuses.
 * Les commentaires expliquent l intention metier sans changer le comportement du code.
 */
export enum PalletStatus {
  Created = "CREATED",
  InStock = "IN_STOCK",
  Reserved = "RESERVED",
  Picking = "PICKING",
  Loaded = "LOADED",
  Shipped = "SHIPPED",
  Blocked = "BLOCKED",
  Quarantine = "QUARANTINE",
  Damaged = "DAMAGED",
  Missing = "MISSING",
  Archived = "ARCHIVED",
}

export enum StorageLocationStatus {
  Available = "AVAILABLE",
  Occupied = "OCCUPIED",
  Reserved = "RESERVED",
  Blocked = "BLOCKED",
  Maintenance = "MAINTENANCE",
  Disabled = "DISABLED",
}

export enum MovementType {
  Create = "CREATE",
  Putaway = "PUTAWAY",
  Move = "MOVE",
  Pick = "PICK",
  Load = "LOAD",
  Ship = "SHIP",
  Block = "BLOCK",
  Unblock = "UNBLOCK",
  Quarantine = "QUARANTINE",
  Damage = "DAMAGE",
  Correction = "CORRECTION",
  InventoryConfirm = "INVENTORY_CONFIRM",
  InventoryMismatch = "INVENTORY_MISMATCH",
  Archive = "ARCHIVE",
}

export enum RoleName {
  ReadOnly = "READ_ONLY",
  Operator = "OPERATOR",
  ForkliftDriver = "FORKLIFT_DRIVER",
  StockManager = "STOCK_MANAGER",
  Admin = "ADMIN",
}

export enum ProductQualityStatus {
  Ok = "OK",
  Quarantine = "QUARANTINE",
  Damaged = "DAMAGED",
  Blocked = "BLOCKED",
}

export enum AnomalyStatus {
  Open = "OPEN",
  InProgress = "IN_PROGRESS",
  Resolved = "RESOLVED",
  Cancelled = "CANCELLED",
}

export enum AnomalySeverity {
  Low = "LOW",
  Medium = "MEDIUM",
  High = "HIGH",
  Critical = "CRITICAL",
}

export const activePalletStatuses = [
  PalletStatus.InStock,
  PalletStatus.Reserved,
  PalletStatus.Picking,
  PalletStatus.Blocked,
  PalletStatus.Quarantine,
  PalletStatus.Damaged,
] as const;

export function isActivePalletStatus(status: PalletStatus): boolean {
  return activePalletStatuses.includes(status as (typeof activePalletStatuses)[number]);
}

export const storageLocationCodePattern =
  /^[A-Z0-9]+-[A-Z0-9]+-[A-Z0-9]+-[0-9]{2}-N[1-9][0-9]*-P(0[1-9]|[1-9][0-9])$/;

export function isValidStorageLocationCode(code: string): boolean {
  return storageLocationCodePattern.test(code);
}
