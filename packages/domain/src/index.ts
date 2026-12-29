/**
 * Commentaire pedagogique :
 * Ce fichier concerne les regles metier pures partagees entre backend et frontend.
 * Le fichier garde une responsabilite limitee pour que le projet reste maintenable.
 * Je commente ce code pour rendre l intention lisible et eviter les modifications futures dangereuses.
 * Les commentaires expliquent l intention metier sans changer le comportement du code.
 */
export {
  AnomalySeverity,
  AnomalyStatus,
  MovementType,
  PalletStatus,
  ProductQualityStatus,
  RoleName,
  StorageLocationStatus,
  activePalletStatuses,
  isActivePalletStatus,
  isValidStorageLocationCode,
  storageLocationCodePattern,
} from "./status";
export {
  doesStorageLocationWeightLimitApply,
  groundStorageLevel,
  isGroundStorageLevel,
  readEffectiveLocationMaxWeightKg,
} from "./rack-levels";
export { inspectPalletFootprint, isPalletFootprintCompatible } from "./pallet-footprint";
export type { PalletFootprint, PalletFootprintCompatibility } from "./pallet-footprint";
export {
  axisAlignedBoxesOverlapMm,
  buildLocationAxisAlignedBoxMm,
  calculateRackLocationCoordinates,
  mergeAxisAlignedBoxesMm,
} from "./rack-geometry";
export type {
  AxisAlignedBoxMm,
  RackCoordinateGeometry,
  RackLocationCoordinatesMm,
  RackLocationDimensionsMm,
} from "./rack-geometry";
export {
  isScannedLocationCode,
  isScannedPalletCode,
  isScannedRackCode,
  palletCodeInputPattern,
  parseScannedCode,
} from "./scan-codes";
export type {
  ParsedLocationCode,
  ParsedPalletCode,
  ParsedRackCode,
  ParsedScannedCode,
  ScannedCodeKind,
  ScanCodeParseError,
  ScanCodeParseErrorCode,
  ScanCodeParseResult,
} from "./scan-codes";
export { parseExternalCode, hasValidGs1CheckDigit } from "./external-codes";
export type { ExternalCodeKind, ParsedExternalCode, ExternalCodeParseResult } from "./external-codes";
