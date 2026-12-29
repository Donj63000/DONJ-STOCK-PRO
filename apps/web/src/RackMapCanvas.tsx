/**
 * Commentaire pedagogique :
 * Ce fichier concerne l interface utilisateur React utilisee sur PC et mobile.
 * Le composant React affiche ou prepare une action, mais ne devient jamais source de verite du stock.
 * Je commente ce code car la carte 2D/3D doit rester une projection visuelle, jamais la verite metier.
 * Les commentaires expliquent l intention metier sans changer le comportement du code.
 */
import type { MutableRefObject, ReactElement } from "react";
import { useEffect, useMemo, useRef, useState } from "react";
import { Box, Maximize2, Minimize2, Minus, Plus, RotateCcw } from "lucide-react";
import type { RackMapLocation } from "@rack-stock-pro/contracts";
import * as THREE from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import {
  buildPalletTransform,
  buildRackMapSceneItems,
  calculateFocusedRackSceneBounds,
  calculateRackFrameBounds,
  getPalletColor,
  getRackEntryMarkerTransform,
  showsRackEntry,
  getFocusedRackTransform,
  groupRackMapSceneItems,
  type RackMapSceneBounds,
  type RackMapSceneItem,
  type RackMapSceneRack,
  type RackMapSceneVector,
} from "./rackMapProjection";
import { RackMapPalletTooltip, type RackMapPalletTooltipVariant } from "./RackMapPalletTooltip";
import { getFloorLabelPosition, getMainMapBounds, getRackCameraOffset, getSteelLabelPosition } from "./rackMapFraming";
import { createCargoModel } from "./rackMapCargo";
import { createRackSteel } from "./rackMapSteel";

interface RackMapCanvasProps {
  mainMap?: boolean;
  stale?: boolean;
  locations: RackMapLocation[];
  mutedPalletLocationIds?: ReadonlySet<string>;
  selectedLocationId: string | null;
  selectedRackKey: string | null;
  highlights?: readonly RackMapCanvasHighlight[];
  clearSelectionBehavior?: RackMapCanvasClearSelectionBehavior;
  palletTooltipVariant?: RackMapPalletTooltipVariant | "hidden";
  onSelectLocation: (locationId: string, rackKey: string) => void;
  onSelectRack: (rackKey: string | null) => void;
  onClearSelection: () => void;
}

const selectedColor = "#0b6b3a";
const recommendedHighlightColor = "#0b6b3a";

const recommendedPulseColor = "#dcfce7";
const recommendedPulseDurationMs = 2200;
const recommendedPulseShellOpacityBase = 0.06;
const recommendedPulseShellOpacityAmplitude = 0.1;
const recommendedPulseEdgeOpacityBase = 0.34;
const recommendedPulseEdgeOpacityAmplitude = 0.24;
const recommendedPulseScaleBase = 1.08;
const recommendedPulseScaleAmplitude = 0.04;
const recommendedPulseRenderOrder = 9;
const selectionOutlineRenderOrder = 11;
const highlightOutlineRenderOrder = 10;

const alternativeHighlightColor = "#2563eb";
const blockerHighlightColor = "#b45309";
const entryMarkerColor = "#16a34a";
const floorColor = "#f4f7fa";
const floorTextureSize = 512;
const focusedRackOpacity = 1;
const fadedRackOpacity = 0.08;
const fadedRailOpacity = 0.1;
const fadedPalletOpacity = 0.14;
const fadedLabelOpacity = 0.12;
const fadedRackRenderOrder = 0;
const overviewRackRenderOrder = 1;
const focusedRackRenderOrder = 4;
const clickMoveTolerancePx = 6;
const emptyHighlights: RackMapCanvasHighlight[] = [];
const emptyMutedPalletLocationIds: ReadonlySet<string> = new Set<string>();
const outOfFilterPalletColor = "#64748b";
const outOfFilterPalletOpacity = 0.34;

export function RackMapCanvas({
  mainMap = false,
  stale = false,
  locations,
  mutedPalletLocationIds = emptyMutedPalletLocationIds,
  selectedLocationId,
  selectedRackKey,
  highlights = emptyHighlights,
  clearSelectionBehavior = "clear",
  palletTooltipVariant = "full",
  onSelectLocation,
  onSelectRack,
  onClearSelection,
}: RackMapCanvasProps): ReactElement {
  /**
   * Je garde les objets Three.js dans des refs plutot que dans le state React.
   * Pourquoi : React pilote l'interface, mais WebGL possede son propre cycle de rendu.
   * Cette separation evite des rendus React inutiles et garde la carte fluide avec beaucoup d'emplacements.
   */
  const shellRef = useRef<HTMLElement | null>(null);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const renderContextRef = useRef<RackMapRenderContext | null>(null);
  const rackSceneRef = useRef<RackSceneRuntime | null>(null);
  const resetCameraRef = useRef<(() => void) | null>(null);
  const cameraFocusSignatureRef = useRef<string | null>(null);
  const selectedRackKeyRef = useRef(selectedRackKey);
  const clearSelectionBehaviorRef = useRef(clearSelectionBehavior);
  const onSelectLocationRef = useRef(onSelectLocation);
  const onSelectRackRef = useRef(onSelectRack);
  const onClearSelectionRef = useRef(onClearSelection);
  const [webglAvailable, setWebglAvailable] = useState(true);
  const [fullscreen, setFullscreen] = useState(false);
  // Je suis l’état réel du navigateur, y compris si l’utilisateur quitte le plein écran par Échap.
  useEffect(() => {
    const sync = (): void => setFullscreen(document.fullscreenElement === shellRef.current);
    document.addEventListener("fullscreenchange", sync);
    return () => document.removeEventListener("fullscreenchange", sync);
  }, []);
  const sceneItems = useMemo(
    () => buildRackMapSceneItems(locations, mutedPalletLocationIds),
    [locations, mutedPalletLocationIds],
  );
  const rackGroups = useMemo(() => groupRackMapSceneItems(sceneItems), [sceneItems]);
  const highlightByLocationId = useMemo(() => buildHighlightMap(highlights), [highlights]);
  const locationById = useMemo(() => new Map(locations.map((location) => [location.id, location])), [locations]);
  const selectedLocation = selectedLocationId ? (locationById.get(selectedLocationId) ?? null) : null;
  const hasSceneItems = sceneItems.length > 0;

  selectedRackKeyRef.current = selectedRackKey;
  clearSelectionBehaviorRef.current = clearSelectionBehavior;
  onSelectLocationRef.current = onSelectLocation;
  onSelectRackRef.current = onSelectRack;
  onClearSelectionRef.current = onClearSelection;

  useEffect(() => {
    const container = containerRef.current;

    if (!container || !hasSceneItems) {
      return undefined;
    }

    setWebglAvailable(true);

    const containerElement = container;
    let renderer: THREE.WebGLRenderer;

    /**
     * WebGL peut etre indisponible sur certains postes ou navigateurs.
     * Je capture l'erreur pour afficher un fallback propre au lieu d'un ecran blanc.
     */
    try {
      renderer = new THREE.WebGLRenderer({ antialias: true, alpha: false });
    } catch {
      setWebglAvailable(false);
      return undefined;
    }

    const background = mainMap ? "#e4e9ee" : "#0f172a";
    renderer.setClearColor(background);
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = THREE.PCFShadowMap;
    // Orbiter ne modifie pas la lumière. Une seule passe d'ombres suffit
    // jusqu'à la prochaine mise à jour des racks ou du mode de consultation.
    renderer.shadowMap.autoUpdate = false;
    containerElement.appendChild(renderer.domElement);

    const scene = new THREE.Scene();
    scene.background = new THREE.Color(background);

    const camera = new THREE.PerspectiveCamera(42, 1, 0.1, 1000);
    const controls = new OrbitControls(camera, renderer.domElement);
    /**
     * Les limites de camera protegent l'ergonomie : l'utilisateur peut explorer,
     * mais il ne peut pas se perdre dans une vue inutilisable pour le terrain.
     */
    controls.enableDamping = true;
    controls.dampingFactor = 0.08;
    controls.maxPolarAngle = Math.PI * 0.48;
    controls.minDistance = 6;
    controls.maxDistance = 95;

    const raycaster = new THREE.Raycaster();
    const pointer = new THREE.Vector2();
    let pointerDownPosition: { x: number; y: number } | null = null;

    renderContextRef.current = {
      mainMap,
      scheduleFrame,
      renderer,
      scene,
      camera,
      controls,
      raycaster,
      pointer,
      selectableObjects: [],
    };

    function resize(): void {
      const width = Math.max(containerElement.clientWidth, 1);
      const height = Math.max(containerElement.clientHeight, 1);
      const changed = camera.aspect !== width / height;
      camera.aspect = width / height;
      camera.updateProjectionMatrix();
      renderer.setSize(width, height, false);
      // Une rotation de l'écran ou le passage en plein écran change la largeur visible de la travée.
      if (mainMap && changed) resetCameraRef.current?.();
      scheduleFrame();
    }

    function handlePointerMove(event: PointerEvent): void {
      // Pendant une rotation on ne sélectionne rien. Je n'interroge donc pas
      // tous les cartons sous le pointeur à chaque déplacement de la caméra.
      if (event.buttons !== 0 || event.pointerType === "touch") {
        containerElement.style.cursor = "grabbing";
        return;
      }
      containerElement.style.cursor = findScenePickFromPointer(
        event,
        containerElement,
        camera,
        raycaster,
        pointer,
        renderContextRef.current?.selectableObjects ?? [],
        selectedRackKeyRef.current,
      )
        ? "pointer"
        : "grab";
    }

    function handlePointerDown(event: PointerEvent): void {
      if (event.button !== 0) {
        pointerDownPosition = null;
        return;
      }

      pointerDownPosition = { x: event.clientX, y: event.clientY };
    }

    function handlePointerUp(event: PointerEvent): void {
      if (event.button !== 0 || !pointerDownPosition) {
        pointerDownPosition = null;
        return;
      }

      const hasDragged =
        Math.hypot(event.clientX - pointerDownPosition.x, event.clientY - pointerDownPosition.y) >
        clickMoveTolerancePx;
      pointerDownPosition = null;

      /**
       * Je distingue un clic d'un mouvement de camera.
       * Cela evite de selectionner une palette par accident pendant que l'utilisateur fait pivoter la carte.
       */
      const pick = findScenePickFromPointer(
        event,
        containerElement,
        camera,
        raycaster,
        pointer,
        renderContextRef.current?.selectableObjects ?? [],
        selectedRackKeyRef.current,
      );
      const action = resolvePointerClickSelection(pick, hasDragged);
      const effectiveAction = resolveCanvasSelectionAction(
        action,
        clearSelectionBehaviorRef.current,
        selectedRackKeyRef.current,
      );

      /**
       * Une selection 3D n'est jamais une mutation de stock.
       * Elle signale seulement a React quel emplacement ou rack afficher dans les panneaux de detail.
       */
      applySelectionAction(effectiveAction, onSelectLocationRef.current, onSelectRackRef.current, onClearSelectionRef.current);
    }

    function handlePointerCancel(): void {
      pointerDownPosition = null;
    }

    function handleDoubleClick(event: MouseEvent): void {
      const pick = findScenePickFromPointer(
        event,
        containerElement,
        camera,
        raycaster,
        pointer,
        renderContextRef.current?.selectableObjects ?? [],
        selectedRackKeyRef.current,
      );
      const action = resolveDoubleClickSelection(pick);

      applySelectionAction(action, onSelectLocationRef.current, onSelectRackRef.current, onClearSelectionRef.current);
    }

    const reducedMotionQuery =
      typeof window.matchMedia === "function" ? window.matchMedia("(prefers-reduced-motion: reduce)") : null;

    let animationFrame = 0;
    let isDocumentVisible = !document.hidden;
    let isInViewport = true;

    /**
     * Je ne rends pas la scene en permanence si l'onglet est cache ou si le canvas sort de l'ecran.
     * C'est important sur PC ancien ou tablette : la 3D doit rester utile sans gaspiller CPU/batterie.
     */
    function cancelScheduledFrame(): void {
      if (animationFrame === 0) {
        return;
      }

      window.cancelAnimationFrame(animationFrame);
      animationFrame = 0;
    }

    function scheduleFrame(): void {
      if (animationFrame !== 0 || !isDocumentVisible || !isInViewport) {
        return;
      }

      animationFrame = window.requestAnimationFrame(animate);
    }

    function animate(timestampMs: number): void {
      animationFrame = 0;

      controls.update();
      /**
       * Le pulse visuel attire l'oeil sur la palette recommandee, mais il ne modifie aucune donnee.
       * Le calcul metier reste cote API ; ici je ne fais qu'une mise en evidence graphique.
       */
      updateRecommendedPulseHighlights(
        rackSceneRef.current?.recommendedPulseHighlights ?? [],
        timestampMs,
        reducedMotionQuery?.matches === true,
      );
      renderer.render(scene, camera);
      // Une carte immobile n'a pas besoin de redessiner des milliers de cases.
      // La caméra signale elle-même ses changements, y compris pendant son inertie.
      // Seul le halo d'une recommandation a besoin d'une animation continue.
      if (!reducedMotionQuery?.matches && rackSceneRef.current?.recommendedPulseHighlights.length) scheduleFrame();
    }

    function handleVisibilityChange(): void {
      isDocumentVisible = !document.hidden;

      if (!isDocumentVisible) {
        cancelScheduledFrame();
        return;
      }

      scheduleFrame();
    }

    const intersectionObserver =
      typeof IntersectionObserver === "function"
        ? new IntersectionObserver(
            (entries) => {
              const entry = entries[0];
              isInViewport = entry?.isIntersecting ?? true;

              if (!isInViewport) {
                cancelScheduledFrame();
                return;
              }

              scheduleFrame();
            },
            {
              root: null,
              threshold: 0.01,
            },
          )
        : null;

    document.addEventListener("visibilitychange", handleVisibilityChange);
    controls.addEventListener("change", scheduleFrame);
    reducedMotionQuery?.addEventListener?.("change", scheduleFrame);
    renderer.domElement.addEventListener("webglcontextrestored", scheduleFrame);
    intersectionObserver?.observe(containerElement);

    resize();
    scheduleFrame();

    const resizeObserver = typeof ResizeObserver === "function" ? new ResizeObserver(resize) : null;

    if (resizeObserver) {
      resizeObserver.observe(containerElement);
    } else {
      window.addEventListener("resize", resize);
    }

    renderer.domElement.addEventListener("pointermove", handlePointerMove);
    renderer.domElement.addEventListener("pointerdown", handlePointerDown);
    renderer.domElement.addEventListener("pointerup", handlePointerUp);
    renderer.domElement.addEventListener("pointercancel", handlePointerCancel);
    renderer.domElement.addEventListener("dblclick", handleDoubleClick);

    return () => {
      /**
       * Three.js garde des ressources GPU en dehors de React.
       * Je les libere explicitement pour eviter les fuites memoire quand l'utilisateur change de page.
       */
      resizeObserver?.disconnect();
      window.removeEventListener("resize", resize);
      renderer.domElement.removeEventListener("pointermove", handlePointerMove);
      renderer.domElement.removeEventListener("pointerdown", handlePointerDown);
      renderer.domElement.removeEventListener("pointerup", handlePointerUp);
      renderer.domElement.removeEventListener("pointercancel", handlePointerCancel);
      renderer.domElement.removeEventListener("dblclick", handleDoubleClick);
      document.removeEventListener("visibilitychange", handleVisibilityChange);
      controls.removeEventListener("change", scheduleFrame);
      reducedMotionQuery?.removeEventListener?.("change", scheduleFrame);
      renderer.domElement.removeEventListener("webglcontextrestored", scheduleFrame);
      intersectionObserver?.disconnect();
      cancelScheduledFrame();
      resetCameraRef.current = null;
      cameraFocusSignatureRef.current = null;
      rackSceneRef.current = null;
      renderContextRef.current = null;
      controls.dispose();
      clearObjectChildren(scene);
      renderer.dispose();
      renderer.domElement.remove();
    };
  }, [hasSceneItems, mainMap]);

  useEffect(() => {
    const context = renderContextRef.current;

    if (!context || sceneItems.length === 0) {
      rackSceneRef.current = null;
      resetCameraRef.current = null;
      return;
    }

    clearObjectChildren(context.scene);
    /**
     * La scene est reconstruite depuis les donnees serveur deja recues.
     * C'est le principe central du projet : donnees metier -> projection 3D, jamais l'inverse.
     */
    const overviewBounds = calculateBounds(sceneItems);
    addLights(context.scene, overviewBounds, sceneItems.length);
    addFloor(context.scene, overviewBounds);

    const rackScene = addRackBaseScene(context.scene, rackGroups);
    rackSceneRef.current = rackScene;
    context.selectableObjects = rackScene.selectableObjects;

    // L'effet suivant s'exécute aussi à chaque reconstruction et applique une seule
    // fois la sélection, les indications de rangement et le cadrage de ce lot.
  }, [rackGroups, sceneItems, mainMap]);

  useEffect(() => {
    const context = renderContextRef.current;
    const rackScene = rackSceneRef.current;

    if (!context || !rackScene) {
      return;
    }

    applyRackCanvasState({
      context,
      rackScene,
      racks: rackGroups,
      selectedLocationId,
      selectedRackKey,
      highlightByLocationId,
      resetCameraRef,
      cameraFocusSignatureRef,
    });
    context.scheduleFrame();
  }, [highlightByLocationId, rackGroups, selectedLocationId, selectedRackKey, mainMap]);

  /** J'offre le même rapprochement à la souris, au clavier et au toucher.
   * Les limites restent celles prévues par le cadrage de la sélection. */
  function zoomBy(factor: number): void {
    const context = renderContextRef.current;
    if (!context) return;
    const { camera, controls } = context;
    const offset = camera.position.clone().sub(controls.target);
    const distance = THREE.MathUtils.clamp(offset.length() * factor, controls.minDistance, controls.maxDistance);
    camera.position.copy(controls.target).add(offset.setLength(distance));
    controls.update();
    context.scheduleFrame();
  }

  function handleResetCamera(): void {
    if (clearSelectionBehavior === "preserveRack" && selectedRackKeyRef.current) {
      onSelectRack(selectedRackKeyRef.current);
      resetCameraRef.current?.();
      return;
    }

    onClearSelection();
    resetCameraRef.current?.();
  }

  async function handleFullscreen(): Promise<void> {
    const shell = shellRef.current;

    if (!shell || typeof document.exitFullscreen !== "function") {
      return;
    }

    try {
      if (document.fullscreenElement) {
        await document.exitFullscreen();
        return;
      }

      if (typeof shell.requestFullscreen === "function") {
        await shell.requestFullscreen();
      }
    } catch {
      return;
    }
  }

  return (
    <section ref={shellRef} className={mainMap ? "rack-map-canvas-shell is-main-map" : "rack-map-canvas-shell"} aria-label="Scene 3D des racks">
      <div ref={containerRef} className="rack-map-canvas">
        {(!webglAvailable || sceneItems.length === 0) && (
          <div className="rack-map-fallback" role="status">
            <Box aria-hidden="true" size={34} />
            <strong>{webglAvailable ? "Aucun emplacement a afficher." : "WebGL indisponible"}</strong>
            <span>
              {webglAvailable
                ? "Ajustez les filtres pour retrouver des racks visibles."
                : mainMap
                  ? "Choisissez un emplacement dans la liste puis ouvrez le schéma 2D."
                  : "La carte 3D nécessite un navigateur compatible WebGL."}
            </span>
          </div>
        )}
      </div>

      <div className="rack-map-toolbar" aria-label="Outils carte 3D">
        {/* En plein écran, la bande d'alerte de la page n'est plus visible. */}
        {fullscreen && stale && <span className="map-stale-warning" role="alert">Carte périmée</span>}
        {mainMap && webglAvailable && hasSceneItems && <>
          <button className="rack-map-zoom" type="button" title="Zoom avant" aria-label="Zoom avant" onClick={() => zoomBy(0.8)}>
            <Plus aria-hidden="true" size={19} />
          </button>
          <button className="rack-map-zoom" type="button" title="Zoom arrière" aria-label="Zoom arrière" onClick={() => zoomBy(1.25)}>
            <Minus aria-hidden="true" size={19} />
          </button>
        </>}
        <button type="button" title="Recentrer la caméra" onClick={handleResetCamera}>
          <RotateCcw aria-hidden="true" size={19} />
          <span className={mainMap ? undefined : "visually-hidden"}>{mainMap ? "Vue d’ensemble" : "Recentrer la caméra"}</span>
        </button>
        <button
          type="button"
          title={fullscreen ? "Quitter le plein écran" : "Plein écran"}
          onClick={() => {
            void handleFullscreen();
          }}
        >
          {fullscreen ? <Minimize2 aria-hidden="true" size={19} /> : <Maximize2 aria-hidden="true" size={19} />}
          <span className={mainMap ? undefined : "visually-hidden"}>{fullscreen ? "Quitter le plein écran" : "Plein écran"}</span>
        </button>
      </div>
      {palletTooltipVariant !== "hidden" && (
        <RackMapPalletTooltip location={selectedLocation} variant={palletTooltipVariant} expandable={mainMap} />
      )}
    </section>
  );
}

export type RackMapCanvasClearSelectionBehavior = "clear" | "preserveRack";

export type RackMapCanvasPick =
  | {
      kind: "location";
      locationId: string;
      rackKey: string;
    }
  | {
      kind: "rack";
      rackKey: string;
    };

export type RackMapCanvasSelectionAction =
  | {
      type: "selectLocation";
      locationId: string;
      rackKey: string;
    }
  | {
      type: "selectRack";
      rackKey: string;
    }
  | {
      type: "clearSelection";
    }
  | {
      type: "none";
    };

export type RackMapCanvasHighlightKind = "recommended" | "alternative" | "blocker";

export interface RackMapCanvasHighlight {
  locationId: string;
  kind: RackMapCanvasHighlightKind;
}

export function resolvePointerClickSelection(
  pick: RackMapCanvasPick | null,
  hasDragged: boolean,
): RackMapCanvasSelectionAction {
  /**
   * Cette fonction transforme un clic graphique en intention d'interface.
   * Elle ne peut pas deplacer une palette : elle ne fait que selectionner ou vider la selection.
   */
  if (hasDragged) {
    return { type: "none" };
  }

  if (!pick) {
    return { type: "clearSelection" };
  }

  if (pick.kind === "location") {
    return {
      type: "selectLocation",
      locationId: pick.locationId,
      rackKey: pick.rackKey,
    };
  }

  return {
    type: "selectRack",
    rackKey: pick.rackKey,
  };
}

export function resolveDoubleClickSelection(pick: RackMapCanvasPick | null): RackMapCanvasSelectionAction {
  if (pick?.kind === "rack") {
    return {
      type: "selectRack",
      rackKey: pick.rackKey,
    };
  }

  return { type: "none" };
}

function resolveCanvasSelectionAction(
  action: RackMapCanvasSelectionAction,
  clearSelectionBehavior: RackMapCanvasClearSelectionBehavior,
  currentRackKey: string | null,
): RackMapCanvasSelectionAction {
  if (action.type !== "clearSelection") {
    return action;
  }

  if (clearSelectionBehavior === "preserveRack" && currentRackKey) {
    return {
      type: "selectRack",
      rackKey: currentRackKey,
    };
  }

  return action;
}

type SelectableLocationMesh = THREE.InstancedMesh & {
  userData: {
    kind: "location";
    rackKey: string;
    locationIds: string[];
  };
};

type SelectableRackObject = THREE.Object3D & {
  userData: {
    kind: "rack" | "rackLabel";
    rackKey: string;
  };
};

type SelectableObject = SelectableLocationMesh | SelectableRackObject;

interface RackMapRenderContext {
  mainMap: boolean;
  scheduleFrame: () => void;
  renderer: THREE.WebGLRenderer;
  scene: THREE.Scene;
  camera: THREE.PerspectiveCamera;
  controls: OrbitControls;
  raycaster: THREE.Raycaster;
  pointer: THREE.Vector2;
  selectableObjects: SelectableObject[];
}

interface RackSceneRuntime {
  selectableObjects: SelectableObject[];
  rackGroupsByKey: Map<string, THREE.Group>;
  dynamicGroupsByKey: Map<string, THREE.Group>;
  recommendedPulseHighlights: RecommendedPulseHighlight[];
}

interface RecommendedPulseHighlight {
  shell: THREE.Mesh;
  shellMaterial: THREE.MeshBasicMaterial;
  edge: THREE.LineSegments;
  edgeMaterial: THREE.LineBasicMaterial;
}

interface RackCanvasStateInput {
  context: RackMapRenderContext;
  rackScene: RackSceneRuntime;
  racks: RackMapSceneRack[];
  selectedLocationId: string | null;
  selectedRackKey: string | null;
  highlightByLocationId: ReadonlyMap<string, RackMapCanvasHighlightKind>;
  resetCameraRef: MutableRefObject<(() => void) | null>;
  cameraFocusSignatureRef: MutableRefObject<string | null>;
}

type RackVisualRole = "hitbox" | "slot" | "pallet" | "palletOutOfFilter" | "frame" | "rail" | "label";

/** J'éclaire les faces avant avec une lumière chaude et les flancs avec un
 * retour plus froid. Le volume d'ombre suit les dimensions du dépôt. */
function addLights(scene: THREE.Scene, bounds: SceneBounds, slotCount: number): void {
  scene.add(new THREE.HemisphereLight("#f8fcff", "#d4d7da", 1.86));
  const key = new THREE.DirectionalLight("#fff5e7", 2.22);
  const reach = Math.max(8, bounds.max.distanceTo(bounds.min) * 0.94);
  key.target.position.copy(bounds.center);
  key.position.set(-0.74, 2.2, -1.02).multiplyScalar(reach).add(bounds.center);
  key.castShadow = true;
  const resolution = slotCount > 500 || window.innerWidth < 720 ? 1024 : 2048;
  key.shadow.mapSize.set(resolution, resolution);
  key.shadow.camera.left = -reach;
  key.shadow.camera.right = reach;
  key.shadow.camera.bottom = -reach;
  key.shadow.camera.top = reach;
  key.shadow.camera.near = 0.1;
  key.shadow.camera.far = reach * 5;
  key.shadow.camera.updateProjectionMatrix();
  key.shadow.bias = -0.00022;
  key.shadow.normalBias = 0.012;
  key.shadow.radius = 3;
  scene.add(key, key.target);
  const fill = new THREE.DirectionalLight("#d1ecff", 1.14);
  fill.position.set(13, 9, 6);
  scene.add(fill);
}

/** Je dessine les joints de la dalle dans la texture elle-même pour éviter
 * les scintillements d'une grille superposée pendant le zoom. */
function addFloor(scene: THREE.Scene, bounds: SceneBounds): void {
  const size = bounds.radius * 32;
  const texture = createConcreteFloorTexture();
  texture?.repeat.set(size / 9, size / 9);
  const floor = new THREE.Mesh(new THREE.PlaneGeometry(size, size), new THREE.MeshStandardMaterial({
    color: texture ? floorColor : "#bbc3cb",
    map: texture,
    roughness: 0.97,
    metalness: 0,
  }));
  floor.rotation.x = -Math.PI / 2;
  floor.position.set(bounds.center.x, Math.min(0, bounds.min.y) - 0.005, bounds.center.z);
  floor.receiveShadow = true;
  scene.add(floor);
}

function createConcreteFloorTexture(): THREE.CanvasTexture | null {
  const canvas = document.createElement("canvas");
  canvas.width = floorTextureSize;
  canvas.height = floorTextureSize;
  const context = canvas.getContext("2d");

  if (!context) {
    return null;
  }

  context.fillStyle = "#cbd2d6";
  context.fillRect(0, 0, floorTextureSize, floorTextureSize);

  drawConcreteSpeckles(context);
  drawConcreteSlabJoints(context);

  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.wrapS = THREE.RepeatWrapping;
  texture.wrapT = THREE.RepeatWrapping;
  texture.needsUpdate = true;

  return texture;
}

function drawConcreteSpeckles(context: CanvasRenderingContext2D): void {
  for (let index = 0; index < 3400; index += 1) {
    const x = concreteNoise(index, 1) * floorTextureSize;
    const y = concreteNoise(index, 2) * floorTextureSize;
    const size = concreteNoise(index, 3) > 0.92 ? 1.8 : 0.72;
    const isDark = concreteNoise(index, 4) > 0.38;
    const alpha = isDark ? 0.025 + concreteNoise(index, 5) * 0.06 : 0.02 + concreteNoise(index, 6) * 0.04;

    context.fillStyle = isDark ? `rgba(35, 39, 40, ${alpha})` : `rgba(255, 255, 255, ${alpha})`;
    context.fillRect(x, y, size, size);
  }
}


function drawConcreteSlabJoints(context: CanvasRenderingContext2D): void {
  context.strokeStyle = "rgba(91, 104, 115, 0.23)";
  context.lineWidth = 1;
  for (const position of [0.5, floorTextureSize / 3, 2 * floorTextureSize / 3]) {
    context.beginPath();
    context.moveTo(position, 0);
    context.lineTo(position, floorTextureSize);
    context.moveTo(0, position);
    context.lineTo(floorTextureSize, position);
    context.stroke();
  }
}

function concreteNoise(index: number, salt: number): number {
  const value = Math.sin(index * 127.1 + salt * 311.7) * 43758.5453123;

  return value - Math.floor(value);
}

function addRackBaseScene(scene: THREE.Scene, racks: RackMapSceneRack[]): RackSceneRuntime {
  const selectableObjects: SelectableObject[] = [];
  const rackGroupsByKey = new Map<string, THREE.Group>();
  const dynamicGroupsByKey = new Map<string, THREE.Group>();
  const recommendedPulseHighlights: RecommendedPulseHighlight[] = [];
  const compact = racks.reduce((count, rack) => count + rack.items.length, 0) > 400;
  const hasCargo = racks.some(rack => rack.items.some(item => item.location.pallet && item.palletRenderState === "MATCH"));
  const cargo = hasCargo ? createCargoModel(compact) : null;

  for (const rack of racks) {
    const rackGroup = new THREE.Group();
    const dynamicGroup = new THREE.Group();

    rackGroup.position.set(rack.bounds.center.x, rack.bounds.center.y, rack.bounds.center.z);
    rackGroup.scale.setScalar(1);

    addRackHitbox(rackGroup, rack, selectableObjects);
    addSelectionVolumes(rackGroup, rack, selectableObjects);
    addCargo(rackGroup, rack, cargo);
    const { frame, rail } = createRackSteel(rack, compact);
    setObjectVisualRole(frame, "frame");
    setObjectVisualRole(rail, "rail");
    rackGroup.add(frame, rail);
    addRackLabel(rackGroup, rack, false, selectableObjects);
    rackGroup.add(dynamicGroup);
    scene.add(rackGroup);
    rackGroupsByKey.set(rack.rackKey, rackGroup);
    dynamicGroupsByKey.set(rack.rackKey, dynamicGroup);
  }

  return {
    selectableObjects,
    rackGroupsByKey,
    dynamicGroupsByKey,
    recommendedPulseHighlights,
  };
}

function applyRackCanvasState({
  context,
  rackScene,
  racks,
  selectedLocationId,
  selectedRackKey,
  highlightByLocationId,
  resetCameraRef,
  cameraFocusSignatureRef,
}: RackCanvasStateInput): void {
  const hasFocusedRack = selectedRackKey !== null;
  context.renderer.shadowMap.needsUpdate = true;
  const focusedRack = selectedRackKey ? racks.find((rack) => rack.rackKey === selectedRackKey) ?? null : null;
  const entryMarkerRackKey = selectedRackKey ?? findRackKeyByLocationId(racks, selectedLocationId);
  const cameraBounds = context.mainMap
    ? getMainMapBounds(racks, focusedRack, entryMarkerRackKey)
    : focusedRack ? toSceneBounds(calculateFocusedRackSceneBounds(focusedRack)) : calculateBoundsFromRacks(racks);
  const resetCamera = (): void => {
    if (context.mainMap) {
      const offset = getRackCameraOffset(cameraBounds, context.camera.aspect, context.camera.fov);
      // Je laisse approcher une travée courte et reculer assez pour voir les grands sites en entier.
      context.controls.minDistance = Math.min(3, offset.length() / 3);
      context.controls.maxDistance = Math.max(95, offset.length() * 2);
      context.camera.far = Math.max(1000, context.controls.maxDistance + cameraBounds.radius);
      context.camera.updateProjectionMatrix();
      context.camera.position.copy(cameraBounds.center).add(offset);
    } else {
      const radius = focusedRack ? Math.max(cameraBounds.radius * 1.28, 15) : cameraBounds.radius;
      context.camera.position.set(
        cameraBounds.center.x + radius * 0.7,
        cameraBounds.center.y + radius * 0.58,
        cameraBounds.center.z + radius * 0.82,
      );
    }
    context.camera.lookAt(cameraBounds.center.x, cameraBounds.center.y, cameraBounds.center.z);
    context.controls.target.set(cameraBounds.center.x, cameraBounds.center.y, cameraBounds.center.z);
    context.controls.update();
  };

  rackScene.recommendedPulseHighlights.length = 0;
  resetCameraRef.current = resetCamera;

  for (const rack of racks) {
    const rackGroup = rackScene.rackGroupsByKey.get(rack.rackKey);
    const dynamicGroup = rackScene.dynamicGroupsByKey.get(rack.rackKey);

    if (!rackGroup || !dynamicGroup) {
      continue;
    }

    const isSelectedRack = rack.rackKey === selectedRackKey;
    const rackTransform = isSelectedRack
      ? getFocusedRackTransform(rack)
      : {
          position: rack.bounds.center,
          scale: 1,
        };

    rackGroup.position.set(rackTransform.position.x, rackTransform.position.y, rackTransform.position.z);
    rackGroup.scale.setScalar(rackTransform.scale);
    rackGroup.renderOrder = readRackGroupRenderOrder(hasFocusedRack && !isSelectedRack, isSelectedRack);
    applyRackFadedState(rackGroup, hasFocusedRack && !isSelectedRack);
    clearObjectChildren(dynamicGroup);

    if (rack.rackKey === entryMarkerRackKey && showsRackEntry(rack)) {
      // Sur la carte principale, je dessine le texte du repère après les diagonales transparentes du rack.
      if (context.mainMap) dynamicGroup.renderOrder = focusedRackRenderOrder + 1;
      addRackEntryMarker(dynamicGroup, rack);
    }

    const selectedItem = rack.items.find((item) => item.location.id === selectedLocationId);

    if (selectedItem) {
      addSelectionOutline(dynamicGroup, rack, selectedItem);
    }

    for (const item of rack.items) {
      const highlightKind = highlightByLocationId.get(item.location.id);

      if (highlightKind) {
        addHighlightOutline(dynamicGroup, rack, item, highlightKind);

        if (highlightKind === "recommended") {
          addRecommendedPulseHighlight(dynamicGroup, rack, item, rackScene.recommendedPulseHighlights);
        }
      }
    }

    if (hasFocusedRack && !isSelectedRack) {
      applyDynamicGroupFadedState(dynamicGroup);
    }
  }

  const cameraFocusSignature = buildCameraFocusSignature(cameraBounds, selectedRackKey);

  if (cameraFocusSignatureRef.current !== cameraFocusSignature) {
    cameraFocusSignatureRef.current = cameraFocusSignature;
    resetCamera();
  }
}

function calculateBoundsFromRacks(racks: RackMapSceneRack[]): SceneBounds {
  if (racks.length === 0) {
    const center = new THREE.Vector3(0, 0, 0);

    return {
      center,
      min: center.clone(),
      max: center.clone(),
      radius: 12,
    };
  }

  const box = new THREE.Box3();

  for (const rack of racks) {
    box.expandByPoint(new THREE.Vector3(rack.bounds.min.x, rack.bounds.min.y, rack.bounds.min.z));
    box.expandByPoint(new THREE.Vector3(rack.bounds.max.x, rack.bounds.max.y, rack.bounds.max.z));
  }

  const center = box.getCenter(new THREE.Vector3());
  const size = box.getSize(new THREE.Vector3());

  return {
    center,
    min: box.min.clone(),
    max: box.max.clone(),
    radius: Math.max(size.x, size.y, size.z, 12),
  };
}

function setObjectVisualRole(object: THREE.Object3D, role: RackVisualRole): void {
  (object.userData as { visualRole?: RackVisualRole }).visualRole = role;
}

function readObjectVisualRole(object: THREE.Object3D): RackVisualRole | null {
  const role = (object.userData as { visualRole?: unknown }).visualRole;

  if (
    role === "hitbox" ||
    role === "slot" ||
    role === "pallet" ||
    role === "palletOutOfFilter" ||
    role === "frame" ||
    role === "rail" ||
    role === "label"
  ) {
    return role;
  }

  return null;
}

function applyRackFadedState(rackGroup: THREE.Group, isFaded: boolean): void {
  rackGroup.traverse((object) => {
    const role = readObjectVisualRole(object);

    if (!role || role === "hitbox" || role === "slot") {
      return;
    }

    forEachObjectMaterial(object, (material) => {
      applyMaterialFade(material, role, isFaded);
    });

    if (object instanceof THREE.Mesh) {
      object.castShadow = !isFaded && role !== "palletOutOfFilter";
    }
  });
}

function applyDynamicGroupFadedState(dynamicGroup: THREE.Group): void {
  dynamicGroup.traverse((object) => {
    forEachObjectMaterial(object, (material) => {
      material.transparent = true;
      material.opacity = Math.min(material.opacity, fadedLabelOpacity);
      material.depthWrite = false;
      material.needsUpdate = true;
    });
  });
}

function applyMaterialFade(material: THREE.Material, role: RackVisualRole, isFaded: boolean): void {
  if (role === "pallet" || role === "palletOutOfFilter") {
    const isOutOfFilter = role === "palletOutOfFilter";
    const baseOpacity = isOutOfFilter ? outOfFilterPalletOpacity : focusedRackOpacity;
    const effectiveOpacity = isFaded ? Math.min(fadedPalletOpacity, baseOpacity) : baseOpacity;

    material.opacity = effectiveOpacity;
    material.transparent = effectiveOpacity < 1;
    material.depthWrite = effectiveOpacity >= 1;

    material.needsUpdate = true;
    return;
  }

  if (role === "frame") {
    material.opacity = isFaded ? fadedRackOpacity : focusedRackOpacity;
    material.transparent = isFaded;
    material.depthWrite = !isFaded;
    material.needsUpdate = true;
    return;
  }

  if (role === "rail") {
    material.opacity = isFaded ? fadedRailOpacity : focusedRackOpacity;
    material.transparent = isFaded;
    material.depthWrite = !isFaded;
    material.needsUpdate = true;
    return;
  }


  if (role === "label") {
    material.opacity = isFaded ? fadedLabelOpacity : focusedRackOpacity;
    material.transparent = true;
    material.depthWrite = false;
    material.needsUpdate = true;
  }
}

function readRackGroupRenderOrder(isFaded: boolean, isSelectedRack: boolean): number {
  if (isSelectedRack) {
    return focusedRackRenderOrder;
  }

  return isFaded ? fadedRackRenderOrder : overviewRackRenderOrder;
}

function buildCameraFocusSignature(bounds: SceneBounds, selectedRackKey: string | null): string {
  const focus = selectedRackKey ?? "overview";
  const roundedValues = [
    bounds.center.x,
    bounds.center.y,
    bounds.center.z,
    bounds.min.x,
    bounds.min.y,
    bounds.min.z,
    bounds.max.x,
    bounds.max.y,
    bounds.max.z,
    bounds.radius,
  ].map((value) => value.toFixed(3));

  return [focus, ...roundedValues].join("|");
}

function findRackKeyByLocationId(racks: RackMapSceneRack[], locationId: string | null): string | null {
  if (!locationId) {
    return null;
  }

  return racks.find((rack) => rack.items.some((item) => item.location.id === locationId))?.rackKey ?? null;
}

function addRackHitbox(
  rackGroup: THREE.Group,
  rack: RackMapSceneRack,
  selectableObjects: SelectableObject[],
): void {
  const frameBounds = calculateRackFrameBounds(rack);
  const geometry = new THREE.BoxGeometry(frameBounds.size.x, frameBounds.size.y, frameBounds.size.z);
  const material = new THREE.MeshBasicMaterial({ visible: false });
  const mesh = new THREE.Mesh(geometry, material) as unknown as SelectableRackObject;

  mesh.position.copy(toRackLocalVector(rack, frameBounds.center));
  mesh.userData.kind = "rack";
  mesh.userData.rackKey = rack.rackKey;
  setObjectVisualRole(mesh, "hitbox");
  rackGroup.add(mesh);
  selectableObjects.push(mesh);
}

/** Je ne teste que les volumes simples sous le pointeur. Le calcul du clic
 * reste identique même lorsqu'un modèle de palette allégé est utilisé. */
function addSelectionVolumes(
  rackGroup: THREE.Group,
  rack: RackMapSceneRack,
  selectableObjects: SelectableObject[],
): void {
  const geometry = new THREE.BoxGeometry(1, 1, 1);
  const material = new THREE.MeshBasicMaterial({ visible: false });
  const occupied = rack.items.filter(item => item.location.pallet);
  const mesh = new THREE.InstancedMesh(geometry, material, rack.items.length + occupied.length) as unknown as SelectableLocationMesh;
  const matrix = new THREE.Matrix4();

  mesh.userData.kind = "location";
  mesh.userData.rackKey = rack.rackKey;
  mesh.userData.locationIds = [...rack.items, ...occupied].map(item => item.location.id);
  setObjectVisualRole(mesh, "slot");

  rack.items.forEach((item, index) => {
    matrix.compose(
      toRackLocalVector(rack, item.position),
      new THREE.Quaternion(),
      new THREE.Vector3(item.size.x, item.size.y, item.size.z),
    );
    mesh.setMatrixAt(index, matrix);
  });

  occupied.forEach((item, index) => {
    const { size, position } = buildPalletTransform(item);
    matrix.makeScale(size.x, size.y, size.z).setPosition(toRackLocalVector(rack, position));
    mesh.setMatrixAt(rack.items.length + index, matrix);
  });
  mesh.instanceMatrix.needsUpdate = true;
  rackGroup.add(mesh);
  selectableObjects.push(mesh);
}

/**
 * Je répartis les palettes entre deux lots, visibles et hors filtre. Les
 * supports et caisses sont dessinés en un appel par travée, les cerclages
 * en un second appel teinté par palette. Les cases conservent le clic.
 */
function addCargo(rackGroup: THREE.Group, rack: RackMapSceneRack, model: ReturnType<typeof createCargoModel> | null): void {
  const occupied = rack.items.filter(item => item.location.pallet);
  const visible = occupied.filter(item => item.palletRenderState === "MATCH");
  const muted = occupied.filter(item => item.palletRenderState === "OUT_OF_FILTER");

  /** Le corps et les sangles suivent exactement la même matrice de placement.
   * Je conserve un volume gris simple pour ne pas rendre de faux détails
   * sur les palettes qui ne correspondent pas aux filtres actifs. */
  function addBatch(items: RackMapSceneItem[], geometry: THREE.BufferGeometry, surface: "wood" | "band" | "muted"): void {
    const isMuted = surface === "muted";
    const material = new THREE.MeshStandardMaterial({
      color: isMuted ? outOfFilterPalletColor : "#ffffff",
      vertexColors: surface === "wood",
      roughness: surface === "wood" ? 0.85 : 0.5,
      metalness: 0,
      transparent: isMuted,
      opacity: isMuted ? outOfFilterPalletOpacity : 1,
      depthWrite: !isMuted,
    });
    const batch = new THREE.InstancedMesh(geometry, material, items.length);
    batch.name = surface;
    batch.castShadow = !isMuted;
    batch.receiveShadow = !isMuted;
    batch.renderOrder = 2;
    setObjectVisualRole(batch, isMuted ? "palletOutOfFilter" : "pallet");
    const matrix = new THREE.Matrix4();
    items.forEach((item, index) => {
      const { position, size } = buildPalletTransform(item);
      matrix.makeScale(size.x, size.y, size.z).setPosition(toRackLocalVector(rack, position));
      batch.setMatrixAt(index, matrix);
      if (surface === "band") batch.setColorAt(index, new THREE.Color(getPalletColor(item.location.pallet)));
    });
    rackGroup.add(batch);
  }

  if (visible.length && model) {
    addBatch(visible, model.body, "wood");
    addBatch(visible, model.bands, "band");
  }
  if (muted.length) addBatch(muted, new THREE.BoxGeometry(), "muted");
}

function addRackEntryMarker(rackGroup: THREE.Group, rack: RackMapSceneRack): void {
  const transform = getRackEntryMarkerTransform(rack);
  const lineLength = Math.hypot(transform.lineEnd.x - transform.lineStart.x, transform.lineEnd.z - transform.lineStart.z);
  const lineGeometry = new THREE.BoxGeometry(lineLength, 0.06, 0.06);
  const markerMaterial = new THREE.MeshStandardMaterial({
    color: entryMarkerColor,
    emissive: entryMarkerColor,
    emissiveIntensity: 0.18,
    roughness: 0.46,
    metalness: 0.08,
  });
  const entryLine = new THREE.Mesh(lineGeometry, markerMaterial);
  entryLine.rotation.y = Math.atan2(transform.lineStart.z - transform.lineEnd.z, transform.lineEnd.x - transform.lineStart.x);
  entryLine.position.copy(
    toRackLocalVector(rack, {
      x: (transform.lineStart.x + transform.lineEnd.x) / 2,
      y: transform.lineStart.y,
      z: (transform.lineStart.z + transform.lineEnd.z) / 2,
    }),
  );
  entryLine.renderOrder = 6;
  rackGroup.add(entryLine);

  const arrowStart = toRackLocalVector(rack, transform.arrowStart);
  const arrowEnd = toRackLocalVector(rack, transform.arrowEnd);
  const arrowDirection = arrowEnd.clone().sub(arrowStart);
  const arrowLength = arrowDirection.length();

  if (arrowLength > 0) {
    arrowDirection.normalize();
    const arrow = new THREE.ArrowHelper(arrowDirection, arrowStart, arrowLength, entryMarkerColor, 0.34, 0.28);
    arrow.renderOrder = 7;
    rackGroup.add(arrow);
  }

  const label = createTextSprite("ENTRÉE P01", 1, true);
  label.position.copy(toRackLocalVector(rack, getFloorLabelPosition(rack)));
  label.renderOrder = 8;
  rackGroup.add(label);
}


function addRackLabel(
  rackGroup: THREE.Group,
  rack: RackMapSceneRack,
  isFaded: boolean,
  selectableObjects: SelectableObject[],
): void {
  const labelPosition = getSteelLabelPosition(rack);
  const label = createTextSprite(
    rack.sceneLabel,
    isFaded ? fadedLabelOpacity : focusedRackOpacity,
  ) as unknown as SelectableRackObject;

  label.position.copy(toRackLocalVector(rack, labelPosition));
  label.renderOrder = 5;
  label.userData.kind = "rackLabel";
  label.userData.rackKey = rack.rackKey;
  setObjectVisualRole(label, "label");
  rackGroup.add(label);
  selectableObjects.push(label);
}

/** Les traits WebGL ordinaires restent souvent à un pixel. Je souligne les
 * huit angles avec des équerres en volume et laisse le chargement lisible. */
function addSelectionOutline(rackGroup: THREE.Group, rack: RackMapSceneRack, item: RackMapSceneItem): void {
  const { position, size } = readItemDisplayTransform(item);
  const corners = new THREE.InstancedMesh(
    new THREE.BoxGeometry(),
    new THREE.MeshBasicMaterial({ color: selectedColor, transparent: true, depthTest: false, depthWrite: false }),
    24,
  );
  const matrix = new THREE.Matrix4();
  const thickness = Math.min(0.044, size.x * 0.06, size.y * 0.06, size.z * 0.06);
  let index = 0;
  for (const x of [-1, 1]) for (const y of [-1, 1]) for (const z of [-1, 1]) {
    const corner = new THREE.Vector3(x * size.x * 0.54, y * size.y * 0.535, z * size.z * 0.54);
    for (const axis of ["x", "y", "z"] as const) {
      const lengths = new THREE.Vector3(thickness, thickness, thickness);
      const center = corner.clone();
      lengths[axis] = size[axis] * 0.19;
      center[axis] -= Math.sign(corner[axis]) * (lengths[axis] - thickness) / 2;
      corners.setMatrixAt(index++, matrix.makeScale(lengths.x, lengths.y, lengths.z).setPosition(center));
    }
  }
  corners.position.copy(toRackLocalVector(rack, position));
  corners.renderOrder = selectionOutlineRenderOrder;
  rackGroup.add(corners);
}

function addHighlightOutline(
  rackGroup: THREE.Group,
  rack: RackMapSceneRack,
  item: RackMapSceneItem,
  kind: RackMapCanvasHighlightKind,
): void {
  const transform = readItemDisplayTransform(item);
  const scale = readHighlightScale(kind);
  const geometry = new THREE.BoxGeometry(transform.size.x * scale, transform.size.y * scale, transform.size.z * scale);
  const edges = new THREE.EdgesGeometry(geometry);
  const material = new THREE.LineBasicMaterial({
    color: readHighlightColor(kind),
    linewidth: 3,
    transparent: true,
    opacity: 1,
    depthTest: false,
    depthWrite: false,
  });
  const outline = new THREE.LineSegments(edges, material);

  outline.position.copy(toRackLocalVector(rack, transform.position));
  outline.renderOrder = highlightOutlineRenderOrder;
  rackGroup.add(outline);
}

function addRecommendedPulseHighlight(
  rackGroup: THREE.Group,
  rack: RackMapSceneRack,
  item: RackMapSceneItem,
  pulseHighlights: RecommendedPulseHighlight[],
): void {
  const transform = readItemDisplayTransform(item);
  const shellGeometry = new THREE.BoxGeometry(transform.size.x, transform.size.y, transform.size.z);
  const shellMaterial = new THREE.MeshBasicMaterial({
    color: recommendedPulseColor,
    transparent: true,
    opacity: recommendedPulseShellOpacityBase,
    depthWrite: false,
    depthTest: true,
    blending: THREE.AdditiveBlending,
    side: THREE.BackSide,
    toneMapped: false,
  });
  const shell = new THREE.Mesh(shellGeometry, shellMaterial);
  const edgeGeometry = new THREE.EdgesGeometry(shellGeometry);
  const edgeMaterial = new THREE.LineBasicMaterial({
    color: recommendedPulseColor,
    transparent: true,
    opacity: recommendedPulseEdgeOpacityBase,
    depthWrite: false,
    depthTest: false,
    blending: THREE.AdditiveBlending,
    toneMapped: false,
  });
  const edge = new THREE.LineSegments(edgeGeometry, edgeMaterial);
  const localPosition = toRackLocalVector(rack, transform.position);

  shell.position.copy(localPosition);
  shell.renderOrder = recommendedPulseRenderOrder;
  shell.scale.setScalar(recommendedPulseScaleBase);

  edge.position.copy(localPosition);
  edge.renderOrder = recommendedPulseRenderOrder + 1;
  edge.scale.setScalar(recommendedPulseScaleBase);

  rackGroup.add(shell);
  rackGroup.add(edge);
  pulseHighlights.push({ shell, shellMaterial, edge, edgeMaterial });
}

function updateRecommendedPulseHighlights(
  pulseHighlights: readonly RecommendedPulseHighlight[],
  timestampMs: number,
  prefersReducedMotion: boolean,
): void {
  /**
   * Je respecte la preference systeme "reduced motion".
   * Ainsi l'indication visuelle reste presente, mais elle devient plus calme pour les utilisateurs sensibles.
   */
  if (pulseHighlights.length === 0) {
    return;
  }

  const intensity = prefersReducedMotion ? 0.55 : calculateRecommendedPulseIntensity(timestampMs);
  const shellOpacity = recommendedPulseShellOpacityBase + recommendedPulseShellOpacityAmplitude * intensity;
  const edgeOpacity = recommendedPulseEdgeOpacityBase + recommendedPulseEdgeOpacityAmplitude * intensity;
  const scale = recommendedPulseScaleBase + recommendedPulseScaleAmplitude * intensity;

  for (const pulseHighlight of pulseHighlights) {
    pulseHighlight.shellMaterial.opacity = shellOpacity;
    pulseHighlight.edgeMaterial.opacity = edgeOpacity;
    pulseHighlight.shell.scale.setScalar(scale);
    pulseHighlight.edge.scale.setScalar(scale);
  }
}

function calculateRecommendedPulseIntensity(timestampMs: number): number {
  const cycle = (timestampMs % recommendedPulseDurationMs) / recommendedPulseDurationMs;
  const sineWave = (Math.sin(cycle * Math.PI * 2 - Math.PI / 2) + 1) / 2;

  return sineWave * sineWave * (3 - 2 * sineWave);
}

function readItemDisplayTransform(item: RackMapSceneItem): { position: RackMapSceneVector; size: RackMapSceneVector } {
  return item.location.pallet
    ? buildPalletTransform(item)
    : {
        position: item.position,
        size: item.size,
      };
}

/** La plaque de travée et celle de l'entrée utilisent une texture locale.
 * Je réserve du contraste au texte et une largeur fixe au repère pour ne pas
 * déplacer les cibles de clic selon la longueur du code. */
function createTextSprite(text: string, opacity: number, entry = false): THREE.Sprite {
  const canvas = document.createElement("canvas");
  canvas.width = 320;
  canvas.height = 128;
  const context = canvas.getContext("2d");
  if (!context) return new THREE.Sprite();

  context.fillStyle = entry ? "#106045" : "#142f43";
  roundRect(context, 16, 16, 288, 96, 22);
  context.fill();
  context.strokeStyle = "rgba(255,255,255,0.96)";
  context.lineWidth = 5;
  context.stroke();
  if (!entry) {
    context.fillStyle = "#ff9f3c";
    roundRect(context, 34, 39, 10, 50, 5);
    context.fill();
  }
  context.fillStyle = "#ffffff";
  context.font = entry ? "800 40px Inter, Arial, sans-serif" : "800 60px Inter, Arial, sans-serif";
  context.textAlign = "center";
  context.textBaseline = "middle";
  context.fillText(text, entry ? 160 : 171, 67, entry ? 260 : 222);

  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.minFilter = THREE.LinearMipmapNearestFilter;
  const material = new THREE.SpriteMaterial({ map: texture, transparent: true, opacity, depthTest: !entry, depthWrite: false });
  const sprite = new THREE.Sprite(material);
  sprite.scale.set(entry ? 2.16 : 1.7, entry ? 0.864 : 0.68, 1);
  return sprite;
}

function roundRect(
  context: CanvasRenderingContext2D,
  x: number,
  y: number,
  width: number,
  height: number,
  radius: number,
): void {
  context.beginPath();
  context.moveTo(x + radius, y);
  context.lineTo(x + width - radius, y);
  context.quadraticCurveTo(x + width, y, x + width, y + radius);
  context.lineTo(x + width, y + height - radius);
  context.quadraticCurveTo(x + width, y + height, x + width - radius, y + height);
  context.lineTo(x + radius, y + height);
  context.quadraticCurveTo(x, y + height, x, y + height - radius);
  context.lineTo(x, y + radius);
  context.quadraticCurveTo(x, y, x + radius, y);
  context.closePath();
}

interface SceneBounds {
  center: THREE.Vector3;
  min: THREE.Vector3;
  max: THREE.Vector3;
  radius: number;
}

function calculateBounds(items: RackMapSceneItem[]): SceneBounds {
  const box = new THREE.Box3();

  for (const item of items) {
    box.expandByPoint(
      new THREE.Vector3(
        item.position.x - item.size.x / 2,
        item.position.y - item.size.y / 2,
        item.position.z - item.size.z / 2,
      ),
    );
    box.expandByPoint(
      new THREE.Vector3(
        item.position.x + item.size.x / 2,
        item.position.y + item.size.y / 2,
        item.position.z + item.size.z / 2,
      ),
    );
  }

  const center = box.getCenter(new THREE.Vector3());
  const size = box.getSize(new THREE.Vector3());

  return {
    center,
    min: box.min.clone(),
    max: box.max.clone(),
    radius: Math.max(size.x, size.y, size.z, 12),
  };
}

function toSceneBounds(bounds: RackMapSceneBounds): SceneBounds {
  return {
    center: new THREE.Vector3(bounds.center.x, bounds.center.y, bounds.center.z),
    min: new THREE.Vector3(bounds.min.x, bounds.min.y, bounds.min.z),
    max: new THREE.Vector3(bounds.max.x, bounds.max.y, bounds.max.z),
    radius: bounds.radius,
  };
}

function toRackLocalVector(rack: RackMapSceneRack, vector: RackMapSceneVector): THREE.Vector3 {
  return new THREE.Vector3(
    vector.x - rack.bounds.center.x,
    vector.y - rack.bounds.center.y,
    vector.z - rack.bounds.center.z,
  );
}

function findScenePickFromPointer(
  event: { readonly clientX: number; readonly clientY: number },
  container: HTMLElement,
  camera: THREE.Camera,
  raycaster: THREE.Raycaster,
  pointer: THREE.Vector2,
  selectableObjects: SelectableObject[],
  focusedRackKey: string | null,
): RackMapCanvasPick | null {
  /**
   * Le raycaster convertit la position de la souris en objet 3D touche.
   * Le resultat sert seulement a savoir quoi afficher dans l'interface, pas a valider une action metier.
   */
  const rect = container.getBoundingClientRect();
  pointer.x = ((event.clientX - rect.left) / rect.width) * 2 - 1;
  pointer.y = -((event.clientY - rect.top) / rect.height) * 2 + 1;
  raycaster.setFromCamera(pointer, camera);

  const intersections = raycaster.intersectObjects(selectableObjects, false);
  const rackLabelHit = intersections.find((hit) => isSelectableRackLabelObject(hit.object));

  if (rackLabelHit && isSelectableRackObject(rackLabelHit.object)) {
    return {
      kind: "rack",
      rackKey: rackLabelHit.object.userData.rackKey,
    };
  }

  const locationHit = intersections.find(
    (hit) =>
      isSelectableLocationObject(hit.object) &&
      hit.instanceId !== undefined &&
      (!focusedRackKey || hit.object.userData.rackKey === focusedRackKey),
  );

  if (locationHit && isSelectableLocationObject(locationHit.object) && locationHit.instanceId !== undefined) {
    const locationId = locationHit.object.userData.locationIds[locationHit.instanceId];

    if (locationId) {
      return {
        kind: "location",
        locationId,
        rackKey: locationHit.object.userData.rackKey,
      };
    }
  }

  const rackHit = intersections.find((hit) => isSelectableRackObject(hit.object));

  if (rackHit && isSelectableRackObject(rackHit.object)) {
    return {
      kind: "rack",
      rackKey: rackHit.object.userData.rackKey,
    };
  }

  return null;
}

function isSelectableLocationObject(object: THREE.Object3D): object is SelectableLocationMesh {
  return object.userData.kind === "location";
}

function isSelectableRackObject(object: THREE.Object3D): object is SelectableRackObject {
  return object.userData.kind === "rack" || object.userData.kind === "rackLabel";
}

function isSelectableRackLabelObject(object: THREE.Object3D): object is SelectableRackObject {
  return object.userData.kind === "rackLabel";
}

function applySelectionAction(
  action: RackMapCanvasSelectionAction,
  onSelectLocation: (locationId: string, rackKey: string) => void,
  onSelectRack: (rackKey: string | null) => void,
  onClearSelection: () => void,
): void {
  if (action.type === "selectLocation") {
    onSelectLocation(action.locationId, action.rackKey);
    return;
  }

  if (action.type === "selectRack") {
    onSelectRack(action.rackKey);
    return;
  }

  if (action.type === "clearSelection") {
    onClearSelection();
  }
}

function buildHighlightMap(highlights: readonly RackMapCanvasHighlight[]): ReadonlyMap<string, RackMapCanvasHighlightKind> {
  return new Map(highlights.map((highlight) => [highlight.locationId, highlight.kind]));
}

function readHighlightColor(kind: RackMapCanvasHighlightKind): string {
  if (kind === "recommended") {
    return recommendedHighlightColor;
  }

  if (kind === "alternative") {
    return alternativeHighlightColor;
  }

  return blockerHighlightColor;
}

function readHighlightScale(kind: RackMapCanvasHighlightKind): number {
  if (kind === "recommended") {
    return 1.16;
  }

  if (kind === "alternative") {
    return 1.12;
  }

  return 1.1;
}

function clearObjectChildren(object: THREE.Object3D): void {
  /**
   * Je parcours les enfants avant de les retirer pour liberer geometries, materiaux et textures.
   * Sans cela, changer de filtre ou de rack pourrait accumuler des ressources WebGL invisibles.
   */
  const disposeState: DisposeState = {
    geometries: new Set(),
    materials: new Set(),
    textures: new Set(),
  };

  for (const child of [...object.children]) {
    disposeObjectTree(child, disposeState);
    object.remove(child);
  }
}

interface DisposeState {
  geometries: Set<THREE.BufferGeometry>;
  materials: Set<THREE.Material>;
  textures: Set<object>;
}

function disposeObjectTree(object: THREE.Object3D, disposeState: DisposeState): void {
  object.traverse((child: THREE.Object3D) => {
    // Ces ressources GPU sont propres aux lots ou à leur lumière. La seule
    // libération des géométries partagées ne suffit pas au changement de carte.
    if (child instanceof THREE.InstancedMesh) child.dispose();
    if (child instanceof THREE.DirectionalLight) child.dispose();
    const geometry = readDisposableGeometry(child);
    const material = readDisposableMaterial(child);

    if (geometry && !disposeState.geometries.has(geometry)) {
      disposeState.geometries.add(geometry);
      geometry.dispose();
    }

    if (material) {
      disposeMaterial(material, disposeState);
    }
  });
}

function readDisposableGeometry(object: THREE.Object3D): THREE.BufferGeometry | null {
  const candidate = object as THREE.Object3D & { geometry?: unknown };

  return candidate.geometry instanceof THREE.BufferGeometry ? candidate.geometry : null;
}

function readDisposableMaterial(object: THREE.Object3D): THREE.Material | THREE.Material[] | null {
  const candidate = object as THREE.Object3D & { material?: unknown };

  if (candidate.material instanceof THREE.Material) {
    return candidate.material;
  }

  if (Array.isArray(candidate.material) && candidate.material.every((material) => material instanceof THREE.Material)) {
    return candidate.material;
  }

  return null;
}

function forEachObjectMaterial(object: THREE.Object3D, callback: (material: THREE.Material) => void): void {
  const material = readDisposableMaterial(object);

  if (!material) {
    return;
  }

  if (Array.isArray(material)) {
    material.forEach(callback);
    return;
  }

  callback(material);
}

function disposeMaterial(material: THREE.Material | THREE.Material[], disposeState: DisposeState): void {
  if (Array.isArray(material)) {
    material.forEach((item) => disposeSingleMaterial(item, disposeState));
    return;
  }

  disposeSingleMaterial(material, disposeState);
}

function disposeSingleMaterial(material: THREE.Material, disposeState: DisposeState): void {
  for (const texture of readMaterialTextures(material)) {
    if (!disposeState.textures.has(texture)) {
      disposeState.textures.add(texture);
      texture.dispose();
    }
  }

  if (!disposeState.materials.has(material)) {
    disposeState.materials.add(material);
    material.dispose();
  }
}

function readMaterialTextures(material: THREE.Material): THREE.Texture[] {
  const materialWithMaps = material as THREE.Material & {
    alphaMap?: unknown;
    aoMap?: unknown;
    bumpMap?: unknown;
    displacementMap?: unknown;
    emissiveMap?: unknown;
    envMap?: unknown;
    gradientMap?: unknown;
    lightMap?: unknown;
    map?: unknown;
    matcap?: unknown;
    metalnessMap?: unknown;
    normalMap?: unknown;
    roughnessMap?: unknown;
    specularMap?: unknown;
  };
  const candidates = [
    materialWithMaps.alphaMap,
    materialWithMaps.aoMap,
    materialWithMaps.bumpMap,
    materialWithMaps.displacementMap,
    materialWithMaps.emissiveMap,
    materialWithMaps.envMap,
    materialWithMaps.gradientMap,
    materialWithMaps.lightMap,
    materialWithMaps.map,
    materialWithMaps.matcap,
    materialWithMaps.metalnessMap,
    materialWithMaps.normalMap,
    materialWithMaps.roughnessMap,
    materialWithMaps.specularMap,
  ];

  return candidates.filter(isThreeTexture);
}

function isThreeTexture(value: unknown): value is THREE.Texture {
  return value instanceof THREE.Texture;
}
