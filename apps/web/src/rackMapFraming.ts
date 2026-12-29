/** Je cadre la carte principale sur les structures réellement affichées, sans modifier les coordonnées du stock. */
import { Box3, MathUtils, Vector3 } from "three";
import {
  calculateFocusedRackSceneBounds,
  calculateRackFrameBounds,
  getFocusedRackTransform,
  getRackEntryMarkerTransform,
  showsRackEntry,
  type RackMapSceneRack,
  type RackMapSceneVector,
} from "./rackMapProjection";

type Marker = { position: Vector3; halfWidth: number; halfHeight: number };

/** La plaque se lit au-dessus du montant arrière dans l'angle d'ouverture.
 * La face avant reste dégagée pour la consultation des palettes. */
export function getSteelLabelPosition(rack: RackMapSceneRack): RackMapSceneVector {
  return { x: rack.bounds.center.x, y: rack.bounds.max.y + 1.05, z: rack.bounds.max.z };
}

/** Je dégage la flèche et le pied du rack. Le sens vient de la progression
 * physique des profondeurs et ne dépend pas de la position de la caméra. */
export function getFloorLabelPosition(rack: RackMapSceneRack): RackMapSceneVector {
  const { labelPosition, arrowStart, arrowEnd, lineStart } = getRackEntryMarkerTransform(rack);
  return {
    x: labelPosition.x + (arrowStart.x - arrowEnd.x) * 0.32,
    y: lineStart.y + 0.2,
    z: labelPosition.z + (arrowStart.z - arrowEnd.z) * 0.32,
  };
}

/** Une palette présélectionnée guide la caméra sans déplacer son rack. Le retour à la vue d'ensemble
 * reprend toutes les travées. Seule une sélection explicite utilise la transformation du rack agrandi. */
export function getMainMapBounds(racks: RackMapSceneRack[], focusedRack: RackMapSceneRack | null, entryRackKey: string | null) {
  const targetRack = focusedRack ?? racks.find((rack) => rack.rackKey === entryRackKey);
  const markers: Marker[] = [];
  function includeRack(box: Box3, rack: RackMapSceneRack): void {
    const frame = focusedRack ? calculateFocusedRackSceneBounds(rack) : calculateRackFrameBounds(rack);
    box.expandByPoint(new Vector3().copy(frame.min));
    box.expandByPoint(new Vector3().copy(frame.max));

    // Un panneau fait toujours face à la caméra. Je garde son centre et ses
    // dimensions sans inventer des coins qui élargiraient toute la structure.
    const transform = focusedRack ? getFocusedRackTransform(rack) : null;
    function includeLabel(point: RackMapSceneVector, halfWidth: number, halfHeight: number): void {
      const position = new Vector3().copy(point);
      if (transform) position.sub(rack.bounds.center).multiplyScalar(transform.scale).add(transform.position);
      const scale = transform?.scale ?? 1;
      markers.push({ position, halfWidth: halfWidth * scale, halfHeight: halfHeight * scale });
    }
    includeLabel(getSteelLabelPosition(rack), 0.85, 0.34);
    if (rack === targetRack && showsRackEntry(rack)) includeLabel(getFloorLabelPosition(rack), 1.08, 0.432);
  }

  const box = new Box3();
  if (!targetRack) {
    for (const rack of racks) includeRack(box, rack);
  } else {
    includeRack(box, targetRack);
    if (!focusedRack && racks.length > 1) {
      // Sur un dépôt compact, le cadrage d'une palette par défaut coupait
      // le pied de la travée voisine. J'inclus l'ensemble si la diagonale
      // de la sélection conserve au moins deux tiers de celle du dépôt.
      // Sur une grande carte, j'arrête le calcul dès que ce seuil est dépassé.
      const overview = box.clone();
      const targetMarkers = markers.length;
      const size = new Vector3();
      const maxDiagonal = box.getSize(size).length() * 1.5;
      for (const rack of racks) {
        if (rack === targetRack) continue;
        includeRack(overview, rack);
        if (overview.getSize(size).length() > maxDiagonal) break;
      }
      if (overview.getSize(size).length() <= maxDiagonal) box.copy(overview);
      else markers.length = targetMarkers;
    }
  }
  // Je ne compte le second panneau que si la travée a réellement une entrée.
  const entryVisible = targetRack && showsRackEntry(targetRack);
  if (markers.length === (entryVisible ? 2 : 1)) {
    for (const { position, halfWidth, halfHeight } of markers) {
      box.expandByPoint(position.clone().add(new Vector3(halfWidth, halfHeight, 0)));
      box.expandByPoint(position.clone().sub(new Vector3(halfWidth, halfHeight, 0)));
    }
  }
  const size = box.getSize(new Vector3());
  const center = box.getCenter(new Vector3());
  // En plongée, le pied au premier plan paraîtrait plus proche du bord que
  // le sommet. Je compense cette perspective sans toucher au stock.
  center.y -= size.y * 0.09;
  // À la sélection je regarde depuis l'allée, même pour une file inversée.
  // Une petite vue de trois quarts laisse voir les deux glissières. Les
  // rayonnages libres se consultent par le grand côté, sans entrée imposée.
  let approach: Vector3 | undefined;
  if (focusedRack && entryVisible) {
    const { arrowStart, arrowEnd } = getRackEntryMarkerTransform(focusedRack);
    const axis = new Vector3().copy(arrowStart).sub(arrowEnd).normalize();
    approach = new Vector3(axis.x - 0.35 * axis.z, 0.34, axis.z + 0.35 * axis.x);
  } else if (focusedRack && focusedRack.items.every(item => item.location.rackAccessMode === "FREE")) {
    const frame = calculateRackFrameBounds(focusedRack);
    approach = frame.size.z > frame.size.x ? new Vector3(1, .48, -.46) : new Vector3(.46, .48, -1);
  }
  return { min: box.min, max: box.max, center, radius: size.length() / 2, markers, approach };
}

/** Je projette les huit coins sur les axes de la caméra. Le coin le plus contraignant détermine
 * la distance en tenant compte de la perspective et de la place disponible de chaque côté. */
export function getRackCameraOffset(bounds: {
  min: Vector3; max: Vector3; center: Vector3; markers?: readonly Marker[]; approach?: Vector3 | undefined;
}, aspect: number, fov: number): Vector3 {
  const direction = (bounds.approach?.clone() ?? new Vector3(.74, .55, -1)).normalize();
  const right = new Vector3(0, 1, 0).cross(direction).normalize();
  const up = direction.clone().cross(right);
  const vertical = Math.tan(MathUtils.degToRad(fov / 2)) * .87;
  const horizontal = vertical * aspect;
  let distance = 1;
  for (const x of [bounds.min.x, bounds.max.x]) {
    for (const y of [bounds.min.y, bounds.max.y]) {
      for (const z of [bounds.min.z, bounds.max.z]) {
        const corner = new Vector3(x, y, z).sub(bounds.center);
        const clearance = Math.max(Math.abs(corner.dot(right)) / horizontal, Math.abs(corner.dot(up)) / vertical);
        distance = Math.max(distance, corner.dot(direction) + clearance);
      }
    }
  }
  for (const marker of bounds.markers ?? []) {
    const position = marker.position.clone().sub(bounds.center);
    const clearance = Math.max(
      (Math.abs(position.dot(right)) + marker.halfWidth) / horizontal,
      (Math.abs(position.dot(up)) + marker.halfHeight) / vertical,
    );
    distance = Math.max(distance, position.dot(direction) + clearance);
  }
  return direction.multiplyScalar(distance);
}
