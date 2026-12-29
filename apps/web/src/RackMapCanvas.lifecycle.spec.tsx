/**
 * Commentaire pedagogique :
 * Ce fichier concerne l interface utilisateur React utilisee sur PC et mobile.
 * Ce test explique le scenario verifie, le risque evite et la garantie attendue.
 * Je commente ce code car la carte 2D/3D doit rester une projection visuelle, jamais la verite metier.
 * Les commentaires expliquent l intention metier sans changer le comportement du code.
 */
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { RackMapLocation } from "@rack-stock-pro/contracts";
import type * as ThreeModule from "three";

type MeshStandardMaterialParameters = NonNullable<ConstructorParameters<typeof ThreeModule.MeshStandardMaterial>[0]>;
type MeshBasicMaterialParameters = NonNullable<ConstructorParameters<typeof ThreeModule.MeshBasicMaterial>[0]>;
type LineBasicMaterialParameters = NonNullable<ConstructorParameters<typeof ThreeModule.LineBasicMaterial>[0]>;
type CanvasGetContextMock = (contextId: string, options?: unknown) => RenderingContext | null;

const rendererDisposeMock = vi.fn();
const rendererRenderMock = vi.fn();
const rendererSetClearColorMock = vi.fn();
const rendererSetPixelRatioMock = vi.fn();
const rendererSetSizeMock = vi.fn();
const meshStandardMaterialOptions: MeshStandardMaterialParameters[] = [];
const meshStandardMaterialRecords: Array<{
  parameters: MeshStandardMaterialParameters;
  material: ThreeModule.MeshStandardMaterial;
}> = [];
const meshBasicMaterialRecords: Array<{
  parameters: MeshBasicMaterialParameters;
  material: ThreeModule.MeshBasicMaterial;
}> = [];
const lineBasicMaterialRecords: Array<{
  parameters: LineBasicMaterialParameters;
  material: ThreeModule.LineBasicMaterial;
}> = [];

vi.mock("three", async (importOriginal) => {
  const actual = await importOriginal<typeof ThreeModule>();

  return {
    ...actual,
    MeshStandardMaterial: vi.fn().mockImplementation(function MeshStandardMaterialMock(
      parameters: MeshStandardMaterialParameters = {},
    ) {
      const material = new actual.MeshStandardMaterial(parameters);

      meshStandardMaterialOptions.push(parameters);
      meshStandardMaterialRecords.push({ parameters, material });
      return material;
    }),
    MeshBasicMaterial: vi.fn().mockImplementation(function MeshBasicMaterialMock(
      parameters: MeshBasicMaterialParameters = {},
    ) {
      const material = new actual.MeshBasicMaterial(parameters);

      meshBasicMaterialRecords.push({ parameters, material });
      return material;
    }),
    LineBasicMaterial: vi.fn().mockImplementation(function LineBasicMaterialMock(
      parameters: LineBasicMaterialParameters = {},
    ) {
      const material = new actual.LineBasicMaterial(parameters);

      lineBasicMaterialRecords.push({ parameters, material });
      return material;
    }),
    WebGLRenderer: vi.fn().mockImplementation(function WebGLRendererMock() {
      const canvas = document.createElement("canvas");

      return {
        domElement: canvas,
        shadowMap: {},
        setClearColor: rendererSetClearColorMock,
        setPixelRatio: rendererSetPixelRatioMock,
        setSize: rendererSetSizeMock,
        render: rendererRenderMock,
        dispose: rendererDisposeMock,
      };
    }),
  };
});

vi.mock("three/examples/jsm/controls/OrbitControls.js", () => ({
  OrbitControls: vi.fn().mockImplementation(function OrbitControlsMock() {
    return {
      enableDamping: false,
      dampingFactor: 0,
      maxPolarAngle: 0,
      minDistance: 0,
      maxDistance: 0,
      target: new THREE.Vector3(),
      update: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispose: vi.fn(),
    };
  }),
}));

import * as THREE from "three";
import { RackMapCanvas } from "./RackMapCanvas";
import { getMainMapBounds, getRackCameraOffset } from "./rackMapFraming";
import { buildRackMapSceneItems, groupRackMapSceneItems } from "./rackMapProjection";

let container: HTMLDivElement;
let root: Root;
let getCanvasContextSpy: ReturnType<typeof createCanvasGetContextSpy>;
let lastAnimationFrameCallback: FrameRequestCallback | null;

class ResizeObserverMock {
  observe = vi.fn();
  disconnect = vi.fn();
}

beforeEach(() => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  meshStandardMaterialOptions.length = 0;
  meshStandardMaterialRecords.length = 0;
  meshBasicMaterialRecords.length = 0;
  lineBasicMaterialRecords.length = 0;
  lastAnimationFrameCallback = null;
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  getCanvasContextSpy = createCanvasGetContextSpy(createCanvasGetContextMock());
  vi.spyOn(window, "requestAnimationFrame").mockImplementation((callback) => {
    lastAnimationFrameCallback = callback;
    return 1;
  });
  vi.spyOn(window, "cancelAnimationFrame").mockImplementation(() => undefined);
  globalThis.ResizeObserver = ResizeObserverMock as unknown as typeof ResizeObserver;
});

afterEach(() => {
  act(() => {
    root.unmount();
  });
  document.body.innerHTML = "";
  rendererDisposeMock.mockClear();
  rendererRenderMock.mockClear();
  rendererSetClearColorMock.mockClear();
  rendererSetPixelRatioMock.mockClear();
  rendererSetSizeMock.mockClear();
  vi.restoreAllMocks();
  vi.clearAllMocks();
});

describe("RackMapCanvas lifecycle WebGL", () => {
  it("applique une texture beton repetee sur le sol de la scene", async () => {
    await renderCanvas({
      locations: rackMapLocations(),
      selectedLocationId: null,
      selectedRackKey: null,
      highlights: [],
    });

    const floorOptions = readFloorMaterialOptions();
    const floorTexture = floorOptions.map;

    expect(floorTexture).toBeInstanceOf(THREE.CanvasTexture);
    if (!floorTexture) {
      throw new Error("Texture beton attendue sur le sol.");
    }

    expect(floorTexture.wrapS).toBe(THREE.RepeatWrapping);
    expect(floorTexture.wrapT).toBe(THREE.RepeatWrapping);
    expect(floorTexture.repeat.x).toBeGreaterThan(1);
    expect(floorTexture.repeat.y).toBeGreaterThan(1);
  });

  it("garde un sol simple si la texture beton ne peut pas etre generee", async () => {
    getCanvasContextSpy.mockImplementation(createCanvasGetContextMock({ without2d: true }));

    await renderCanvas({
      locations: rackMapLocations(),
      selectedLocationId: null,
      selectedRackKey: null,
      highlights: [],
    });

    expect(readFloorMaterialOptions().map).toBeNull();
  });

  it("ne recree pas le renderer quand seule la selection ou les highlights changent", async () => {
    const WebGLRendererMock = vi.mocked(THREE.WebGLRenderer);
    const locations = rackMapLocations();

    await renderCanvas({
      locations,
      selectedLocationId: null,
      selectedRackKey: null,
      highlights: [],
    });

    await renderCanvas({
      locations,
      selectedLocationId: "loc-f-1",
      selectedRackKey: "USINE1::STOCK::F::3",
      highlights: [{ locationId: "loc-f-1", kind: "recommended" }],
    });

    await renderCanvas({
      locations,
      selectedLocationId: "loc-f-2",
      selectedRackKey: "USINE1::STOCK::F::3",
      highlights: [
        { locationId: "loc-f-1", kind: "blocker" },
        { locationId: "loc-f-2", kind: "alternative" },
      ],
    });

    expect(WebGLRendererMock).toHaveBeenCalledTimes(1);
  });

  /** Sur un petit dépôt, une palette présélectionnée doit laisser les deux
   * structures visibles, y compris les pieds de la travée voisine. */
  it("cadre les travées voisines à l'ouverture sans agrandir la sélection", () => {
    const racks = groupRackMapSceneItems(buildRackMapSceneItems(multiRackMapLocations()));
    expect(racks).toHaveLength(2);
    const overview = getMainMapBounds(racks, null, null);
    for (const rack of racks) {
      const initial = getMainMapBounds(racks, null, rack.rackKey);
      for (const axis of ["x", "y", "z"] as const) {
        expect(initial.min[axis]).toBeLessThanOrEqual(overview.min[axis]);
        expect(initial.max[axis]).toBeGreaterThanOrEqual(overview.max[axis]);
      }
    }
  });

  /** Une travée éloignée ne doit pas rendre la palette illisible à l'ouverture. Les huit coins doivent
   * aussi rester visibles en vue d'ensemble et lorsque le rack sélectionné est agrandi. */
  it.each([320 / 460, 1100 / 520])("cadre la sélection et la vue d'ensemble au rapport %f", (aspect) => {
    const distant = rackMapLocation({ id: "far", code: "USINE1-STOCK-F-60-N1-P01", bay: 60, depth: 1, palletCode: "PAL-060" });
    const racks = groupRackMapSceneItems(buildRackMapSceneItems([...rackMapLocations(), distant]));
    const selected = racks[0]!;
    const initial = getMainMapBounds(racks, null, selected.rackKey);
    const overview = getMainMapBounds(racks, null, null);
    const focused = getMainMapBounds(racks, selected, selected.rackKey);
    expect(initial.radius).toBeLessThan(overview.radius / 5);
    expect(overview.max.x).toBeGreaterThanOrEqual(racks[1]!.bounds.max.x);
    expect(focused.max.y).toBeGreaterThan(initial.max.y);

    for (const bounds of [initial, focused, overview]) {
      const camera = new THREE.PerspectiveCamera(42, aspect, .1, 1000);
      camera.position.copy(bounds.center).add(getRackCameraOffset(bounds, aspect, camera.fov));
      camera.lookAt(bounds.center);
      camera.updateMatrixWorld();
      let outerEdge = 0;
      for (const x of [bounds.min.x, bounds.max.x]) {
        for (const y of [bounds.min.y, bounds.max.y]) {
          for (const z of [bounds.min.z, bounds.max.z]) {
            const point = new THREE.Vector3(x, y, z).project(camera);
            expect(Math.abs(point.z)).toBeLessThan(1);
            outerEdge = Math.max(outerEdge, Math.abs(point.x), Math.abs(point.y));
          }
        }
      }
      expect(outerEdge).toBeGreaterThan(.8);
      expect(outerEdge).toBeLessThan(.95);
      // Les sprites se tournent vers la caméra. Je projette aussi leurs bords
      // réels, particulièrement importants sur un téléphone au format portrait.
      for (const { position, halfWidth, halfHeight } of bounds.markers) {
        for (const x of [-halfWidth, halfWidth]) for (const y of [-halfHeight, halfHeight]) {
          const point = new THREE.Vector3(x, y, 0).applyQuaternion(camera.quaternion).add(position).project(camera);
          expect(Math.max(Math.abs(point.x), Math.abs(point.y))).toBeLessThan(0.95);
        }
      }
    }
  });

  /** Sur un petit entrepôt, l'étiquette d'entrée ne doit plus réduire le
   * dessin au milieu d'une grande dalle vide. Je mesure la hauteur du métal. */
  it("réserve environ trois quarts de la hauteur aux deux travées de démonstration", () => {
    const locations = [3, 4].flatMap(bay => [1, 2].flatMap(level => [1, 2, 3, 4].map(depth => {
      const id = [bay, level, depth].join("-");
      return {
        ...rackMapLocation({ id, code: id, bay, depth, palletCode: id }),
        level, widthMm: 1300, heightMm: 1800, depthMm: 1000,
        xMm: (bay - 3) * 4000, yMm: 500 + (depth - 1) * 1100, zMm: 1000 + (level - 1) * 2000,
      };
    })));
    const racks = groupRackMapSceneItems(buildRackMapSceneItems(locations));
    const bounds = getMainMapBounds(racks, null, racks[0]!.rackKey);
    const camera = new THREE.PerspectiveCamera(42, 802 / 495, 0.1, 1000);
    camera.position.copy(bounds.center).add(getRackCameraOffset(bounds, camera.aspect, camera.fov));
    camera.lookAt(bounds.center);
    camera.updateMatrixWorld();
    const heights: number[] = [];
    for (const x of [bounds.min.x, bounds.max.x]) for (const z of [bounds.min.z, bounds.max.z]) {
      for (const y of [0, racks[0]!.bounds.max.y + 0.28]) heights.push(new THREE.Vector3(x, y, z).project(camera).y);
    }
    const fraction = (Math.max(...heights) - Math.min(...heights)) / 2;
    expect(fraction).toBeGreaterThan(0.7);
    expect(fraction).toBeLessThan(0.81);
    for (const marker of bounds.markers.filter(item => item.position.y > bounds.center.y)) {
      const bottom = new THREE.Vector3(0, -marker.halfHeight, 0).applyQuaternion(camera.quaternion).add(marker.position).project(camera);
      const topPost = marker.position.clone().add(new THREE.Vector3(-0.71, -0.77, 0.06)).project(camera);
      expect(bottom.y).toBeGreaterThan(topPost.y);
    }
  });

  /** La fiche dépliable vient après les commandes et se referme dès que le cariste sélectionne une autre palette. */
  it("conserve un dessin dégagé et le détail accessible sur la carte principale", async () => {
    const props = { mainMap: true, locations: rackMapLocations(), selectedRackKey: null, highlights: [] };
    await renderCanvas({ ...props, selectedLocationId: "loc-f-1" });
    const details = container.querySelector<HTMLDetailsElement>(".is-main-map .rack-map-toolbar + aside details")!;
    expect(details.open).toBe(false);
    expect(details.querySelector("summary")?.textContent).toBe("Détails de la palette");
    details.querySelector("summary")!.click();
    expect(details.open).toBe(true);
    expect(details.querySelector("dl")?.textContent).toContain("LOT-2026-001");
    await renderCanvas({ ...props, selectedLocationId: "loc-f-2" });
    expect(container.querySelector<HTMLDetailsElement>('[aria-label="Infos palette PAL-002"] details')?.open).toBe(false);
    expect(container.querySelectorAll("canvas")).toHaveLength(1);
  });

  /** Une adresse P01 existe aussi sur un rayonnage latéral. La 3D ne doit
   * inventer ni flèche, ni panneau, ni place pour ce panneau dans le cadrage. */
  it.each(["latéral", "simple", "incomplet", "mixte"])("laisse le rack %s sans entrée imposée", async kind => {
    const locations = rackMapLocations();
    if (kind === "latéral") for (const location of locations) location.rackAccessMode = "FREE";
    if (kind === "mixte") locations[1]!.rackAccessMode = "FREE";
    if (kind === "simple") locations.pop();
    if (kind === "incomplet") locations.shift();
    await renderCanvas({ mainMap: true, locations, selectedLocationId: locations[0]!.id,
      selectedRackKey: null, highlights: [] });
    act(() => { lastAnimationFrameCallback?.(100); });
    const scene: unknown = rendererRenderMock.mock.calls[0]?.[0];
    if (!(scene instanceof THREE.Scene)) throw new Error("Scène de la travée absente.");
    const signs: THREE.Object3D[] = [];
    scene.traverse(object => {
      if (object instanceof THREE.ArrowHelper || (object instanceof THREE.Sprite && !object.material.depthTest)) signs.push(object);
    });
    expect(signs).toHaveLength(0);
    const racks = groupRackMapSceneItems(buildRackMapSceneItems(locations));
    expect(getMainMapBounds(racks, null, racks[0]!.rackKey).markers).toHaveLength(1);
  });

  /** Le fond du repère reste fidèle au dessin du navigateur et les diagonales métalliques passent derrière le texte. */
  it("préserve le contraste du repère d'entrée de la travée", async () => {
    await renderCanvas({ mainMap: true, locations: rackMapLocations(), selectedLocationId: "loc-f-1", selectedRackKey: null, highlights: [] });
    act(() => { lastAnimationFrameCallback?.(100); });
    const scene: unknown = rendererRenderMock.mock.calls[0]?.[0];
    if (!(scene instanceof THREE.Scene)) throw new Error("La scène de la carte est introuvable.");
    const markers: THREE.Sprite[] = [];
    // Je distingue les étiquettes des poutres de la scène avant de lire leur matériau.
    const isLabel = (object: THREE.Object3D): object is THREE.Sprite => object instanceof THREE.Sprite;
    scene.traverse((object) => {
      if (isLabel(object) && !object.material.depthTest) markers.push(object);
    });
    expect(markers).toHaveLength(1);
    const marker = markers[0]!;
    expect(marker.material.map?.colorSpace).toBe(THREE.SRGBColorSpace);
    expect(marker.parent?.renderOrder).toBeGreaterThan(marker.parent!.parent!.renderOrder);
  });

  it("affiche la bulle d'information quand une palette est selectionnee", async () => {
    await renderCanvas({
      locations: rackMapLocations(),
      selectedLocationId: "loc-f-1",
      selectedRackKey: "USINE1::STOCK::F::3",
      highlights: [],
    });

    const tooltip = document.querySelector<HTMLElement>('[aria-label="Infos palette PAL-001"]');

    expect(tooltip).not.toBeNull();
    expect(tooltip?.textContent).toContain("Palette selectionnee");
    expect(tooltip?.textContent).toContain("Carton - Plaques");
    expect(tooltip?.textContent).toContain("LOT-2026-001");
    expect(tooltip?.textContent).toContain("520 kg brut");
  });

  it("affiche la bulle compacte quand la variante sortie palette est demandee", async () => {
    await renderCanvas({
      locations: rackMapLocations(),
      selectedLocationId: "loc-f-1",
      selectedRackKey: "USINE1::STOCK::F::3",
      highlights: [],
      palletTooltipVariant: "compact",
    });

    const tooltip = document.querySelector<HTMLElement>('[aria-label="Infos palette PAL-001"]');

    expect(tooltip?.classList.contains("is-compact")).toBe(true);
    expect(tooltip?.textContent).toContain("Carton - Plaques");
    expect(tooltip?.textContent).not.toContain("Support");
    expect(tooltip?.textContent).not.toContain("Caractéristique");
    expect(tooltip?.querySelector("details")).toBeNull();
  });

  it("masque la bulle d'information si la selection ne contient aucune palette", async () => {
    const emptyLocation = {
      ...rackMapLocation({ id: "loc-empty", code: "USINE1-STOCK-F-03-N1-P03", depth: 3, palletCode: "PAL-EMPTY" }),
      status: "AVAILABLE" as const,
      pallet: null,
      isAccessible: true,
      blockedByPalletCodes: [],
    };

    await renderCanvas({
      locations: [...rackMapLocations(), emptyLocation],
      selectedLocationId: "loc-empty",
      selectedRackKey: "USINE1::STOCK::F::3",
      highlights: [],
    });

    expect(document.querySelector('[aria-label^="Infos palette"]')).toBeNull();
    expect(document.body.textContent).not.toContain("Palette selectionnee");
  });

  it("conserve le rack focalise au clic vide quand la sortie palette preserve le rack", async () => {
    const onSelectRack = vi.fn();
    const onClearSelection = vi.fn();

    await renderCanvas({
      locations: rackMapLocations(),
      selectedLocationId: "loc-f-1",
      selectedRackKey: "USINE1::STOCK::F::3",
      highlights: [],
      clearSelectionBehavior: "preserveRack",
      onSelectRack,
      onClearSelection,
    });

    const canvas = document.querySelector("canvas");

    if (!canvas) {
      throw new Error("Canvas WebGL introuvable.");
    }

    const canvasRect: DOMRect = {
      x: 0,
      y: 0,
      top: 0,
      right: 100,
      bottom: 100,
      left: 0,
      width: 100,
      height: 100,
      toJSON: () => ({}),
    };

    vi.spyOn(canvas, "getBoundingClientRect").mockReturnValue(canvasRect);
    vi.spyOn(THREE.Raycaster.prototype, "intersectObjects").mockReturnValue([]);

    act(() => {
      canvas.dispatchEvent(new MouseEvent("pointerdown", { button: 0, clientX: 10, clientY: 10, bubbles: true }));
      canvas.dispatchEvent(new MouseEvent("pointerup", { button: 0, clientX: 10, clientY: 10, bubbles: true }));
    });

    expect(onSelectRack).toHaveBeenCalledWith("USINE1::STOCK::F::3");
    expect(onClearSelection).not.toHaveBeenCalled();
  });

  /** Les détails de l'illustration n'ajoutent pas une cible par caisse. Un
   * changement de filtre doit aussi libérer les lots et la texture d'ombre. */
  it("partage les modèles de palettes et libère les instances du chargement précédent", async () => {
    const props = { mainMap: true, selectedLocationId: null, selectedRackKey: null, highlights: [] };
    await renderCanvas({ ...props, locations: multiRackMapLocations() });
    act(() => { lastAnimationFrameCallback?.(100); });
    const scene: unknown = rendererRenderMock.mock.calls[0]?.[0];
    if (!(scene instanceof THREE.Scene)) throw new Error("Scène manquante.");
    const batches: THREE.InstancedMesh[] = [];
    const isBatch = (object: THREE.Object3D): object is THREE.InstancedMesh => object instanceof THREE.InstancedMesh;
    scene.traverse(object => { if (isBatch(object)) batches.push(object); });
    const bodies = batches.filter(object => object.name === "wood");
    const bands = batches.filter(object => object.name === "band");
    expect(bodies.map(body => body.count)).toEqual([2, 1]);
    expect(bands.map(band => band.count)).toEqual([2, 1]);
    expect(bodies[0]!.geometry).toBe(bodies[1]!.geometry);
    expect(bands[0]!.geometry).toBe(bands[1]!.geometry);
    const tint = new THREE.Color();
    bands[0]!.getColorAt(0, tint);
    expect(tint.getHexString()).toBe("2f6fe8");
    const wood = new THREE.Matrix4(), band = new THREE.Matrix4();
    bodies[0]!.getMatrixAt(1, wood);
    bands[0]!.getMatrixAt(1, band);
    expect(wood.equals(band)).toBe(true);
    const releaseModel = vi.spyOn(bodies[0]!.geometry, "dispose");
    const releaseBatch = vi.spyOn(bands[1]!, "dispose");
    const light = scene.children.find(object => object instanceof THREE.DirectionalLight && object.castShadow);
    if (!(light instanceof THREE.DirectionalLight)) throw new Error("Éclairage de travée manquant.");
    const releaseShadow = vi.spyOn(light.shadow, "dispose");
    await renderCanvas({ ...props, locations: rackMapLocations() });
    expect(releaseModel).toHaveBeenCalledOnce();
    expect(releaseBatch).toHaveBeenCalledOnce();
    expect(releaseShadow).toHaveBeenCalledOnce();
  });

  /** Le navigateur peut sortir du plein écran par Échap. L'alerte doit rester
   * dans les contrôles de la scène uniquement quand la page est masquée. */
  it("affiche la sortie et l'alerte de carte périmée uniquement en plein écran", async () => {
    await renderCanvas({ mainMap: true, stale: true, locations: rackMapLocations(), selectedLocationId: null, selectedRackKey: null, highlights: [] });
    const shell = container.querySelector(".rack-map-canvas-shell");
    expect(shell).not.toBeNull();
    try {
      Object.defineProperty(document, "fullscreenElement", { configurable: true, value: shell });
      act(() => { document.dispatchEvent(new Event("fullscreenchange")); });
      expect(shell?.textContent).toContain("Quitter le plein écran");
      expect(shell?.querySelector('[role="alert"]')?.textContent).toBe("Carte périmée");
    } finally {
      Reflect.deleteProperty(document, "fullscreenElement");
      act(() => { document.dispatchEvent(new Event("fullscreenchange")); });
    }
    expect(shell?.textContent).not.toContain("Quitter le plein écran");
    expect(shell?.querySelector('[role="alert"]')).toBeNull();
    expect(shell?.textContent).toContain("Plein écran");
  });

  /** Une carte sans animation doit s'arrêter puis reprendre au zoom ou à la prochaine sélection. */
  it("laisse le processeur graphique au repos entre deux consultations", async () => {
    const props = { mainMap: true, locations: rackMapLocations(), selectedLocationId: null, selectedRackKey: null, highlights: [] };
    await renderCanvas(props);
    const request = vi.spyOn(window, "requestAnimationFrame");
    expect(request).toHaveBeenCalledTimes(1);
    act(() => { lastAnimationFrameCallback?.(100); });
    expect(request).toHaveBeenCalledTimes(1);
    act(() => { container.querySelector<HTMLButtonElement>('[aria-label="Zoom avant"]')?.click(); });
    expect(request).toHaveBeenCalledTimes(2);
    act(() => { lastAnimationFrameCallback?.(200); });
    await renderCanvas({ ...props, selectedLocationId: "loc-f-1" });
    expect(request).toHaveBeenCalledTimes(3);
    act(() => { lastAnimationFrameCallback?.(300); });
    expect(request).toHaveBeenCalledTimes(3);
  });

  /** Le zoom au clavier doit être réversible sans déplacer le rack. */
  it("rapproche puis rétablit la caméra depuis la barre de la carte principale", async () => {
    await renderCanvas({ mainMap: true, locations: rackMapLocations(), selectedLocationId: null, selectedRackKey: null, highlights: [] });
    act(() => { lastAnimationFrameCallback?.(100); });
    const camera: unknown = rendererRenderMock.mock.calls[0]?.[1];
    if (!(camera instanceof THREE.PerspectiveCamera)) throw new Error("Caméra absente.");
    const start = camera.position.clone();
    act(() => { container.querySelector<HTMLButtonElement>('[aria-label="Zoom avant"]')?.click(); });
    expect(camera.position.distanceTo(start)).toBeGreaterThan(0.1);
    act(() => { container.querySelector<HTMLButtonElement>('[aria-label="Zoom arrière"]')?.click(); });
    expect(camera.position.distanceTo(start)).toBeLessThan(0.00001);
  });

  it("rend les racks hors selection transparents quand un rack est focalise", async () => {
    await renderCanvas({
      locations: multiRackMapLocations(),
      selectedLocationId: null,
      selectedRackKey: "USINE1::STOCK::F::4",
      highlights: [],
    });

    // Les teintes sont désormais portées par chaque pièce de métal du lot.
    act(() => { lastAnimationFrameCallback?.(100); });
    const scene: unknown = rendererRenderMock.mock.calls[0]?.[0];
    if (!(scene instanceof THREE.Scene)) throw new Error("Scène manquante.");
    function byRole(role: string) {
      const materials = new Set<unknown>();
      if (scene instanceof THREE.Scene) scene.traverse(object => {
        if (object instanceof THREE.InstancedMesh && object.userData.visualRole === role && object.material instanceof THREE.Material) {
          materials.add(object.material);
        }
      });
      return meshStandardMaterialRecords.filter(record => materials.has(record.material));
    }
    const frameMaterials = byRole("frame");
    const railMaterials = byRole("rail");
    const palletMaterials = byRole("pallet");

    expect(frameMaterials.map(({ material }) => material.opacity).sort()).toEqual([0.08, 1]);
    expect(railMaterials.map(({ material }) => material.opacity).sort()).toEqual([0.1, 1]);
    expect(palletMaterials.map(({ material }) => material.opacity).sort()).toEqual([0.14, 0.14, 1, 1]);

    for (const fadedMaterial of [...frameMaterials, ...railMaterials, ...palletMaterials]
      .map(({ material }) => material)
      .filter((material) => material.opacity < 1)) {
      expect(fadedMaterial.transparent).toBe(true);
      expect(fadedMaterial.depthWrite).toBe(false);
      expect(fadedMaterial.version).toBeGreaterThan(0);
    }

    for (const focusedMaterial of [...frameMaterials, ...railMaterials, ...palletMaterials]
      .map(({ material }) => material)
      .filter((material) => material.opacity === 1)) {
      expect(focusedMaterial.transparent).toBe(false);
      expect(focusedMaterial.depthWrite).toBe(true);
    }
  });

  it("rend les palettes hors filtre en gris semi-transparent", async () => {
    await renderCanvas({
      locations: rackMapLocations(),
      mutedPalletLocationIds: new Set(["loc-f-1"]),
      selectedLocationId: null,
      selectedRackKey: null,
      highlights: [],
    });

    const mutedPalletMaterial = meshStandardMaterialRecords.find(
      ({ parameters }) => parameters.color === "#64748b" && parameters.opacity === 0.34,
    );

    expect(mutedPalletMaterial?.parameters.transparent).toBe(true);
    expect(mutedPalletMaterial?.parameters.depthWrite).toBe(false);
  });

  it("anime un halo lumineux uniquement sur la palette recommandee", async () => {
    await renderCanvas({
      locations: rackMapLocations(),
      selectedLocationId: null,
      selectedRackKey: null,
      highlights: [
        { locationId: "loc-f-1", kind: "recommended" },
        { locationId: "loc-f-2", kind: "alternative" },
      ],
    });

    const pulseShellRecords = meshBasicMaterialRecords.filter(({ parameters }) => parameters.color === "#dcfce7");
    const pulseEdgeRecords = lineBasicMaterialRecords.filter(({ parameters }) => parameters.color === "#dcfce7");
    const pulseShellRecord = pulseShellRecords[pulseShellRecords.length - 1];
    const pulseEdgeRecord = pulseEdgeRecords[pulseEdgeRecords.length - 1];

    // Je construis un seul halo pour la recommandation, aucun pour l'alternative.
    expect(pulseShellRecords).toHaveLength(1);
    expect(pulseEdgeRecords).toHaveLength(1);
    expect(pulseShellRecord?.parameters).toMatchObject({
      transparent: true,
      opacity: 0.06,
      depthWrite: false,
      depthTest: true,
      blending: THREE.AdditiveBlending,
      side: THREE.BackSide,
      toneMapped: false,
    });
    expect(pulseEdgeRecord?.parameters).toMatchObject({
      transparent: true,
      opacity: 0.34,
      depthWrite: false,
      depthTest: false,
      blending: THREE.AdditiveBlending,
      toneMapped: false,
    });

    if (!pulseShellRecord || !pulseEdgeRecord || !lastAnimationFrameCallback) {
      throw new Error("Halo recommande ou boucle d'animation introuvable.");
    }

    act(() => {
      lastAnimationFrameCallback?.(550);
    });

    expect(pulseShellRecord.material.opacity).toBeCloseTo(0.11, 5);
    expect(pulseEdgeRecord.material.opacity).toBeCloseTo(0.46, 5);
    expect(vi.spyOn(window, "requestAnimationFrame")).toHaveBeenCalledTimes(2);
  });
});

async function renderCanvas(props: {
  mainMap?: boolean;
  stale?: boolean;
  locations: RackMapLocation[];
  mutedPalletLocationIds?: ReadonlySet<string>;
  selectedLocationId: string | null;
  selectedRackKey: string | null;
  highlights: Array<{ locationId: string; kind: "recommended" | "alternative" | "blocker" }>;
  clearSelectionBehavior?: "clear" | "preserveRack";
  palletTooltipVariant?: "full" | "compact" | "hidden";
  onSelectRack?: (rackKey: string | null) => void;
  onClearSelection?: () => void;
}): Promise<void> {
  const mutedPalletLocationProps =
    props.mutedPalletLocationIds === undefined ? {} : { mutedPalletLocationIds: props.mutedPalletLocationIds };
  const clearSelectionBehaviorProps =
    props.clearSelectionBehavior === undefined ? {} : { clearSelectionBehavior: props.clearSelectionBehavior };
  const palletTooltipVariantProps =
    props.palletTooltipVariant === undefined ? {} : { palletTooltipVariant: props.palletTooltipVariant };

  await act(async () => {
    root.render(
      <RackMapCanvas
        mainMap={props.mainMap ?? false}
        stale={props.stale ?? false}
        locations={props.locations}
        {...mutedPalletLocationProps}
        {...clearSelectionBehaviorProps}
        {...palletTooltipVariantProps}
        selectedLocationId={props.selectedLocationId}
        selectedRackKey={props.selectedRackKey}
        highlights={props.highlights}
        onSelectLocation={vi.fn()}
        onSelectRack={props.onSelectRack ?? vi.fn()}
        onClearSelection={props.onClearSelection ?? vi.fn()}
      />,
    );
    await Promise.resolve();
  });
}

function readFloorMaterialOptions(): { map?: THREE.Texture | null } {
  const floorOptions = meshStandardMaterialOptions.find((options) => {
    if (!options || typeof options !== "object") {
      return false;
    }

    return options.roughness === 0.97;
  });

  if (!floorOptions || typeof floorOptions !== "object") {
    throw new Error("Materiau de sol introuvable.");
  }

  return floorOptions;
}

function rackMapLocations(): RackMapLocation[] {
  return [
    rackMapLocation({ id: "loc-f-1", code: "USINE1-STOCK-F-03-N1-P01", depth: 1, palletCode: "PAL-001" }),
    rackMapLocation({ id: "loc-f-2", code: "USINE1-STOCK-F-03-N1-P02", depth: 2, palletCode: "PAL-002" }),
  ];
}

function multiRackMapLocations(): RackMapLocation[] {
  return [
    ...rackMapLocations(),
    rackMapLocation({
      id: "loc-f-3",
      code: "USINE1-STOCK-F-04-N1-P01",
      bay: 4,
      depth: 1,
      palletCode: "PAL-003",
    }),
  ];
}

function createCanvas2dContextMock(): Partial<CanvasRenderingContext2D> {
  const gradient: CanvasGradient = {
    addColorStop: vi.fn(),
  };

  return {
    beginPath: vi.fn(),
    closePath: vi.fn(),
    createLinearGradient: vi.fn(() => gradient),
    fillRect: vi.fn(),
    moveTo: vi.fn(),
    lineTo: vi.fn(),
    quadraticCurveTo: vi.fn(),
    fill: vi.fn(),
    stroke: vi.fn(),
    fillText: vi.fn(),
  };
}

function createCanvasGetContextSpy(implementation: CanvasGetContextMock) {
  return vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(implementation);
}

function createCanvasGetContextMock(options: { without2d?: boolean } = {}): CanvasGetContextMock {
  return (contextId) => {
    if (contextId === "2d") {
      return options.without2d ? null : (createCanvas2dContextMock() as CanvasRenderingContext2D);
    }

    return {} as WebGLRenderingContext;
  };
}

function rackMapLocation(input: {
  id: string;
  code: string;
  bay?: number;
  depth: number;
  palletCode: string;
}): RackMapLocation {
  const bay = input.bay ?? 3;

  return {
    id: input.id,
    code: input.code,
    status: "OCCUPIED",
    siteCode: "USINE1",
    zoneCode: "STOCK",
    aisle: "F",
    bay,
    level: 1,
    depth: input.depth,
    rackAccessMode: "SINGLE_SIDE_LIFO",
    rackStatus: "AVAILABLE",
    storageCategoryId: null,
    storageCategoryLabel: null,
    isGroundLevel: true,
    widthMm: 1200,
    depthMm: 1200,
    heightMm: 1600,
    maxWeightKg: null,
    xMm: 4200 + (bay - 3) * 1400,
    yMm: 15300 + input.depth * 1300,
    zMm: 0,
    pallet: {
      id: `pallet-${input.id}`,
      code: input.palletCode,
      status: "IN_STOCK",
      productReference: "CARTON-PLAQUES",
      productName: "Carton - Plaques",
      productId: "1",
    familyId: null, familyLabel: null, formatId: null, formatLabel: null,
      storageCategoryId: null,
    storageCategoryLabel: null,
      palletSupportId: "1",
    palletSupportLabel: "Support test",
      palletCharacteristics: [{ id: "tag-white", label: "Blanc", archivedAt: null }],
      batchLotNumber: "LOT-2026-001",
      dlc: "2026-12-31",
      grossWeightKg: "520.000",
      heightMm: 1450,
      netWeightKg: "500.000",
      items: [],
      isMixed: false,
    },
    isAccessible: input.depth === 1,
    blockedByPalletCodes: input.depth === 1 ? [] : ["PAL-001"],
  };
}

