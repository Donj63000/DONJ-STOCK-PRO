/**
 * Je rapproche la recherche, la position et la fiche de la palette.
 * La consultation ne déplace aucun stock. Seul l'écran de mouvement peut
 * demander une confirmation après relecture de la palette par le serveur.
 */
import { formatMeasure, formatWeights as describeWeights } from "./formatMeasure";
import { CatalogueEntrySelector } from "./CatalogueEntrySelector";
import { ProductSelector } from "./ProductSelector";
import { Boxes, Map as MapIcon, MoveRight, PackageSearch, RefreshCw, RotateCcw, Search, SlidersHorizontal, Wifi, WifiOff } from "lucide-react";
import "./styles/operations.css";
import type { ChangeEvent, MouseEvent, ReactElement, SyntheticEvent } from "react";
import { useEffect, useMemo, useRef, useState } from "react";
import type {
  ListPalletsQuery,
  ListPalletsResponse,
  PalletStatusDto,
  RackEditorSummary,
  StockPalletSummary,
  PalletCharacteristicReferenceDto,
} from "@rack-stock-pro/contracts";
import { listPallets, listRacks } from "./apiClient";
import {
  movementTypeLabels, qualityLabels,
  formatPalletCharacteristics,
  palletStatusLabels,
} from "./productLabels";
import { PalletCharacteristicSelector } from "./PalletCharacteristicSelector";
import { buildRackMapTargetFromPallet } from "./rackMapTarget";
import type { RackMapTarget } from "./RackMapView";
import type { UiCapabilities } from "./uiCapabilities";
import { LocationAddress } from "./LocationAddress";
import { OperationScopeFields, useOperationSites } from "./operationScope";
import type { OperationScopeInput } from "@rack-stock-pro/contracts";
import { readStockViewContext, saveStockViewContext } from "./stockViewContext";
import { PalletReclassificationPanel } from "./PalletReclassificationPanel";
import { BatchQualityPanel } from "./BatchQualityPanel";

interface StockFilters {
  q: string;
  status: "" | PalletStatusDto;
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
  aisle: string;
}

const palletStatuses: PalletStatusDto[] = [
  "CREATED",
  "IN_STOCK",
  "IN_TRANSIT",
  "RESERVED",
  "PICKING",
  "LOADED",
  "SHIPPED",
  "BLOCKED",
  "QUARANTINE",
  "DAMAGED",
  "MISSING",
];

const initialFilters: StockFilters = {
  q: "",
  status: "",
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
  aisle: "",
};

const stockPageSize = 20;

interface StockViewProps {
  contextScope?: string | undefined;
  onViewRackMap: (target: RackMapTarget) => void;
  onMovePallet: (palletCode: string) => void;
  capabilities?: Partial<UiCapabilities>;
  onCreatePallet?: () => void;
}

/** Le navigateur accepte tout type de donnée dans son historique. Seul un
 * marqueur explicite peut rouvrir le détail d'une palette sur le téléphone. */
function isStockDetail(): boolean {
  const state: unknown = window.history.state;
  return !!state && typeof state === "object" && "stockDetail" in state && state.stockDetail === true;
}

export function StockView({ onViewRackMap, onMovePallet, capabilities = {}, onCreatePallet, contextScope }: StockViewProps): ReactElement {
  const [initialContext] = useState(() => readStockViewContext<{ filters: StockFilters; page: number; scope: OperationScopeInput; selectedId: string | null; scrollY: number }>(contextScope));
  const sites = useOperationSites();
  const [scope, setScope] = useState<OperationScopeInput>(initialContext?.scope ?? {});
  const [filters, setFilters] = useState<StockFilters>(initialContext?.filters ?? initialFilters);
  const [page, setPage] = useState(initialContext?.page ?? 1);
  const [data, setData] = useState<ListPalletsResponse | null>(null);
  const [selectedPalletId, setSelectedPalletId] = useState<string | null>(initialContext?.selectedId ?? null);
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [refreshVersion, setRefreshVersion] = useState(0);
  const [lastReadAt, setLastReadAt] = useState<Date | null>(null);
  const [online, setOnline] = useState(navigator.onLine);
  const lastAutomaticRefresh = useRef(0);
  const restoreScroll = useRef(initialContext?.scrollY ?? 0);
  const catalogueFilterLabels = useRef<Record<string, string>>({});
  const [selectedCharacteristics, setSelectedCharacteristics] = useState<PalletCharacteristicReferenceDto[]>([]);
  const [rackOptions, setRackOptions] = useState<RackEditorSummary[]>([]);
  const [isMobile, setIsMobile] = useState(() => window.matchMedia?.("(max-width: 760px)").matches ?? false);
  const [mobileDetailOpen, setMobileDetailOpen] = useState(() => isMobile && !!initialContext?.selectedId && isStockDetail());
  const lastMobileId = useRef<string | null>(initialContext?.selectedId ?? null);
  const listOffset = useRef(0);
  const detailContainerRef = useRef<HTMLDivElement | null>(null);
  const selectedRowRef = useRef<HTMLButtonElement | null>(null);
  const debouncedSearch = useDebouncedValue(filters.q.trim(), 300);
  const aisleOptions = useMemo(() => buildAisleOptions(rackOptions, data?.items ?? []), [data?.items, rackOptions]);
  const activeFilterCount = useMemo(() => countActiveFilters(filters), [filters]);
  const hasActiveFilters = activeFilterCount > 0;
  const filterValidationError = useMemo(() => validatePalletFilterRanges(filters), [filters]);
  const advancedFilterCount = activeFilterCount - (filters.q.trim() ? 1 : 0) - (filters.status ? 1 : 0);
  const activeFilterSummaries = buildActiveFilterSummaries(filters, catalogueFilterLabels.current, selectedCharacteristics);

  // Les filtres survivent au passage par la carte ; aucune réponse serveur n'est conservée comme vérité.
  useEffect(() => {
    const save = (): void => saveStockViewContext(contextScope, { filters, page, scope, selectedId: selectedPalletId, scrollY: window.scrollY });
    save(); window.addEventListener("scroll", save, { passive: true });
    return () => { save(); window.removeEventListener("scroll", save); };
  }, [contextScope, filters, page, scope, selectedPalletId]);

  // Je relis au retour, à la reconnexion et au plus toutes les 30 secondes lorsque cette vue est visible.
  useEffect(() => {
    const refresh = (): void => {
      setOnline(navigator.onLine);
      if (!navigator.onLine || document.visibilityState === "hidden" || Date.now() - lastAutomaticRefresh.current < 5000) return;
      lastAutomaticRefresh.current = Date.now(); setRefreshVersion(value => value + 1);
    };
    const offline = (): void => setOnline(false);
    const timer = window.setInterval(refresh, 30000);
    window.addEventListener("focus", refresh); window.addEventListener("online", refresh); window.addEventListener("offline", offline);
    window.addEventListener("rackpro:stock-changed", refresh); document.addEventListener("visibilitychange", refresh);
    return () => { clearInterval(timer); window.removeEventListener("focus", refresh); window.removeEventListener("online", refresh);
      window.removeEventListener("offline", offline); window.removeEventListener("rackpro:stock-changed", refresh); document.removeEventListener("visibilitychange", refresh); };
  }, []);

  // Sur un petit écran je laisse l'opérateur ouvrir la fiche, au lieu de choisir une palette à sa place.
  useEffect(() => {
    const media = window.matchMedia?.("(max-width: 760px)");
    if (!media) return;
    const update = (): void => setIsMobile(media.matches);
    media.addEventListener("change", update);
    return () => media.removeEventListener("change", update);
  }, []);

  // L'historique ne contient ni code palette ni filtre. Le bouton du téléphone
  // ferme d'abord la fiche et restitue la ligne de la liste à sa place.
  useEffect(() => {
    const onHistory = (): void => {
      if (!isMobile || new URL(window.location.href).searchParams.get("view") !== "stock") return;
      const show = isStockDetail() && !!lastMobileId.current
        && !!data?.items.some(item => item.id === lastMobileId.current);
      setMobileDetailOpen(show);
      setSelectedPalletId(show ? lastMobileId.current : null);
      if (!show && listOffset.current > 0) {
        const offset = listOffset.current;
        window.requestAnimationFrame(() => { if (selectedRowRef.current?.isConnected) window.scrollTo(0, offset); });
      }
    };
    window.addEventListener("popstate", onHistory);
    return () => window.removeEventListener("popstate", onHistory);
  }, [isMobile, data]);

  function openStockDetail(row: HTMLButtonElement, id: string): void {
    selectedRowRef.current = row;
    if (isMobile) {
      lastMobileId.current = id;
      listOffset.current = window.scrollY;
      if (!isStockDetail() && new URL(window.location.href).searchParams.get("view") === "stock") {
        window.history.pushState({ rackProView: "stock", stockDetail: true }, "", window.location.href);
      }
    }
    setSelectedPalletId(id);
    setMobileDetailOpen(true);
  }

  function returnToStockList(): void {
    if (isMobile && isStockDetail()) {
      window.history.back();
      return;
    }
    setMobileDetailOpen(false);
    if (isMobile) setSelectedPalletId(null);
  }

  const query = useMemo<ListPalletsQuery | null>(
    () => {
      if (filterValidationError) {
        return null;
      }

      return {
      ...scope,
      scopeMode: scope.siteId ? "SITE" : "ALL_SITES",
      ...(debouncedSearch ? { q: debouncedSearch } : {}),
      ...(filters.status ? { status: filters.status } : {}),
      ...(filters.productId ? { productId: filters.productId } : {}),
      ...(filters.familyId ? { familyId: filters.familyId } : {}),
      ...(filters.formatId ? { formatId: filters.formatId } : {}),
      ...(filters.storageCategoryId ? { storageCategoryId: filters.storageCategoryId } : {}),
      ...(filters.palletSupportId ? { palletSupportId: filters.palletSupportId } : {}),
      ...(filters.palletCharacteristicIds.length > 0 ? { palletCharacteristicIds: filters.palletCharacteristicIds } : {}),
      ...(filters.lotNumber.trim() ? { lotNumber: filters.lotNumber.trim() } : {}),
      ...(filters.dlcFrom ? { dlcFrom: filters.dlcFrom } : {}),
      ...(filters.dlcTo ? { dlcTo: filters.dlcTo } : {}),
      ...(filters.grossWeightMinKg.trim() ? { grossWeightMinKg: filters.grossWeightMinKg.trim() } : {}),
      ...(filters.grossWeightMaxKg.trim() ? { grossWeightMaxKg: filters.grossWeightMaxKg.trim() } : {}),
      ...(filters.netWeightMinKg.trim() ? { netWeightMinKg: filters.netWeightMinKg.trim() } : {}),
      ...(filters.netWeightMaxKg.trim() ? { netWeightMaxKg: filters.netWeightMaxKg.trim() } : {}),
      ...(filters.heightMinMm.trim() ? { heightMinMm: Number(filters.heightMinMm.trim()) } : {}),
      ...(filters.heightMaxMm.trim() ? { heightMaxMm: Number(filters.heightMaxMm.trim()) } : {}),
      ...(filters.isMixed ? { isMixed: filters.isMixed === "true" } : {}),
      ...(filters.aisle ? { aisle: filters.aisle } : {}),
      page,
      pageSize: stockPageSize,
      };
    },
    [
      debouncedSearch,
      scope,
      filters.aisle,
      filters.dlcFrom,
      filters.dlcTo,
      filters.formatId,
      filters.productId,
      filters.familyId,
      filters.grossWeightMaxKg,
      filters.grossWeightMinKg,
      filters.heightMaxMm,
      filters.heightMinMm,
      filters.isMixed,
      filters.lotNumber,
      filters.netWeightMaxKg,
      filters.netWeightMinKg,
      filters.palletCharacteristicIds,
      filters.palletSupportId,
      filters.storageCategoryId,
      filters.status,
      filterValidationError,
      page,
    ],
  );

  useEffect(() => {
    let isCurrentRequest = true;

    async function loadStock(): Promise<void> {
      if (query === null) {
        setIsLoading(false);
        setError(filterValidationError);
        return;
      }

      setIsLoading(true);
      setError(null);

      try {
        const response = await listPallets(query);

        if (!isCurrentRequest) {
          return;
        }

        setData(response);
        setLastReadAt(new Date());
        if (restoreScroll.current > 0) { window.scrollTo(0, restoreScroll.current); restoreScroll.current = 0; }
        setSelectedPalletId((currentId) => {
          if (currentId && response.items.some((item) => item.id === currentId)) {
            return currentId;
          }

          return isMobile ? null : response.items[0]?.id ?? null;
        });
      } catch (fetchError) {
        if (!isCurrentRequest) {
          return;
        }

        // Je garde la dernière fiche et les critères : une panne de lecture ne doit pas effacer le travail de recherche.
        setError(fetchError instanceof Error ? fetchError.message : "Impossible : l'API est indisponible.");
      } finally {
        if (isCurrentRequest) {
          setIsLoading(false);
        }
      }
    }

    void loadStock();

    return () => {
      isCurrentRequest = false;
    };
  }, [filterValidationError, query, isMobile, refreshVersion]);

  useEffect(() => {
    if (selectedPalletId === null) setMobileDetailOpen(false);
  }, [selectedPalletId]);

  // Sur mobile, je place la lecture sur la fiche ouverte puis rends le focus à sa ligne au retour.
  useEffect(() => {
    if (!isMobile) return;
    if (mobileDetailOpen) detailContainerRef.current?.querySelector<HTMLElement>("h2")?.focus();
    else selectedRowRef.current?.focus();
  }, [isMobile, mobileDetailOpen, selectedPalletId]);

  useEffect(() => {
    let isCurrent = true;

    async function loadRackOptions(): Promise<void> {
      try {
        const response = await listRacks();

        if (isCurrent) {
          setRackOptions(response.racks);
        }
      } catch {
        if (isCurrent) {
          setRackOptions([]);
        }
      }
    }

    void loadRackOptions();

    return () => {
      isCurrent = false;
    };
  }, []);

  const selectedPallet = useMemo(
    () => data?.items.find((item) => item.id === selectedPalletId) ?? null,
    [data?.items, selectedPalletId],
  );
  const hasNextPage = data ? page * data.pageSize < data.total : false;
  const pageCount = data ? Math.max(1, Math.ceil(data.total / data.pageSize)) : 1;
  const displayedRange = data ? formatDisplayedRange(data) : "Chargement du stock";

  function updateFilter<Key extends keyof StockFilters>(key: Key, value: StockFilters[Key]): void {
    setFilters((currentFilters) => ({ ...currentFilters, [key]: value }));
    setPage(1);
  }

  function resetFilters(): void {
    setFilters(initialFilters);
    setPage(1);
  }

  /** Je relis la même page sans reconstruire les filtres ni changer la palette choisie. */
  function refreshStock(): void {
    setRefreshVersion(current => current + 1);
  }

  /** Je retire un seul critère ; false, zéro et les autres valeurs restent dans leur champ d'origine. */
  function removeFilter(key: keyof StockFilters): void {
    if (key === "palletCharacteristicIds") updateFilter(key, []);
    else updateFilter(key, initialFilters[key]);
  }

  /** Je retiens le texte de l'option réellement choisie, même si une recherche change ensuite sa page de catalogue. */
  function rememberCatalogueFilterLabel(event: SyntheticEvent<HTMLDivElement>): void {
    const control = event.target;
    if (!(control instanceof HTMLSelectElement) || !control.value) return;
    const key = catalogueFilterKeysByLabel[control.getAttribute("aria-label") ?? ""];
    const label = control.selectedOptions[0]?.textContent?.trim();
    if (key && label) catalogueFilterLabels.current[`${key}:${control.value}`] = label;
  }

  return (
    <section className="workspace stock-workspace ops-stock" aria-labelledby="stock-title">
      <header className="workspace-header stock-page-header">
        <div>
          <h2 id="stock-title"><Boxes size={21} aria-hidden="true"/>Palettes actives
            {data && <span className="stock-total-chip" aria-label="Nombre de palettes">{data.total.toLocaleString("fr-FR")}</span>}
          </h2>
          <p className="stock-network" role="status" data-caution={!online||!!error}>
            {online ? <Wifi size={16} aria-hidden="true"/> : <WifiOff size={16} aria-hidden="true"/>}
            {online ? "Connecté au réseau" : "Hors connexion — données potentiellement anciennes"}
            {lastReadAt ? ` · Dernière lecture du stock à ${lastReadAt.toLocaleTimeString("fr-FR")}` : " · Lecture du stock en attente."}
            {error ? " La dernière lecture a échoué. Vérifiez le stock avant d’agir." : ""}</p>
        </div>
        <div className="ui-actions stock-refresh-actions">
          <button className="secondary-button" type="button" disabled={isLoading || query === null} onClick={refreshStock}>
            <RefreshCw size={17} aria-hidden="true"/>
            <span>{isLoading ? "Actualisation…" : "Actualiser le stock"}</span>
          </button>
        </div>
      </header>

      {/* La recherche simple est commune à la liste et à la fiche. Les filtres
          avancés restent repliés et leurs valeurs actives demeurent visibles. */}
          <section className="form-panel stock-filters-panel" aria-label="Filtres stock">
            <div className="stock-filter-grid stock-quick-filters">
              <label className="field stock-filter-search">
                <span>Rechercher une palette</span>
                <span className="stock-search-control">
                  <Search size={18} aria-hidden="true"/>
                  <input
                    aria-label="Recherche stock"
                    placeholder="Code, produit, lot ou emplacement"
                    type="search"
                    value={filters.q}
                    onChange={(event) => updateFilter("q", event.target.value)}
                  />
                  {filters.q.trim() && (
                    <button
                      className="stock-search-clear"
                      type="button"
                      aria-label="Effacer la recherche stock"
                      onClick={() => updateFilter("q", "")}
                    >
                      ×
                    </button>
                  )}
                </span>
              </label>

              <label className="field">
                <span>Statut</span>
                <select
                  aria-label="Filtre statut"
                  value={filters.status}
                  onChange={(event) => updateFilter("status", readSelectValue(event))}
                >
                  <option value="">Tous</option>
                  {palletStatuses.map((status) => (
                    <option key={status} value={status}>
                      {palletStatusLabels[status]}
                    </option>
                  ))}
                </select>
              </label>

            </div>
            <OperationScopeFields value={scope} sites={sites} allowAll onChange={next => { setScope(next); setPage(1); setSelectedPalletId(null); }} />
            {activeFilterSummaries.length > 0 && <div className="stock-active-filters" aria-label="Filtres de stock actifs">
              <p>{activeFilterCount} {activeFilterCount>1?"filtres actifs":"filtre actif"}</p>
              <ul>{activeFilterSummaries.map(filter => <li key={filter.key}>
                <span>{filter.text}</span>
                <button className="ghost-button" type="button" aria-label={`Retirer le filtre ${filter.label}`} onClick={() => removeFilter(filter.key)}>×</button>
              </li>)}</ul>
            </div>}
            <div className="stock-filter-tools">
            <button className="secondary-button stock-reset-button" type="button" disabled={!hasActiveFilters} onClick={resetFilters}>
              <RotateCcw size={16} aria-hidden="true"/>Reinitialiser
            </button>
            <details className="ui-disclosure stock-advanced-filters">
              <summary><SlidersHorizontal size={17} aria-hidden="true"/>Filtres avancés{advancedFilterCount > 0 ? ` · ${advancedFilterCount} actif(s)` : ""}</summary>
              <div className="stock-filter-grid stock-advanced-filter-grid" onChangeCapture={rememberCatalogueFilterLabel}>
              <ProductSelector label="Filtre Produit" value={filters.productId} onChange={(id) => updateFilter("productId", id)} optional />
              <CatalogueEntrySelector kind="FAMILY" label="Filtre Famille" value={filters.familyId} onChange={(id) => updateFilter("familyId", id)} optional />

              <CatalogueEntrySelector kind="FORMAT" label="Filtre Format" value={filters.formatId} onChange={(id) => updateFilter("formatId", id)} optional />

              <CatalogueEntrySelector kind="STORAGE_CATEGORY" label="Filtre Catégorie de stockage" value={filters.storageCategoryId} onChange={(id) => updateFilter("storageCategoryId", id)} optional />

              <CatalogueEntrySelector kind="SUPPORT" label="Filtre Support palette" value={filters.palletSupportId} onChange={(id) => updateFilter("palletSupportId", id)} optional />

              <PalletCharacteristicSelector
                id="stock-characteristics-filter"
                label="Caracteristiques"
                selectedIds={filters.palletCharacteristicIds}
                onChange={(palletCharacteristicIds) => updateFilter("palletCharacteristicIds", palletCharacteristicIds)}
                onSelectedCharacteristicsChange={setSelectedCharacteristics}
              />

              <label className="field">
                <span>Lot</span>
                <input
                  aria-label="Filtre numero de lot"
                  placeholder="LOT-2026..."
                  value={filters.lotNumber}
                  onChange={(event) => updateFilter("lotNumber", event.target.value)}
                />
              </label>

              <label className="field">
                <span>DLC depuis</span>
                <input
                  aria-label="Filtre DLC minimale"
                  type="date"
                  value={filters.dlcFrom}
                  onChange={(event) => updateFilter("dlcFrom", event.target.value)}
                />
              </label>

              <label className="field">
                <span>DLC jusqu'a</span>
                <input
                  aria-label="Filtre DLC maximale"
                  type="date"
                  value={filters.dlcTo}
                  onChange={(event) => updateFilter("dlcTo", event.target.value)}
                />
              </label>

              <label className="field">
                <span>Poids brut min kg</span>
                <input
                  aria-label="Filtre poids brut minimum"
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
                  aria-label="Filtre poids brut maximum"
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
                  aria-label="Filtre poids net minimum"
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
                  aria-label="Filtre poids net maximum"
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
                  aria-label="Filtre hauteur minimum"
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
                  aria-label="Filtre hauteur maximum"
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
                  aria-label="Filtre palette simple ou mixte"
                  value={filters.isMixed}
                  onChange={(event) => updateFilter("isMixed", readSelectValue(event))}
                >
                  <option value="">Toutes</option>
                  <option value="false">Palette simple</option>
                  <option value="true">Palette mixte</option>
                </select>
              </label>

              <label className="field">
                <span>Rack</span>
                <select
                  aria-label="Filtre rack"
                  value={filters.aisle}
                  onChange={(event) => updateFilter("aisle", readSelectValue(event))}
                >
                  <option value="">Tous</option>
                  {aisleOptions.map((aisle) => (
                    <option key={aisle} value={aisle}>
                      Rack {aisle}
                    </option>
                  ))}
                </select>
              </label>
            </div>
            </details>
            </div>
          </section>

      <div className={`stock-layout stock-consult-layout ${mobileDetailOpen ? "stock-mobile-detail-open" : ""}`}>
        <section className="stock-main" aria-label="Liste du stock">
          {error && (
            <div className="form-message error stock-error-message" role="alert">
              <p>{error}</p>
              <button className="secondary-button" type="button" disabled={isLoading || query === null} onClick={refreshStock}>Réessayer la consultation</button>
            </div>
          )}

          <section className="stock-results-panel" aria-live="polite" aria-label="Resultats stock">
            <div className="stock-results-toolbar">
              <div>
                <h2>{data ? `Résultats · ${displayedRange}` : "Chargement initial"}</h2>
                {data && data.items.length>0 && <span>Sélectionnez une palette pour ouvrir sa fiche.</span>}
              </div>
              <span className="stock-readonly-badge">Lecture seule</span>
            </div>

            {isLoading && <StockLoadingState />}

            {!isLoading && !error && data?.items.length === 0 && (
              <div className="ui-empty-state stock-state stock-empty-state">
                <h3>{hasActiveFilters ? "Aucune palette trouvée" : "Votre stock est vide"}</h3>
                <p>{hasActiveFilters ? "Aucune palette ne correspond à ces critères. Retirez un filtre ou effacez la recherche."
                  : "Aucune palette n'est encore enregistrée. Préparez vos catalogues et vos racks avant d'ajouter votre première palette."}</p>
                {hasActiveFilters && <button className="secondary-button ui-button" type="button" onClick={resetFilters}>Effacer les filtres</button>}
                {!hasActiveFilters && capabilities.canCreatePallet && onCreatePallet && <button className="primary-button ui-button" type="button" onClick={onCreatePallet}>Ajouter ma première palette</button>}
              </div>
            )}

            {!isLoading && !error && data && data.items.length > 0 && (
              <div className="stock-list" role="list">
                {data.items.map((pallet) => (
                  <StockPalletRow
                    key={pallet.id}
                    pallet={pallet}
                    isSelected={pallet.id === selectedPalletId}
                    onSelect={event => openStockDetail(event.currentTarget, pallet.id)}
                    onViewRackMap={onViewRackMap}
                    onMovePallet={onMovePallet}
                    canMovePallet={capabilities.canMovePallet ?? false}
                  />
                ))}
              </div>
            )}
          </section>

          <nav className="pagination-row stock-pagination" aria-label="Pagination stock">
            <button
              className="secondary-button"
              type="button"
              aria-label="Page precedente"
              disabled={page <= 1 || isLoading}
              onClick={() => setPage((currentPage) => Math.max(1, currentPage - 1))}
            >
              <span>Page précédente</span>
            </button>
            <span>
              Page {page} / {pageCount}
            </span>
            <button
              className="secondary-button"
              type="button"
              disabled={!hasNextPage || isLoading}
              onClick={() => setPage((currentPage) => currentPage + 1)}
            >
              Page suivante
            </button>
          </nav>
        </section>

        <div className="stock-detail-container" ref={detailContainerRef}>
          {error && data && <p className="ui-message warning" role="status">Dernière fiche conservée. Actualisez la consultation pour vérifier le nouvel état du stock.</p>}
          {mobileDetailOpen && <button className="secondary-button ui-button stock-details-back" type="button"
            onClick={returnToStockList}>Retour à la liste</button>}
          <StockDetailsPanel pallet={selectedPallet} onViewRackMap={onViewRackMap} onMovePallet={onMovePallet}
            canManageLots={capabilities.canCorrectPallet === true}
            canReclassifyPallet={capabilities.canCorrectPallet === true} contextScope={contextScope} operationScope={scope} onChanged={refreshStock}
            canMovePallet={capabilities.canMovePallet ?? false} />
        </div>
      </div>
    </section>
  );
}

/** Je rends explicite le contrôle au quai : une palette reçue n'est pas nécessairement déjà prête au rangement. */
function receiptStateLabel(state: StockPalletSummary["receiptState"]): string | null {
  if (state === "WAITING_CHECK") return "Réception : contrôle et mesures attendus";
  if (state === "READY_FOR_PUTAWAY") return "Réception : prête à ranger";
  if (state === "PUTAWAY") return "Réception : rangement confirmé";
  return null;
}

/** Je conserve l'identité du transport même quand aucune position physique n'est encore confirmée. */
function transferStateLabel(pallet: StockPalletSummary): string | null {
  if (!pallet.transferCode) return null;
  const state = pallet.transferState === "PLANNED" ? "départ réservé"
    : pallet.transferState === "IN_TRANSIT" ? "en transit, aucune position confirmée"
    : pallet.transferState === "ARRIVED" ? "reçue au quai destinataire"
    : pallet.transferState === "PUTAWAY" ? "rangement confirmé" : "suivi du transport";
  return `${pallet.transferCode} : ${state}`;
}

function StockPalletRow({
  pallet,
  isSelected,
  onSelect,
  onViewRackMap,
  onMovePallet,
  canMovePallet,
}: {
  readonly pallet: StockPalletSummary;
  readonly isSelected: boolean;
  readonly onSelect: (event: MouseEvent<HTMLButtonElement>) => void;
  readonly onViewRackMap: (target: RackMapTarget) => void;
  readonly onMovePallet: (palletCode: string) => void;
  readonly canMovePallet: boolean;
}): ReactElement {
  return (
    <article className={`stock-row ${isSelected ? "is-selected" : ""}`} role="listitem">
      <button
        className="stock-row-select"
        type="button"
        aria-pressed={isSelected}
        aria-label={`Selectionner ${pallet.code}`}
        onClick={onSelect}
      >
        <span className="stock-row-main">
          <span className="stock-row-title">
            <strong>{pallet.code}</strong>
            <span className={`stock-status stock-status-${pallet.status.toLowerCase()}`}>
              {palletStatusLabels[pallet.status]}
            </span>
          </span>
          <span className="stock-row-product">{formatProductLine(pallet)}</span>
          {receiptStateLabel(pallet.receiptState) && <span className="stock-row-movement">{receiptStateLabel(pallet.receiptState)}</span>}
          {transferStateLabel(pallet) && <span className="stock-row-movement">{transferStateLabel(pallet)}</span>}
          <span className="stock-row-movement">{formatLastMovement(pallet)}</span>
        </span>

        <span className="stock-row-meta" aria-hidden="true">
          <StockMetaItem label="Lot" value={formatLotSummary(pallet)} />
          <StockMetaItem label="DLC" value={formatDlcSummary(pallet)} />
          <StockMetaItem label="Caractéristique" value={formatPalletCharacteristics(pallet.palletCharacteristics)} />
          <StockMetaItem label="Emplacement" value={pallet.currentLocationCode ?? "Sans emplacement"} isPrimary />
          <StockMetaItem label="Support" value={(pallet.palletSupportLabel ?? "-")} />
          <StockMetaItem label="Poids" value={formatWeights(pallet)} />
        </span>
      </button>

      <div className="stock-row-actions" aria-label={`Actions ${pallet.code}`}>
        <ViewRackMapButton pallet={pallet} onViewRackMap={onViewRackMap} />
        {canMovePallet && <MovePalletButton pallet={pallet} onMovePallet={onMovePallet} />}
      </div>
    </article>
  );
}

function StockMetaItem({ label, value, isPrimary = false }: { readonly label: string; readonly value: string; readonly isPrimary?: boolean }): ReactElement {
  return (
    <span className={`stock-meta-item ${isPrimary ? "stock-meta-item-primary" : ""}`}>
      <span>{label}</span>
      <strong>{value}</strong>
    </span>
  );
}

function StockLoadingState(): ReactElement {
  return (
    <div className="stock-loading-state" role="status" aria-label="Chargement du stock">
      <p className="stock-state">Chargement du stock...</p>
      <div className="stock-loading-list" aria-hidden="true">
        {Array.from({ length: 4 }, (_, index) => (
          <span key={index} />
        ))}
      </div>
    </div>
  );
}

function StockDetailsPanel({
  pallet,
  onViewRackMap,
  onMovePallet,
  canMovePallet,
  canManageLots, canReclassifyPallet, contextScope, operationScope, onChanged,
}: {
  readonly pallet: StockPalletSummary | null;
  readonly onViewRackMap: (target: RackMapTarget) => void;
  readonly onMovePallet: (palletCode: string) => void;
  readonly canMovePallet: boolean;
  readonly canManageLots: boolean;
  readonly canReclassifyPallet: boolean;
  readonly contextScope?: string | undefined;
  readonly operationScope: OperationScopeInput;
  readonly onChanged: () => void;
}): ReactElement {
  if (!pallet) {
    return (
      <aside className="summary-panel stock-detail-panel stock-detail-panel-empty" aria-label="Detail palette">
        <PackageSearch size={32} aria-hidden="true"/>
          <h2>Aucune palette sélectionnée</h2>
        <p className="stock-detail-empty">Choisissez une palette dans la liste pour voir son lot, son poids et son emplacement.</p>
      </aside>
    );
  }

  return (
    <aside className="summary-panel stock-detail-panel" aria-label="Detail palette">
      <div className="stock-detail-heading">
        <div className="stock-detail-title">
          <p className="summary-kicker">Fiche palette</p>
          <h2 tabIndex={-1}>{pallet.code}</h2>
          <span>{formatProductLine(pallet)}</span>
        </div>
        <span className={`stock-status stock-status-${pallet.status.toLowerCase()}`}>
          {palletStatusLabels[pallet.status]}
        </span>
      </div>

      <LocationAddress code={pallet.currentLocationCode} label="Emplacement actuel" />
      {pallet.items.some(item => item.qualityStatus && item.qualityStatus !== "OK") &&
        <p className="ui-message warning">Une ligne est sous contrôle qualité. Vérifiez le lot concerné avant toute manutention.</p>}
      <div className="stock-detail-actions">
        <ViewRackMapButton pallet={pallet} onViewRackMap={onViewRackMap} />
        {canMovePallet && <MovePalletButton pallet={pallet} onMovePallet={onMovePallet} />}
      </div>
      <dl className="stock-detail-list">
        {receiptStateLabel(pallet.receiptState) && <div><dt>Réception</dt><dd>{receiptStateLabel(pallet.receiptState)}</dd></div>}
        {transferStateLabel(pallet) && <div><dt>Transfert entre sites</dt><dd>{transferStateLabel(pallet)}</dd></div>}
        <div>
          <dt>Produit</dt>
          <dd>{formatProductLine(pallet)}</dd>
        </div>
        <div>
          <dt>Catégorie de stockage</dt>
          <dd>{(pallet.storageCategoryLabel ?? "-")}</dd>
        </div>
        <div>
          <dt>Support</dt>
          <dd>{(pallet.palletSupportLabel ?? "-")}</dd>
        </div>
        <div>
          <dt>Caractéristique</dt>
          <dd>{formatPalletCharacteristics(pallet.palletCharacteristics)}</dd>
        </div>
        <div>
          <dt>Lots</dt>
          <dd>{formatLotSummary(pallet)}</dd>
        </div>
        <div>
          <dt>DLC</dt>
          <dd>{formatDlcSummary(pallet)}</dd>
        </div>
        <div>
          <dt>Poids</dt>
          <dd>{formatWeights(pallet)}</dd>
        </div>
        <div>
          <dt>Dernier mouvement</dt>
          <dd>{formatLastMovement(pallet)}</dd>
        </div>
      </dl>

      {pallet.items.length > 0 && (
        <ul className="stock-item-list" aria-label={`Lots de la palette ${pallet.code}`}>
          {pallet.items.map((item, index) => (
            <li key={`${item.productReference}-${item.batchLotNumber ?? "sans-lot"}-${index}`}>
              <strong>
                Ligne {index + 1} · {item.batchLotNumber ? `Lot ${item.batchLotNumber}` : "Sans numéro de lot"}
              </strong>
              <span>
                {formatItemProductLine(item)} - DLC {formatDate(item.dlc)}
              </span>
              <small>
                {qualityLabels[item.qualityStatus]} · {formatMeasure(item.quantity)} {item.unitLabel} · Masse nette {formatMeasure(item.netWeightKg, "non renseignée")}{item.netWeightKg !== null ? " kg" : ""}
              </small>
            </li>
          ))}
        </ul>
      )}
      {canReclassifyPallet && !pallet.transferId && pallet.locationKind !== "SHIPPING_DOCK" && ["IN_STOCK", "BLOCKED", "QUARANTINE", "DAMAGED"].includes(pallet.status)
        && <PalletReclassificationPanel key={pallet.code} palletCode={pallet.code} contextScope={contextScope}
            operationScope={operationScope.siteId || !pallet.siteId ? operationScope : { siteId: pallet.siteId, ...(pallet.zoneId ? { zoneId: pallet.zoneId } : {}) }}
            onChanged={onChanged} />}
      {canManageLots && <BatchQualityPanel key={`batch-${pallet.code}`}
        initialProductId={pallet.productId ?? pallet.items[0]?.productId}
        initialLot={pallet.items[0]?.batchLotNumber ?? undefined}
        contextScope={contextScope} onChanged={onChanged} />}
    </aside>
  );
}

function MovePalletButton({
  pallet,
  onMovePallet,
}: {
  readonly pallet: StockPalletSummary;
  readonly onMovePallet: (palletCode: string) => void;
}): ReactElement {
  // Le serveur arbitre toujours la confirmation. Si la fiche indique déjà
  // une impossibilité, je donne la cause avant que le cariste ne se déplace.
  const reason = pallet.items.some(item => item.qualityStatus && item.qualityStatus !== "OK")
    ? "Qualité à vérifier" : pallet.receiptState === "WAITING_CHECK" ? "Contrôle au quai requis"
    : pallet.status !== "IN_STOCK" ? palletStatusLabels[pallet.status] : null;
  function handleClick(event: MouseEvent<HTMLButtonElement>): void {
    event.stopPropagation();
    onMovePallet(pallet.code);
  }

  return (
    <button
      className="secondary-button stock-view-button"
      type="button"
      disabled={!!reason}
      title={reason ?? `Déplacer ${pallet.code}`}
      aria-label={reason ? `Déplacement indisponible pour ${pallet.code} · ${reason}` : `Preparer le mouvement de ${pallet.code}`}
      onClick={handleClick}
    >
      <MoveRight size={17} aria-hidden="true"/>{reason ?? "Déplacer"}
    </button>
  );
}

function ViewRackMapButton({
  pallet,
  onViewRackMap,
}: {
  readonly pallet: StockPalletSummary;
  readonly onViewRackMap: (target: RackMapTarget) => void;
}): ReactElement {
  const target = buildRackMapTargetFromPallet(pallet);

  function handleClick(event: MouseEvent<HTMLButtonElement>): void {
    event.stopPropagation();

    if (target) {
      onViewRackMap(target);
    }
  }

  return (
    <button
      className="secondary-button stock-view-button"
      type="button"
      disabled={!target}
      title={target ? `Voir ${pallet.code} dans la carte 3D` : "Sans emplacement a afficher dans la carte 3D"}
      aria-label={
        target
          ? `Voir ${pallet.code} dans la carte 3D`
          : `Voir ${pallet.code} indisponible dans la carte 3D : sans emplacement`
      }
      onClick={handleClick}
    >
      <MapIcon size={17} aria-hidden="true"/>Voir dans la carte
    </button>
  );
}

function readSelectValue<T extends string>(event: ChangeEvent<HTMLSelectElement>): T | "" {
  return event.target.value as T | "";
}

const catalogueFilterKeysByLabel: Readonly<Record<string, keyof StockFilters>> = {
  "Filtre Produit": "productId",
  "Filtre Famille": "familyId",
  "Filtre Format": "formatId",
  "Filtre Catégorie de stockage": "storageCategoryId",
  "Filtre Support palette": "palletSupportId",
};

/** Je rends chaque critère replié lisible ; un catalogue inconnu est signalé sans inventer son libellé. */
function buildActiveFilterSummaries(filters: StockFilters, catalogueLabels: Readonly<Record<string, string>>,
  characteristics: readonly PalletCharacteristicReferenceDto[]): Array<{ key: keyof StockFilters; label: string; text: string }> {
  const summaries: Array<{ key: keyof StockFilters; label: string; text: string }> = [];
  function add(key: keyof StockFilters, label: string, display: string): void {
    if (Array.isArray(filters[key]) ? filters[key].length > 0 : String(filters[key]).trim()) summaries.push({ key, label, text: `${label} : ${display}` });
  }
  add("q", "Recherche", filters.q.trim());
  add("status", "Statut", filters.status ? palletStatusLabels[filters.status] : "");
  for (const [key, label] of [["productId", "Produit"], ["familyId", "Famille"], ["formatId", "Format"],
    ["storageCategoryId", "Catégorie"], ["palletSupportId", "Support"]] as const) {
    add(key, label, catalogueLabels[`${key}:${filters[key]}`] ?? "libellé indisponible");
  }
  const knownCharacteristics = characteristics.filter(value => filters.palletCharacteristicIds.includes(value.id));
  const characteristicsText = knownCharacteristics.length === filters.palletCharacteristicIds.length && knownCharacteristics.length > 0
    ? formatPalletCharacteristics(knownCharacteristics) : `${filters.palletCharacteristicIds.length} sélectionnée(s), libellés indisponibles`;
  add("palletCharacteristicIds", "Caractéristiques", characteristicsText);
  add("lotNumber", "Lot", filters.lotNumber.trim());
  add("dlcFrom", "DLC depuis", formatDate(filters.dlcFrom || null));
  add("dlcTo", "DLC jusqu’au", formatDate(filters.dlcTo || null));
  add("grossWeightMinKg", "Poids brut minimum", `${filters.grossWeightMinKg.trim()} kg`);
  add("grossWeightMaxKg", "Poids brut maximum", `${filters.grossWeightMaxKg.trim()} kg`);
  add("netWeightMinKg", "Poids net minimum", `${filters.netWeightMinKg.trim()} kg`);
  add("netWeightMaxKg", "Poids net maximum", `${filters.netWeightMaxKg.trim()} kg`);
  add("heightMinMm", "Hauteur minimum", `${filters.heightMinMm.trim()} mm`);
  add("heightMaxMm", "Hauteur maximum", `${filters.heightMaxMm.trim()} mm`);
  add("isMixed", "Composition", filters.isMixed === "true" ? "Palettes mixtes" : "Palettes simples");
  add("aisle", "Allée", filters.aisle);
  return summaries;
}

function buildAisleOptions(
  rackOptions: readonly RackEditorSummary[],
  pallets: readonly StockPalletSummary[],
): string[] {
  const aisles = new Set<string>();

  for (const rack of rackOptions) {
    if (rack.archivedAt === null) {
      aisles.add(rack.aisle);
    }
  }

  for (const pallet of pallets) {
    if (pallet.aisle) {
      aisles.add(pallet.aisle);
    }
  }

  return [...aisles].sort((left, right) => left.localeCompare(right));
}

function countActiveFilters(filters: StockFilters): number {
  return [
    filters.q.trim(),
    filters.status,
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
    filters.aisle,
  ].filter(Boolean).length;
}

function validatePalletFilterRanges(filters: StockFilters): string | null {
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

function formatDisplayedRange(data: ListPalletsResponse): string {
  if (data.total === 0) {
    return "0 palette";
  }

  const firstItem = (data.page - 1) * data.pageSize + 1;
  const lastItem = Math.min(data.page * data.pageSize, data.total);

  return `${firstItem}-${lastItem} sur ${data.total}`;
}

/** Je ne présente le format que s'il existe dans le catalogue. Une palette
 * sans contenu renseigné reste clairement identifiable par son propre code. */
function formatProductLine(pallet: StockPalletSummary): string {
  if (pallet.items.length > 1) {
    return `Palette mixte · ${pallet.items.length} lignes`;
  }
  const product = pallet.productName ?? pallet.productReference ?? "Produit non renseigné";
  return pallet.formatId && pallet.formatLabel ? `${product} · ${pallet.formatLabel}` : product;
}

function formatWeights(pallet: StockPalletSummary): string {
  return describeWeights(pallet.grossWeightKg, pallet.netWeightKg);
}

function formatLotSummary(pallet: StockPalletSummary): string {
  if (pallet.items.length > 1) {
    return pallet.items.map((item) => item.batchLotNumber ?? "-").join(" / ");
  }

  return pallet.batchLotNumber ?? pallet.items[0]?.batchLotNumber ?? "-";
}

function formatDlcSummary(pallet: StockPalletSummary): string {
  if (pallet.items.length > 1) {
    const dlcValues = [...new Set(pallet.items.map((item) => formatDate(item.dlc)))];
    return dlcValues.join(" / ");
  }

  return formatDate(pallet.dlc ?? pallet.items[0]?.dlc ?? null);
}

function formatItemProductLine(item: StockPalletSummary["items"][number]): string {
  const productLabel = item.productName;
  const formatLabel = item.formatId ? (item.formatLabel ?? "-") : "Sans format";

  return `${productLabel} - ${formatLabel}`;
}

function formatDate(value: string | null): string {
  if (!value) {
    return "-";
  }

  return new Intl.DateTimeFormat("fr-FR").format(new Date(`${value}T00:00:00`));
}

function formatLastMovement(pallet: StockPalletSummary): string {
  if (!pallet.lastMovementType) {
    return "-";
  }

  const movementLabel = movementTypeLabels[pallet.lastMovementType];
  const dateLabel = pallet.lastMovementAt ? new Intl.DateTimeFormat("fr-FR").format(new Date(pallet.lastMovementAt)) : "-";

  return `${movementLabel} - ${dateLabel}`;
}

function useDebouncedValue<T>(value: T, delayMs: number): T {
  const [debouncedValue, setDebouncedValue] = useState(value);

  useEffect(() => {
    const timeoutId = window.setTimeout(() => {
      setDebouncedValue(value);
    }, delayMs);

    return () => {
      window.clearTimeout(timeoutId);
    };
  }, [delayMs, value]);

  return debouncedValue;
}
