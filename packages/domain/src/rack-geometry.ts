/**
 * Commentaire pedagogique :
 * Ce fichier concerne les regles metier pures partagees entre backend et frontend.
 * Le fichier garde une responsabilite limitee pour que le projet reste maintenable.
 * Je commente ce code pour rendre l intention lisible et eviter les modifications futures dangereuses.
 * Les commentaires expliquent l intention metier sans changer le comportement du code.
 */
export interface RackCoordinateGeometry {
  readonly xOriginMm: number;
  readonly yOriginMm: number;
  readonly zOriginMm: number;
  readonly xStepMm: number;
  readonly yStepMm: number;
  readonly zStepMm: number;
}

export interface RackLocationCoordinatesMm {
  readonly xMm: number;
  readonly yMm: number;
  readonly zMm: number;
}

export interface RackLocationDimensionsMm {
  readonly widthMm: number;
  readonly depthMm: number;
  readonly heightMm: number;
}

export interface AxisAlignedBoxMm {
  readonly minX: number;
  readonly maxX: number;
  readonly minY: number;
  readonly maxY: number;
  readonly minZ: number;
  readonly maxZ: number;
}

/**
 * Je calcule la position 3D d'un emplacement a partir de la geometrie du rack.
 *
 * Pour un non-dev : on part d'un point de depart du rack, puis on avance selon la profondeur
 * et on monte selon le niveau. Le meme calcul est partage par l'API et la carte pour eviter
 * qu'un emplacement soit simule a un endroit et affiche ailleurs.
 */
export function calculateRackLocationCoordinates(
  geometry: RackCoordinateGeometry,
  level: number,
  depth: number,
): RackLocationCoordinatesMm {
  assertFiniteGeometry(geometry);
  assertPositiveInteger(level, "niveau");
  assertPositiveInteger(depth, "profondeur");

  return {
    xMm: geometry.xOriginMm + (depth - 1) * geometry.xStepMm,
    yMm: geometry.yOriginMm + (depth - 1) * geometry.yStepMm,
    zMm: geometry.zOriginMm + (level - 1) * geometry.zStepMm,
  };
}

/**
 * Je transforme un emplacement en boite 3D alignee sur les axes.
 *
 * Pourquoi : une boite avec min/max X/Y/Z est simple a comparer pour detecter
 * si deux racks ou deux emplacements se chevauchent physiquement.
 */
export function buildLocationAxisAlignedBoxMm(
  coordinates: RackLocationCoordinatesMm,
  dimensions: RackLocationDimensionsMm,
): AxisAlignedBoxMm {
  assertFiniteNumber(coordinates.xMm, "xMm");
  assertFiniteNumber(coordinates.yMm, "yMm");
  assertFiniteNumber(coordinates.zMm, "zMm");
  assertPositiveFiniteNumber(dimensions.widthMm, "widthMm");
  assertPositiveFiniteNumber(dimensions.depthMm, "depthMm");
  assertPositiveFiniteNumber(dimensions.heightMm, "heightMm");

  const halfWidth = dimensions.widthMm / 2;
  const halfDepth = dimensions.depthMm / 2;
  const halfHeight = dimensions.heightMm / 2;

  return {
    minX: coordinates.xMm - halfWidth,
    maxX: coordinates.xMm + halfWidth,
    minY: coordinates.yMm - halfDepth,
    maxY: coordinates.yMm + halfDepth,
    minZ: coordinates.zMm - halfHeight,
    maxZ: coordinates.zMm + halfHeight,
  };
}

/**
 * Je fusionne plusieurs boites en une boite globale.
 *
 * Cela sert a connaitre l'encombrement total d'un rack ou d'un groupe d'emplacements,
 * sans perdre les dimensions extremes utiles a la 3D et aux validations de collision.
 */
export function mergeAxisAlignedBoxesMm(boxes: readonly AxisAlignedBoxMm[]): AxisAlignedBoxMm | null {
  const firstBox = boxes[0];

  if (!firstBox) {
    return null;
  }

  let minX = firstBox.minX;
  let maxX = firstBox.maxX;
  let minY = firstBox.minY;
  let maxY = firstBox.maxY;
  let minZ = firstBox.minZ;
  let maxZ = firstBox.maxZ;

  for (const box of boxes.slice(1)) {
    minX = Math.min(minX, box.minX);
    maxX = Math.max(maxX, box.maxX);
    minY = Math.min(minY, box.minY);
    maxY = Math.max(maxY, box.maxY);
    minZ = Math.min(minZ, box.minZ);
    maxZ = Math.max(maxZ, box.maxZ);
  }

  return {
    minX,
    maxX,
    minY,
    maxY,
    minZ,
    maxZ,
  };
}

/**
 * Je dis si deux boites 3D se chevauchent vraiment.
 *
 * Le test utilise un chevauchement strict : deux volumes qui se touchent juste au bord
 * ne sont pas consideres comme en collision, car sur le terrain deux racks peuvent etre adjacents.
 */
export function axisAlignedBoxesOverlapMm(
  left: AxisAlignedBoxMm,
  right: AxisAlignedBoxMm,
  minimumOverlapMm = 0,
): boolean {
  assertNonNegativeFiniteNumber(minimumOverlapMm, "minimumOverlapMm");

  return (
    calculateAxisOverlap(left.minX, left.maxX, right.minX, right.maxX) > minimumOverlapMm &&
    calculateAxisOverlap(left.minY, left.maxY, right.minY, right.maxY) > minimumOverlapMm &&
    calculateAxisOverlap(left.minZ, left.maxZ, right.minZ, right.maxZ) > minimumOverlapMm
  );
}

function calculateAxisOverlap(leftMin: number, leftMax: number, rightMin: number, rightMax: number): number {
  return Math.min(leftMax, rightMax) - Math.max(leftMin, rightMin);
}

function assertFiniteGeometry(geometry: RackCoordinateGeometry): void {
  assertFiniteNumber(geometry.xOriginMm, "xOriginMm");
  assertFiniteNumber(geometry.yOriginMm, "yOriginMm");
  assertFiniteNumber(geometry.zOriginMm, "zOriginMm");
  assertFiniteNumber(geometry.xStepMm, "xStepMm");
  assertFiniteNumber(geometry.yStepMm, "yStepMm");
  assertFiniteNumber(geometry.zStepMm, "zStepMm");
}

function assertPositiveInteger(value: number, label: string): void {
  if (!Number.isInteger(value) || value < 1) {
    throw new RangeError(`Impossible : ${label} doit etre un entier strictement positif.`);
  }
}

function assertFiniteNumber(value: number, label: string): void {
  if (!Number.isFinite(value)) {
    throw new RangeError(`Impossible : ${label} doit etre un nombre fini.`);
  }
}

function assertPositiveFiniteNumber(value: number, label: string): void {
  assertFiniteNumber(value, label);

  if (value <= 0) {
    throw new RangeError(`Impossible : ${label} doit etre strictement positif.`);
  }
}

function assertNonNegativeFiniteNumber(value: number, label: string): void {
  assertFiniteNumber(value, label);

  if (value < 0) {
    throw new RangeError(`Impossible : ${label} doit etre positif ou nul.`);
  }
}
