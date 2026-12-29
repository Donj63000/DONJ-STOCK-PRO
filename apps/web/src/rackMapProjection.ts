/**
 * Commentaire pedagogique :
 * Ce fichier concerne l interface utilisateur React utilisee sur PC et mobile.
 * Le fichier garde une responsabilite limitee pour que le projet reste maintenable.
 * Je commente ce code car la carte 2D/3D doit rester une projection visuelle, jamais la verite metier.
 * Les commentaires expliquent l intention metier sans changer le comportement du code.
 */
import type {
  RackMapLocation,
  RackMapPalletSummary,
} from "@rack-stock-pro/contracts";

export type RackMapColorGroup = "AVAILABLE" | "IN_STOCK" | "RESERVED" | "BLOCKED" | "QUARANTINE" | "DAMAGED" | "OTHER";
export type RackMapPalletRenderState = "MATCH" | "OUT_OF_FILTER";

export interface RackMapRackIdentity {
  readonly siteCode: string;
  readonly zoneCode: string;
  readonly aisle: string;
  readonly bay: number;
}

export interface RackMapLegendItem {
  key: RackMapColorGroup;
  label: string;
  color: string;
}

export interface RackMapSceneItem {
  location: RackMapLocation;
  rackKey: string;
  palletRenderState: RackMapPalletRenderState;
  position: {
    x: number;
    y: number;
    z: number;
  };
  size: {
    x: number;
    y: number;
    z: number;
  };
}

export interface RackMapSceneBounds {
  center: RackMapSceneVector;
  min: RackMapSceneVector;
  max: RackMapSceneVector;
  radius: number;
}

export interface RackMapSceneRack {
  rackKey: string;
  label: string;
  sceneLabel: string;
  aisle: RackMapLocation["aisle"];
  bay: number;
  items: RackMapSceneItem[];
  bounds: RackMapSceneBounds;
}

export interface RackMapPalletTransform {
  position: RackMapSceneVector;
  size: RackMapSceneVector;
}

export interface RackMapRackFrameBounds {
  center: RackMapSceneVector;
  min: RackMapSceneVector;
  max: RackMapSceneVector;
  size: RackMapSceneVector;
}

export interface RackMapFocusedRackTransform {
  position: RackMapSceneVector;
  scale: number;
  lift: number;
}

export interface RackMapEntryMarkerTransform {
  lineStart: RackMapSceneVector;
  lineEnd: RackMapSceneVector;
  arrowStart: RackMapSceneVector;
  arrowEnd: RackMapSceneVector;
  labelPosition: RackMapSceneVector;
}

export interface RackMapSceneVector {
  x: number;
  y: number;
  z: number;
}

/** Je colore les etats operationnels, sans imposer de familles de produits a une entreprise. */
export const rackMapLegendItems: RackMapLegendItem[] = [
  { key: "AVAILABLE", label: "Libre", color: "#6b8594" },
  { key: "IN_STOCK", label: "En stock", color: "#2f6fe8" },
  { key: "RESERVED", label: "Réservée ou en préparation", color: "#7655c9" },
  { key: "BLOCKED", label: "Bloquée", color: "#dc3832" },
  { key: "QUARANTINE", label: "Quarantaine", color: "#db861c" },
  { key: "DAMAGED", label: "Endommagée", color: "#b34760" },
  { key: "OTHER", label: "Autre état", color: "#737b85" },
];

const millimetersToSceneUnits = 0.001;
const defaultLocationWidthMm = 1200;
const defaultLocationDepthMm = 1200;
const defaultLocationHeightMm = 1600;
const defaultPalletColor = "#f97316";
const rackRailHalfHeight = 0.04;
const palletBaseGap = 0.03;
const rackFramePadding = 0.06;
const rackFrameBottomY = 0.08;
const rackFrameTopGap = 1.05;
const focusedRackScale = 1.36;
const emptyMutedPalletLocationIds: ReadonlySet<string> = new Set<string>();

export function getPalletColorGroup(pallet: RackMapPalletSummary | null): RackMapColorGroup {
  if (!pallet) return "AVAILABLE";
  if (pallet.status === "PICKING" || pallet.status === "RESERVED") return "RESERVED";
  if (["IN_STOCK", "BLOCKED", "QUARANTINE", "DAMAGED"].includes(pallet.status)) return pallet.status as RackMapColorGroup;
  return "OTHER";
}

export function getPalletColor(pallet: RackMapPalletSummary | null): string {
  const group = getPalletColorGroup(pallet);
  return rackMapLegendItems.find((item) => item.key === group)?.color ?? defaultPalletColor;
}

export function buildRackMapSceneItems(
  locations: readonly RackMapLocation[],
  mutedPalletLocationIds: ReadonlySet<string> = emptyMutedPalletLocationIds,
): RackMapSceneItem[] {
  const fallbackKeys = [...new Set(locations.map(getRackKey))].sort();
  const fallbackIndices = new Map(fallbackKeys.map((key, index) => [key, index]));
  const maxWidth = Math.max(1200, ...locations.map((location) => location.widthMm ?? 1200));
  const fallbackStartX = Math.max(0, ...locations.map((location) => location.xMm ?? 0)) + maxWidth + 2000;
  const rawItems = locations.map((location) => {
    const size = {
      x: readDimension(location.widthMm, defaultLocationWidthMm),
      y: readDimension(location.heightMm, defaultLocationHeightMm),
      z: readDimension(location.depthMm, defaultLocationDepthMm),
    };
    const position = readLocationPosition(location, size.y, fallbackStartX + (fallbackIndices.get(getRackKey(location)) ?? 0) * (maxWidth + 2000));

    return {
      location,
      rackKey: getRackKey(location),
      palletRenderState: mutedPalletLocationIds.has(location.id) ? "OUT_OF_FILTER" : "MATCH",
      position,
      size,
    } satisfies RackMapSceneItem;
  });

  const center = calculateSceneCenter(rawItems);

  return rawItems.map((item) => ({
    ...item,
    position: {
      x: (item.position.x - center.x) * millimetersToSceneUnits,
      y: item.position.y * millimetersToSceneUnits,
      z: (item.position.z - center.z) * millimetersToSceneUnits,
    },
    size: {
      x: item.size.x * millimetersToSceneUnits,
      y: item.size.y * millimetersToSceneUnits,
      z: item.size.z * millimetersToSceneUnits,
    },
  }));
}

export function buildRackKey(identity: RackMapRackIdentity): string {
  return [identity.siteCode, identity.zoneCode, identity.aisle, identity.bay.toString()].join("::");
}

export function getRackKey(location: Pick<RackMapLocation, "siteCode" | "zoneCode" | "aisle" | "bay">): string {
  return buildRackKey({
    siteCode: location.siteCode,
    zoneCode: location.zoneCode,
    aisle: location.aisle,
    bay: location.bay,
  });
}

export function getRackLabel(location: Pick<RackMapLocation, "siteCode" | "zoneCode" | "aisle" | "bay">): string {
  return `${location.siteCode}/${location.zoneCode} ${getRackShortLabel(location)}`;
}

export function getRackShortLabel(location: Pick<RackMapLocation, "aisle" | "bay">): string {
  return `${location.aisle}${location.bay.toString().padStart(2, "0")}`;
}

export function groupRackMapSceneItems(items: RackMapSceneItem[]): RackMapSceneRack[] {
  const groupedItems = new Map<string, RackMapSceneItem[]>();

  for (const item of items) {
    groupedItems.set(item.rackKey, [...(groupedItems.get(item.rackKey) ?? []), item]);
  }

  return [...groupedItems.entries()]
    .map(([rackKey, rackItems]) => {
      const firstItem = requireFirstRackItem(rackItems, rackKey);

      return {
        rackKey,
        label: getRackLabel(firstItem.location),
        sceneLabel: getRackShortLabel(firstItem.location),
        aisle: firstItem.location.aisle,
        bay: firstItem.location.bay,
        items: rackItems,
        bounds: calculateRackBounds(rackItems),
      };
    })
    .sort((left, right) => left.aisle.localeCompare(right.aisle) || left.bay - right.bay);
}

export function buildPalletTransform(item: RackMapSceneItem): RackMapPalletTransform {
  const size = {
    x: item.size.x * 0.96,
    y: readPalletHeight(item),
    z: item.size.z * 0.96,
  };
  // Seul le serveur peut déclarer une case au sol. Je pose alors le support
  // sur la base de cette case, sans ajouter l'épaisseur d'une lisse fictive.
  const supportY = isFloorSlot(item)
    ? item.position.y - item.size.y / 2
    : getRackLevelRailY(item) + rackRailHalfHeight + palletBaseGap;

  return {
    position: {
      x: item.position.x,
      y: supportY + size.y / 2,
      z: item.position.z,
    },
    size,
  };
}

/** N1 peut être surélevé. Le numéro de niveau seul ne décide jamais de l'appui. */
export function isFloorSlot(item: RackMapSceneItem): boolean {
  return item.location.level === 1 && item.location.isGroundLevel === true;
}

export function getRackLevelRailY(item: RackMapSceneItem): number {
  return item.position.y - item.size.y / 2 + rackRailHalfHeight;
}

export function getRackLabelPosition(rack: RackMapSceneRack): RackMapSceneVector {
  return {
    x: rack.bounds.center.x,
    y: rack.bounds.max.y + 0.42,
    z: rack.bounds.min.z - 0.9,
  };
}

/** Seules les files profondes à accès par une face ont une voie de chariot.
 * La présence de plusieurs adresses P sur un rayonnage latéral ne suffit pas. */
export function isDeepLane(rack: RackMapSceneRack): boolean {
  return rack.items.every(item => item.location.rackAccessMode === "SINGLE_SIDE_LIFO")
    && rack.items.some(item => item.location.depth > 1);
}

/** Une vue partielle ne permet pas de désigner l'entrée si P01 ou la suite
 * de sa file est absente. La caméra et le dessin partagent ce même contrôle. */
export function showsRackEntry(rack: RackMapSceneRack): boolean {
  if (!isDeepLane(rack)) return false;
  const { first, next } = rowDirection(rack);
  return first?.location.depth === 1 && Boolean(next &&
    (first.position.x !== next.position.x || first.position.z !== next.position.z));
}

/** Je cherche deux positions d'un même niveau, même quand les cases ne sont
 * pas envoyées dans l'ordre. Cela oriente également les rayonnages libres. */
function rowDirection(rack: RackMapSceneRack) {
  const rows = new Map<number, RackMapSceneItem>();
  for (const item of rack.items) {
    const level = item.location.level;
    const current = rows.get(level);
    if (!current || item.location.depth < current.location.depth) rows.set(level, item);
  }
  let first: RackMapSceneItem | undefined;
  let next: RackMapSceneItem | undefined;
  for (const item of rack.items) {
    const start = rows.get(item.location.level);
    if (!start || start.location.depth >= item.location.depth) continue;
    if (!first || start.location.depth < first.location.depth ||
      (start.location.depth === first.location.depth && start.location.level < first.location.level)) {
      first = start;
      next = item;
    }
  }
  return { first: first ?? rack.items[0], next };
}

export function getRackEntryMarkerTransform(rack: RackMapSceneRack): RackMapEntryMarkerTransform {
  const frame = calculateRackFrameBounds(rack);
  const { first, next } = rowDirection(rack);
  const deltaX = first && next ? next.position.x - first.position.x : 0;
  const deltaZ = first && next ? next.position.z - first.position.z : 1;
  const length = Math.hypot(deltaX, deltaZ) || 1;
  const direction = { x: deltaX / length, z: deltaZ / length };
  const center = first?.position ?? frame.center;
  const half = Math.abs(direction.x) * (first?.size.x ?? frame.size.x) / 2 + Math.abs(direction.z) * (first?.size.z ?? frame.size.z) / 2;
  const entry = { x: center.x - direction.x * half, z: center.z - direction.z * half };
  const width = Math.abs(direction.z) * (first?.size.x ?? frame.size.x) + Math.abs(direction.x) * (first?.size.z ?? frame.size.z);
  const y = frame.min.y + 0.05;
  const point = (outward: number, across = 0, up = 0): RackMapSceneVector => ({ x: entry.x - direction.x * outward + direction.z * across, y: y + up, z: entry.z - direction.z * outward - direction.x * across });
  return { lineStart: point(0.42, -width / 2), lineEnd: point(0.42, width / 2), arrowStart: point(1.35, 0, 0.08), arrowEnd: point(0.1, 0, 0.08), labelPosition: point(1.53, 0, 0.88) };
}

export function calculateRackFrameBounds(rack: RackMapSceneRack): RackMapRackFrameBounds {
  const min = {
    x: rack.bounds.min.x - rackFramePadding,
    y: Math.min(0, rack.bounds.min.y, rackFrameBottomY),
    z: rack.bounds.min.z - rackFramePadding,
  };
  const max = {
    x: rack.bounds.max.x + rackFramePadding,
    y: rack.bounds.max.y + rackFrameTopGap,
    z: rack.bounds.max.z + rackFramePadding,
  };

  return {
    center: {
      x: (min.x + max.x) / 2,
      y: (min.y + max.y) / 2,
      z: (min.z + max.z) / 2,
    },
    min,
    max,
    size: {
      x: max.x - min.x,
      y: max.y - min.y,
      z: max.z - min.z,
    },
  };
}

export function getFocusedRackTransform(rack: RackMapSceneRack): RackMapFocusedRackTransform {
  const frameBounds = calculateRackFrameBounds(rack);
  // Le zoom se fait autour du centre du modèle. Je compense seulement la
  // croissance vers le bas pour garder les semelles à la cote du sol.
  const lift = (rack.bounds.center.y - frameBounds.min.y) * (focusedRackScale - 1);

  return {
    position: {
      x: rack.bounds.center.x,
      y: rack.bounds.center.y + lift,
      z: rack.bounds.center.z,
    },
    scale: focusedRackScale,
    lift,
  };
}

export function calculateFocusedRackSceneBounds(rack: RackMapSceneRack): RackMapSceneBounds {
  const transform = getFocusedRackTransform(rack);
  const frameBounds = calculateRackFrameBounds(rack);
  const min = transformRackFramePoint(rack, frameBounds.min, transform);
  const max = transformRackFramePoint(rack, frameBounds.max, transform);
  const size = {
    x: max.x - min.x,
    y: max.y - min.y,
    z: max.z - min.z,
  };

  return {
    center: {
      x: (min.x + max.x) / 2,
      y: (min.y + max.y) / 2,
      z: (min.z + max.z) / 2,
    },
    min,
    max,
    radius: Math.max(size.x, size.y, size.z, 12),
  };
}

export function calculateRackBounds(items: RackMapSceneItem[]): RackMapSceneBounds {
  if (items.length === 0) {
    return {
      center: { x: 0, y: 0, z: 0 },
      min: { x: 0, y: 0, z: 0 },
      max: { x: 0, y: 0, z: 0 },
      radius: 12,
    };
  }

  let minX = Number.POSITIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let minZ = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;
  let maxZ = Number.NEGATIVE_INFINITY;

  for (const item of items) {
    minX = Math.min(minX, item.position.x - item.size.x / 2);
    minY = Math.min(minY, item.position.y - item.size.y / 2);
    minZ = Math.min(minZ, item.position.z - item.size.z / 2);
    maxX = Math.max(maxX, item.position.x + item.size.x / 2);
    maxY = Math.max(maxY, item.position.y + item.size.y / 2);
    maxZ = Math.max(maxZ, item.position.z + item.size.z / 2);
  }

  const sizeX = maxX - minX;
  const sizeY = maxY - minY;
  const sizeZ = maxZ - minZ;

  return {
    center: {
      x: (minX + maxX) / 2,
      y: (minY + maxY) / 2,
      z: (minZ + maxZ) / 2,
    },
    min: { x: minX, y: minY, z: minZ },
    max: { x: maxX, y: maxY, z: maxZ },
    radius: Math.max(sizeX, sizeY, sizeZ, 12),
  };
}

function readLocationPosition(location: RackMapLocation, locationHeightMm: number, fallbackX: number): RackMapSceneVector {
  if (
    isFiniteCoordinate(location.xMm) &&
    isFiniteCoordinate(location.yMm) &&
    isFiniteCoordinate(location.zMm)
  ) {
    return {
      x: location.xMm,
      // Rust mesure le centre de la case. L'API historique mesure sa base.
      // Je ne corrige que l'affichage, sans toucher à la cote ni déduire le sol depuis N1.
      y: location.zReference === "CENTER" ? location.zMm : location.zMm + locationHeightMm / 2,
      z: location.yMm,
    };
  }

  return {
    x: fallbackX,
    y: (location.level - 1) * 1800 + locationHeightMm / 2,
    z: location.depth * 1300,
  };
}

function readPalletHeight(item: RackMapSceneItem): number {
  const palletHeightMm = item.location.pallet?.heightMm;

  if (typeof palletHeightMm === "number" && Number.isFinite(palletHeightMm) && palletHeightMm > 0) {
    return Math.min(palletHeightMm * millimetersToSceneUnits, item.size.y);
  }

  return item.size.y;
}

function readDimension(value: number | null, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : fallback;
}

function isFiniteCoordinate(value: number | null): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

function transformRackFramePoint(
  rack: RackMapSceneRack,
  point: RackMapSceneVector,
  transform: RackMapFocusedRackTransform,
): RackMapSceneVector {
  return {
    x: transform.position.x + (point.x - rack.bounds.center.x) * transform.scale,
    y: transform.position.y + (point.y - rack.bounds.center.y) * transform.scale,
    z: transform.position.z + (point.z - rack.bounds.center.z) * transform.scale,
  };
}

function calculateSceneCenter(items: Array<{ position: { x: number; z: number } }>): { x: number; z: number } {
  if (items.length === 0) {
    return { x: 0, z: 0 };
  }

  let minX = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let minZ = Number.POSITIVE_INFINITY;
  let maxZ = Number.NEGATIVE_INFINITY;

  for (const item of items) {
    minX = Math.min(minX, item.position.x);
    maxX = Math.max(maxX, item.position.x);
    minZ = Math.min(minZ, item.position.z);
    maxZ = Math.max(maxZ, item.position.z);
  }

  return {
    x: (minX + maxX) / 2,
    z: (minZ + maxZ) / 2,
  };
}

function requireFirstRackItem(items: RackMapSceneItem[], rackKey: string): RackMapSceneItem {
  const firstItem = items[0];

  if (!firstItem) {
    throw new Error(`Rack ${rackKey} sans emplacement.`);
  }

  return firstItem;
}
