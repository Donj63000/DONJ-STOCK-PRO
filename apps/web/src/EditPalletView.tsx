/**
 * Commentaire pedagogique :
 * Ce fichier concerne l interface utilisateur React utilisee sur PC et mobile.
 * Le composant React affiche ou prepare une action, mais ne devient jamais source de verite du stock.
 * Je commente ce code pour rendre l intention lisible et eviter les modifications futures dangereuses.
 * Les commentaires expliquent l intention metier sans changer le comportement du code.
 */
import { formatWeights as describeWeights } from "./formatMeasure";
import { CatalogueEntrySelector } from "./CatalogueEntrySelector";
import { ProductSelector } from "./ProductSelector";
import type { ChangeEvent, FormEvent, ReactElement } from "react";
import { useEffect, useMemo, useRef, useState } from "react";
import type { NavigationProtection, UiCapabilities } from "./uiCapabilities";
import { ArrowUp, Map, RotateCcw, Save } from "lucide-react";
import type {
  CorrectPalletRequest,
  CorrectablePalletStatusDto,
  ListPalletsQuery,
  ListPalletsResponse,
  PalletStatusDto,
  StockPalletDetails,
  StockPalletSummary,
  RackEditorSummary,
  OperationScopeInput,
  CorrectPalletResponse,
} from "@rack-stock-pro/contracts";
import { correctPallet, getPalletDetails, listPallets, listRacks } from "./apiClient";
import {
  formatPalletCharacteristics,
  palletStatusLabels,
} from "./productLabels";
import { PalletCharacteristicSelector } from "./PalletCharacteristicSelector";
import { buildRackMapTargetFromPallet } from "./rackMapTarget";
import type { RackMapTarget } from "./RackMapView";
import { PalletCompositionFields } from "./PalletCompositionFields";
import { compositionItemRequest, compositionLineFromItem, validateComposition, type PalletComposition } from "./palletComposition";
import { OperationScopeFields, useOperationSites } from "./operationScope";
import { getPalletCorrectionResult } from "./palletReclassificationApi";
import { isDefiniteStockMutationRefusal } from "./PalletReclassificationPanel";
import { loadStockMutationIntent, removeStockMutationIntent, saveStockMutationIntent, type StoredStockMutationIntent } from "./stockMutationIntent";
import { parseScannedCode } from "@rack-stock-pro/domain";

const correctableStatuses: CorrectablePalletStatusDto[] = [
  "IN_STOCK",
  "BLOCKED",
  "QUARANTINE",
  "DAMAGED",
];
const palletStatuses: PalletStatusDto[] = [
  "CREATED",
  "IN_STOCK",
  "RESERVED",
  "PICKING",
  "LOADED",
  "SHIPPED",
  "BLOCKED",
  "QUARANTINE",
  "DAMAGED",
  "MISSING",
];
interface CorrectionFormState extends PalletComposition {
  sscc: string;
  palletCharacteristicIds: string[];
  status: CorrectablePalletStatusDto;
  reason: string;
}

interface StockFilters {
  q: string;
  status: "" | PalletStatusDto;
  productId: string;
  familyId: string;
  formatId: string;
  storageCategoryId: string;
  palletCharacteristicIds: string[];
  aisle: string;
}

const initialStockFilters: StockFilters = {
  q: "",
  status: "",
  productId: "",
  familyId: "",
  formatId: "",
  storageCategoryId: "",
  palletCharacteristicIds: [],
  aisle: "",
};

interface EditPalletViewProps {
  readonly correctionScope?: string | undefined;
  readonly onDirtyStateChange: (hasUnsavedChanges: boolean) => void;
  readonly onViewRackMap: (target: RackMapTarget) => void;
  readonly capabilities?: Partial<UiCapabilities>;
  readonly onNavigationProtectionChange?: (protection: NavigationProtection | null) => void;
}

export function EditPalletView({ onDirtyStateChange, onViewRackMap, capabilities, onNavigationProtectionChange, correctionScope }: EditPalletViewProps): ReactElement {
  const sites = useOperationSites();
  const [scope, setScope] = useState<OperationScopeInput>({});
  const [pendingCorrection, setPendingCorrection] = useState<StoredStockMutationIntent<"CORRECTION"> | null>(null);
  const [storageReady, setStorageReady] = useState(false);
  const [searchCode, setSearchCode] = useState("");
  const [racks, setRacks] = useState<RackEditorSummary[]>([]);
  useEffect(() => {
    let current = true;
    void listRacks().then((response) => { if (current) setRacks(response.racks); }).catch(() => undefined);
    return () => { current = false; };
  }, []);
  const [stockFilters, setStockFilters] = useState<StockFilters>(initialStockFilters);
  const [stockPage, setStockPage] = useState(1);
  const [stockData, setStockData] = useState<ListPalletsResponse | null>(null);
  const [stockError, setStockError] = useState<string | null>(null);
  const [stockSelectionError, setStockSelectionError] = useState<string | null>(null);
  const [stockSelectionMessage, setStockSelectionMessage] = useState<string | null>(null);
  const [isStockLoading, setIsStockLoading] = useState(false);
  const [stockRefreshKey, setStockRefreshKey] = useState(0);
  const [loadingPalletCode, setLoadingPalletCode] = useState<string | null>(null);
  const [pendingFormFocusCode, setPendingFormFocusCode] = useState<string | null>(null);
  const [pallet, setPallet] = useState<StockPalletDetails | null>(null);
  const [form, setForm] = useState<CorrectionFormState | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [successMessage, setSuccessMessage] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  // Deux validations au clavier peuvent précéder le prochain rendu React.
  // Une seule crée et conserve sa clé avant l'envoi.
  const saving = useRef(false);
  useEffect(()=>{onNavigationProtectionChange?.({pending:isSaving,uncertain:pendingCorrection!==null});return()=>onNavigationProtectionChange?.(null);},[isSaving,pendingCorrection,onNavigationProtectionChange]);
  useEffect(() => {
    let current = true; setStorageReady(false); setSaveError(null);
    if (!correctionScope) { setSaveError("L'identité de l'installation doit être chargée avant une correction."); return; }
    void loadStockMutationIntent(correctionScope, "CORRECTION").then(intent => {
      if (current) { setPendingCorrection(intent); setStorageReady(true); }
    }).catch((failure: unknown) => { if (current) setSaveError(failure instanceof Error ? failure.message : "Le stockage de correction est indisponible."); });
    return () => { current = false; };
  }, [correctionScope]);
  const stockPanelRef = useRef<HTMLElement | null>(null);
  const correctionFormRef = useRef<HTMLFormElement | null>(null);
  const correctionHeadingRef = useRef<HTMLHeadingElement | null>(null);
  const loadPalletRequestIdRef = useRef(0);
  const canCorrectPallet = capabilities?.canCorrectPallet === true && pendingCorrection === null && (pallet ? isStockPalletCorrectable(pallet) : false);
  const debouncedStockSearch = useDebouncedValue(stockFilters.q.trim(), 300);
  const isCurrentFormDirty = Boolean(pallet && form && isCorrectionFormDirty(pallet, form));
  const stockQuery = useMemo<ListPalletsQuery>(
    () => ({
      ...scope,
      scopeMode: scope.siteId ? "SITE" : "ALL_SITES",
      ...(debouncedStockSearch ? { q: debouncedStockSearch } : {}),
      ...(stockFilters.status ? { status: stockFilters.status } : {}),
      ...(stockFilters.productId ? { productId: stockFilters.productId } : {}),
      ...(stockFilters.familyId ? { familyId: stockFilters.familyId } : {}),
      ...(stockFilters.formatId ? { formatId: stockFilters.formatId } : {}),
      ...(stockFilters.storageCategoryId ? { storageCategoryId: stockFilters.storageCategoryId } : {}),
      ...(stockFilters.palletCharacteristicIds.length > 0 ? { palletCharacteristicIds: stockFilters.palletCharacteristicIds } : {}),
      ...(stockFilters.aisle ? { aisle: stockFilters.aisle } : {}),
      page: stockPage,
      pageSize: 20,
    }),
    [
      debouncedStockSearch,
      stockFilters.aisle,
      stockFilters.formatId,
      stockFilters.productId,
      stockFilters.familyId,
      stockFilters.palletCharacteristicIds,
      stockFilters.storageCategoryId,
      stockFilters.status,
      stockPage,
      scope,
    ],
  );
  const hasNextStockPage = stockData ? stockPage * stockData.pageSize < stockData.total : false;
  // Je conserve les filtres de consultation : charger une palette ne relance pas sa liste.
  // La portée de mutation se déduit de sa position exacte lorsque la consultation reste globale.
  const mutationScope = useMemo<OperationScopeInput>(() => {
    if (scope.siteId || !pallet?.currentLocationCode) return scope;
    if (pallet.siteId) return { siteId: pallet.siteId, ...(pallet.zoneId ? { zoneId: pallet.zoneId } : {}) };
    const parsed = parseScannedCode(pallet.currentLocationCode).parsedCode;
    if (parsed?.kind !== "LOCATION") return scope;
    const site = sites.find(value => value.code === parsed.siteCode);
    const zone = site?.zones.find(value => value.code === parsed.zoneCode);
    return site ? { siteId: site.id, ...(zone ? { zoneId: zone.id } : {}) } : scope;
  }, [pallet?.currentLocationCode, pallet?.siteId, pallet?.zoneId, scope, sites]);
  const isManualSearchLoading = isLoading && loadingPalletCode === normalizePalletCode(searchCode);
  const loadedPalletMapTarget = pallet ? buildRackMapTargetFromPallet(pallet) : null;

  useEffect(() => {
    let isCurrentRequest = true;

    async function loadStock(): Promise<void> {
      setIsStockLoading(true);
      setStockError(null);

      try {
        const response = await listPallets(stockQuery);

        if (!isCurrentRequest) {
          return;
        }

        setStockData(response);
      } catch (error) {
        if (!isCurrentRequest) {
          return;
        }

        setStockData(null);
        setStockError(error instanceof Error ? error.message : "Impossible : l'API est indisponible.");
      } finally {
        if (isCurrentRequest) {
          setIsStockLoading(false);
        }
      }
    }

    void loadStock();

    return () => {
      isCurrentRequest = false;
    };
  }, [stockQuery, stockRefreshKey]);

  useEffect(() => {
    if (!pendingFormFocusCode || !pallet || !form || pallet.code !== pendingFormFocusCode) {
      return;
    }

    const animationFrameId = window.requestAnimationFrame(() => {
      scrollToCorrectionForm();
      setPendingFormFocusCode(null);
    });

    return () => {
      window.cancelAnimationFrame(animationFrameId);
    };
  }, [form, pallet, pendingFormFocusCode]);

  useEffect(() => {
    if (!isCurrentFormDirty) {
      return;
    }

    function handleBeforeUnload(event: BeforeUnloadEvent): void {
      event.preventDefault();
      event.returnValue = "";
    }

    window.addEventListener("beforeunload", handleBeforeUnload);

    return () => {
      window.removeEventListener("beforeunload", handleBeforeUnload);
    };
  }, [isCurrentFormDirty]);

  useEffect(() => {
    onDirtyStateChange(isCurrentFormDirty);
  }, [isCurrentFormDirty, onDirtyStateChange]);

  useEffect(
    () => () => {
      onDirtyStateChange(false);
    },
    [onDirtyStateChange],
  );

  async function handleLoadPallet(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    const code = normalizePalletCode(searchCode);

    await loadPalletForCorrection(code, "manual");
  }

  async function handleSelectStockPallet(code: string): Promise<void> {
    if (pallet?.code === code && form) {
      setStockSelectionError(null);
      setStockSelectionMessage(`Palette ${code} deja chargee. Formulaire affiche ci-dessous.`);
      scrollToCorrectionForm();
      return;
    }

    await loadPalletForCorrection(code, "stock");
  }

  async function loadPalletForCorrection(code: string, source: "manual" | "stock"): Promise<void> {
    setLoadError(null);
    setSaveError(null);
    setSuccessMessage(null);
    setStockSelectionError(null);
    setStockSelectionMessage(null);

    if (isSaving) {
      showLoadError("Impossible : une correction est en cours d'enregistrement.", source);
      return;
    }

    if (isLoading) {
      return;
    }

    if (!code) {
      showLoadError("Impossible : saisissez un code palette.", source);
      return;
    }

    if (!canReplaceCurrentPallet(code)) {
      return;
    }

    const requestId = loadPalletRequestIdRef.current + 1;

    loadPalletRequestIdRef.current = requestId;
    setIsLoading(true);
    setLoadingPalletCode(code);

    try {
      const loadedPallet = await getPalletDetails(code);

      if (requestId !== loadPalletRequestIdRef.current) {
        return;
      }

      setPallet(loadedPallet);
      setForm(toCorrectionFormState(loadedPallet));
      setSearchCode(loadedPallet.code);
      setStockSelectionMessage(`Palette ${loadedPallet.code} chargee. Formulaire pret ci-dessous.`);
      setPendingFormFocusCode(loadedPallet.code);
    } catch (error) {
      if (requestId !== loadPalletRequestIdRef.current) {
        return;
      }

      showLoadError(error instanceof Error ? error.message : "Impossible : l'API est indisponible.", source);
    } finally {
      if (requestId === loadPalletRequestIdRef.current) {
        setIsLoading(false);
        setLoadingPalletCode(null);
      }
    }
  }

  async function handleSaveCorrection(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();

    if (!pallet || !form || !canCorrectPallet || saving.current || isSaving || pendingCorrection) {
      return;
    }

    setSaveError(null);
    setSuccessMessage(null);

    const validationError = validateCorrectionForm(form);

    if (validationError) {
      setSaveError(validationError);
      return;
    }

    if (!storageReady || !correctionScope) { setSaveError("Impossible : le stockage de la confirmation n'est pas prêt."); return; }
    const intent: StoredStockMutationIntent<"CORRECTION"> = { scope: correctionScope, kind: "CORRECTION", entityCode: pallet.code,
      request: { ...toCorrectPalletRequest(pallet.version, form), ...mutationScope, idempotencyKey: crypto.randomUUID() } };
    saving.current = true;
    setIsSaving(true);
    try {
      await saveStockMutationIntent(intent);
      setPendingCorrection(intent);
      await sendStoredCorrection(intent);
    } catch (error) {
      setSaveError(error instanceof Error ? error.message : "Impossible : l'API est indisponible.");
    } finally {
      saving.current = false;
      setIsSaving(false);
    }
  }

  /** J'attends le retrait de la preuve locale avant de rouvrir une nouvelle correction. */
  async function applyCorrectionSuccess(intent: StoredStockMutationIntent<"CORRECTION">, response: CorrectPalletResponse): Promise<void> {
    await removeStockMutationIntent(intent.scope, intent.kind, intent.request.idempotencyKey);
    setPendingCorrection(null); setPallet(response.pallet); setForm(toCorrectionFormState(response.pallet));
    setStockRefreshKey(current => current + 1);
    setSuccessMessage(`Correction confirmée. Nouvelle version ${response.pallet.version}. Mouvement ${response.movementId}.`);
  }

  /** Je rejoue le corps conservé ; une coupure ne permet jamais de changer sa clé ni sa version. */
  async function sendStoredCorrection(intent: StoredStockMutationIntent<"CORRECTION">): Promise<void> {
    setIsSaving(true); setSaveError(null);
    try { await applyCorrectionSuccess(intent, await correctPallet(intent.entityCode, intent.request)); }
    catch (failure) {
      if (isDefiniteStockMutationRefusal(failure)) {
        try { await removeStockMutationIntent(intent.scope, intent.kind, intent.request.idempotencyKey); setPendingCorrection(null); }
        catch (storageFailure) { setSaveError(storageFailure instanceof Error ? storageFailure.message : "Le refus est certain mais la preuve locale doit encore être rapprochée."); return; }
      }
      setSaveError(failure instanceof Error ? failure.message : "Résultat incertain : vérifiez cette confirmation.");
    } finally { setIsSaving(false); }
  }

  /** La consultation du résultat ne soumet aucune modification et reste accessible après rechargement. */
  async function resolveStoredCorrection(): Promise<void> {
    if (!pendingCorrection || isSaving) return;
    setIsSaving(true); setSaveError(null);
    try {
      const result = await getPalletCorrectionResult(pendingCorrection.entityCode, pendingCorrection.request.idempotencyKey);
      if (result) await applyCorrectionSuccess(pendingCorrection, result);
      else setSaveError("Aucun succès enregistré pour cet UUID. Rejouez uniquement la même confirmation pour obtenir son résultat certain.");
    } catch (failure) { setSaveError(failure instanceof Error ? failure.message : "Le résultat ne peut pas être vérifié."); }
    finally { setIsSaving(false); }
  }

  function handleViewPalletInRackMap(targetPallet: StockPalletSummary | StockPalletDetails): void {
    const target = buildRackMapTargetFromPallet(targetPallet);

    if (!target) {
      return;
    }

    if (isCurrentFormDirty) {
      const canLeaveForm = window.confirm(
        "Une correction non enregistree est en cours. Ouvrir la carte 3D quittera cette page et supprimera ces modifications. Continuer ?",
      );

      if (!canLeaveForm) {
        return;
      }
    }

    onViewRackMap(target);
  }

  function handleResetCorrection(): void {
    if (!pallet || pendingCorrection) {
      return;
    }

    if (isCurrentFormDirty) {
      const canReset = window.confirm("Annuler les modifications non enregistrees et restaurer les valeurs serveur ?");

      if (!canReset) {
        return;
      }
    }

    setForm(toCorrectionFormState(pallet));
    setSaveError(null);
    setSuccessMessage(null);
  }

  function handleReturnToStockList(): void {
    stockPanelRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
  }

  function updateForm(patch: Partial<CorrectionFormState>): void {
    setForm((currentForm) => (currentForm ? { ...currentForm, ...patch } : currentForm));
  }

  function updateStockFilter<Key extends keyof StockFilters>(key: Key, value: StockFilters[Key]): void {
    setStockFilters((currentFilters) => ({ ...currentFilters, [key]: value }));
    setStockPage(1);
  }

  function showLoadError(message: string, source: "manual" | "stock"): void {
    setLoadError(message);

    if (source === "stock") {
      setStockSelectionError(message);
    }
  }

  function scrollToCorrectionForm(): void {
    correctionFormRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
    correctionHeadingRef.current?.focus({ preventScroll: true });
  }

  function canReplaceCurrentPallet(nextCode: string): boolean {
    if (pendingCorrection) { setSaveError("Résolvez la confirmation conservée avant de charger une autre correction."); return false; }
    if (!pallet || !isCurrentFormDirty) {
      return true;
    }

    const targetLabel = pallet.code === nextCode ? "recharger cette palette" : "charger une autre palette";

    return window.confirm(
      `Une correction non enregistree est en cours. ${targetLabel} supprimera ces modifications. Continuer ?`,
    );
  }


  return (
    <section className="workspace edit-pallet-view" aria-labelledby="edit-pallet-title">
      <div className="page-heading">
        <p className="summary-kicker">Correction avec historique</p>
        <h2 id="edit-pallet-title">Modifier une palette</h2>
        <p>Chaque correction est enregistrée avec son motif. L’emplacement reste inchangé.</p>
      </div>
      {!pendingCorrection && !pallet && saveError && <p role="alert" className="form-message error">{saveError}</p>}
      {pendingCorrection && <section className="form-section" aria-label="Correction à résoudre">
        <h3>Confirmation de {pendingCorrection.entityCode} conservée</h3><p>UUID {pendingCorrection.request.idempotencyKey}. Le corps envoyé reste figé jusqu'au résultat.</p>
        <div className="ui-actions"><button type="button" disabled={isSaving} onClick={() => void resolveStoredCorrection()}>Vérifier le résultat de correction</button>
          <button type="button" disabled={isSaving} onClick={() => void sendStoredCorrection(pendingCorrection)}>Rejouer la même correction</button></div>
        {saveError && <p role="alert">{saveError}</p>}
      </section>}
      <OperationScopeFields value={scope} onChange={setScope} sites={sites} allowAll disabled={isSaving || pendingCorrection !== null} />

      <div className="edit-pallet-quick-row">
        <form className="form-panel edit-pallet-search" onSubmit={(event) => void handleLoadPallet(event)}>
          <div className="section-title-row">
            <div>
              <h2>Recherche palette</h2>
              <p className="form-help">Raccourci code exact, compatible douchette clavier.</p>
            </div>
            <span>code exact</span>
          </div>

          <label className="field">
            <span>Code palette</span>
            <input
              aria-label="Code palette"
              autoComplete="off"
              inputMode="text"
              placeholder="PAL-2026-000001"
              type="text"
              value={searchCode}
              onChange={(event) => setSearchCode(event.target.value.toUpperCase())}
            />
          </label>

          {loadError && (
            <p className="form-message error" role="alert">
              {loadError}
            </p>
          )}

          <button className="primary-button" type="submit" disabled={isLoading || isSaving}>
            {isManualSearchLoading ? "Chargement..." : "Charger la palette"}
          </button>
        </form>

        {pallet && form && (
          <aside className="form-panel edit-pallet-loaded-summary" aria-label="Palette chargee">
            <div className="stock-detail-heading">
              <div>
                <p className="summary-kicker">Palette chargee</p>
                <h2>{pallet.code}</h2>
              </div>
              <span className={`stock-status stock-status-${pallet.status.toLowerCase()}`}>
                {palletStatusLabels[pallet.status]}
              </span>
            </div>

            <dl className="edit-pallet-summary-grid">
              <div>
                <dt>Version</dt>
                <dd>{pallet.version}</dd>
              </div>
              <div>
                <dt>Support</dt>
                <dd>{(pallet.palletSupportLabel ?? "-")}</dd>
              </div>
              <div>
                <dt>Emplacement</dt>
                <dd>{formatLocationLabel(pallet.currentLocationCode)}</dd>
              </div>
              <div>
                <dt>Correction</dt>
                <dd>{isCurrentFormDirty ? "Modifications non enregistrees" : "A jour"}</dd>
              </div>
            </dl>

            <div className="edit-pallet-summary-actions">
              <button className="secondary-button" type="button" onClick={scrollToCorrectionForm}>
                Aller au formulaire
              </button>
              <button
                className="secondary-button"
                type="button"
                disabled={!loadedPalletMapTarget}
                aria-label={
                  loadedPalletMapTarget
                    ? `Voir ${pallet.code} dans la carte 3D`
                    : `Voir ${pallet.code} indisponible dans la carte 3D : sans emplacement`
                }
                onClick={() => handleViewPalletInRackMap(pallet)}
              >
                <Map size={17} aria-hidden="true" />
                Voir dans la carte
              </button>
            </div>
          </aside>
        )}
      </div>

      <section
        className="form-panel edit-pallet-stock-panel"
        ref={stockPanelRef}
        aria-label="Recherche stock pour correction palette"
      >
        <div className="section-title-row">
          <div>
            <h2>Recherche stock</h2>
            <p className="form-help">Liste paginee issue de PostgreSQL. Le bouton Modifier recharge le detail exact.</p>
          </div>
          <span>{stockData ? `${stockData.total} palettes` : "stock actif"}</span>
        </div>

        <div className="stock-filters" aria-label="Filtres stock modifier palette">
          <label className="field search-field">
            <span>Recherche</span>
            <input
              aria-label="Recherche stock modifier palette"
              autoComplete="off"
              placeholder="Palette, emplacement, produit, lot, caracteristique..."
              type="search"
              value={stockFilters.q}
              onChange={(event) => updateStockFilter("q", event.target.value)}
            />
          </label>

          <label className="field">
            <span>Statut</span>
            <select
              aria-label="Filtre statut modifier palette"
              value={stockFilters.status}
              onChange={(event) => updateStockFilter("status", readSelectValue(event))}
            >
              <option value="">Tous</option>
              {palletStatuses.map((status) => (
                <option key={status} value={status}>
                  {palletStatusLabels[status]}
                </option>
              ))}
            </select>
          </label>

          <ProductSelector label="Filtre Produit" value={stockFilters.productId} onChange={(id) => updateStockFilter("productId", id)} optional />
              <CatalogueEntrySelector kind="FAMILY" label="Filtre Famille" value={stockFilters.familyId} onChange={(id) => updateStockFilter("familyId", id)} optional />

          <CatalogueEntrySelector kind="FORMAT" label="Filtre Format" value={stockFilters.formatId} onChange={(id) => updateStockFilter("formatId", id)} optional />

          <CatalogueEntrySelector kind="STORAGE_CATEGORY" label="Filtre Catégorie de stockage" value={stockFilters.storageCategoryId} onChange={(id) => updateStockFilter("storageCategoryId", id)} optional />

          <PalletCharacteristicSelector
            id="edit-pallet-stock-characteristics"
            label="Caracteristiques"
            selectedIds={stockFilters.palletCharacteristicIds}
            onChange={(palletCharacteristicIds) => updateStockFilter("palletCharacteristicIds", palletCharacteristicIds)}
          />

          <label className="field">
            <span>Rack</span>
            <select
              aria-label="Filtre rack modifier palette"
              value={stockFilters.aisle}
              onChange={(event) => updateStockFilter("aisle", readSelectValue(event))}
            >
              <option value="">E et F</option>
              {[...new Set(racks.map((rack) => rack.aisle))].sort().map((aisle) => (
                <option key={aisle} value={aisle}>
                  Rack {aisle}
                </option>
              ))}
            </select>
          </label>
        </div>

        {stockError && (
          <p className="form-message error" role="alert">
            {stockError}
          </p>
        )}

        {stockSelectionError && (
          <p className="form-message error" role="alert">
            {stockSelectionError}
          </p>
        )}

        {stockSelectionMessage && !stockSelectionError && (
          <p className="form-message success" role="status">
            {stockSelectionMessage}
          </p>
        )}

        <div className="stock-table-panel edit-pallet-stock-table" aria-live="polite">
          <div className="stock-table-toolbar">
            <div>
              <p className="summary-kicker">Selection palette</p>
              <strong>{stockData ? `${stockData.items.length} ligne(s) affichee(s)` : "Chargement initial"}</strong>
            </div>
            <span>Correction hors emplacement</span>
          </div>

          {isStockLoading && <p className="stock-state">Chargement du stock...</p>}

          {!isStockLoading && !stockError && stockData?.items.length === 0 && (
            <p className="stock-state">Aucune palette trouvee.</p>
          )}

          {!isStockLoading && !stockError && stockData && stockData.items.length > 0 && (
            <>
              <table className="stock-table edit-pallet-stock-table-grid">
                <thead>
                  <tr>
                    <th>Palette</th>
                    <th>Produit</th>
                    <th>Lot</th>
                    <th>Caracteristique</th>
                    <th>DLC</th>
                    <th>Poids</th>
                    <th>Emplacement</th>
                    <th>Statut</th>
                    <th>Action</th>
                  </tr>
                </thead>
                <tbody>
                  {stockData.items.map((stockPallet) => {
                    const isLoaded = pallet?.code === stockPallet.code;
                    const canLoadForCorrection = isStockPalletCorrectable(stockPallet);
                    const isPalletLoading = loadingPalletCode === stockPallet.code;
                    const actionLabel = readStockActionLabel({
                      canLoadForCorrection,
                      isLoaded,
                      isPalletLoading,
                    });
                    const canViewInRackMap = Boolean(buildRackMapTargetFromPallet(stockPallet));

                    return (
                      <tr key={stockPallet.id} className={isLoaded ? "selected-row" : ""}>
                        <td>
                          <span className="stock-code-button">{stockPallet.code}</span>
                        </td>
                        <td>{formatProductLine(stockPallet)}</td>
                        <td>{formatLotSummary(stockPallet)}</td>
                        <td>{formatPalletCharacteristics(stockPallet.palletCharacteristics)}</td>
                        <td>{formatDlcSummary(stockPallet)}</td>
                        <td>{formatWeights(stockPallet)}</td>
                        <td>{stockPallet.currentLocationCode ?? "Sans emplacement"}</td>
                        <td>
                          <span className={`stock-status stock-status-${stockPallet.status.toLowerCase()}`}>
                            {palletStatusLabels[stockPallet.status]}
                          </span>
                        </td>
                        <td className="stock-action-cell">
                          <div className="edit-pallet-row-actions">
                            <button
                              className="secondary-button stock-view-button"
                              type="button"
                              aria-label={
                                isLoaded
                                  ? `Aller au formulaire ${stockPallet.code}`
                                  : canLoadForCorrection
                                    ? `Modifier ${stockPallet.code}`
                                    : `Palette ${stockPallet.code} non modifiable`
                              }
                              disabled={!canLoadForCorrection || (!isLoaded && (isLoading || isSaving))}
                              title={
                                isLoaded
                                  ? `Aller au formulaire ${stockPallet.code}`
                                  : canLoadForCorrection
                                    ? `Modifier ${stockPallet.code}`
                                    : `Statut ${palletStatusLabels[stockPallet.status]} non modifiable`
                              }
                              onClick={() => void handleSelectStockPallet(stockPallet.code)}
                            >
                              {actionLabel}
                            </button>
                            <button
                              className="secondary-button stock-view-button"
                              type="button"
                              disabled={!canViewInRackMap}
                              aria-label={
                                canViewInRackMap
                                  ? `Voir ${stockPallet.code} dans la carte 3D`
                                  : `Voir ${stockPallet.code} indisponible dans la carte 3D : sans emplacement`
                              }
                              title={
                                canViewInRackMap
                                  ? `Voir ${stockPallet.code} dans la carte 3D`
                                  : "Sans emplacement a afficher dans la carte 3D"
                              }
                              onClick={() => handleViewPalletInRackMap(stockPallet)}
                            >
                              <Map size={16} aria-hidden="true" />
                              Voir
                            </button>
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>

              <div className="stock-card-list edit-pallet-stock-card-list">
                {stockData.items.map((stockPallet) => {
                  const isLoaded = pallet?.code === stockPallet.code;
                  const canLoadForCorrection = isStockPalletCorrectable(stockPallet);
                  const isPalletLoading = loadingPalletCode === stockPallet.code;
                  const actionLabel = readStockActionLabel({
                    canLoadForCorrection,
                    isLoaded,
                    isPalletLoading,
                  });
                  const canViewInRackMap = Boolean(buildRackMapTargetFromPallet(stockPallet));

                  return (
                    <article
                      key={stockPallet.id}
                      className={`stock-card ${isLoaded ? "selected-card" : ""}`}
                      aria-label={`Palette ${stockPallet.code}`}
                    >
                      <span className="stock-card-top">
                        <strong>{stockPallet.code}</strong>
                        <span className={`stock-status stock-status-${stockPallet.status.toLowerCase()}`}>
                          {palletStatusLabels[stockPallet.status]}
                        </span>
                      </span>
                      <span>{formatProductLine(stockPallet)}</span>
                      <span>{formatLotSummary(stockPallet)}</span>
                      <span>{formatPalletCharacteristics(stockPallet.palletCharacteristics)}</span>
                      <span className="edit-pallet-card-location">{stockPallet.currentLocationCode ?? "Sans emplacement"}</span>
                      {!canLoadForCorrection && (
                        <span className="edit-pallet-stock-lock">
                          Statut {palletStatusLabels[stockPallet.status]} non modifiable depuis cette page.
                        </span>
                      )}
                      <div className="edit-pallet-row-actions">
                        <button
                          className="secondary-button stock-view-button"
                          type="button"
                          aria-label={
                            isLoaded
                              ? `Aller au formulaire ${stockPallet.code}`
                              : canLoadForCorrection
                                ? `Modifier ${stockPallet.code}`
                                : `Palette ${stockPallet.code} non modifiable`
                          }
                          disabled={!canLoadForCorrection || (!isLoaded && (isLoading || isSaving))}
                          onClick={() => void handleSelectStockPallet(stockPallet.code)}
                        >
                          {actionLabel}
                        </button>
                        <button
                          className="secondary-button stock-view-button"
                          type="button"
                          disabled={!canViewInRackMap}
                          aria-label={
                            canViewInRackMap
                              ? `Voir ${stockPallet.code} dans la carte 3D`
                              : `Voir ${stockPallet.code} indisponible dans la carte 3D : sans emplacement`
                          }
                          onClick={() => handleViewPalletInRackMap(stockPallet)}
                        >
                          <Map size={16} aria-hidden="true" />
                          Voir
                        </button>
                      </div>
                    </article>
                  );
                })}
              </div>
            </>
          )}
        </div>

        <div className="pagination-row" aria-label="Pagination stock modifier palette">
          <button
            className="secondary-button"
            type="button"
            disabled={stockPage <= 1 || isStockLoading}
            onClick={() => setStockPage((currentPage) => Math.max(1, currentPage - 1))}
          >
            Page precedente
          </button>
          <span>Page {stockPage}</span>
          <button
            className="secondary-button"
            type="button"
            disabled={!hasNextStockPage || isStockLoading}
            onClick={() => setStockPage((currentPage) => currentPage + 1)}
          >
            Page suivante
          </button>
        </div>
      </section>

      {pallet && form && (
          <form
            className="form-panel edit-pallet-form"
            ref={correctionFormRef}
            onSubmit={(event) => void handleSaveCorrection(event)}
          >
            <div className="section-title-row edit-pallet-form-heading">
              <div>
                <p className="summary-kicker">Correction palette</p>
                <h2 ref={correctionHeadingRef} tabIndex={-1}>
                  {pallet.code}
                </h2>
              </div>
              <span className={isCurrentFormDirty ? "status-chip status-chip-warning" : "status-chip status-chip-info"}>
                {isCurrentFormDirty ? "Modifications non enregistrees" : `version ${pallet.version}`}
              </span>
            </div>

            <div className="edit-pallet-action-bar" aria-label="Actions correction palette">
              <div>
                <strong>{formatLocationLabel(pallet.currentLocationCode)}</strong>
                <span>{palletStatusLabels[pallet.status]} - version {pallet.version}</span>
              </div>
              <div className="edit-pallet-action-buttons">
                <button className="secondary-button" type="button" onClick={handleReturnToStockList}>
                  <ArrowUp size={17} aria-hidden="true" />
                  Retour a la liste
                </button>
                <button
                  className="secondary-button"
                  type="button"
                  disabled={!loadedPalletMapTarget}
                  aria-label={
                    loadedPalletMapTarget
                      ? `Voir ${pallet.code} dans la carte 3D`
                      : `Voir ${pallet.code} indisponible dans la carte 3D : sans emplacement`
                  }
                  onClick={() => handleViewPalletInRackMap(pallet)}
                >
                  <Map size={17} aria-hidden="true" />
                  Voir dans la carte
                </button>
                <button
                  className="secondary-button"
                  type="button"
                  disabled={!isCurrentFormDirty || isSaving}
                  onClick={handleResetCorrection}
                >
                  <RotateCcw size={17} aria-hidden="true" />
                  Annuler les modifications
                </button>
                <button className="primary-button" type="submit" disabled={isSaving || !canCorrectPallet}>
                  <Save size={17} aria-hidden="true" />
                  {isSaving ? "Enregistrement..." : "Enregistrer la correction"}
                </button>
              </div>
            </div>

            {stockSelectionMessage && !stockSelectionError && (
              <p className="form-message success">
                {stockSelectionMessage}
              </p>
            )}

            {saveError && (
              <p className="form-message error" role="alert">
                {saveError}
              </p>
            )}

            {successMessage && (
              <p className="form-message success" role="status">
                {successMessage}
              </p>
            )}

            {!canCorrectPallet && !pendingCorrection && (
              <p className="form-message error" role="alert">
                {capabilities?.canCorrectPallet ? `Impossible : le statut ${palletStatusLabels[pallet.status]} ne peut pas etre corrige depuis cette page.` : "La correction de palettes n’est pas autorisée pour votre rôle."}
              </p>
            )}

            <section className="form-section" aria-label="Infos palette">
              <label className="field"><span>SSCC (facultatif)</span><input aria-label="SSCC palette" disabled={!canCorrectPallet||isSaving} value={form.sscc} onChange={(event) => updateForm({ sscc: event.target.value })} /></label>
              <label className="field"><span>Statut palette</span>{canCorrectPallet ? <select aria-label="Statut palette correction" disabled={isSaving} value={form.status} onChange={(event) => updateForm({ status: event.target.value as CorrectablePalletStatusDto })}>{correctableStatuses.map((status) => <option key={status} value={status}>{palletStatusLabels[status]}</option>)}</select> : <div className="edit-pallet-readonly-code" aria-label="Statut palette non modifiable" aria-readonly="true" role="textbox">{palletStatusLabels[pallet.status]}</div>}</label>
              <div className="edit-pallet-readonly-code" aria-label="Emplacement courant palette" aria-readonly="true" role="textbox">{formatLocationLabel(pallet.currentLocationCode)}</div>
              <p>Le mouvement vers un autre emplacement utilise toujours le flux de deplacement controle.</p>
              <PalletCharacteristicSelector id="edit-pallet-characteristics" label="Caracteristiques palette" selectedIds={form.palletCharacteristicIds} selectedCharacteristics={pallet.palletCharacteristics} disabled={!canCorrectPallet || isSaving} onChange={(palletCharacteristicIds) => updateForm({ palletCharacteristicIds })} />
            </section>
            <PalletCompositionFields value={form} onChange={(next) => updateForm(next)} editing disabled={!canCorrectPallet || isSaving} validationMessage={saveError} supportLabel={pallet.palletSupportLabel} storageCategoryLabel={pallet.storageCategoryLabel ?? undefined} />

            <section className="form-section" aria-label="Motif de correction">
              <label className="field">
                <span>Motif obligatoire</span>
                <textarea
                  aria-label="Motif correction"
                  disabled={!canCorrectPallet||isSaving}
                  required
                  rows={3}
                  minLength={3}
                  maxLength={240}
                  value={form.reason}
                  onChange={(event) => updateForm({ reason: event.target.value })}
                />
              </label>
            </section>

          </form>
        )}
    </section>
  );
}

/** Je recharge exactement les lignes serveur, y compris les quantites sans lot ni masse. */
function toCorrectionFormState(pallet: StockPalletDetails): CorrectionFormState {
  const status = correctableStatuses.includes(pallet.status as CorrectablePalletStatusDto) ? pallet.status as CorrectablePalletStatusDto : "IN_STOCK";
  return { sscc: pallet.sscc ?? "", palletSupportId: pallet.palletSupportId, grossWeightKg: pallet.grossWeightKg ?? "", heightMm: pallet.heightMm?.toString() ?? "",
    palletCharacteristicIds: pallet.palletCharacteristics.map((entry) => entry.id), storageCategoryId: pallet.storageCategoryId ?? "", status, reason: "", items: pallet.items.map(compositionLineFromItem) };
}
/** Je fournis la version lue et un motif : la correction ne peut pas ecraser un mouvement recent. */
function toCorrectPalletRequest(expectedVersion: number, form: CorrectionFormState): CorrectPalletRequest {
  return { expectedVersion, reason: form.reason, sscc: form.sscc.trim() || null, palletSupportId: form.palletSupportId,
    grossWeightKg: form.grossWeightKg, heightMm: Number(form.heightMm), storageCategoryId: form.storageCategoryId || null,
    palletCharacteristicIds: form.palletCharacteristicIds, status: form.status,
    items: form.items.map((item) => ({ ...compositionItemRequest(item), qualityStatus: item.qualityStatus })) };
}
function validateCorrectionForm(form: CorrectionFormState): string | null {
  if (!form.reason.trim()) return "Impossible : le motif de correction est obligatoire.";
  if (form.reason.trim().length < 3 || form.reason.trim().length > 240) return "Précisez le motif en 3 à 240 caractères.";
  if (form.sscc.trim() && !/^[A-Z0-9][A-Z0-9._:/-]{0,79}$/iu.test(form.sscc.trim())) return "Vérifiez le SSCC. Utilisez au maximum 80 caractères, sans espaces.";
  return validateComposition(form, { editing: true });
}

function normalizePalletCode(value: string): string {
  return value.trim().toUpperCase();
}

function isStockPalletCorrectable(pallet: StockPalletSummary): boolean {
  return !pallet.transferId && pallet.locationKind !== "SHIPPING_DOCK"
    && correctableStatuses.includes(pallet.status as CorrectablePalletStatusDto);
}

function readStockActionLabel(input: {
  canLoadForCorrection: boolean;
  isLoaded: boolean;
  isPalletLoading: boolean;
}): string {
  if (!input.canLoadForCorrection) {
    return "Non modifiable";
  }

  if (input.isLoaded) {
    return "Aller au formulaire";
  }

  return input.isPalletLoading ? "Chargement..." : "Modifier";
}

function readSelectValue<T extends string>(event: ChangeEvent<HTMLSelectElement>): T | "" {
  return event.target.value as T | "";
}

function formatProductName(pallet: StockPalletSummary): string {
  if (pallet.items.length > 1) {
    return "Palette mixte";
  }

    return pallet.productName ?? pallet.productReference ?? "-";
}

function formatProductFormat(pallet: StockPalletSummary): string {
  if (pallet.items.length > 1) {
    return `${pallet.items.length} lignes`;
  }

  return pallet.formatId ? (pallet.formatLabel ?? "-") : "-";
}

function formatProductLine(pallet: StockPalletSummary): string {
  return `${formatProductName(pallet)} - ${formatProductFormat(pallet)}`;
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

function formatLocationLabel(value: string | null): string {
  return value ?? "Sans emplacement";
}

function formatDate(value: string | null): string {
  if (!value) {
    return "-";
  }

  return new Intl.DateTimeFormat("fr-FR").format(new Date(`${value}T00:00:00`));
}

function isCorrectionFormDirty(pallet: StockPalletDetails, form: CorrectionFormState): boolean {
  return JSON.stringify(normalizeCorrectionFormForComparison(form)) !==
    JSON.stringify(normalizeCorrectionFormForComparison(toCorrectionFormState(pallet)));
}

/** Je compare les valeurs envoyees a l'API, pas les libelles d'aide qui peuvent se recharger. */
function normalizeCorrectionFormForComparison(form: CorrectionFormState): CorrectPalletRequest {
  return { ...toCorrectPalletRequest(0, form), palletCharacteristicIds: [...form.palletCharacteristicIds].sort() };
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
