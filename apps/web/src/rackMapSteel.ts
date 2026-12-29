/**
 * Je construis l'ossature visible de chaque travée à partir de ses limites
 * et de ses niveaux. Les renforts et les butées illustrent la structure,
 * ils ne définissent ni la résistance du rack ni les règles de rangement.
 */
import * as THREE from "three";
import {
  calculateRackFrameBounds,
  getRackEntryMarkerTransform,
  getRackLevelRailY,
  isDeepLane,
  isFloorSlot,
  type RackMapSceneRack,
} from "./rackMapProjection";

type Beam = { matrix: THREE.Matrix4; tint: THREE.Color };

/** Un seul lot pour la structure et un autre pour les lisses, quel que soit
 * le nombre d'étages. Je garde les deux opacités du mode de consultation. */
export function createRackSteel(rack: RackMapSceneRack, compact: boolean) {
  const frame: Beam[] = [];
  const rails: Beam[] = [];
  const bounds = calculateRackFrameBounds(rack);
  const deep = isDeepLane(rack);
  const lateral = rack.items.every(item => item.location.rackAccessMode === "FREE")
    && rack.items.some(item => item.location.depth > 1);
  const entry = getRackEntryMarkerTransform(rack);
  const alongX = Math.abs(entry.arrowEnd.x - entry.arrowStart.x) > Math.abs(entry.arrowEnd.z - entry.arrowStart.z);
  const width = alongX ? bounds.size.z : bounds.size.x;
  const depth = alongX ? bounds.size.x : bounds.size.z;
  const base = bounds.min.y;
  const top = Math.min(bounds.max.y, rack.bounds.max.y + 0.28);
  const post = Math.min(0.1, width * 0.12, depth * 0.12);
  const halfWidth = (width - post) / 2;
  const halfDepth = (depth - post) / 2;
  const sectionCount = Math.min(32, Math.max(1, Math.ceil(depth / 3.1)));
  const pitch = 2 * halfDepth / sectionCount;
  const orientation = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), alongX ? Math.PI / 2 : 0);

  /** Toutes les cotes sont locales à la travée. La rotation porte aussi sur
   * les diagonales si la profondeur progresse le long de l'axe X du dépôt. */
  function beam(batch: Beam[], tint: string, x: number, y: number, z: number, w: number, h: number, d: number, angle = 0): void {
    const position = new THREE.Vector3(x, y - rack.bounds.center.y, z).applyQuaternion(orientation);
    const rotation = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), angle).premultiply(orientation);
    batch.push({ matrix: new THREE.Matrix4().compose(position, rotation, new THREE.Vector3(w, h, d)), tint: new THREE.Color(tint) });
  }

  for (const side of [-1, 1]) {
    const x = halfWidth * side;
    for (let section = 0; section <= sectionCount; section += 1) {
      const z = -halfDepth + section * pitch;
      beam(frame, "#145278", x, (base + top) / 2, z, post, top - base, post);
      beam(frame, "#47596b", x, base + 0.027, z, post * 2.2, 0.054, post * 2.35);
      if (compact) continue;
      // Semelle, sabot de protection, pli du profilé et trous d'accrochage.
      beam(frame, "#e4a032", x, base + 0.18, z, post * 1.24, 0.25, post * 1.27);
      beam(frame, "#263e51", x, base + 0.258, z, post * 1.27, 0.047, post * 1.3);
      beam(frame, "#3181a6", x + side * post * 0.49, (base + top) / 2, z - post * 0.38, post * 0.12, top - base - 0.016, post * 0.22);
      const spacing = Math.max(0.17, (top - base) / 45);
      for (let y = base + 0.39; y < top - 0.05; y += spacing) {
        beam(frame, "#092638", x + side * post * 0.5, y, z + post * 0.1, post * 0.09, 0.05, post * 0.28);
      }
    }

    // Dans une file profonde seuls les flancs sont contreventés. Pour un
    // rayonnage chargé par le côté je reporte les diagonales aux deux bouts.
    const braceCount = compact ? 1 : Math.min(8, Math.max(1, Math.round((top - base) / 1.8)));
    const rise = (top - base - 0.28) / braceCount;
    if (lateral) {
      for (let level = 0; level < braceCount; level += 1) {
        const slope = level % 2 ? 1 : -1;
        const y = base + 0.2 + rise * (level + 0.5);
        const position = new THREE.Vector3(0, y - rack.bounds.center.y, side * halfDepth).applyQuaternion(orientation);
        const rotation = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1),
          slope * Math.atan2(rise, 2 * halfWidth)).premultiply(orientation);
        const size = new THREE.Vector3(Math.hypot(2 * halfWidth, rise), 0.047, post * 0.39);
        frame.push({ matrix: new THREE.Matrix4().compose(position, rotation, size), tint: new THREE.Color("#7395a6") });
      }
    } else {
      for (let section = 0; section < sectionCount; section += 1) {
        for (let level = 0; level < braceCount; level += 1) {
          const slope = (level + section) % 2 ? 1 : -1;
          const z = -halfDepth + (section + 0.5) * pitch;
          const y = base + 0.2 + rise * (level + 0.5);
          beam(frame, "#7395a6", x, y, z, post * 0.39, 0.047, Math.hypot(pitch, rise), slope * Math.atan2(rise, pitch));
        }
      }
    }
    beam(frame, "#295879", x, top - 0.076, 0, post * 0.57, 0.072, depth - post);
  }

  // Les appuis suivent les niveaux déclarés. En profondeur, le chariot doit
  // pouvoir entrer et lever son mât dans l'axe de la file. Aucune traverse ne
  // coupe donc le passage, même en hauteur ou sur une vue simplifiée.
  const levels = new Set<number>();
  for (const item of rack.items) {
    if (isFloorSlot(item) || levels.has(item.location.level)) continue;
    levels.add(item.location.level);
    const y = getRackLevelRailY(item) + 0.015;
    for (const sign of [-1, 1]) {
      if (deep) {
        // Deux cornières longitudinales portent les bords de la palette.
        // Les petits raccords restent contre les montants, hors de la voie.
        const side = halfWidth * sign;
        const ledge = Math.min(0.13, width * 0.1);
        beam(rails, "#46647a", side, y, 0, post * 0.8, 0.105, depth - post);
        beam(rails, "#a9bec9", side - sign * ledge / 2, y + 0.035, 0, ledge, 0.04, depth - post);
        if (!compact) {
          for (let step = 0; step <= sectionCount; step += 1) {
            beam(rails, "#39566e", side - sign * ledge * 0.28, y - 0.047,
              -halfDepth + step * pitch, ledge * 0.8, 0.085, post * 1.2);
          }
        }
        continue;
      }
      const z = sign * halfDepth;
      beam(rails, "#fa771c", 0, y, z, width - post, 0.11, post * 0.91);
      beam(rails, "#ee6613", halfWidth * sign, y, 0, post * 0.88, 0.108, depth - post * 2);
      beam(rails, "#738897", halfWidth * sign * 0.79, y + 0.025, 0, post * 1.25, 0.06, depth - post * 1.96);
      if (compact) continue;
      beam(rails, "#ffbd64", 0, y + 0.032, z + sign * post * 0.46, width - post * 2, 0.015, 0.008);
      for (const side of [-1, 1]) {
        beam(rails, "#ca4f12", side * halfWidth, y + 0.02, z + sign * post * 0.5, post * 1.26, 0.15, 0.023);
        beam(rails, "#edeeee", side * halfWidth, y + 0.05, z + sign * post * 0.64, 0.034, 0.026, 0.012);
      }
    }
  }

  /** La carte ne soumet que deux appels de rendu par travée pour le métal,
   * y compris les détails des montants et les glissières de chaque niveau. */
  const profile = new THREE.BoxGeometry(1, 1, 1);
  function assemble(batch: Beam[], roughness: number): THREE.InstancedMesh {
    const material = new THREE.MeshStandardMaterial({ roughness, metalness: 0.21 });
    const mesh = new THREE.InstancedMesh(profile, material, batch.length);
    batch.forEach(({ matrix, tint }, index) => {
      mesh.setMatrixAt(index, matrix);
      mesh.setColorAt(index, tint);
    });
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    return mesh;
  }
  return { frame: assemble(frame, 0.58), rail: assemble(rails, 0.64) };
}
