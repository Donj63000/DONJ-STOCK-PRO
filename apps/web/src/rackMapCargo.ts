/**
 * Je dessine un chargement générique, réutilisable dans chaque emplacement occupé.
 * La quantité et le contenu exacts restent ceux de la fiche. Ni les caisses ni
 * les étiquettes décoratives ne codent une référence ou une donnée d'entreprise.
 */
import * as THREE from "three";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";

/** Un seul modèle de bois et de carton et un seul modèle de cerclage par scène.
 * La palette entière tient dans un cube centré de côté 1. La carte l'adapte
 * ensuite au gabarit calculé d'après l'emplacement et la hauteur en stock. */
export function createCargoModel(compact: boolean) {
  const body: THREE.BufferGeometry[] = [];
  const bands: THREE.BufferGeometry[] = [];

  /** Je teinte chaque pièce avant l'assemblage. Ainsi les planches, les caisses
   * et leurs rubans partagent le même matériau, y compris au premier plan. */
  function part(x: number, y: number, z: number, width: number, height: number, depth: number, tint?: string): void {
    const piece = new THREE.BoxGeometry(width, height, depth).translate(x, y, z);
    if (!tint) {
      bands.push(piece);
      return;
    }
    const color = new THREE.Color(tint);
    const vertices = piece.getAttribute("position");
    const colors = new THREE.BufferAttribute(new Float32Array(vertices.count * 3), 3);
    for (let vertex = 0; vertex < vertices.count; vertex += 1) {
      // L'assombrissement en pied détache les rangées de cartons, même sur mobile.
      const shade = vertices.getY(vertex) < y ? 0.79 : 1;
      colors.setXYZ(vertex, color.r * shade, color.g * shade, color.b * shade);
    }
    piece.setAttribute("color", colors);
    body.push(piece);
  }

  // Les trois semelles laissent deux vrais passages de fourches de chaque côté.
  for (const x of [-0.427, 0, 0.427]) {
    part(x, -0.487, 0, 0.146, 0.026, 1, "#ba8750");
    if (compact) {
      part(x, -0.432, 0, 0.134, 0.084, 0.98, "#976540");
    } else {
      for (const z of [-0.426, 0, 0.426]) part(x, -0.432, z, 0.134, 0.084, 0.14, "#a77143");
    }
  }
  if (compact) part(0, -0.37, 0, 1, 0.04, 1, "#e5b376");
  else {
    for (const z of [-0.43, 0, 0.43]) part(0, -0.381, z, 1, 0.018, 0.14, "#d19758");
    for (let plank = -2; plank <= 2; plank += 1) {
      part(plank * 0.205, -0.361, 0, 0.18, 0.022, 1, plank % 2 ? "#c99758" : "#dfae72");
    }
  }

  // Sur une grande carte je garde les ouvertures et les repères de statut,
  // en remplaçant les petites pièces invisibles de loin par une charge simple.
  if (compact) {
    part(0, 0.068, 0, 0.948, 0.836, 0.948, "#ce975b");
  } else {
    const kraft = ["#d9a367", "#c88d50", "#d39958", "#deb175"];
    for (let level = 0; level < 3; level += 1) {
      const y = -0.214 + level * 0.282;
      for (const side of [-1, 1]) {
        const x = side * 0.24;
        for (const end of [-1, 1]) {
          const z = end * 0.24;
          const tint = kraft[(level + (side > 0 ? 1 : 0) + (end > 0 ? 2 : 0)) % kraft.length]!;
          part(x, y, z, 0.468, 0.272, 0.468, tint);
          part(x, y + 0.08, end * 0.476, 0.064, 0.106, 0.004, "#eed19d");
          if (level === 2) part(x, 0.489, z, 0.064, 0.006, 0.468, "#f1d59d");
        }
      }
    }

    // Les petites fiches blanches sont purement graphiques et non scannables.
    for (const side of [-1, 1]) {
      part(0.274, 0.326, 0.478 * side, 0.228, 0.134, 0.006, "#fffdf3");
      part(0.258, 0.354, 0.483 * side, 0.148, 0.018, 0.004, "#424956");
      part(0.24, 0.304, 0.483 * side, 0.112, 0.012, 0.004, "#777d7d");
      part(0.478 * side, -0.219, -0.238, 0.006, 0.142, 0.24, "#fffdf3");
      part(0.483 * side, -0.191, -0.251, 0.004, 0.016, 0.146, "#434b53");
      part(0.483 * side, -0.249, -0.273, 0.004, 0.025, 0.102, "#62686b");
    }
  }

  // Le ruban central est continu sur les quatre faces. Les deux sangles passent
  // sur le dessus pour que la couleur du statut se voie aussi en vue plongeante.
  for (const side of [-1, 1]) {
    part(0, 0.064, side * 0.483, 0.982, 0.108, 0.018);
    part(side * 0.483, 0.064, 0, 0.018, 0.108, 0.948);
    if (!compact) {
      for (const end of [-1, 1]) part(side * 0.486, 0.07, end * 0.316, 0.02, 0.84, 0.038);
      part(0, 0.493, side * 0.316, 0.992, 0.014, 0.038);
    }
  }
  if (compact) part(0, 0.493, 0, 0.948, 0.014, 0.08);

  /** Les pièces temporaires ne sont jamais envoyées au GPU séparément. */
  function combine(parts: THREE.BufferGeometry[]): THREE.BufferGeometry {
    const geometry = mergeGeometries(parts);
    for (const piece of parts) piece.dispose();
    return geometry;
  }
  return { body: combine(body), bands: combine(bands) };
}
