/**
 * Commentaire pedagogique :
 * Ce fichier concerne l interface utilisateur React utilisee sur PC et mobile.
 * Le composant React affiche ou prepare une action, mais ne devient jamais source de verite du stock.
 * Je commente ce code pour rendre l intention lisible et eviter les modifications futures dangereuses.
 * Les commentaires expliquent l intention metier sans changer le comportement du code.
 */
import type { ChangeEvent, FormEvent, ReactElement } from "react";
import { useEffect, useMemo, useRef, useState } from "react";
import type {
  CalculatePalletExitRequest,
  CalculatePalletExitResponse,
  CreatePalletExitMissionResponse,
  CreatePalletExitMissionRequest,
  PalletExitCandidate,
  PalletExitDlcPreferenceDto,
  PalletExitOptimizationModeDto,
  PalletExitPlan,
  RackEditorSummary,
} from "@rack-stock-pro/contracts";
import { calculatePalletExit, createPalletExitMission, listRacks } from "./apiClient";
import { PalletExitContentSummary } from "./PalletExitContentSummary";
import { PalletExitRackMapPreview } from "./PalletExitRackMapPreview";
import {
  formatPalletCharacteristics,
} from "./productLabels";
import { ProductSelector } from "./ProductSelector";
import { CatalogueEntrySelector } from "./CatalogueEntrySelector";
import { PalletCharacteristicSelector } from "./PalletCharacteristicSelector";
import type { RackMapTarget } from "./RackMapView";
import type { NavigationProtection, UiCapabilities } from "./uiCapabilities";
import { isMoveResultUncertain } from "./moveIntent";
import { OperationScopeFields, useOperationSites } from "./operationScope";
import type { OperationScopeInput } from "@rack-stock-pro/contracts";

interface PalletExitCalculationViewProps {
  onViewRackMap: (target: RackMapTarget) => void;
  onOpenExitMission?: (missionCode: string) => void;
  capabilities?: Partial<UiCapabilities>;
  onNavigationProtectionChange?: (protection: NavigationProtection | null) => void;
}

interface ExitCalculationFormState {
  siteId?: string;
  zoneId?: string;
  productId: string;
  storageCategoryId: string;
  palletCharacteristicIds: string[];
  aisle: string;
  lotNumber: string;
  targetQuantity: string;
  dlcPreference: PalletExitDlcPreferenceDto;
  targetDlc: string;
  dlcFrom: string;
  dlcTo: string;
  maxDlcDeltaDays: string;
  optimizationMode: PalletExitOptimizationModeDto;
  maxAlternatives: string;
}

type PlanOptionKind = "recommended" | "alternative";

interface PlanOption {
  key: string;
  label: string;
  shortLabel: string;
  kind: PlanOptionKind;
  index: number;
  plan: PalletExitPlan;
}

const initialFormState: ExitCalculationFormState = {
  productId: "",
  storageCategoryId: "",
  palletCharacteristicIds: [],
  aisle: "",
  lotNumber: "",
  targetQuantity: "",
  dlcPreference: "FEFO",
  targetDlc: "",
  dlcFrom: "",
  dlcTo: "",
  maxDlcDeltaDays: "90",
  optimizationMode: "BALANCED",
  maxAlternatives: "5",
};

const dlcPreferenceLabels: Record<PalletExitDlcPreferenceDto, string> = {
  FEFO: "DLC courte / FEFO",
  SHORTEST_DLC: "Client accepte DLC courte",
  LONGEST_DLC: "Client veut DLC longue",
  TARGET_DATE: "DLC proche d'une date",
  DATE_WINDOW: "DLC dans une période",
  IGNORE_DLC: "Ignorer la DLC",
};

const dlcPreferenceHelp: Record<PalletExitDlcPreferenceDto, string> = {
  FEFO: "Priorise les DLC les plus courtes tout en tenant compte du temps réel de sortie.",
  SHORTEST_DLC: "Pour les clients qui acceptent ou demandent explicitement les DLC courtes.",
  LONGEST_DLC: "Pour les clients qui exigent les DLC les plus longues disponibles.",
  TARGET_DATE: "Pour viser une DLC précise, avec une tolérance en jours autour de la date cible.",
  DATE_WINDOW: "Pour imposer une période de DLC minimale et/ou maximale.",
  IGNORE_DLC: "Pour les cas exceptionnels où seul le rendement de sortie compte.",
};

const optimizationModeLabels: Record<PalletExitOptimizationModeDto, string> = {
  BALANCED: "Rendement intelligent",
  DLC_PRIORITY: "DLC prioritaire",
  ACCESS_FIRST: "Accessibilité d'abord",
  FEFO_STRICT: "FEFO strict",
};

const optimizationModeHelp: Record<PalletExitOptimizationModeDto, string> = {
  BALANCED: "Le programme arbitre poids, DLC, lot, rack, bloqueurs et temps cariste.",
  DLC_PRIORITY: "La DLC pèse fortement dans le choix proposé.",
  ACCESS_FIRST: "Favorise l'accès le plus rapide et la concentration par rack.",
  FEFO_STRICT: "Trie strictement par DLC avant l'accessibilité.",
};

export function PalletExitCalculationView({
  onViewRackMap,
  onOpenExitMission,
  capabilities = {},
  onNavigationProtectionChange,
}: PalletExitCalculationViewProps): ReactElement {
  const [formState, setFormState] = useState<ExitCalculationFormState>(initialFormState);
  const sites = useOperationSites();
  const [productUnit, setProductUnit] = useState("");
  const [result, setResult] = useState<CalculatePalletExitResponse | null>(null);
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [rackOptions, setRackOptions] = useState<RackEditorSummary[]>([]);
  const [activePlanKey, setActivePlanKey] = useState<string | null>(null);
  const [focusedPalletCode, setFocusedPalletCode] = useState<string | null>(null);
  const [isConfirmingExit, setIsConfirmingExit] = useState(false);
  const [isConfirmationUncertain, setConfirmationUncertain] = useState(false);
  const calculationGeneration = useRef(0);
  const resultCriteriaFingerprint = useRef<string | null>(null);
  const mounted = useRef(true);
  const capturedCreation = useRef<CreatePalletExitMissionRequest | null>(null);
  // Deux appuis très rapprochés peuvent précéder le rendu du bouton désactivé.
  const creationInFlight = useRef(false);
  // Quitter après une déconnexion invalide les anciennes lectures et empêche leur retour d'ouvrir une mission.
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; calculationGeneration.current += 1; };
  }, []);
  const [confirmationError, setConfirmationError] = useState<string | null>(null);
  const [confirmationResult, setConfirmationResult] = useState<CreatePalletExitMissionResponse | null>(null);

  // Une création dont la réponse est perdue garde le calcul et sa clé jusqu'à son rejeu exact.
  useEffect(() => {
    onNavigationProtectionChange?.({ pending: isConfirmingExit, uncertain: isConfirmationUncertain });
    return () => onNavigationProtectionChange?.(null);
  }, [isConfirmingExit, isConfirmationUncertain, onNavigationProtectionChange]);

  const aisleOptions = useMemo(() => buildAisleOptions(rackOptions, result), [rackOptions, result]);
  const planOptions = useMemo(() => buildPlanOptions(result), [result]);
  const activePlanOption = useMemo(
    () => planOptions.find((planOption) => planOption.key === activePlanKey) ?? planOptions[0] ?? null,
    [activePlanKey, planOptions],
  );

  const activeConfirmationResult = useMemo(() => {
    if (!confirmationResult || !activePlanOption) {
      return null;
    }

    return confirmationResult.mission.plan.id === activePlanOption.plan.id ? confirmationResult : null;
  }, [activePlanOption, confirmationResult]);

  const calculationSummary = useMemo(() => {
    if (!result) {
      return "Mission prête à calculer";
    }

    if (!result.recommendation) {
      return `${result.stats.totalMatchingPallets} palette(s) trouvée(s), aucun plan exploitable`;
    }

    return `${result.recommendation.palletCount} palette(s) • ${formatUnitQuantity(
      result.recommendation.totalQuantity, result.recommendation.unitLabel,
    )} • ${result.recommendation.uniqueRackCount} rack${result.recommendation.uniqueRackCount > 1 ? "s" : ""}`;
  }, [result]);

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

  useEffect(() => {
    setConfirmationError(null);
    setConfirmationResult(null);

    const recommendation = result?.recommendation ?? null;

    if (!recommendation) {
      setActivePlanKey(null);
      setFocusedPalletCode(null);
      return;
    }

    setActivePlanKey(buildPlanOptionKey("recommended", 0, recommendation));
    setFocusedPalletCode(readDefaultFocusedPalletCode(recommendation));
  }, [result]);

  async function handleSubmit(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    if (isLoading || isConfirmingExit || isConfirmationUncertain) return;

    if (!formState.productId) { setError("Impossible : choisissez un produit a sortir."); return; }
    if (formState.targetQuantity.trim() && (!/^\d+(?:\.\d{1,3})?$/u.test(formState.targetQuantity) || Number(formState.targetQuantity) <= 0 || Number(formState.targetQuantity) > 999999999.999)) { setError("Impossible : la quantite cible doit etre positive avec trois decimales maximum."); return; }
    const request = buildRequest(formState);
    const fingerprint = criteriaFingerprint(request);
    const generation = ++calculationGeneration.current;
    capturedCreation.current = null;
    setIsLoading(true);
    setError(null);
    setConfirmationError(null);
    setConfirmationResult(null);

    try {
      const response = await calculatePalletExit(request);
      if (!mounted.current || generation !== calculationGeneration.current) return;
      resultCriteriaFingerprint.current = fingerprint;
      setResult(response);
    } catch (submitError) {
      if (!mounted.current || generation !== calculationGeneration.current) return;
      setResult(null);
      setError(submitError instanceof Error ? submitError.message : "Impossible : le calcul de sortie palette a échoué.");
    } finally {
      if (mounted.current && generation === calculationGeneration.current) setIsLoading(false);
    }
  }

  function updateForm<Key extends keyof ExitCalculationFormState>(
    key: Key,
    value: ExitCalculationFormState[Key],
  ): void {
    if (isConfirmingExit || isConfirmationUncertain) return;
    // Un critère modifié invalide aussi un résultat déjà reçu ; seul un nouveau calcul peut ouvrir une confirmation.
    calculationGeneration.current += 1;
    resultCriteriaFingerprint.current = null;
    setIsLoading(false);
    setResult(null);
    setActivePlanKey(null);
    setConfirmationError(null);
    setConfirmationResult(null);
    capturedCreation.current = null;
    setFormState((currentState) => {
      const next = { ...currentState, [key]: value };
      // FEFO strict garde les filtres de date mais refuse les profils qui inversent ou ignorent la rotation.
      if (next.optimizationMode === "FEFO_STRICT" && (next.dlcPreference === "LONGEST_DLC" || next.dlcPreference === "IGNORE_DLC")) {
        next.dlcPreference = "FEFO";
      }
      return next;
    });
  }

  function handleSelectPlan(planOption: PlanOption): void {
    if (confirmationResult || isConfirmingExit || isConfirmationUncertain) {
      return;
    }

    setActivePlanKey(planOption.key);
    setFocusedPalletCode(readDefaultFocusedPalletCode(planOption.plan));
    setConfirmationError(null);
    setConfirmationResult(null);
  }

  async function handleConfirmSelectedPlan(): Promise<void> {
    if (creationInFlight.current || !capabilities.canCreateExitMission || !result || !activePlanOption || isLoading || isConfirmingExit || confirmationResult ||
      resultCriteriaFingerprint.current !== criteriaFingerprint(buildRequest(formState)) || !activePlanOption.plan.proposalId) {
      return;
    }

    const plan = activePlanOption.plan;
    const proposalId = plan.proposalId;
    if (!proposalId) return;
    // Je capture aussi le corps du POST : après un timeout, seul ce même corps et cette même clé peuvent être rejoués.
    const intent = capturedCreation.current ?? {
      proposalId,
      request: structuredClone(result.request),
      selectedPalletCodes: plan.selectedPallets.map(candidate => candidate.code),
      planId: plan.id,
      reason: buildExitConfirmationReason(plan),
      idempotencyKey: buildExitConfirmationIdempotencyKey(proposalId),
    };
    capturedCreation.current = intent;
    creationInFlight.current = true;
    calculationGeneration.current += 1;
    setIsConfirmingExit(true);
    setConfirmationError(null);

    try {
      const response = await createPalletExitMission(intent);
      if (!mounted.current) return;

      setConfirmationResult(response);
      setConfirmationUncertain(false);
      capturedCreation.current = null;
      // La création est maintenant confirmée : le parent peut ouvrir la mission sans perdre une demande en attente.
      onNavigationProtectionChange?.(null);
      onOpenExitMission?.(response.mission.code);
    } catch (confirmError) {
      if (!mounted.current) return;
      const uncertain = isMoveResultUncertain(confirmError);
      setConfirmationUncertain(uncertain);
      if (!uncertain) capturedCreation.current = null;
      setConfirmationError(
        confirmError instanceof Error
          ? confirmError.message
          : "Impossible : la création de mission sortie palette a échoué.",
      );
    } finally {
      creationInFlight.current = false;
      if (mounted.current) setIsConfirmingExit(false);
    }
  }

  function handleFocusPallet(candidate: PalletExitCandidate): void {
    setFocusedPalletCode(candidate.code);
  }

  return (
    <section className="workspace pallet-exit-workspace" aria-labelledby="pallet-exit-title">
      <header className="workspace-header pallet-exit-page-header">
        <div>
          <p className="summary-kicker">DONJ STOCK PRO</p>
          <h2 id="pallet-exit-title">Préparer un prélèvement</h2>
          <p>
            Renseignez la mission, puis utilisez la liste de prélèvement : elle affiche l'ordre, le rack, le niveau et la
            profondeur exacts de chaque palette.
          </p>
        </div>
        <div className="status-chip status-chip-warning" aria-label="Résumé calcul sortie palette">
          {calculationSummary}
        </div>
      </header>

      <div className="pallet-exit-shell">
        <section className="form-panel pallet-exit-query-card" aria-label="Paramètres de calcul sortie palette">
          <div className="pallet-exit-query-heading">
            <div>
              <p className="summary-kicker">Paramètres</p>
              <h2>Mission de sortie</h2>
            </div>
            <span>Filtres utiles uniquement</span>
          </div>

          <form className="pallet-exit-query-form" onSubmit={(event) => void handleSubmit(event)}>
            <OperationScopeFields value={formState} sites={sites} disabled={isConfirmingExit || isConfirmationUncertain} onChange={(scope: OperationScopeInput) => {
              if (isConfirmingExit || isConfirmationUncertain) return;
              calculationGeneration.current += 1; resultCriteriaFingerprint.current = null; setResult(null); setActivePlanKey(null); setIsLoading(false);
              setFormState(previous => { const { siteId: _site, zoneId: _zone, ...rest } = previous;
                void _site; void _zone; return { ...rest, ...scope, aisle: "" }; });
            }} />
            <fieldset className="ui-fieldset" disabled={isConfirmingExit || isConfirmationUncertain}>
            <div className="pallet-exit-query-main-grid">
              <ProductSelector label="Produit a sortir" value={formState.productId} onChange={(id, product) => {
                if (isConfirmingExit || isConfirmationUncertain) return;
                updateForm("productId", id); setProductUnit(product?.unitLabel ?? ""); setResult(null);
              }} />



              <label className="field">
                <span>Lot</span>
                <input
                  aria-label="Lot a sortir"
                  maxLength={64}
                  placeholder="Ex : LOT-2026-001"
                  type="text"
                  value={formState.lotNumber}
                  onChange={(event) => updateForm("lotNumber", event.target.value)}
                />
              </label>

              <label className="field">
                <span>Quantite cible ({productUnit || "unite du produit"})</span>
                <input
                  aria-label="Quantite cible"
                  min="0"
                  step="0.001"
                  type="number"
                  value={formState.targetQuantity}
                  onChange={(event) => updateForm("targetQuantity", event.target.value)}
                />
              </label>

              <label className="field">
                <span>Profil DLC</span>
                <select
                  aria-label="Profil DLC client"
                  value={formState.dlcPreference}
                  onChange={(event) => updateForm("dlcPreference", readRequiredSelectValue(event))}
                >
                  {Object.entries(dlcPreferenceLabels).filter(([preference]) =>
                    formState.optimizationMode !== "FEFO_STRICT" || (preference !== "LONGEST_DLC" && preference !== "IGNORE_DLC"),
                  ).map(([dlcPreference, label]) => (
                    <option key={dlcPreference} value={dlcPreference}>
                      {label}
                    </option>
                  ))}
                </select>
              </label>

              <label className="field">
                <span>Rack</span>
                <select
                  aria-label="Rack a analyser"
                  value={formState.aisle}
                  onChange={(event) => updateForm("aisle", readSelectValue(event))}
                >
                  <option value="">Tous</option>
                  {aisleOptions.map((aisle) => (
                    <option key={aisle} value={aisle}>
                      Rack {aisle}
                    </option>
                  ))}
                </select>
              </label>

              <button className="primary-button pallet-exit-query-submit" type="submit" disabled={isLoading}>
                {isLoading ? "Calcul en cours..." : "Trouver les palettes"}
              </button>
            </div>

            <details className="pallet-exit-advanced-filters">
              <summary>Filtres avancés DLC, categorie de stockage et alternatives</summary>

              <div className="pallet-exit-advanced-grid">
                <label className="field">
                  <span>Mode calcul</span>
                  <select
                    aria-label="Mode optimisation sortie palette"
                    value={formState.optimizationMode}
                    onChange={(event) => updateForm("optimizationMode", readRequiredSelectValue(event))}
                  >
                    {Object.entries(optimizationModeLabels).map(([optimizationMode, label]) => (
                      <option key={optimizationMode} value={optimizationMode}>
                        {label}
                      </option>
                    ))}
                  </select>
                </label>

                <label className="field">
                  <span>DLC cible</span>
                  <input
                    aria-label="DLC cible"
                    type="date"
                    value={formState.targetDlc}
                    onChange={(event) => updateForm("targetDlc", event.target.value)}
                  />
                </label>

                <label className="field">
                  <span>Tolérance DLC (jours)</span>
                  <input
                    aria-label="Tolerance DLC en jours"
                    min="0"
                    max="3650"
                    step="1"
                    type="number"
                    value={formState.maxDlcDeltaDays}
                    onChange={(event) => updateForm("maxDlcDeltaDays", event.target.value)}
                  />
                </label>

                <label className="field">
                  <span>DLC minimale</span>
                  <input
                    aria-label="DLC minimale"
                    type="date"
                    value={formState.dlcFrom}
                    onChange={(event) => updateForm("dlcFrom", event.target.value)}
                  />
                </label>

                <label className="field">
                  <span>DLC maximale</span>
                  <input
                    aria-label="DLC maximale"
                    type="date"
                    value={formState.dlcTo}
                    onChange={(event) => updateForm("dlcTo", event.target.value)}
                  />
                </label>

                <CatalogueEntrySelector kind="STORAGE_CATEGORY" label="Catégorie de stockage sortie" value={formState.storageCategoryId} onChange={(id) => updateForm("storageCategoryId", id)} optional />

                <div className="pallet-exit-characteristics-row">
                  <PalletCharacteristicSelector
                    id="pallet-exit-characteristics"
                    label="Caractéristiques"
                    selectedIds={formState.palletCharacteristicIds}
                    onChange={(palletCharacteristicIds) => updateForm("palletCharacteristicIds", palletCharacteristicIds)}
                  />

                  <label className="field pallet-exit-alternatives-field">
                    <span>Alternatives</span>
                    <input
                      aria-label="Nombre d'alternatives"
                      min="0"
                      max="10"
                      step="1"
                      type="number"
                      value={formState.maxAlternatives}
                      onChange={(event) => updateForm("maxAlternatives", event.target.value)}
                    />
                  </label>
                </div>
              </div>

              <p className="helper-text">
                {dlcPreferenceHelp[formState.dlcPreference]} {optimizationModeHelp[formState.optimizationMode]}
              </p>
            </details>
            </fieldset>
          </form>

          {error && (
            <p className="form-message error" role="alert">
              {error}
            </p>
          )}
        </section>

        <section className="pallet-exit-results" aria-live="polite" aria-label="Résultat calcul sortie palette">
          {!!result?.stats.exclusions?.length && <aside className="ui-message warning" aria-label="Palettes écartées du calcul">
            <strong>{result.stats.eligiblePallets} sur {result.stats.totalMatchingPallets} disponibles pour cette sortie</strong>
            <ul>{result.stats.exclusions.map(({ reason, count }) => <li key={reason}>{reason} · {count}</li>)}</ul>
          </aside>}
          {!result && !error && (
            <article className="summary-panel pallet-exit-empty">
              <p className="summary-kicker">Mission cariste</p>
              <h2>La liste de prélèvement apparaîtra ici</h2>
              <p>
                L'écran mettra en avant les positions utiles : rack, niveau, profondeur, lot, DLC, poids et consigne
                d'accès.
              </p>
            </article>
          )}

          {result && !result.recommendation && (
            <article className="summary-panel pallet-exit-empty">
              <p className="summary-kicker">Aucun résultat</p>
              <h2>Aucune palette disponible</h2>
              <p>
                {result.stats.totalMatchingPallets > 0
                  ? "Vérifiez les motifs d’exclusion avant de relancer le calcul."
                  : "Vérifiez le site, le produit et le lot. Une palette sans date est exclue lorsqu’une période est demandée."}
              </p>
            </article>
          )}

          {result?.recommendation && activePlanOption && (
            <OperationalResultBoard
              activePlanKey={activePlanOption.key}
              activePlanOption={activePlanOption}
              activeConfirmationResult={activeConfirmationResult}
              confirmationError={confirmationError}
              confirmationResult={confirmationResult}
              focusedPalletCode={focusedPalletCode}
              isConfirmingExit={isConfirmingExit}
              isCalculating={isLoading}
              isConfirmationUncertain={isConfirmationUncertain}
              canCreateMission={capabilities.canCreateExitMission ?? false}
              planOptions={planOptions}
              onConfirmPlan={() => void handleConfirmSelectedPlan()}
              onFocusPallet={handleFocusPallet}
              onFocusPalletCodeChange={setFocusedPalletCode}
              onSelectPlan={handleSelectPlan}
              onViewRackMap={onViewRackMap}
            />
          )}
        </section>
      </div>
    </section>
  );
}

function OperationalResultBoard({
  activePlanKey,
  activePlanOption,
  activeConfirmationResult,
  confirmationError,
  confirmationResult,
  focusedPalletCode,
  isConfirmingExit,
  isCalculating,
  isConfirmationUncertain,
  canCreateMission,
  planOptions,
  onConfirmPlan,
  onFocusPallet,
  onFocusPalletCodeChange,
  onSelectPlan,
  onViewRackMap,
}: {
  readonly activePlanKey: string;
  readonly activePlanOption: PlanOption;
  readonly activeConfirmationResult: CreatePalletExitMissionResponse | null;
  readonly confirmationError: string | null;
  readonly confirmationResult: CreatePalletExitMissionResponse | null;
  readonly focusedPalletCode: string | null;
  readonly isConfirmingExit: boolean;
  readonly isCalculating: boolean;
  readonly isConfirmationUncertain: boolean;
  readonly canCreateMission: boolean;
  readonly planOptions: readonly PlanOption[];
  readonly onConfirmPlan: () => void;
  readonly onFocusPallet: (candidate: PalletExitCandidate) => void;
  readonly onFocusPalletCodeChange: (palletCode: string | null) => void;
  readonly onSelectPlan: (planOption: PlanOption) => void;
  readonly onViewRackMap: (target: RackMapTarget) => void;
}): ReactElement {
  const plan = activePlanOption.plan;
  const blockerCount = readPlanBlockerCount(plan);
  const isConfirmed = activeConfirmationResult !== null;
  const [showMap, setShowMap] = useState(false);

  return (
    <div className="pallet-exit-result-board">
      <article className={`summary-panel pallet-exit-command pallet-exit-command-${activePlanOption.kind}`}>
        <div className="pallet-exit-command-main">
          <div className="pallet-exit-command-title">
            <p className="summary-kicker">Liste de prélèvement</p>
            <h2>Palettes à aller chercher</h2>
            <p>
              {activePlanOption.label} • ordre de prélèvement optimisé • {formatAisleDetail(plan)}
            </p>
          </div>

        </div>

        <PlanOptionSwitcher
          activePlanKey={activePlanKey}
          disabled={confirmationResult !== null || isConfirmingExit || isConfirmationUncertain}
          planOptions={planOptions}
          onSelectPlan={onSelectPlan}
        />

        <div className="pallet-exit-command-metrics" aria-label="Résumé opérateur du plan de sortie">
          <MissionMetric label="Quantité sélectionnée" value={formatUnitQuantity(plan.totalQuantity, plan.unitLabel)} detail={formatTargetDetail(plan)} />
          <MissionMetric label="Manque" value={formatUnitQuantity(plan.missingQuantity, plan.unitLabel)} detail="Selon la quantité demandée" />
          <MissionMetric label="Surplus" value={formatUnitQuantity(plan.surplusQuantity, plan.unitLabel)} detail="Les palettes sortent entières" />
          <MissionMetric
            label="Positions"
            value={`${plan.palletCount}`}
            detail={`${plan.uniqueRackCount} rack${plan.uniqueRackCount > 1 ? "s" : ""}`}
          />
          <MissionMetric
            label="Temps estimé"
            value={formatMinutes(plan.accessCost.estimatedMinutes)}
            detail="Déplacements inclus"
          />
          <MissionMetric label="Accès" value={blockerCount === 0 ? "Direct" : "À libérer"} detail={formatBlockerDetail(plan)} />
        </div>

        <PalletExitContentSummary plan={plan} />

        {plan.warnings.length > 0 && (
          <div className="pallet-exit-warning-list" aria-label="Points d'attention du plan">
            {plan.warnings.map((warning) => (
              <p key={warning}>{rewriteWarningForOperator(warning)}</p>
            ))}
          </div>
        )}

        <p className="pallet-exit-confirm-note">
          Ce calcul ne réserve aucune palette. La création d’une mission réserve le stock pendant 30 minutes pour démarrer.
          Le cariste confirme ensuite chaque mouvement sur place.
          {plan.surplusQuantity > 0
            ? ` Surplus : ${formatUnitQuantity(plan.surplusQuantity, plan.unitLabel)} à ranger ou à réintégrer si une palette revient en stock.`
            : ""}
        </p>

        {isConfirmationUncertain && <p className="ui-message warning" role="alert">Résultat serveur non confirmé. Conservez ce plan et relancez la même création ; les palettes ne sont pas sorties par ce bouton.</p>}
        <div className="pallet-exit-command-actions">
          {canCreateMission ? <button className="primary-button ui-button pallet-exit-confirm-button" type="button"
            disabled={isCalculating || isConfirmingExit || isConfirmed || !plan.proposalId} onClick={onConfirmPlan}>
            {isConfirmed ? "Mission carriste créée" : isConfirmingExit ? "Création mission..." : "Créer la mission carriste"}
          </button> : <p className="helper-text">Votre rôle permet de consulter le calcul. La création de mission nécessite une autorisation.</p>}
          <span className={`pallet-exit-access-pill ${blockerCount === 0 ? "is-clear" : "is-blocked"}`}>
            {blockerCount === 0 ? "Accès direct" : `${blockerCount} palette${blockerCount > 1 ? "s" : ""} à déplacer`}
          </span>
        </div>

        {activeConfirmationResult && (
          <p className="form-message success" role="status">
            {activeConfirmationResult.message}
          </p>
        )}

        {confirmationError && (
          <p className="form-message error" role="alert">
            {confirmationError}
          </p>
        )}
      </article>

      <div className="pallet-exit-operator-grid">
        <PalletPickTable
          plan={plan}
          focusedPalletCode={focusedPalletCode}
          onFocusPallet={onFocusPallet}
          onViewRackMap={onViewRackMap}
        />

        <aside className="pallet-exit-visual-column" aria-label="Carte 3D des palettes à aller chercher">
          <button className="secondary-button ui-button" type="button" aria-expanded={showMap} onClick={() => setShowMap(value => !value)}>
            {showMap ? "Masquer la carte d'aide" : "Afficher la carte d'aide"}
          </button>
          {showMap && <PalletExitRackMapPreview
            plan={plan}
            focusedPalletCode={focusedPalletCode}
            onFocusPalletCodeChange={onFocusPalletCodeChange}
          />}
        </aside>
      </div>
    </div>
  );
}

function PlanOptionSwitcher({
  activePlanKey,
  disabled,
  planOptions,
  onSelectPlan,
}: {
  readonly activePlanKey: string;
  readonly disabled: boolean;
  readonly planOptions: readonly PlanOption[];
  readonly onSelectPlan: (planOption: PlanOption) => void;
}): ReactElement | null {
  if (planOptions.length <= 1) {
    return null;
  }

  return (
    <div className="pallet-exit-option-switcher" aria-label="Options de sortie palette">
      <div className="pallet-exit-option-track" role="group" aria-label="Plans proposés">
        {planOptions.map((planOption) => {
          const plan = planOption.plan;
          const isActive = planOption.key === activePlanKey;
          const blockerCount = readPlanBlockerCount(plan);

          return (
            <button
              key={planOption.key}
              className={`pallet-exit-option-button ${isActive ? "is-active" : ""}`}
              type="button"
              aria-pressed={isActive}
              disabled={disabled}
              onClick={() => onSelectPlan(planOption)}
            >
              <span className="pallet-exit-option-title">{planOption.shortLabel}</span>
              <span className="pallet-exit-option-meta">
                {plan.palletCount} palette{plan.palletCount > 1 ? "s" : ""} • {formatUnitQuantity(plan.totalQuantity, plan.unitLabel)}
              </span>
              <span className={`pallet-exit-option-access ${blockerCount === 0 ? "is-clear" : "is-blocked"}`}>
                {blockerCount === 0 ? "Direct" : `${blockerCount} bloqueur${blockerCount > 1 ? "s" : ""}`}
              </span>
              <small>
                {plan.uniqueRackCount} rack{plan.uniqueRackCount > 1 ? "s" : ""} •{" "}
                {formatMinutes(plan.accessCost.estimatedMinutes)}
              </small>
            </button>
          );
        })}
      </div>
    </div>
  );
}

function MissionMetric({
  label,
  value,
  detail,
}: {
  readonly label: string;
  readonly value: string;
  readonly detail: string;
}): ReactElement {
  return (
    <div className="pallet-exit-metric">
      <span>{label}</span>
      <strong>{value}</strong>
      <small>{detail}</small>
    </div>
  );
}

function PalletPickTable({
  plan,
  focusedPalletCode,
  onFocusPallet,
  onViewRackMap,
}: {
  readonly plan: PalletExitPlan;
  readonly focusedPalletCode: string | null;
  readonly onFocusPallet: (candidate: PalletExitCandidate) => void;
  readonly onViewRackMap: (target: RackMapTarget) => void;
}): ReactElement {
  const selectedCodes = useMemo(() => new Set(plan.selectedPallets.map((candidate) => candidate.code)), [plan]);

  return (
    <article className="summary-panel pallet-exit-pick-panel">
      <div className="pallet-exit-panel-heading">
        <div>
          <p className="summary-kicker">Positions exactes</p>
          <h3>Ordre de prélèvement</h3>
        </div>
        <span>{plan.selectedPallets.length} position{plan.selectedPallets.length > 1 ? "s" : ""}</span>
      </div>

      <div className="pallet-exit-pick-table-wrapper">
        <table className="pallet-exit-pick-table">
          <thead>
            <tr>
              <th scope="col">Ordre</th>
              <th scope="col">Palette</th>
              <th scope="col">Position exacte</th>
              <th scope="col">Accès / action</th>
            </tr>
          </thead>
          <tbody>
            {plan.selectedPallets.map((candidate, index) => (
              <PalletPickTableRow
                key={candidate.id}
                candidate={candidate}
                focused={focusedPalletCode === candidate.code}
                order={index + 1}
                selectedCodes={selectedCodes}
                onFocusPallet={onFocusPallet}
                onViewRackMap={onViewRackMap}
              />
            ))}
          </tbody>
        </table>
      </div>
    </article>
  );
}

function PalletPickTableRow({
  candidate,
  focused,
  order,
  selectedCodes,
  onFocusPallet,
  onViewRackMap,
}: {
  readonly candidate: PalletExitCandidate;
  readonly focused: boolean;
  readonly order: number;
  readonly selectedCodes: ReadonlySet<string>;
  readonly onFocusPallet: (candidate: PalletExitCandidate) => void;
  readonly onViewRackMap: (target: RackMapTarget) => void;
}): ReactElement {
  return (
    <tr className={focused ? "is-focused" : undefined}>
      <td data-label="Ordre">
        <span className="pallet-exit-order-badge">{order}</span>
      </td>
      <td data-label="Palette">
        <div className="pallet-exit-table-main">
          <strong>{candidate.code}</strong>
          <small>{formatProduct(candidate)}</small>
          <small>
            Lot {candidate.batchLotNumber ?? "-"} • DLC {formatDate(candidate.dlc)} •{" "}
            {formatQuantity(candidate.quantity)} {candidate.unitLabel}
          </small>
          <small>
            {candidate.palletSupportLabel} •{" "}
            {formatPalletCharacteristics(candidate.palletCharacteristics)}
          </small>
        </div>
      </td>
      <td data-label="Position exacte">
        <div className="pallet-exit-position-card">
          <strong>{formatRackLabel(candidate)}</strong>
          <div>
            <span>Niveau {candidate.level}</span>
            <span>Profondeur {candidate.depth.toString().padStart(2, "0")}</span>
          </div>
          <small>{candidate.currentLocationCode}</small>
        </div>
      </td>
      <td data-label="Accès / action">
        <div className="pallet-exit-access-actions">
          <AccessInstruction candidate={candidate} selectedCodes={selectedCodes} />
          <div className="pallet-exit-row-actions">
            <button
              className="pallet-exit-table-button"
              type="button"
              aria-pressed={focused}
              onClick={() => onFocusPallet(candidate)}
            >
              Centrer 3D
            </button>
            <button
              className="pallet-exit-table-button is-secondary"
              type="button"
              onClick={() => onViewRackMap(buildRackMapTarget(candidate))}
            >
              Carte complète
            </button>
          </div>
        </div>
      </td>
    </tr>
  );
}

function AccessInstruction({
  candidate,
  selectedCodes,
}: {
  readonly candidate: PalletExitCandidate;
  readonly selectedCodes: ReadonlySet<string>;
}): ReactElement {
  const blockerCodes = readUniqueBlockerCodes(candidate);
  const selectedBlockers = blockerCodes.filter((code) => selectedCodes.has(code));
  const externalBlockers = blockerCodes.filter((code) => !selectedCodes.has(code));

  if (externalBlockers.length > 0) {
    return (
      <span className="pallet-exit-access-chip is-blocked">
        À libérer
        <small>{formatBlockersBrief(externalBlockers)}</small>
      </span>
    );
  }

  if (selectedBlockers.length > 0) {
    return (
      <span className="pallet-exit-access-chip is-sequenced">
        Après palette devant
        <small>{formatBlockersBrief(selectedBlockers)}</small>
      </span>
    );
  }

  return (
    <span className="pallet-exit-access-chip is-clear">
      Direct
      <small>Pas de palette devant</small>
    </span>
  );
}

function buildExitConfirmationReason(plan: PalletExitPlan): string {
  return `Validation calcul sortie palette - ${plan.palletCount} palette${plan.palletCount > 1 ? "s" : ""}`;
}

/** L'identifiant serveur unique donne la même clé aux reprises, sans réduire sa précision à un hash court. */
function buildExitConfirmationIdempotencyKey(proposalId: string): string {
  return `exit-confirm:${proposalId}`;
}

/** Je compare les critères utiles après normalisation, sans inclure un simple libellé d'interface. */
function criteriaFingerprint(request: CalculatePalletExitRequest): string {
  return JSON.stringify({ ...request, lotNumber: request.lotNumber?.trim().toUpperCase(),
    palletCharacteristicIds: [...(request.palletCharacteristicIds ?? [])].sort() });
}

function buildRequest(formState: ExitCalculationFormState): CalculatePalletExitRequest {
  const request: CalculatePalletExitRequest = {
    productId: formState.productId,
    ...(formState.siteId ? { siteId: formState.siteId } : {}),
    ...(formState.zoneId ? { zoneId: formState.zoneId } : {}),
    dlcPreference: formState.dlcPreference,
    maxDlcDeltaDays: parseClampedIntegerField(formState.maxDlcDeltaDays, 90, 0, 3650),
    optimizationMode: formState.optimizationMode,
    maxAlternatives: parseClampedIntegerField(formState.maxAlternatives, 5, 0, 10),
  };

  if (formState.storageCategoryId) {
    request.storageCategoryId = formState.storageCategoryId;
  }

  if (formState.palletCharacteristicIds.length > 0) {
    request.palletCharacteristicIds = formState.palletCharacteristicIds;
  }

  if (formState.aisle) {
    request.aisle = formState.aisle;
  }

  if (formState.lotNumber.trim()) {
    request.lotNumber = formState.lotNumber.trim();
  }

  if (formState.targetQuantity.trim()) {
    const targetQuantity = parseNumberField(formState.targetQuantity, 0);

    if (targetQuantity > 0) {
      request.targetQuantity = targetQuantity;
    }
  }

  if (formState.targetDlc) {
    request.targetDlc = formState.targetDlc;
  }

  if (formState.dlcFrom) {
    request.dlcFrom = formState.dlcFrom;
  }

  if (formState.dlcTo) {
    request.dlcTo = formState.dlcTo;
  }

  return request;
}

function buildRackMapTarget(candidate: PalletExitCandidate): RackMapTarget {
  return {
    palletCode: candidate.code,
    locationCode: candidate.currentLocationCode,
    aisle: candidate.aisle,
    bay: candidate.bay,
    level: candidate.level,
    depth: candidate.depth,
  };
}

function readRequiredSelectValue<T extends string>(event: ChangeEvent<HTMLSelectElement>): T {
  return event.target.value as T;
}

function readSelectValue<T extends string>(event: ChangeEvent<HTMLSelectElement>): T | "" {
  return event.target.value as T | "";
}

function buildAisleOptions(rackOptions: readonly RackEditorSummary[], result: CalculatePalletExitResponse | null): string[] {
  const aisles = new Set<string>();

  for (const rack of rackOptions) {
    if (rack.archivedAt === null) {
      aisles.add(rack.aisle);
    }
  }

  for (const plan of [result?.recommendation, ...(result?.alternatives ?? [])]) {
    for (const candidate of plan?.selectedPallets ?? []) {
      aisles.add(candidate.aisle);
    }
  }

  return [...aisles].sort((left, right) => left.localeCompare(right));
}

function buildPlanOptions(result: CalculatePalletExitResponse | null): PlanOption[] {
  const recommendation = result?.recommendation ?? null;
  const alternatives = result?.alternatives ?? [];

  if (!recommendation) {
    return [];
  }

  return [
    {
      key: buildPlanOptionKey("recommended", 0, recommendation),
      label: "Plan recommandé",
      shortLabel: "Recommandé",
      kind: "recommended",
      index: 0,
      plan: recommendation,
    },
    ...alternatives.map((plan, index) => ({
      key: buildPlanOptionKey("alternative", index + 1, plan),
      label: `Option ${index + 1}`,
      shortLabel: `Option ${index + 1}`,
      kind: "alternative" as const,
      index: index + 1,
      plan,
    })),
  ];
}

function buildPlanOptionKey(kind: PlanOptionKind, index: number, plan: PalletExitPlan): string {
  return `${kind}:${index}:${plan.id}`;
}

function readDefaultFocusedPalletCode(plan: PalletExitPlan): string | null {
  return plan.selectedPallets.length === 1 ? plan.selectedPallets[0]?.code ?? null : null;
}

function readPlanBlockerCount(plan: PalletExitPlan): number {
  return new Set([...plan.blockedByPalletCodes, ...plan.depthBlockedByPalletCodes, ...plan.heightBlockedByPalletCodes])
    .size;
}

function formatProduct(candidate: PalletExitCandidate): string {
  const productId = candidate.productName ?? candidate.productReference ?? "Produit";
  const productFormat = candidate.formatLabel ?? "Format non renseigne";

  return candidate.isMixed ? `${productId} • ${productFormat} • palette mixte` : `${productId} • ${productFormat}`;
}

function formatRackLabel(candidate: PalletExitCandidate): string {
  return `Rack ${candidate.aisle}${candidate.bay.toString().padStart(2, "0")}`;
}

function formatAisleDetail(plan: PalletExitPlan): string {
  const aisles = [...new Set(plan.selectedPallets.map((candidate) => candidate.aisle))].sort((left, right) =>
    left.localeCompare(right),
  );

  if (aisles.length === 0) {
    return "Aucune allée disponible";
  }

  return aisles.length === 1 ? `Allée ${aisles[0]}` : `Allées ${aisles.join(", ")}`;
}

function formatTargetDetail(plan: PalletExitPlan): string {
  if (plan.targetQuantity === null) {
    return "Sans cible saisie";
  }

  return `Cible ${formatUnitQuantity(plan.targetQuantity, plan.unitLabel)} • ${formatPlanGap(plan)}`;
}

function formatBlockerDetail(plan: PalletExitPlan): string {
  const blockerCodes = [
    ...new Set([...plan.blockedByPalletCodes, ...plan.depthBlockedByPalletCodes, ...plan.heightBlockedByPalletCodes]),
  ];

  if (blockerCodes.length === 0) {
    return "Aucune palette devant";
  }

  return `${blockerCodes.length} palette${blockerCodes.length > 1 ? "s" : ""} à déplacer`;
}

function formatBlockersBrief(palletCodes: readonly string[]): string {
  if (palletCodes.length === 0) {
    return "Aucun";
  }

  const visibleCodes = palletCodes.slice(0, 2).join(", ");
  const remainingCount = palletCodes.length - 2;

  return remainingCount > 0 ? `${visibleCodes} +${remainingCount}` : visibleCodes;
}

function readUniqueBlockerCodes(candidate: PalletExitCandidate): string[] {
  return [
    ...new Set([
      ...candidate.depthBlockedByPalletCodes,
      ...candidate.heightBlockedByPalletCodes,
      ...candidate.blockedByPalletCodes,
    ]),
  ];
}

function rewriteWarningForOperator(warning: string): string {
  return warning
    .replace("score global", "choix global")
    .replace("palette(s) non selectionnee(s)", "palette(s) non sélectionnée(s)")
    .replace("deplacees", "déplacées");
}

function formatDate(value: string | null): string {
  if (!value) {
    return "-";
  }

  const isoDateMatch = /^(\d{4})-(\d{2})-(\d{2})/u.exec(value);

  if (isoDateMatch) {
    const [, year, month, day] = isoDateMatch;

    if (year && month && day) {
      return new Intl.DateTimeFormat("fr-FR").format(new Date(Number(year), Number(month) - 1, Number(day)));
    }
  }

  const parsedDate = new Date(value);

  if (Number.isNaN(parsedDate.getTime())) {
    return value;
  }

  return new Intl.DateTimeFormat("fr-FR").format(parsedDate);
}

function formatMinutes(value: number): string {
  if (!Number.isFinite(value) || value <= 0) {
    return "-";
  }

  return `≈ ${value.toLocaleString("fr-FR", { maximumFractionDigits: 1 })} min`;
}

function formatUnitQuantity(value: number, unitLabel: string): string {
  return `${value.toLocaleString("fr-FR", { maximumFractionDigits: 3 })} ${unitLabel}`;
}

function formatQuantity(value: string | null): string {
  if (!value) {
    return "-";
  }

  const parsed = Number(value);

  if (!Number.isFinite(parsed)) {
    return value;
  }

  return parsed.toLocaleString("fr-FR", { maximumFractionDigits: 3 });
}

function formatPlanGap(plan: PalletExitPlan): string {
  if (plan.targetQuantity === null || plan.quantityGap === null) {
    return "quantité non renseignée";
  }

  if (plan.quantityGap === 0) {
    return "objectif exact";
  }

  if (plan.quantityGap > 0) {
    return `+${formatUnitQuantity(plan.quantityGap, plan.unitLabel)} de surplus`;
  }

  return `${formatUnitQuantity(Math.abs(plan.quantityGap), plan.unitLabel)} manquant`;
}

function parseClampedIntegerField(value: string, fallback: number, min: number, max: number): number {
  const parsed = Number(value);

  if (!Number.isInteger(parsed)) {
    return fallback;
  }

  return Math.min(max, Math.max(min, parsed));
}

function parseNumberField(value: string, fallback: number): number {
  const parsed = Number(value);

  return Number.isFinite(parsed) ? parsed : fallback;
}
