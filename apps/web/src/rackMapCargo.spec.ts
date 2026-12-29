/** Je vérifie la même enveloppe physique et les ouvertures de fourches dans
 * les deux modèles de palette. Le niveau de détail ne change pas la position. */
import { describe, expect, it } from "vitest";
import * as THREE from "three";
import { createCargoModel } from "./rackMapCargo";

describe("Chargement 3D", () => {
  /** Une illustration qui dépasse peut masquer la palette voisine ou tromper
   * sur le volume sélectionné. Les sangles font partie de ce contrôle. */
  it.each([false, true])("garde les fourches accessibles et les détails dans le gabarit (compact %s)", compact => {
    const { body, bands } = createCargoModel(compact);
    const material = new THREE.MeshBasicMaterial();
    const mesh = new THREE.Mesh(body, material);
    try {
      for (const geometry of [body, bands]) {
        geometry.computeBoundingBox();
        for (const axis of ["x", "y", "z"] as const) {
          expect(geometry.boundingBox!.min[axis]).toBeGreaterThanOrEqual(-0.5);
          expect(geometry.boundingBox!.max[axis]).toBeLessThanOrEqual(0.5);
        }
      }
      expect(body.getAttribute("color").count).toBe(body.getAttribute("position").count);
      for (const x of [-0.21, 0, 0.21]) {
        const probe = new THREE.Raycaster(new THREE.Vector3(x, -0.432, -1), new THREE.Vector3(0, 0, 1));
        expect(probe.intersectObject(mesh).length > 0).toBe(x === 0);
      }
      if (compact) expect(body.getIndex()!.count + bands.getIndex()!.count).toBeLessThan(600);
    } finally {
      material.dispose();
      body.dispose();
      bands.dispose();
    }
  });
});
