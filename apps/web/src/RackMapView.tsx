/**
 * Commentaire pedagogique :
 * Ce fichier concerne l interface utilisateur React utilisee sur PC et mobile.
 * Le composant React affiche ou prepare une action, mais ne devient jamais source de verite du stock.
 * Je commente ce code car la carte 2D/3D doit rester une projection visuelle, jamais la verite metier.
 * Les commentaires expliquent l intention metier sans changer le comportement du code.
 */
import { Box, ChevronDown, Eye, Layers, MapPin, RefreshCw, RotateCcw, SlidersHorizontal } from "lucide-react";
import { CatalogueEntrySelector } from "./CatalogueEntrySelector";
import { ProductSelector } from "./ProductSelector";
import { RackSectorNavigation } from "./RackSectorNavigation";
import { RackMapLookup } from "./RackMapLookup";
import type { ChangeEvent, ReactElement } from "react";
import { useCallback, useEffect, useMemo, useState } from "react";
import {
  parseScannedCode,
} from "@rack-stock-pro/domain";
import type {
  RackMapAisleFilter,
  RackMapLocation,
  RackMapQueryDto,
  StockPalletItemSummary,
} from "@rack-stock-pro/contracts";
import { useRackMapRefresh } from "./useRackMapRefresh";
import { formatLocationAccessibility, formatLocationStatus, isReachable } from "./rackLocationAccess";
import { RackMapCanvas, type RackMapCanvasHighlight } from "./RackMapCanvas";
import { RackAccessibility2DDialog } from "./RackAccessibility2DDialog";
import {
  formatPalletCharacteristics,
  palletStatusLabels,
} from "./productLabels";
import { PalletCharacteristicSelector } from "./PalletCharacteristicSelector";
import { buildRackKey, getRackKey, getRackLabel, rackMapLegendItems } from "./rackMapProjection";
import { RackMapContextSelector, useRackMapContext, type RackMapContext } from "./rackMapContext";

interface RackMapFilters {
  sector?: number;
  q: string;
  aisle: string;
  productId: string;
  familyId: string;
  formatId: string;
  storageCategoryId: string;
  palletSupportId: string;
  palletCharacteristicIds: string[];
  lotNumber: string;
  dlcFrom: string;
  dlcTo: string;
  grossWeightMinKg: string;
  grossWeightMaxKg: string;
  netWeightMinKg: string;
  netWeightMaxKg: string;
  heightMinMm: string;
  heightMaxMm: string;
  isMixed: "" | "false" | "true";
}

export interface RackMapTarget {
  palletCode?: string;
  locationCode?: string;
  rackCode?: string;
  siteCode?: string;
  zoneCode?: string;
  aisle?: RackMapAisleFilter;
  bay?: number;
  level?: number;
  depth?: number;
}

interface RackMapViewProps {
  target?: RackMapTarget | null;
  displayMode?: "page" | "embedded";
}

const initialFilters: RackMapFilters = {
  q: "",
  aisle: "",
  productId: "",
  familyId: "",
  formatId: "",
  storageCategoryId: "",
  palletSupportId: "",
  palletCharacteristicIds: [],
  lotNumber: "",
  dlcFrom: "",
  dlcTo: "",
  grossWeightMinKg: "",
  grossWeightMaxKg: "",
  netWeightMinKg: "",
  netWeightMaxKg: "",
  heightMinMm: "",
  heightMaxMm: "",
  isMixed: "",
};

export function RackMapView({ target = null, displayMode = "page" }: RackMapViewProps): ReactElement {
  const targetContext = useMemo(() => {
    const identity = target ? readTargetRackIdentity(target) : null;
    return identity ? { siteCode: identity.siteCode, zoneCode: identity.zoneCode } : null;
  }, [target]);
  const { context, choices, chooseContext, error: contextError } = useRackMapContext(targetContext);
  const isEmbedded = displayMode === "embedded";
  const [filters, setFilters] = useState<RackMapFilters>(() => buildInitialFilters(target));
  const [activeTarget, setActiveTarget] = useState<RackMapTarget | null>(target);
  const { data, busy, error, checkedAt, isLoading, offline, refresh } = useRackMapRefresh(
    context ? buildRackMapQuery(filters, activeTarget, context) : null,
  );
  const [selectedLocationId, setSelectedLocationId] = useState<string | null>(null);
  const [selectedRackKey, setSelectedRackKey] = useState<string | null>(null);
  const [selectionWasCleared, setSelectionWasCleared] = useState(false);
  const [accessibility2DTargetLocationCode, setAccessibility2DTargetLocationCode] = useState<string | null>(null);
  const [show3D, setShow3D] = useState(true);

  useEffect(() => {
    setActiveTarget(target);
    setFilters(buildInitialFilters(target));
  }, [target]);

  // Le dialogue recouvre la carte et son avertissement. Je le ferme dès que
  // l'adresse n'est plus consultable ou que la lecture devient incertaine.
  useEffect(() => {
    if (accessibility2DTargetLocationCode && (error || !data?.locations.some(
      location => location.code === accessibility2DTargetLocationCode,
    ))) setAccessibility2DTargetLocationCode(null);
  }, [accessibility2DTargetLocationCode, data, error]);

  const filterValidationError = useMemo(() => validateRackMapFilterRanges(filters), [filters]);
  const activeFilterCount = useMemo(() => countRackMapActiveFilters(filters), [filters]);
  const hasActiveFilters = activeFilterCount > 0;

  const sceneModel = useMemo(
    () => buildRackMapSceneModel(data?.locations ?? [], filters, activeTarget, filterValidationError !== null),
    [
      activeTarget,
      data?.locations,
      filterValidationError,
      filters.dlcFrom,
      filters.dlcTo,
      filters.grossWeightMaxKg,
      filters.grossWeightMinKg,
      filters.heightMaxMm,
      filters.heightMinMm,
      filters.isMixed,
      filters.lotNumber,
      filters.netWeightMaxKg,
      filters.netWeightMinKg,
      filters.palletCharacteristicIds,
      filters.formatId,
      filters.productId,
      filters.familyId,
      filters.storageCategoryId,
      filters.palletSupportId,
      filters.q,
    ],
  );
  const filteredLocations = sceneModel.locations;
  const matchingPalletLocationIds = sceneModel.matchingPalletLocationIds;
  const mutedPalletLocationIds = sceneModel.mutedPalletLocationIds;

  const targetLocation = useMemo(
    () => (activeTarget ? findRackMapTargetLocation(filteredLocations, activeTarget) : null),
    [activeTarget, filteredLocations],
  );
  const previewTargetLocation = useMemo(
    () => (isEmbedded && target ? findRackMapTargetLocation(filteredLocations, target) : null),
    [filteredLocations, isEmbedded, target],
  );
  const previewHighlights = useMemo<readonly RackMapCanvasHighlight[]>(
    () => (previewTargetLocation ? [{ locationId: previewTargetLocation.id, kind: "recommended" }] : []),
    [previewTargetLocation],
  );
  const targetRackKey = activeTarget ? readTargetRackKey(activeTarget) : null;

  useEffect(() => {
    if (filteredLocations.length === 0) {
      setSelectedLocationId(null);
      setSelectedRackKey(null);
      setSelectionWasCleared(false);
      return;
    }

    if (activeTarget) {
      setSelectionWasCleared(false);

      if (targetLocation) {
        setSelectedLocationId(targetLocation.id);
        setSelectedRackKey(getRackKey(targetLocation));
        return;
      }

      if (targetRackKey && filteredLocations.some((location) => getRackKey(location) === targetRackKey)) {
        setSelectedLocationId(null);
        setSelectedRackKey(targetRackKey);
        return;
      }

      setSelectedLocationId(null);
      setSelectedRackKey(null);
      return;
    }

    setSelectedRackKey((currentRackKey) => {
      if (currentRackKey && filteredLocations.some((location) => getRackKey(location) === currentRackKey)) {
        return currentRackKey;
      }

      return null;
    });

    setSelectedLocationId((currentId) => {
      if (currentId && shouldKeepSelectedLocation(currentId, filteredLocations)) {
        return currentId;
      }

      if (selectedRackKey) {
        return null;
      }

      if (selectionWasCleared) {
        return null;
      }

      return (
        findFirstMatchingPalletLocation(filteredLocations, matchingPalletLocationIds)?.id ??
        filteredLocations[0]?.id ??
        null
      );
    });
  }, [
    activeTarget,
    filteredLocations,
    selectedRackKey,
    selectionWasCleared,
    targetLocation,
    targetRackKey,
    matchingPalletLocationIds,
  ]);

  const selectedLocation = useMemo(
    () => filteredLocations.find((location) => location.id === selectedLocationId) ?? null,
    [filteredLocations, selectedLocationId],
  );
  const selectedRackSummary = useMemo(
    () => (selectedRackKey ? buildRackSummary(filteredLocations, selectedRackKey, matchingPalletLocationIds) : null),
    [filteredLocations, selectedRackKey, matchingPalletLocationIds],
  );
  const visibleStats = useMemo(
    () => buildVisibleStats(filteredLocations, matchingPalletLocationIds),
    [filteredLocations, matchingPalletLocationIds],
  );
  const aisleOptions = data?.options?.aisles ?? [];

  const handleSelectLocation = useCallback((locationId: string, rackKey: string): void => {
    setActiveTarget(null);
    setSelectionWasCleared(false);
    setSelectedLocationId(locationId);
    setSelectedRackKey(rackKey);
  }, []);

  const handleSelectRack = useCallback((rackKey: string | null): void => {
    setActiveTarget(null);
    setSelectionWasCleared(false);
    setSelectedRackKey(rackKey);

    if (rackKey) {
      setSelectedLocationId(null);
    }
  }, []);

  const handleClearSelection = useCallback((): void => {
    setActiveTarget(null);
    setSelectionWasCleared(true);
    setSelectedRackKey(null);
    setSelectedLocationId(null);
  }, []);

  function updateFilter<Key extends keyof RackMapFilters>(key: Key, value: RackMapFilters[Key]): void {
    setActiveTarget(null);
    setSelectionWasCleared(false);
    setSelectedRackKey(null);
    setSelectedLocationId(null);
    setFilters((currentFilters) => ({ ...currentFilters, ...(key === "aisle" ? {sector: 1} : {}), [key]: value }));
  }

  function openAccessibility2D(location: RackMapLocation): void {
    setAccessibility2DTargetLocationCode(location.code);
  }

  function resetFilters(): void {
    setActiveTarget(null);
    setSelectionWasCleared(false);
    setSelectedRackKey(null);
    setSelectedLocationId(null);
    setFilters({ ...initialFilters });
  }

  // Les totaux ne changent pas en repliant les filtres. Je laisse la priorité au plan
  // sur la page principale et je préserve l'ordre des aperçus ouverts depuis une palette.
  const statistics = data && (
    <div className="rack-map-stats" aria-label="Statistiques carte racks">
      <MetricTile label="Emplacements" value={visibleStats.totalLocations.toString()} />
      <MetricTile label="Occupés" value={visibleStats.occupiedLocations.toString()} />
      <MetricTile label={mutedPalletLocationIds.size ? "Palettes filtrées" : "Palettes"} value={visibleStats.palletCount.toString()} />
      <MetricTile label="Palettes hors racks" value={(data?.stats.outsideRackPalletCount ?? 0).toString()} />
      <MetricTile label="Bloqués" value={visibleStats.blockedLocations.toString()} />
    </div>
  );
  // Le choix manuel et le schéma 2D restent accessibles même si le poste ne peut pas afficher la 3D.
  const accessControls = (
    <section className="ui-panel rack-map-access-controls" aria-label="Consultation sans 3D">
      <label className="field"><span><MapPin size={16} aria-hidden="true" />Emplacement à consulter</span>
        <select aria-label="Emplacement à consulter" value={selectedLocationId ?? ""} disabled={isLoading || !context || filteredLocations.length === 0}
          onChange={event => {
            const location = filteredLocations.find(item => item.id === event.target.value);
            if (location) handleSelectLocation(location.id, getRackKey(location)); else handleClearSelection();
          }}>
          <option value="">Choisir un emplacement</option>
          {filteredLocations.map(location => <option key={location.id} value={location.id}>
            {location.code}{!isEmbedded && location.id === selectedLocationId ? "" : " — " + (location.pallet?.code ?? "Sans palette")}
          </option>)}
        </select>
      </label>
      <div className="ui-actions">
        <button className="secondary-button map-open-plan" type="button" disabled={!selectedLocation || Boolean(error)} onClick={() => selectedLocation && openAccessibility2D(selectedLocation)}><Layers size={17} aria-hidden="true" />Ouvrir le schéma 2D</button>
        <button className="secondary-button ui-preview-toggle" type="button" aria-expanded={show3D} onClick={() => setShow3D(current => !current)}>{show3D ? "Masquer la 3D" : "Afficher la 3D"}</button>
      </div>
    </section>
  );
  const rackMapContent = (
    <>
      {!isEmbedded && (
        <div className="form-panel rack-map-filters" aria-label="Filtres carte racks">
          <RackMapContextSelector compact context={context} choices={choices} onChange={value => {
            chooseContext(value);
            resetFilters();
          }} />
          <label className="field search-field">
            <span>Rechercher</span>
            <input
              aria-label="Recherche carte racks"
              placeholder="Palette, rack, produit…"
              type="search"
              value={filters.q}
              onChange={(event) => updateFilter("q", event.target.value)}
            />
          </label>

          <label className="field">
            <span>Allée</span>
            <select
              aria-label="Filtre allee carte"
              value={filters.aisle}
              onChange={(event) => updateFilter("aisle", readSelectValue(event))}
            >
              <option value="">Toutes</option>
              {aisleOptions.map((aisle) => (
                <option key={aisle} value={aisle}>
                  Allée {aisle}
                </option>
              ))}
            </select>
          </label>

          <div className="rack-map-filter-actions">
            <span className="map-filter-count" aria-live="polite">{activeFilterCount} filtre{activeFilterCount > 1 ? "s" : ""}</span>
            <button className="secondary-button" type="button" aria-label="Réinitialiser" title="Réinitialiser les filtres" disabled={!hasActiveFilters} onClick={resetFilters}>
              <RotateCcw size={16} aria-hidden="true" /><span className="visually-hidden">Réinitialiser</span>
            </button>
          </div>

          {/* Je conserve les champs montés pour ne perdre aucune saisie lors du repli. */}
          <details className="rack-map-advanced">
            <summary><SlidersHorizontal size={16} aria-hidden="true" />Filtres avancés<ChevronDown size={16} aria-hidden="true" /></summary>
            <div className="rack-map-advanced-fields">
              <ProductSelector label="Filtre Produit" value={filters.productId} onChange={(id) => updateFilter("productId", id)} optional />
              <CatalogueEntrySelector kind="FAMILY" label="Filtre Famille" value={filters.familyId} onChange={(id) => updateFilter("familyId", id)} optional />

              <CatalogueEntrySelector kind="FORMAT" label="Filtre Format" value={filters.formatId} onChange={(id) => updateFilter("formatId", id)} optional />

              <CatalogueEntrySelector kind="STORAGE_CATEGORY" label="Filtre Catégorie de stockage" value={filters.storageCategoryId} onChange={(id) => updateFilter("storageCategoryId", id)} optional />

              <CatalogueEntrySelector kind="SUPPORT" label="Filtre Support palette" value={filters.palletSupportId} onChange={(id) => updateFilter("palletSupportId", id)} optional />

              <PalletCharacteristicSelector
                id="rack-map-characteristics"
                label="Caracteristiques"
                selectedIds={filters.palletCharacteristicIds}
                onChange={(palletCharacteristicIds) => updateFilter("palletCharacteristicIds", palletCharacteristicIds)}
              />

              <label className="field">
                <span>Lot</span>
                <input
                  aria-label="Filtre lot carte"
                  placeholder="LOT-2026..."
                  value={filters.lotNumber}
                  onChange={(event) => updateFilter("lotNumber", event.target.value)}
                />
              </label>

              <label className="field">
                <span>DLC depuis</span>
                <input
                  aria-label="Filtre DLC minimale carte"
                  type="date"
                  value={filters.dlcFrom}
                  onChange={(event) => updateFilter("dlcFrom", event.target.value)}
                />
              </label>

              <label className="field">
                <span>DLC jusqu’au</span>
                <input
                  aria-label="Filtre DLC maximale carte"
                  type="date"
                  value={filters.dlcTo}
                  onChange={(event) => updateFilter("dlcTo", event.target.value)}
                />
              </label>

              <label className="field">
                <span>Poids brut min kg</span>
                <input
                  aria-label="Filtre poids brut minimum carte"
                  inputMode="decimal"
                  min="0"
                  step="0.001"
                  type="number"
                  value={filters.grossWeightMinKg}
                  onChange={(event) => updateFilter("grossWeightMinKg", event.target.value)}
                />
              </label>

              <label className="field">
                <span>Poids brut max kg</span>
                <input
                  aria-label="Filtre poids brut maximum carte"
                  inputMode="decimal"
                  min="0"
                  step="0.001"
                  type="number"
                  value={filters.grossWeightMaxKg}
                  onChange={(event) => updateFilter("grossWeightMaxKg", event.target.value)}
                />
              </label>

              <label className="field">
                <span>Poids net min kg</span>
                <input
                  aria-label="Filtre poids net minimum carte"
                  inputMode="decimal"
                  min="0"
                  step="0.001"
                  type="number"
                  value={filters.netWeightMinKg}
                  onChange={(event) => updateFilter("netWeightMinKg", event.target.value)}
                />
              </label>

              <label className="field">
                <span>Poids net max kg</span>
                <input
                  aria-label="Filtre poids net maximum carte"
                  inputMode="decimal"
                  min="0"
                  step="0.001"
                  type="number"
                  value={filters.netWeightMaxKg}
                  onChange={(event) => updateFilter("netWeightMaxKg", event.target.value)}
                />
              </label>

              <label className="field">
                <span>Hauteur min mm</span>
                <input
                  aria-label="Filtre hauteur minimum carte"
                  inputMode="numeric"
                  min="1"
                  step="1"
                  type="number"
                  value={filters.heightMinMm}
                  onChange={(event) => updateFilter("heightMinMm", event.target.value)}
                />
              </label>

              <label className="field">
                <span>Hauteur max mm</span>
                <input
                  aria-label="Filtre hauteur maximum carte"
                  inputMode="numeric"
                  min="1"
                  step="1"
                  type="number"
                  value={filters.heightMaxMm}
                  onChange={(event) => updateFilter("heightMaxMm", event.target.value)}
                />
              </label>

              <label className="field">
                <span>Composition</span>
                <select
                  aria-label="Filtre palette simple ou mixte carte"
                  value={filters.isMixed}
                  onChange={(event) => updateFilter("isMixed", readSelectValue(event))}
                >
                  <option value="">Toutes</option>
                  <option value="false">Palette simple</option>
                  <option value="true">Palette mixte</option>
                </select>
              </label>
            </div>
          </details>
        </div>
      )}
      {!context && <p className="stock-state">Choisissez un site et une zone pour afficher la carte.</p>}
      {data && !isEmbedded && <RackSectorNavigation options={data.options} disabled={isLoading}
        onChange={sector => updateFilter("sector", sector)} />}
      {context && !isEmbedded && (data?.options?.sectorCount ?? 0) > 1 &&
        <RackMapLookup key={JSON.stringify([context.siteCode, context.zoneCode, filters])}
          query={filters.q} context={context} onFound={found => {
            setSelectionWasCleared(false);
            setActiveTarget(found);
            setFilters(buildInitialFilters(found));
          }} />}
      {contextError && <p className="form-message error" role="alert">{contextError}</p>}
      {filterValidationError && (
        <p className="form-message error" role="alert">
          {filterValidationError}
        </p>
      )}

      {error && (
        <p className="form-message error" role="alert">
          {data && <strong>Carte périmée. </strong>}
          {error}
        </p>
      )}
      <div className={isEmbedded ? "rack-map-layout rack-map-layout-embedded" : "rack-map-layout"}>
        <section className="rack-map-main" aria-label="Carte 3D des racks">
          {isEmbedded && statistics}
          {isEmbedded && accessControls}

          <div className="rack-map-canvas-panel" aria-busy={isLoading}>
            {(!isEmbedded || context) && (
              <header className="map-stage-header">
                {!isEmbedded && <h2 id="rack-map-title"><Box size={19} aria-hidden="true" />Carte racks 3D</h2>}
                <span className="map-reading"><Eye size={15} aria-hidden="true" />Lecture seule</span>
                {context && (
                  <div className="map-refresh">
                    {checkedAt && (
                      <time dateTime={checkedAt} title={new Date(checkedAt).toLocaleString("fr-FR")}>
                        Vérifiée à {new Date(checkedAt).toLocaleTimeString("fr-FR")}
                      </time>
                    )}
                    <button className="secondary-button" type="button" onClick={refresh} disabled={busy || offline} aria-label="Actualiser la carte">
                      <RefreshCw size={16} aria-hidden="true" />{busy ? "Vérification…" : "Actualiser"}
                    </button>
                  </div>
                )}
                {!isEmbedded && show3D && filteredLocations.length > 0 && <p>Glissez pour tourner. Sélectionnez une case pour voir son contenu.</p>}
              </header>
            )}
            {isLoading && <p className="stock-state">Chargement de la carte racks...</p>}
            {show3D && context && !isLoading && filteredLocations.length > 0 && (
              <RackMapCanvas
                mainMap={!isEmbedded}
                stale={Boolean(error)}
                locations={filteredLocations}
                mutedPalletLocationIds={mutedPalletLocationIds}
                selectedLocationId={selectedLocationId}
                selectedRackKey={selectedRackKey}
                highlights={previewHighlights}
                onSelectLocation={handleSelectLocation}
                onSelectRack={handleSelectRack}
                onClearSelection={handleClearSelection}
              />
            )}
            {!show3D && <p className="ui-message info">Vue 3D masquée. La sélection et les filtres sont conservés.</p>}
            {data && !isLoading && filteredLocations.length === 0 && <p className="ui-empty-state">Aucun emplacement ne correspond à cette sélection. Vérifiez le site, la zone et les filtres.</p>}
            {data && activeTarget?.palletCode && !targetLocation && !error &&
              <p className="form-message error" role="alert">La palette {activeTarget.palletCode} est absente du secteur affiché. Vérifiez sa position dans le stock.</p>}
            {data && activeTarget && !activeTarget.palletCode && !targetLocation && (!targetRackKey || !filteredLocations.some(location => getRackKey(location) === targetRackKey)) &&
              <p className="form-message error" role="alert">L'adresse ciblée est introuvable dans ce site et cette zone. Vérifiez l'adresse complète.</p>}
          </div>
          {!isEmbedded && statistics}
          {!isEmbedded && (
            <section className="summary-panel rack-map-legend" aria-labelledby="rack-map-legend-title">
              <p className="summary-kicker" id="rack-map-legend-title">
                Légende
              </p>
              <div className="legend-list">
                {rackMapLegendItems.map((item) => (
                  <div key={item.key} className="legend-item">
                    <span className="legend-swatch" style={{ backgroundColor: item.color }} aria-hidden="true" />
                    <span>{item.label}</span>
                  </div>
                ))}
                <div className="legend-item">
                  <span
                    className="legend-swatch"
                    style={{ backgroundColor: "#64748b", opacity: 0.55 }}
                    aria-hidden="true"
                  />
                  <span>Palette hors filtre — emplacement occupé</span>
                </div>
              </div>
            </section>
          )}
        </section>

        <aside className="rack-map-side-panel" aria-label={isEmbedded ? "Detail carte apercu" : "Legende et detail carte"}>
          {!isEmbedded && accessControls}

          <RackMapDetailsPanel
            location={selectedLocation}
            rackSummary={selectedRackSummary}
            palletIsOutsideFilter={selectedLocation !== null && mutedPalletLocationIds.has(selectedLocation.id)}
          />
        </aside>
      </div>
    </>
  );

  if (isEmbedded) {
    return (
      <section className="rack-map-workspace rack-map-workspace-embedded" aria-label="Apercu carte racks 3D">
        {rackMapContent}
        <RackAccessibility2DDialog
          open={accessibility2DTargetLocationCode !== null}
          locations={data?.locations ?? filteredLocations}
          targetLocationCode={accessibility2DTargetLocationCode}
          onClose={() => setAccessibility2DTargetLocationCode(null)}
        />
      </section>
    );
  }

  return (
    <section className="workspace rack-map-workspace map-explorer" aria-labelledby="rack-map-title">
      {rackMapContent}
      <RackAccessibility2DDialog
        open={accessibility2DTargetLocationCode !== null}
        locations={data?.locations ?? filteredLocations}
        targetLocationCode={accessibility2DTargetLocationCode}
        onClose={() => setAccessibility2DTargetLocationCode(null)}
      />
    </section>
  );
}

function buildInitialFilters(target: RackMapTarget | null): RackMapFilters {
  if (!target) {
    return { ...initialFilters };
  }

  return {
    q: readTargetQuery(target),
    aisle: target.aisle ?? "",
    productId: "",
  familyId: "",
    formatId: "",
    storageCategoryId: "",
    palletSupportId: "",
    palletCharacteristicIds: [],
    lotNumber: "",
    dlcFrom: "",
    dlcTo: "",
    grossWeightMinKg: "",
    grossWeightMaxKg: "",
    netWeightMinKg: "",
    netWeightMaxKg: "",
    heightMinMm: "",
    heightMaxMm: "",
    isMixed: "",
  };
}

function buildRackMapQuery(filters: RackMapFilters, target: RackMapTarget | null, context: RackMapContext): RackMapQueryDto {
  const query: RackMapQueryDto = { siteCode: context.siteCode, zoneCode: context.zoneCode };
  const identity = target ? readTargetRackIdentity(target) : null;

  if (identity) {
    query.siteCode = identity.siteCode;
    query.zoneCode = identity.zoneCode;
    query.aisle = identity.aisle;
    query.bay = identity.bay;
    return query;
  }

  if (filters.aisle) {
    query.aisle = filters.aisle;
  }
  if (filters.sector && filters.sector > 1) query.sector = filters.sector;

  return query;
}

function MetricTile({ label, value }: { readonly label: string; readonly value: string }): ReactElement {
  return (
    <div className="rack-map-metric">
      <span>{label}</span>
      <strong>{value}</strong>
    </div>
  );
}

interface RackMapSceneModel {
  locations: RackMapLocation[];
  matchingPalletLocationIds: ReadonlySet<string>;
  mutedPalletLocationIds: ReadonlySet<string>;
  hasPalletFilter: boolean;
}

function buildRackMapSceneModel(
  locations: RackMapLocation[],
  filters: RackMapFilters,
  activeTarget: RackMapTarget | null,
  ignorePalletFilters: boolean,
): RackMapSceneModel {
  const query = ignorePalletFilters ? "" : normalizeSearchTerm(filters.q.trim());
  const targetRackKey = activeTarget ? readTargetRackKey(activeTarget) : null;
  const storageCategoryId = ignorePalletFilters ? null : filters.storageCategoryId || null;
  // Je selectionne des racks entiers : une categorie peut partager un rack sans restriction avec d'autres palettes.
  // Les places libres et les bloqueurs restent visibles, quel que soit leur propre contenu.
  const categoryRackKeys = storageCategoryId
    ? new Set(locations.filter((location) => locationMatchesStorageCategoryStructure(location, storageCategoryId)).map(getRackKey))
    : null;
  const storageCategoryIdLocations = categoryRackKeys
    ? locations.filter((location) => categoryRackKeys.has(getRackKey(location)))
    : locations;
  const queryMatchedRackKeys = query ? buildQueryMatchedRackKeys(storageCategoryIdLocations, query, targetRackKey) : null;
  const sceneLocations = queryMatchedRackKeys
    ? storageCategoryIdLocations.filter((location) => queryMatchedRackKeys.has(getRackKey(location)))
    : storageCategoryIdLocations;
  const hasPalletFilter = !ignorePalletFilters && hasVisiblePalletFilter(filters, query);
  const lot = normalizeSearchTerm(filters.lotNumber.trim());
  const matchingPalletLocationIds = new Set<string>();
  const mutedPalletLocationIds = new Set<string>();

  for (const location of sceneLocations) {
    if (!location.pallet) {
      continue;
    }

    if (ignorePalletFilters || locationMatchesVisiblePalletFilters(location, filters, query, lot, targetRackKey)) {
      matchingPalletLocationIds.add(location.id);
      continue;
    }

    if (hasPalletFilter) {
      mutedPalletLocationIds.add(location.id);
    }
  }

  return {
    locations: sceneLocations,
    matchingPalletLocationIds,
    mutedPalletLocationIds,
    hasPalletFilter,
  };
}

function buildQueryMatchedRackKeys(
  locations: RackMapLocation[],
  query: string,
  targetRackKey: string | null,
): Set<string> {
  const rackKeys = new Set<string>();

  for (const location of locations) {
    if (locationMatchesQuery(location, query) || (targetRackKey !== null && getRackKey(location) === targetRackKey)) {
      rackKeys.add(getRackKey(location));
    }
  }

  return rackKeys;
}

function hasVisiblePalletFilter(filters: RackMapFilters, query: string): boolean {
  return Boolean(
    query ||
      filters.productId ||
      filters.familyId ||
      filters.formatId ||
      filters.storageCategoryId ||
      filters.palletSupportId ||
      filters.palletCharacteristicIds.length > 0 ||
      filters.lotNumber.trim() ||
      filters.dlcFrom ||
      filters.dlcTo ||
      filters.grossWeightMinKg.trim() ||
      filters.grossWeightMaxKg.trim() ||
      filters.netWeightMinKg.trim() ||
      filters.netWeightMaxKg.trim() ||
      filters.heightMinMm.trim() ||
      filters.heightMaxMm.trim() ||
      filters.isMixed,
  );
}

function locationMatchesStorageCategoryStructure(location: RackMapLocation, storageCategoryId: string): boolean {
  return location.storageCategoryId === storageCategoryId || location.pallet?.storageCategoryId === storageCategoryId;
}

function locationMatchesVisiblePalletFilters(
  location: RackMapLocation,
  filters: RackMapFilters,
  query: string,
  lot: string,
  targetRackKey: string | null,
): boolean {
  const pallet = location.pallet;

  if (!pallet) {
    return false;
  }

  if (filters.storageCategoryId && pallet.storageCategoryId !== filters.storageCategoryId) {
    return false;
  }

  if (filters.palletSupportId && pallet.palletSupportId !== filters.palletSupportId) {
    return false;
  }

  if (filters.palletCharacteristicIds.length > 0 && !palletMatchesCharacteristics(pallet, filters.palletCharacteristicIds)) {
    return false;
  }

  if (!matchesOptionalDecimalRange(pallet.grossWeightKg, filters.grossWeightMinKg, filters.grossWeightMaxKg)) {
    return false;
  }

  if (!matchesOptionalDecimalRange(pallet.netWeightKg, filters.netWeightMinKg, filters.netWeightMaxKg)) {
    return false;
  }

  if (!matchesOptionalNumberRange(pallet.heightMm, filters.heightMinMm, filters.heightMaxMm)) {
    return false;
  }

  if (filters.isMixed && pallet.isMixed !== (filters.isMixed === "true")) {
    return false;
  }

  // Le code de la palette ou du rack désigne tout le support. Les critères de
  // contenu, eux, doivent concerner un seul article même sur une palette mixte.
  const wholePallet = !query || (targetRackKey !== null && getRackKey(location) === targetRackKey)
    || locationMatchesMetadata(location, query);
  if (wholePallet && !filters.productId && !filters.familyId && !filters.formatId && !lot && !filters.dlcFrom && !filters.dlcTo) {
    return true;
  }
  return pallet.items.some(item =>
    (!filters.productId || item.productId === filters.productId) &&
    (!filters.familyId || item.familyId === filters.familyId) &&
    (!filters.formatId || item.formatId === filters.formatId) &&
    (!lot || (item.batchLotNumber && normalizeSearchTerm(item.batchLotNumber).includes(lot))) &&
    (!filters.dlcFrom || (item.dlc && item.dlc >= filters.dlcFrom)) &&
    (!filters.dlcTo || (item.dlc && item.dlc <= filters.dlcTo)) &&
    (wholePallet || itemMatchesQuery(item, query))
  );
}

function palletMatchesCharacteristics(
  pallet: NonNullable<RackMapLocation["pallet"]>,
  selectedCharacteristicIds: readonly string[],
): boolean {
  const palletCharacteristicIds = new Set(pallet.palletCharacteristics.map((characteristic) => characteristic.id));

  return selectedCharacteristicIds.every((characteristicId) => palletCharacteristicIds.has(characteristicId));
}

function matchesOptionalDecimalRange(value: string | null, minValue: string, maxValue: string): boolean {
  const min = minValue.trim();
  const max = maxValue.trim();

  if (!min && !max) {
    return true;
  }

  if (value === null) {
    return false;
  }

  const numericValue = Number(value);

  return (!min || numericValue >= Number(min)) && (!max || numericValue <= Number(max));
}

function matchesOptionalNumberRange(value: number | null, minValue: string, maxValue: string): boolean {
  const min = minValue.trim();
  const max = maxValue.trim();

  if (!min && !max) {
    return true;
  }

  if (value === null) {
    return false;
  }

  return (!min || value >= Number(min)) && (!max || value <= Number(max));
}

function findFirstMatchingPalletLocation(
  locations: RackMapLocation[],
  matchingPalletLocationIds: ReadonlySet<string>,
): RackMapLocation | null {
  return locations.find((location) => matchingPalletLocationIds.has(location.id)) ?? null;
}

function shouldKeepSelectedLocation(locationId: string, locations: RackMapLocation[]): boolean {
  return locations.some((location) => location.id === locationId);
}

interface RackMapRackSummary {
  rackKey: string;
  label: string;
  totalLocations: number;
  occupiedLocations: number;
  palletCount: number;
  matchingPalletCount: number;
  pallets: RackMapRackPalletSummary[];
}

interface RackMapRackPalletSummary {
  locationCode: string;
  positionLabel: string;
  palletCode: string;
  productLabel: string;
  formatLabel: string;
  storageCategoryIdLabel: string;
  palletCharacteristicLabel: string;
  isOutsideFilter: boolean;
}

function RackMapDetailsPanel({
  location,
  rackSummary,
  palletIsOutsideFilter,
}: {
  readonly location: RackMapLocation | null;
  readonly rackSummary: RackMapRackSummary | null;
  readonly palletIsOutsideFilter: boolean;
}): ReactElement {
  if (!location && rackSummary) {
    return (
      <section className="summary-panel rack-map-detail" aria-label="Detail rack carte">
        <p className="summary-kicker">Détail du rack</p>
        <h2>Rack {rackSummary.label}</h2>
        <dl>
          <div>
            <dt>Emplacements</dt>
            <dd>{rackSummary.totalLocations}</dd>
          </div>
          <div>
            <dt>Occupés</dt>
            <dd>{rackSummary.occupiedLocations}</dd>
          </div>
          <div>
            <dt>Palettes</dt>
            <dd>{rackSummary.palletCount}</dd>
          </div>
          <div>
            <dt>Correspondances filtre</dt>
            <dd>{rackSummary.matchingPalletCount}</dd>
          </div>
        </dl>

        {rackSummary.palletCount > 0 ? (
          <ul className="rack-map-pallet-list" aria-label={`Palettes du rack ${rackSummary.label}`}>
            {rackSummary.pallets.map((pallet) => (
              <li
                key={`${rackSummary.rackKey}-${pallet.palletCode}-${pallet.locationCode}`}
                className={pallet.isOutsideFilter ? "is-out-of-filter" : ""}
              >
                <strong>{pallet.palletCode}</strong>
                <span>
                  {pallet.positionLabel} - {pallet.formatLabel}
                </span>
                <small>
                  {pallet.productLabel} - {pallet.storageCategoryIdLabel} - {pallet.palletCharacteristicLabel}
                  {pallet.isOutsideFilter ? " - hors filtre" : ""}
                </small>
              </li>
            ))}
          </ul>
        ) : (
          <p className="stock-detail-empty">Aucune palette dans ce rack.</p>
        )}
      </section>
    );
  }

  if (!location) {
    return (
      <section className="summary-panel rack-map-detail" aria-label="Detail emplacement carte">
        <p className="summary-kicker">Détail</p>
        <h2>Aucun emplacement</h2>
        <p className="stock-detail-empty">Sélectionnez un emplacement ou une palette sur la carte 3D.</p>
      </section>
    );
  }

  return (
    <section className="summary-panel rack-map-detail" aria-label="Detail emplacement carte">
      <p className="summary-kicker">Détail de l’emplacement</p>
      <h2>{location.code}</h2>
      <dl>
        <div>
          <dt>Position</dt>
          <dd>Rack {location.aisle}{location.bay.toString().padStart(2, "0")} · {formatLocationLevel(location)} · P{location.depth.toString().padStart(2, "0")}</dd>
        </div>
        <div>
          <dt>État de l’emplacement</dt>
          <dd><span className="map-state" data-state={location.status}>{formatLocationStatus(location.status)}</span></dd>
        </div>
        {location.storageCategoryLabel && <div>
          <dt>Catégorie acceptée par le rack</dt>
          <dd>{location.storageCategoryLabel}</dd>
        </div>}
        <div><dt>Palette</dt><dd>{location.pallet?.code ?? "Aucune palette"}</dd></div>
        {location.pallet && palletIsOutsideFilter && <div>
          <dt>Filtre actif</dt><dd className="rack-map-out-of-filter-label">Palette présente, mais hors filtre</dd>
        </div>}
        {location.pallet && <>
          <div><dt>Produit</dt><dd>{formatPalletProduct(location)}</dd></div>
          <div><dt>Statut palette</dt><dd>{palletStatusLabels[location.pallet.status]}</dd></div>
        </>}
        <div><dt>Accessibilité</dt><dd className={isReachable(location) ? "map-accessible" : "map-blocked"}>{formatLocationAccessibility(location)}</dd></div>
      </dl>
      {location.pallet && <details className="map-logistics">
        <summary>Lot, dimensions et support</summary>
        <dl>
          <div><dt>Lot</dt><dd>{formatPalletLots(location.pallet)}</dd></div>
          <div><dt>DLC</dt><dd>{formatPalletDlcs(location.pallet)}</dd></div>
          <div><dt>Poids</dt><dd>{formatPalletWeights(location.pallet)}</dd></div>
          <div><dt>Hauteur</dt><dd>{location.pallet.heightMm ? location.pallet.heightMm + " mm" : "–"}</dd></div>
          <div><dt>Catégorie de stockage</dt><dd>{location.pallet.storageCategoryLabel ?? "–"}</dd></div>
          <div><dt>Support</dt><dd>{location.pallet.palletSupportLabel ?? "–"}</dd></div>
          <div><dt>Caractéristiques</dt><dd>{formatPalletCharacteristics(location.pallet.palletCharacteristics)}</dd></div>
        </dl>
      </details>}
    </section>
  );
}

function readSelectValue<T extends string>(event: ChangeEvent<HTMLSelectElement>): T | "" {
  return event.target.value as T | "";
}

function countRackMapActiveFilters(filters: RackMapFilters): number {
  return [
    filters.q.trim(),
    filters.aisle,
    filters.productId,
    filters.familyId,
    filters.formatId,
    filters.storageCategoryId,
    filters.palletSupportId,
    filters.palletCharacteristicIds.length > 0 ? "characteristics" : "",
    filters.lotNumber.trim(),
    filters.dlcFrom,
    filters.dlcTo,
    filters.grossWeightMinKg.trim(),
    filters.grossWeightMaxKg.trim(),
    filters.netWeightMinKg.trim(),
    filters.netWeightMaxKg.trim(),
    filters.heightMinMm.trim(),
    filters.heightMaxMm.trim(),
    filters.isMixed,
  ].filter(Boolean).length;
}

function validateRackMapFilterRanges(filters: RackMapFilters): string | null {
  const decimalError =
    validateDecimalFilter(filters.grossWeightMinKg, "poids brut minimum") ??
    validateDecimalFilter(filters.grossWeightMaxKg, "poids brut maximum") ??
    validateDecimalFilter(filters.netWeightMinKg, "poids net minimum") ??
    validateDecimalFilter(filters.netWeightMaxKg, "poids net maximum");

  if (decimalError) {
    return decimalError;
  }

  const heightError =
    validateHeightFilter(filters.heightMinMm, "hauteur minimale") ??
    validateHeightFilter(filters.heightMaxMm, "hauteur maximale");

  if (heightError) {
    return heightError;
  }

  return (
    validateOrderedNumericRange(filters.grossWeightMinKg, filters.grossWeightMaxKg, "poids brut") ??
    validateOrderedNumericRange(filters.netWeightMinKg, filters.netWeightMaxKg, "poids net") ??
    validateOrderedNumericRange(filters.heightMinMm, filters.heightMaxMm, "hauteur") ??
    validateOrderedDateRange(filters.dlcFrom, filters.dlcTo)
  );
}

function validateDecimalFilter(value: string, label: string): string | null {
  const trimmedValue = value.trim();

  if (!trimmedValue) {
    return null;
  }

  if (!/^[0-9]+(?:\.[0-9]{1,3})?$/u.test(trimmedValue)) {
    return `Impossible : le ${label} doit etre positif avec au maximum 3 decimales.`;
  }

  return null;
}

function validateHeightFilter(value: string, label: string): string | null {
  const trimmedValue = value.trim();

  if (!trimmedValue) {
    return null;
  }

  if (!/^[1-9][0-9]*$/u.test(trimmedValue)) {
    return `Impossible : la ${label} doit etre un entier positif en mm.`;
  }

  return null;
}

function validateOrderedNumericRange(minValue: string, maxValue: string, label: string): string | null {
  const min = minValue.trim();
  const max = maxValue.trim();

  if (!min || !max) {
    return null;
  }

  return Number(min) > Number(max) ? `Impossible : la plage ${label} est incoherente.` : null;
}

function validateOrderedDateRange(from: string, to: string): string | null {
  if (!from || !to) {
    return null;
  }

  return from > to ? "Impossible : la plage DLC est incoherente." : null;
}

/** Je garde les travées qui contiennent le texte recherché, y compris les cases
 * occupées hors filtre dont le cariste doit connaître la présence. */
function locationMatchesQuery(location: RackMapLocation, query: string): boolean {
  return locationMatchesMetadata(location, query) || Boolean(location.pallet?.items.some(item => itemMatchesQuery(item, query)));
}

/** Une correspondance textuelle de produit, de lot ou de date reste attachée
 * à sa ligne. Les champs résumés de la première ligne ne décrivent pas les suivantes. */
function itemMatchesQuery(item: StockPalletItemSummary, query: string): boolean {
  return [item.productReference, item.productName, item.familyLabel, item.batchLotNumber, item.dlc, item.formatLabel,
    item.unitLabel, item.netWeightKg ? `${item.netWeightKg} kg net` : undefined]
    .some(value => value && normalizeSearchTerm(value).includes(query));
}

/** Ces champs s'appliquent à l'ensemble de la palette, quel que soit le produit recherché. */
function locationMatchesMetadata(location: RackMapLocation, query: string): boolean {
  const pallet = location.pallet;
  const values = [
    location.code,
    `${location.aisle}${location.bay.toString().padStart(2, "0")}`,
    pallet?.code,
    pallet ? (pallet.storageCategoryLabel ?? "-") : undefined,
    pallet ? (pallet.palletSupportLabel ?? "-") : undefined,
    pallet ? formatPalletCharacteristics(pallet.palletCharacteristics) : undefined,
    pallet?.grossWeightKg ? `${pallet.grossWeightKg} kg brut` : undefined,
    pallet?.netWeightKg ? `${pallet.netWeightKg} kg net` : undefined,
    pallet?.heightMm ? `${pallet.heightMm} mm hauteur` : undefined,
    pallet ? (pallet.isMixed ? "palette mixte" : "palette simple") : undefined,
    ...(pallet?.palletCharacteristics.map((characteristic) => characteristic.label) ?? []),
    (location.storageCategoryLabel ?? "-"),
  ];

  return values.some((value) => value && normalizeSearchTerm(value).includes(query));
}

function findRackMapTargetLocation(locations: RackMapLocation[], target: RackMapTarget): RackMapLocation | null {
  // Lorsqu'un collègue a déplacé la palette, son ancienne case peut déjà
  // en contenir une autre. Seul le code stable permet de la retrouver.
  if (target.palletCode) {
    return locations.find((candidate) => candidate.pallet?.code === target.palletCode) ?? null;
  }

  if (target.locationCode) {
    const location = locations.find((candidate) => candidate.code === target.locationCode);

    if (location) {
      return location;
    }
  }

  return locations.find((location) => locationMatchesTargetCoordinates(location, target)) ?? null;
}

function readTargetQuery(target: RackMapTarget): string {
  if (target.palletCode) {
    return target.palletCode;
  }

  if (target.locationCode) {
    return target.locationCode;
  }

  if (target.rackCode) {
    return target.rackCode;
  }

  if (target.siteCode && target.zoneCode && target.aisle && target.bay !== undefined) {
    const siteCode = target.siteCode;
    const zoneCode = target.zoneCode;

    return `${siteCode}-${zoneCode}-${target.aisle}-${target.bay.toString().padStart(2, "0")}`;
  }

  return "";
}

function locationMatchesTargetCoordinates(location: RackMapLocation, target: RackMapTarget): boolean {
  const identity = readTargetRackIdentity(target);

  if (!identity || target.level === undefined || target.depth === undefined) {
    return false;
  }

  return (
    location.siteCode === identity.siteCode &&
    location.zoneCode === identity.zoneCode &&
    location.aisle === identity.aisle &&
    location.bay === identity.bay &&
    location.level === target.level &&
    location.depth === target.depth
  );
}

interface TargetRackIdentity {
  readonly siteCode: string;
  readonly zoneCode: string;
  readonly aisle: string;
  readonly bay: number;
}

function readTargetRackIdentity(target: RackMapTarget): TargetRackIdentity | null {
  for (const code of [target.rackCode, target.locationCode]) {
    if (!code) {
      continue;
    }

    const parsed = parseScannedCode(code).parsedCode;

    if (parsed?.kind === "RACK" || parsed?.kind === "LOCATION") {
      return {
        siteCode: parsed.siteCode,
        zoneCode: parsed.zoneCode,
        aisle: parsed.aisle,
        bay: parsed.bay,
      };
    }
  }

  if (!target.siteCode || !target.zoneCode || !target.aisle || target.bay === undefined) {
    return null;
  }

  return {
    siteCode: target.siteCode,
    zoneCode: target.zoneCode,
    aisle: target.aisle,
    bay: target.bay,
  };
}

function readTargetRackKey(target: RackMapTarget): string | null {
  const identity = readTargetRackIdentity(target);

  return identity ? buildRackKey(identity) : null;
}

function buildVisibleStats(
  locations: RackMapLocation[],
  visiblePalletLocationIds: ReadonlySet<string>,
): {
  totalLocations: number;
  occupiedLocations: number;
  blockedLocations: number;
  palletCount: number;
} {
  return {
    totalLocations: locations.length,
    occupiedLocations: locations.filter((location) => location.pallet).length,
    blockedLocations: locations.filter((location) =>
      ["BLOCKED", "MAINTENANCE", "DISABLED"].includes(location.status)
      || ["BLOCKED", "MAINTENANCE", "DISABLED"].includes(location.rackStatus),
    ).length,
    palletCount: visiblePalletLocationIds.size,
  };
}

function buildRackSummary(
  locations: RackMapLocation[],
  rackKey: string,
  matchingPalletLocationIds: ReadonlySet<string>,
): RackMapRackSummary | null {
  const rackLocations = locations
    .filter((location) => getRackKey(location) === rackKey)
    .sort((left, right) => left.level - right.level || left.depth - right.depth);
  const firstLocation = rackLocations[0];

  if (!firstLocation) {
    return null;
  }

  const pallets = rackLocations
    .filter(
      (
        location,
      ): location is RackMapLocation & {
        pallet: NonNullable<RackMapLocation["pallet"]>;
      } => location.pallet !== null,
    )
    .map((location) => ({
      locationCode: location.code,
      positionLabel: `${formatLocationLevel(location)} P${location.depth.toString().padStart(2, "0")}`,
      palletCode: location.pallet.code,
      productLabel: formatRackPalletProduct(location.pallet),
      formatLabel:
        location.pallet.items.length > 1 ? `${location.pallet.items.length} lignes` : formatRackPalletFormat(location.pallet),
      storageCategoryIdLabel: (location.pallet.storageCategoryLabel ?? "-"),
      palletCharacteristicLabel: formatPalletCharacteristics(location.pallet.palletCharacteristics),
      isOutsideFilter: !matchingPalletLocationIds.has(location.id),
    }));

  return {
    rackKey,
    label: getRackLabel(firstLocation),
    totalLocations: rackLocations.length,
    occupiedLocations: pallets.length,
    palletCount: pallets.length,
    matchingPalletCount: pallets.filter((pallet) => !pallet.isOutsideFilter).length,
    pallets,
  };
}

function formatLocationLevel(location: Pick<RackMapLocation, "level" | "isGroundLevel">): string {
  return location.isGroundLevel ? "Sol" : `N${location.level}`;
}

function formatPalletProduct(location: RackMapLocation): string {
  const pallet = location.pallet;

  if (!pallet) {
    return "-";
  }

  if (pallet.items.length > 1) {
    return `Palette mixte - ${pallet.items.length} lignes`;
  }

  return `${pallet.productName ?? pallet.productReference ?? "Produit non renseigne"} - ${
    pallet.formatId ? (pallet.formatLabel ?? "-") : "Sans format"
  }`;
}

function formatPalletLots(pallet: NonNullable<RackMapLocation["pallet"]>): string {
  if (pallet.items.length > 1) {
    return pallet.items.map((item) => item.batchLotNumber ?? "-").join(" / ");
  }

  return pallet.batchLotNumber ?? pallet.items[0]?.batchLotNumber ?? "-";
}

function formatPalletDlcs(pallet: NonNullable<RackMapLocation["pallet"]>): string {
  const dlcValues = [
    ...new Set((pallet.items.length > 1 ? pallet.items.map((item) => item.dlc) : [pallet.dlc ?? pallet.items[0]?.dlc]).filter(Boolean)),
  ];

  return dlcValues.length > 0 ? dlcValues.join(" / ") : "-";
}

function formatPalletWeights(pallet: NonNullable<RackMapLocation["pallet"]>): string {
  const grossWeight = pallet.grossWeightKg ?? "-";
  const netWeight = pallet.netWeightKg ?? "-";

  return `${grossWeight} kg brut / ${netWeight} kg net`;
}

function formatRackPalletProduct(pallet: NonNullable<RackMapLocation["pallet"]>): string {
  if (pallet.items.length > 1) {
    return "Palette mixte";
  }

  return pallet.productName ?? pallet.productReference ?? "Produit non renseigne";
}

function formatRackPalletFormat(pallet: NonNullable<RackMapLocation["pallet"]>): string {
  return pallet.formatId ? (pallet.formatLabel ?? "-") : "Sans format";
}

function normalizeSearchTerm(value: string): string {
  return value
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/gu, "");
}
