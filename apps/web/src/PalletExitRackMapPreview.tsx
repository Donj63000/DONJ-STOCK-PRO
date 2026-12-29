/**
 * Commentaire pedagogique :
 * Ce fichier concerne l interface utilisateur React utilisee sur PC et mobile.
 * Le composant React affiche ou prepare une action, mais ne devient jamais source de verite du stock.
 * Je commente ce code car la carte 2D/3D doit rester une projection visuelle, jamais la verite metier.
 * Les commentaires expliquent l intention metier sans changer le comportement du code.
 */
import type { ReactElement } from "react";
import { useCallback, useEffect, useMemo, useState } from "react";
import type {
  PalletExitCandidate,
  PalletExitPlan,
  RackMapAisleFilter,
  RackMapLocation,
  RackMapResponse,
} from "@rack-stock-pro/contracts";
import { getRackMap } from "./apiClient";
import { RackMapCanvas, type RackMapCanvasHighlight } from "./RackMapCanvas";
import { RackAccessibility2DDialog } from "./RackAccessibility2DDialog";
import { getRackKey } from "./rackMapProjection";
import { RackMapContextSelector, rackMapContextKey, readRackMapContext, type RackMapContext } from "./rackMapContext";

interface PalletExitRackMapPreviewProps {
  readonly plan: PalletExitPlan;
  readonly focusedPalletCode: string | null;
  readonly onFocusPalletCodeChange: (palletCode: string | null) => void;
}

interface ManualSelection {
  locationId: string | null;
  rackKey: string | null;
}

export function PalletExitRackMapPreview({
  plan,
  focusedPalletCode,
  onFocusPalletCodeChange,
}: PalletExitRackMapPreviewProps): ReactElement {
  const selectedPallets = useMemo(() => plan.selectedPallets, [plan]);
  const candidateIdentity = useMemo(() => buildCandidateIdentity(selectedPallets), [selectedPallets]);
  const selectedPalletCodes = useMemo(() => selectedPallets.map((candidate) => candidate.code), [selectedPallets]);
  const planContexts = useMemo(() => [...new Map(selectedPallets.flatMap(candidate => {
    const context = readRackMapContext(candidate.currentLocationCode);
    return context ? [[rackMapContextKey(context), { ...context, label: `${context.siteCode} / ${context.zoneCode}` }] as const] : [];
  })).values()], [selectedPallets]);
  const [chosenContext, setChosenContext] = useState<RackMapContext | null>(null);
  const focusedContext = readRackMapContext(selectedPallets.find(candidate => candidate.code === focusedPalletCode)?.currentLocationCode);
  const context = focusedContext ?? (chosenContext && planContexts.some(value => rackMapContextKey(value) === rackMapContextKey(chosenContext))
    ? chosenContext : (planContexts.length === 1 ? planContexts[0] ?? null : null));
  const [data, setData] = useState<RackMapResponse | null>(null);
  const [manualSelection, setManualSelection] = useState<ManualSelection | null>(null);
  const [accessibility2DTargetLocationCode, setAccessibility2DTargetLocationCode] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setManualSelection(null);
    setAccessibility2DTargetLocationCode(null);
  }, [candidateIdentity]);

  useEffect(() => {
    if (focusedPalletCode !== null) {
      setManualSelection(null);
    }
  }, [focusedPalletCode]);

  useEffect(() => {
    let isCurrentRequest = true;

    async function loadRackMap(): Promise<void> {
      setData(null);
      setManualSelection(null);
      setAccessibility2DTargetLocationCode(null);
      if (!context) { setIsLoading(false); return; }
      setIsLoading(true);
      setError(null);

      try {
        // Je charge la zone entière pour conserver les bloqueurs et les racks complets, dans une seule origine.
        const response = await getRackMap({ siteCode: context.siteCode, zoneCode: context.zoneCode });

        if (!isCurrentRequest) {
          return;
        }

        setData({ ...response, locations: response.locations.filter(location =>
          location.siteCode === context.siteCode && location.zoneCode === context.zoneCode) });
        setChosenContext(context);
      } catch (fetchError) {
        if (!isCurrentRequest) {
          return;
        }

        setData(null);
        setError(fetchError instanceof Error ? fetchError.message : "Impossible : la visualisation 3D est indisponible.");
      } finally {
        if (isCurrentRequest) {
          setIsLoading(false);
        }
      }
    }

    void loadRackMap();

    return () => {
      isCurrentRequest = false;
    };
  }, [context?.siteCode, context?.zoneCode, candidateIdentity]);

  const locations = data?.locations ?? [];
  const highlights = useMemo(() => buildPlanHighlights(locations, plan), [locations, plan]);
  const focusedCandidate = useMemo(
    () => selectedPallets.find((candidate) => candidate.code === focusedPalletCode) ?? null,
    [focusedPalletCode, selectedPallets],
  );
  const singleCandidate = selectedPallets.length === 1 ? selectedPallets[0] ?? null : null;
  const defaultCandidate = focusedCandidate ?? singleCandidate;
  const defaultLocation = useMemo(
    () => (defaultCandidate ? findCandidateLocation(locations, defaultCandidate) : null),
    [defaultCandidate, locations],
  );
  const defaultRackKey = defaultLocation ? getRackKey(defaultLocation) : null;
  const accessibility2DTargetCandidate = focusedCandidate ?? singleCandidate ?? selectedPallets.find(candidate => {
    const candidateContext = readRackMapContext(candidate.currentLocationCode);
    return context && candidateContext && rackMapContextKey(context) === rackMapContextKey(candidateContext);
  }) ?? null;
  const selectedLocationId = manualSelection ? manualSelection.locationId : defaultLocation?.id ?? null;
  const selectedRackKey = manualSelection ? manualSelection.rackKey : defaultRackKey;

  const handleSelectLocation = useCallback(
    (locationId: string, rackKey: string): void => {
      const location = locations.find((candidateLocation) => candidateLocation.id === locationId) ?? null;
      const palletCode = location?.pallet?.code ?? null;
      const isSelectedPlanPallet = palletCode !== null && selectedPallets.some((candidate) => candidate.code === palletCode);

      setManualSelection({ locationId, rackKey });
      onFocusPalletCodeChange(isSelectedPlanPallet ? palletCode : null);
    },
    [locations, onFocusPalletCodeChange, selectedPallets],
  );

  const handleSelectRack = useCallback(
    (rackKey: string | null): void => {
      setManualSelection({ locationId: null, rackKey });
      onFocusPalletCodeChange(null);
    },
    [onFocusPalletCodeChange],
  );

  const handleClearSelection = useCallback((): void => {
    setManualSelection({ locationId: null, rackKey: null });
    onFocusPalletCodeChange(null);
  }, [onFocusPalletCodeChange]);

  return (
    <article className="pallet-exit-map-panel" aria-label="Visualisation 3D du plan de sortie palette">
      <RackMapContextSelector context={context} choices={planContexts} onChange={value => {
        setChosenContext(value);
        setManualSelection(null);
        setAccessibility2DTargetLocationCode(null);
        onFocusPalletCodeChange(null);
      }} label="Site et zone du plan de sortie" />
      {!context && <p className="stock-state">Choisissez une palette ou un site et une zone du plan.</p>}
      <div className="pallet-exit-map-heading">
        <div>
          <p className="summary-kicker">Où aller chercher</p>
          <h2>{formatMapTitle(plan)}</h2>
        </div>
        <div className="pallet-exit-map-heading-actions">
          <span>{selectedPallets.length} palette{selectedPallets.length > 1 ? "s" : ""}</span>
          <button
            className="secondary-button pallet-exit-accessibility-2d-button"
            type="button"
            disabled={!accessibility2DTargetCandidate || locations.length === 0}
            onClick={() => setAccessibility2DTargetLocationCode(accessibility2DTargetCandidate?.currentLocationCode ?? null)}
          >
            Schéma 2D accessibilité
          </button>
        </div>
      </div>

      <div className="pallet-exit-map-focus-list" aria-label="Palettes visibles sur la carte">
        {selectedPallets.map((candidate) => (
          <button
            key={candidate.id}
            className={candidate.code === focusedPalletCode ? "is-active" : ""}
            type="button"
            onClick={() => onFocusPalletCodeChange(candidate.code)}
          >
            <strong>{candidate.code}</strong>
            <span>{formatOperatorPosition(candidate)}</span>
          </button>
        ))}
      </div>

      {isLoading && <p className="stock-state">Chargement de la visualisation 3D...</p>}

      {error && (
        <p className="form-message error" role="alert">
          {error}
        </p>
      )}

      {!isLoading && !error && data && (
        <div className="pallet-exit-map-canvas">
          <RackMapCanvas
            locations={locations}
            selectedLocationId={selectedLocationId}
            selectedRackKey={selectedRackKey}
            highlights={highlights}
            clearSelectionBehavior="preserveRack"
            palletTooltipVariant="compact"
            onSelectLocation={handleSelectLocation}
            onSelectRack={handleSelectRack}
            onClearSelection={handleClearSelection}
          />
        </div>
      )}

      <RackAccessibility2DDialog
        open={accessibility2DTargetLocationCode !== null}
        locations={locations}
        selectedPalletCodes={selectedPalletCodes}
        targetLocationCode={accessibility2DTargetLocationCode}
        title="Schéma 2D accessibilité sortie palette"
        onClose={() => setAccessibility2DTargetLocationCode(null)}
      />

      <div className="pallet-exit-map-legend" aria-label="Légende visualisation sortie palette">
        <span>
          <i className="pallet-exit-highlight-dot recommended" aria-hidden="true" />
          Palette à prendre
        </span>
        <span>
          <i className="pallet-exit-highlight-dot blocker" aria-hidden="true" />
          Palette à déplacer
        </span>
      </div>
    </article>
  );
}

function buildCandidateIdentity(candidates: readonly PalletExitCandidate[]): string {
  return candidates.map((candidate) => `${candidate.code}:${candidate.currentLocationCode}`).join("|");
}

function readPlanAisles(plan: PalletExitPlan): RackMapAisleFilter[] {
  return [...new Set(plan.selectedPallets.map((candidate) => candidate.aisle))]
    .filter((aisle) => aisle.trim().length > 0)
    .sort((left, right) => left.localeCompare(right));
}

function buildPlanHighlights(locations: readonly RackMapLocation[], plan: PalletExitPlan): RackMapCanvasHighlight[] {
  const selectedCodes = new Set(plan.selectedPallets.map((candidate) => candidate.code));
  const selectedLocationCodes = new Set(plan.selectedPallets.map((candidate) => candidate.currentLocationCode));
  const blockerCodes = new Set([
    ...plan.blockedByPalletCodes,
    ...plan.depthBlockedByPalletCodes,
    ...plan.heightBlockedByPalletCodes,
  ]);

  return locations.flatMap<RackMapCanvasHighlight>((location) => {
    const palletCode = location.pallet?.code ?? null;

    if (selectedLocationCodes.has(location.code) || (palletCode !== null && selectedCodes.has(palletCode))) {
      return [{ locationId: location.id, kind: "recommended" }];
    }

    if (palletCode !== null && blockerCodes.has(palletCode)) {
      return [{ locationId: location.id, kind: "blocker" }];
    }

    return [];
  });
}

function findCandidateLocation(locations: readonly RackMapLocation[], candidate: PalletExitCandidate): RackMapLocation | null {
  return (
    locations.find((location) => location.code === candidate.currentLocationCode) ??
    locations.find((location) => location.pallet?.code === candidate.code) ??
    null
  );
}

function formatMapTitle(plan: PalletExitPlan): string {
  if (plan.selectedPallets.length === 1) {
    const candidate = plan.selectedPallets[0];

    return candidate ? formatOperatorPosition(candidate) : "Position palette";
  }

  return `Racks ${formatAisleList(readPlanAisles(plan))}`;
}

function formatAisleList(aisles: readonly RackMapAisleFilter[]): string {
  if (aisles.length === 0) {
    return "concernés";
  }

  if (aisles.length === 1) {
    return aisles[0] ?? "-";
  }

  return aisles.join(", ");
}

function formatOperatorPosition(candidate: PalletExitCandidate): string {
  return `Rack ${candidate.aisle}${candidate.bay.toString().padStart(2, "0")} • N${candidate.level} • P${candidate.depth
    .toString()
    .padStart(2, "0")}`;
}
