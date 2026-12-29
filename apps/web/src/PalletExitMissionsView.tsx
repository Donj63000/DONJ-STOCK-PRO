import {MissionPreparationConfirmation} from "./MissionPreparationConfirmation";
/**
 * Commentaire pedagogique :
 * Ce fichier concerne l interface utilisateur React utilisee sur PC et mobile.
 * Le composant React affiche ou prepare une action, mais ne devient jamais source de verite du stock.
 * Je commente ce code pour rendre l intention lisible et eviter les modifications futures dangereuses.
 * Les commentaires expliquent l intention metier sans changer le comportement du code.
 */
import type { ReactElement } from "react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type {
  PalletExitMissionDetails,
  PalletExitMissionScanVerification,
  PalletExitMissionLocationRejectionReasonDto,
  PalletExitMissionSummary,
  PalletExitMissionRestackSuggestionResponse,
} from "@rack-stock-pro/contracts";
import {
  ApiClientError,
  abortPalletExitMission,
  getPalletExitMission,
  listPalletExitMissions,
  rejectPalletExitMissionLocation,
  removePalletExitMissionPallet,
  restackPalletExitMissionPallet,
  suggestPalletExitMissionRestack,
  recoverPalletExitMissionRestack,
  shipPalletExitMissionTarget,
  startPalletExitMission,
} from "./apiClient";
import { createIdempotencyKey, readOperatorErrorMessage } from "./operatorActionHelpers";
import type { NavigationProtection, UiCapabilities } from "./uiCapabilities";
import { isMoveResultUncertain } from "./moveIntent";
import { PalletExitContentSummary } from "./PalletExitContentSummary";
import { palletStatusLabels } from "./productLabels";
import { LocationAddress } from "./LocationAddress";
import { MissionScanConfirmation } from "./MissionScanConfirmation";

interface PalletExitMissionsViewProps {
  readonly initialMissionCode?: string | null;
  readonly canRecover?: boolean;
  readonly onReplan?: () => void;
  readonly onReportAnomaly?: (missionCode: string) => void;
  readonly capabilities?: Partial<UiCapabilities>;
  readonly onNavigationProtectionChange?: (protection: NavigationProtection | null) => void;
}

type AbortReason = "OPERATOR_CANCELLED" | "PALLET_NOT_FOUND" | "RACK_MISMATCH" | "SAFETY_STOP" | "OTHER";

const rejectionReasons: Array<{
  readonly value: PalletExitMissionLocationRejectionReasonDto;
  readonly label: string;
}> = [
  { value: "OCCUPIED", label: "Deja occupe" },
  { value: "DAMAGED_RACK", label: "Rack abime" },
  { value: "ACCESS_BLOCKED", label: "Acces impossible" },
  { value: "PALLET_TOO_HIGH", label: "Palette trop haute" },
  { value: "PALLET_TOO_HEAVY", label: "Palette trop lourde" },
  { value: "UNSTABLE", label: "Instable" },
  { value: "SAFETY_ORDER", label: "Consigne securite" },
  { value: "OTHER", label: "Autre" },
];

export function PalletExitMissionsView({ initialMissionCode = null, capabilities = {}, canRecover = capabilities.canSuperviseExitMission ?? false,
  onReplan, onReportAnomaly, onNavigationProtectionChange }: PalletExitMissionsViewProps): ReactElement {
  const [missions, setMissions] = useState<PalletExitMissionSummary[]>([]);
  const [listPage, setListPage] = useState(1);
  const [listStatus, setListStatus] = useState<"OPEN" | "ALL">("OPEN");
  const [totalMissions, setTotalMissions] = useState(0);
  // Le détail et la liste se chargent séparément. La réussite de l'un ne garantit
  // pas que le cariste possède la liste complète de ses interventions.
  const [listError, setListError] = useState<string | null>(null);
  const listGeneration = useRef(0);
  const [selectedMissionCode, setSelectedMissionCode] = useState<string | null>(initialMissionCode);
  const [mission, setMission] = useState<PalletExitMissionDetails | null>(null);
  const [isLoadingList, setIsLoadingList] = useState(true);
  const [isLoadingMission, setIsLoadingMission] = useState(false);
  const [pendingAction, setPendingAction] = useState<string | null>(null);
  const [isActionUncertain, setActionUncertain] = useState(false);
  const uncertainIntent = useRef<{ action: string; handler: (key: string) => Promise<{ mission: PalletExitMissionDetails; message: string }> } | null>(null);
  const [showRejectReasons, setShowRejectReasons] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [restackDraft, setRestackDraft] = useState<PalletExitMissionRestackSuggestionResponse | null>(null);
  const [isPreparingRestack, setIsPreparingRestack] = useState(false);
  const preparationGeneration = useRef(0);
  const missionLoadGeneration = useRef(0);
  const actionKeys = useRef(new Map<string, string>());
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; preparationGeneration.current += 1; missionLoadGeneration.current += 1; };
  }, []);
  // Je retiens l'action et son adresse si le serveur peut l'avoir reçue ; seule cette même confirmation reste rejouable.
  useEffect(() => {
    onNavigationProtectionChange?.({ pending: pendingAction !== null, uncertain: isActionUncertain });
    return () => onNavigationProtectionChange?.(null);
  }, [pendingAction, isActionUncertain, onNavigationProtectionChange]);

  const loadList = useCallback(async (): Promise<void> => {
    const generation = ++listGeneration.current;
    setIsLoadingList(true);
    setListError(null);
    try {
      const response = await listPalletExitMissions({ page: listPage, pageSize: 25, status: listStatus });
      if (!mounted.current || generation !== listGeneration.current) return;
      setMissions(response.missions);
      setTotalMissions(response.total);

      const firstCode = response.missions[0]?.code;
      if (firstCode) setSelectedMissionCode(current => current ?? firstCode);
    } catch (loadError) {
      if (!mounted.current || generation !== listGeneration.current) return;
      setMissions([]);
      setListError(readOperatorErrorMessage(loadError, "Impossible de relire les missions du cariste."));
    } finally {
      if (mounted.current && generation === listGeneration.current) setIsLoadingList(false);
    }
  }, [listPage, listStatus]);

  const loadMission = useCallback(async (missionCode: string): Promise<void> => {
    const generation = ++missionLoadGeneration.current;
    preparationGeneration.current += 1;
    setRestackDraft(null);
    setIsPreparingRestack(false);
    setIsLoadingMission(true);
    setError(null);

    try {
      const details = await getPalletExitMission(missionCode);
      if (generation !== missionLoadGeneration.current) return;
      setMission(details);
      setSelectedMissionCode(details.code);
      setShowRejectReasons(false);
    } catch (loadError) {
      if (generation !== missionLoadGeneration.current) return;
      setMission(null);
      setError(readOperatorErrorMessage(loadError, "Impossible : cette mission sortie palette n'a pas pu etre chargee."));
    } finally {
      if (generation === missionLoadGeneration.current) setIsLoadingMission(false);
    }
  }, []);

  useEffect(() => {
    void loadList();
  }, [loadList]);

  useEffect(() => {
    if (initialMissionCode) {
      setSelectedMissionCode(initialMissionCode);
    }
  }, [initialMissionCode, loadMission]);

  useEffect(() => {
    if (!selectedMissionCode) {
      return;
    }

    void loadMission(selectedMissionCode);
  }, [selectedMissionCode, loadMission]);

  const missionMetrics = useMemo(() => buildMissionMetrics(mission), [mission]);
  const nextPalletCode = restackDraft?.palletCode ?? mission?.nextInstruction.palletCode;
  const nextLocationCode = mission?.nextInstruction.action === "RESTACK"
    ? (restackDraft ? restackDraft.destination?.toLocationCode : mission.nextInstruction.destination?.toLocationCode)
    : mission?.pallets.find(pallet => pallet.code === nextPalletCode)?.currentLocationCode;

  /** Choisir une autre palette affiche d'abord son adresse exacte ; aucune confirmation physique n'est encore envoyée. */
  async function prepareRestack(palletCode: string): Promise<void> {
    if (!capabilities.canExecuteExitMission || !mission || isActionUncertain) return;
    const generation = ++preparationGeneration.current;
    setIsPreparingRestack(true);
    setRestackDraft(null);
    setError(null);
    setShowRejectReasons(false);
    try {
      const draft = await suggestPalletExitMissionRestack(mission.code, palletCode);
      if (generation !== preparationGeneration.current) return;
      if (draft.missionVersion !== mission.version) {
        await loadMission(mission.code);
        setError("La mission a changé. Vérifiez la nouvelle instruction puis préparez de nouveau la remise.");
        return;
      }
      setRestackDraft(draft);
    } catch (prepareError) {
      if (generation === preparationGeneration.current) setError(readOperatorErrorMessage(prepareError, "Impossible : la remise n'a pas pu être préparée."));
    } finally {
      if (generation === preparationGeneration.current) setIsPreparingRestack(false);
    }
  }

  async function runMissionAction(
    actionLabel: string,
    handler: (idempotencyKey: string) => Promise<{ mission: PalletExitMissionDetails; message: string }>,
  ): Promise<void> {
    const permitted = actionLabel.startsWith("recover") ? capabilities.canSuperviseExitMission : capabilities.canExecuteExitMission;
    if (!permitted || pendingAction !== null || (uncertainIntent.current && uncertainIntent.current.action !== actionLabel)) {
      return;
    }

    setPendingAction(actionLabel);
    setError(null);
    setMessage(null);
    const intentKey = `${mission?.code}:${mission?.version}:${actionLabel}`;
    const idempotencyKey = actionKeys.current.get(intentKey) ?? createIdempotencyKey(`exit-mission-${actionLabel}`);
    actionKeys.current.set(intentKey, idempotencyKey);

    try {
      const response = await (uncertainIntent.current?.handler ?? handler)(idempotencyKey);
      if (!mounted.current) return;
      actionKeys.current.delete(intentKey);
      uncertainIntent.current = null;
      setActionUncertain(false);
      preparationGeneration.current += 1;
      setRestackDraft(null);
      setMission(response.mission);
      setMessage(response.message);
      setShowRejectReasons(false);
      await loadList();
    } catch (actionError) {
      if (!mounted.current) return;
      const uncertain = isMoveResultUncertain(actionError);
      setActionUncertain(uncertain);
      uncertainIntent.current = uncertain ? { action: actionLabel, handler: uncertainIntent.current?.handler ?? handler } : null;
      if (actionError instanceof ApiClientError && !uncertain) {
        actionKeys.current.delete(intentKey);
        if (actionError.status === 409 && mission) {
          await loadMission(mission.code);
          setError(`${actionError.message} Vérifiez l'instruction actualisée et confirmez à nouveau l'action terrain.`);
          return;
        }
      }
      setError(readOperatorErrorMessage(actionError, "Impossible : l'action carriste n'a pas pu etre enregistree."));
      // Après un timeout, la même action conserve sa clé : le serveur peut l'avoir déjà enregistrée.
    } finally {
      if (mounted.current) setPendingAction(null);
    }
  }

  return (
    <section className="workspace pallet-exit-missions-workspace" aria-labelledby="pallet-exit-missions-title">
      <header className="workspace-header">
        <div>
          <h2 id="pallet-exit-missions-title">Missions du cariste</h2>
          <p>
            Suivez les étapes de retrait et de remise en rack. L’expédition reste une opération distincte.
          </p>
        </div>
        <button className="secondary-button" type="button" disabled={isLoadingList || pendingAction !== null || isActionUncertain} onClick={() => {
          void loadList();
          if (selectedMissionCode) void loadMission(selectedMissionCode);
        }}>
          Actualiser
        </button>
      </header>

      <div className="pallet-exit-missions-shell">
        <aside className="summary-panel pallet-exit-missions-list" aria-label="Missions sortie palette">
          <div className="section-title-row">
            <h2>Missions</h2>
            <span>{isLoadingList ? "Chargement…" : listError ? "Liste indisponible" : `${totalMissions} mission${totalMissions > 1 ? "s" : ""}`}</span>
          </div>

          <label className="field">État des missions <select aria-label="État des missions" value={listStatus} disabled={pendingAction !== null || isActionUncertain}
            onChange={event => { setListPage(1); setListStatus(event.target.value === "ALL" ? "ALL" : "OPEN"); }}>
            <option value="OPEN">Missions non terminées</option><option value="ALL">Tout l'historique</option>
          </select></label>
          <div className="section-title-row">
            <button type="button" className="secondary-button" disabled={listPage === 1 || isLoadingList || pendingAction !== null || isActionUncertain} onClick={() => setListPage(page => page-1)}>Page précédente</button>
            <span>Page {listPage}</span>
            <button type="button" className="secondary-button" disabled={Boolean(listError) || listPage*25 >= totalMissions || isLoadingList || pendingAction !== null || isActionUncertain} onClick={() => setListPage(page => page+1)}>Page suivante</button>
          </div>

          {listError && <p className="form-message error" role="alert">
            {listError} Utilisez « Actualiser » pour vérifier les missions avant un retrait.
          </p>}
          {missions.length === 0 && !isLoadingList && !listError && (
            <p className="empty-state-text">
              {/* Le filtre ouvert peut être vide alors que les missions terminées restent dans l'historique. */}
              {listStatus === "OPEN"
                ? "Aucune mission non terminée. Sélectionnez « Tout l'historique » pour consulter les missions terminées."
                : "Aucune mission dans l'historique. Lancez un calcul de sortie palette puis créez une mission."}
            </p>
          )}

          <div className="pallet-exit-mission-list-items">
            {!isLoadingList && !listError && missions.map((missionSummary) => (
              <button
                key={missionSummary.id}
                className={`pallet-exit-mission-list-item ${missionSummary.code === mission?.code ? "active" : ""}`}
                type="button"
                disabled={pendingAction !== null || isActionUncertain}
                onClick={() => setSelectedMissionCode(missionSummary.code)}
              >
                <span className="pallet-exit-mission-list-code">{missionSummary.code}</span>
                <span>{formatMissionStatus(missionSummary.status)}</span>
                <small>
                  {missionSummary.targetPalletCodes.join(", ")}
                  {missionSummary.blockerCount > 0
                    ? ` - ${missionSummary.blockerCount} bloqueur(s)`
                    : " - acces direct"}
                </small>
              </button>
            ))}
          </div>
        </aside>

        <main className="pallet-exit-mission-board">
          {onReportAnomaly && selectedMissionCode && (capabilities.canExecuteExitMission || capabilities.canSuperviseExitMission) && <button type="button" disabled={pendingAction !== null || isActionUncertain || isLoadingMission} onClick={() => onReportAnomaly(selectedMissionCode)}>Signaler un problème sur cette mission</button>}
          {error && (
            <p className="form-message error" role="alert">
              {error}
            </p>
          )}

          {message && (
            <p className="form-message success" role="status">
              {message}
            </p>
          )}
          {isActionUncertain && <div className="ui-message warning" role="alert"><p>Résultat serveur non confirmé. Gardez cette mission et rejouez uniquement la même confirmation, avec la palette et l'adresse déjà affichées.</p>
            <button className="primary-button ui-button" type="button" disabled={pendingAction !== null} onClick={() => {
              const intent = uncertainIntent.current;
              if (intent) void runMissionAction(intent.action, intent.handler);
            }}>Réessayer la même confirmation</button></div>}

          {!mission && !listError && !error && !isLoadingList && !isLoadingMission && missions.length > 0 && (
            <article className="summary-panel pallet-exit-mission-empty">
              <h2>Sélectionnez une mission</h2>
              <p>Les missions apparaissent ici après validation d'un calcul de sortie de palette.</p>
            </article>
          )}

          {mission && (
            <>
              {mission.stopRequestedAt && mission.status === "WAITING_RESTACK" && <p className="form-message" role="status">
                Arrêt demandé : seules les remises des palettes déjà sorties sont autorisées.
              </p>}
              {mission.stopReason === "EXPIRED" ? <p className="ui-message warning" role="status">
                La réservation a expiré avant le démarrage. Aucun mouvement effectué. Relancez le calcul ou la préparation de commande.
              </p> : mission.requiresReplanning && <p className="form-message error" role="alert">
                Cette mission ne peut plus reprendre les retraits ou les sorties. Après l'arrêt sûr, corrigez le stock puis créez une nouvelle mission.
              </p>}
              {mission.status === "ABORTED" && onReplan && <button className="secondary-button" type="button" onClick={onReplan}>Nouveau calcul sortie</button>}

              {/* Je mets le geste terrain avant les chiffres secondaires : l’ordre du serveur reste intact. */}
              <article className="summary-panel pallet-exit-mission-current-action">
                <div className="section-title-row">
                  <div>
                    <p className="summary-kicker">Prochaine action</p>
                    <h2>{mission.nextInstruction.title}</h2>
                  </div>
                  <span className="ui-badge">{formatMissionAction(mission.nextInstruction.action)}</span>
                </div>

                <p className="pallet-exit-mission-instruction">{mission.nextInstruction.description}</p>
                {mission.status === "READY" && mission.expiresAt && <p>
                  Démarrez avant le <time dateTime={mission.expiresAt}>{new Date(mission.expiresAt).toLocaleString("fr-FR")}</time>.
                </p>}
                {mission.operatorDisplayName && <p>Cariste en charge · <strong>{mission.operatorDisplayName}</strong></p>}
                {mission.removedPalletCodes.length > 0 && <p className="ui-message warning">
                  Hors rack à remettre · <strong>{mission.removedPalletCodes.join(", ")}</strong>
                </p>}
                {nextPalletCode && <div className="mission-next-location">
                  <strong>{nextPalletCode}</strong>
                  <LocationAddress compact label={mission.nextInstruction.action === "RESTACK" ? "Destination proposée" : "Adresse actuelle"}
                    code={nextLocationCode} />
                </div>}

                {capabilities.canExecuteExitMission ? <MissionActionPanel key={`${mission.code}:${mission.version}:${mission.nextInstruction.action}`}
                  mission={mission}
                  pendingAction={pendingAction ?? (isLoadingMission || isPreparingRestack || isActionUncertain ? "loading" : null)}
                  restackDraft={restackDraft}
                  onPrepareRestack={palletCode => void prepareRestack(palletCode)}
                  showRejectReasons={showRejectReasons}
                  onShowRejectReasons={() => setShowRejectReasons(true)}
                  onHideRejectReasons={() => setShowRejectReasons(false)}
                  onStart={() =>
                    void runMissionAction("start", idempotencyKey =>
                      startPalletExitMission(mission.code, { expectedMissionVersion: mission.version, idempotencyKey }),
                    )
                  }
                  allowManual={capabilities.canSuperviseExitMission ?? false}
                  onRemove={(palletCode, verification) =>
                    void runMissionAction(`remove-${palletCode}`, idempotencyKey =>
                      removePalletExitMissionPallet(mission.code, {
                        palletCode,
                        verification,
                        expectedMissionVersion: mission.version,
                        idempotencyKey,
                      }),
                    )
                  }
                  onShipTarget={(palletCode, verification,destinationVerification) =>
                    void runMissionAction(`ship-${palletCode}`, idempotencyKey =>
                      shipPalletExitMissionTarget(mission.code, {
                        palletCode,
                        verification,...(destinationVerification?{destinationVerification}:{}),
                        expectedMissionVersion: mission.version,
                        idempotencyKey,
                      }),
                    )
                  }
                  onRestack={(palletCode, toLocationCode, expectedMissionVersion, verification) =>
                    void runMissionAction(`restack-${palletCode}-${toLocationCode}`, idempotencyKey =>
                      restackPalletExitMissionPallet(mission.code, {
                        palletCode,
                        verification,
                        toLocationCode,
                        expectedMissionVersion,
                        idempotencyKey,
                      }),
                    )
                  }
                  onRejectLocation={(locationCode, reason) =>
                    void runMissionAction(`reject-${locationCode}-${reason}`, idempotencyKey =>
                      rejectPalletExitMissionLocation(mission.code, {
                        locationCode,
                        reason,
                        expectedMissionVersion: mission.version,
                        idempotencyKey,
                      }),
                    )
                  }
                  onAbort={(reason) =>
                    void runMissionAction(`abort-${reason}`, idempotencyKey =>
                      abortPalletExitMission(mission.code, {
                        reason,
                        expectedMissionVersion: mission.version,
                        idempotencyKey,
                      }),
                    )
                  }
                /> : <p className="ui-message" role="status">Consultation de la mission : votre rôle ne permet pas de confirmer les gestes terrain.</p>}
                {isPreparingRestack && <p role="status">Préparation de la destination de remise...</p>}
                {canRecover && capabilities.canSuperviseExitMission && (mission.status === "NEEDS_RECOUNT" || (mission.status === "WAITING_RESTACK" && mission.stopRequestedAt !== null && mission.requiresReplanning)) && <MissionRecoveryForm mission={mission}
                  isPending={pendingAction !== null || isActionUncertain} onRecover={(reason, confirmedOutsidePalletCodes) =>
                    void runMissionAction(`recover-${JSON.stringify(confirmedOutsidePalletCodes)}-${reason}`, idempotencyKey =>
                      recoverPalletExitMissionRestack(mission.code, { expectedMissionVersion: mission.version, reason, confirmedOutsidePalletCodes, idempotencyKey }))} />}
              </article>

              <article className={`summary-panel pallet-exit-mission-hero status-${mission.status.toLowerCase()}`}>
                <div>
                  <p className="summary-kicker">{formatMissionStatus(mission.status)}</p>
                  <h2>{mission.code}</h2>
                  <p>
                    Rack(s) : {mission.rackLabels.length > 0 ? mission.rackLabels.join(", ") : "non renseigne"} -
                    cible(s) : {mission.targetPalletCodes.join(", ")}
                  </p>
                </div>
                <div className="pallet-exit-mission-hero-metrics">
                  {missionMetrics.map((metric) => (
                    <MissionMetricCard key={metric.label} label={metric.label} value={metric.value} detail={metric.detail} />
                  ))}
                </div>
              </article>

              <section className="ui-panel exit-commercial-summary" aria-label="Quantités de la mission">
                <h3>Sortie de palettes entières</h3>
                <dl><div><dt>Quantité sélectionnée</dt><dd>{mission.plan.totalQuantity} {mission.plan.unitLabel}</dd></div>
                  <div><dt>Manque</dt><dd>{mission.plan.missingQuantity} {mission.plan.unitLabel}</dd></div>
                  <div><dt>Surplus</dt><dd>{mission.plan.surplusQuantity} {mission.plan.unitLabel}</dd></div></dl>
              </section>
              <PalletExitContentSummary plan={mission.plan} />

              <article className="summary-panel pallet-exit-mission-pallets">
                <div className="section-title-row">
                  <h2>Palettes de la mission</h2>
                  <span>etat reel</span>
                </div>
                <div className="pallet-exit-mission-pallet-grid">
                  {mission.pallets.map((pallet) => (
                    <div key={pallet.code} className={`pallet-exit-mission-pallet-card role-${pallet.role.toLowerCase()}`}>
                      <strong>{pallet.code}</strong>
                      <span>{pallet.role === "TARGET" ? "Cible" : "Bloqueuse"}</span>
                      <small>
                        Initial : {pallet.initialLocationCode ?? "sans emplacement"} - actuel :{" "}
                        {/* L'expédition est définitive ; une ancienne sortie temporaire ne décrit plus la position courante. */}
                        {pallet.currentStatus === "SHIPPED"
                          ? "sortie définitive du stock, sans emplacement"
                          : (pallet.currentLocationCode ?? "sur fourches / temporaire")}
                      </small>
                      <LocationAddress code={pallet.currentLocationCode} label="Adresse actuelle" compact />
                      <small>
                        Statut : {palletStatusLabels[pallet.currentStatus]}
                        {pallet.isRemoved && pallet.currentStatus !== "SHIPPED" ? " - sortie temp." : ""}
                        {pallet.isShipped ? " - sortie stock" : pallet.isPrepared?" - préparée au quai, départ restant":""}
                        {pallet.isRestacked ? " - remise" : ""}
                      </small>
                    </div>
                  ))}
                </div>
              </article>
            </>
          )}

          {isLoadingMission && (
            <p className="form-message" role="status">
              Chargement de la mission...
            </p>
          )}
        </main>
      </div>
    </section>
  );
}

function MissionActionPanel({
  mission,
  pendingAction,
  showRejectReasons,
  onShowRejectReasons,
  onHideRejectReasons,
  onStart,
  allowManual,
  onRemove,
  onShipTarget,
  onRestack,
  restackDraft,
  onPrepareRestack,
  onRejectLocation,
  onAbort,
}: {
  readonly mission: PalletExitMissionDetails;
  readonly pendingAction: string | null;
  readonly showRejectReasons: boolean;
  readonly onShowRejectReasons: () => void;
  readonly onHideRejectReasons: () => void;
  readonly onStart: () => void;
  readonly allowManual: boolean;
  readonly onRemove: (palletCode: string, verification:PalletExitMissionScanVerification) => void;
  readonly onShipTarget: (palletCode: string, verification:PalletExitMissionScanVerification,destinationVerification?:PalletExitMissionScanVerification) => void;
  readonly onRestack: (palletCode: string, toLocationCode: string, expectedMissionVersion: number, verification:PalletExitMissionScanVerification) => void;
  readonly restackDraft: PalletExitMissionRestackSuggestionResponse | null;
  readonly onPrepareRestack: (palletCode: string) => void;
  readonly onRejectLocation: (locationCode: string, reason: PalletExitMissionLocationRejectionReasonDto) => void;
  readonly onAbort: (reason: AbortReason) => void;
}): ReactElement {
  const instruction = mission.nextInstruction;
  const [chosenPalletCode,setChosenPalletCode]=useState<string|null>(null);
  const primaryPalletCode = chosenPalletCode ?? restackDraft?.palletCode ?? instruction.palletCode;
  const destination = restackDraft ? restackDraft.destination : instruction.destination;
  const isPending = pendingAction !== null;

  if (instruction.action === "START" && !mission.stopRequestedAt && !mission.requiresReplanning) {
    return (
      <div className="pallet-exit-mission-actions">
        <button className="primary-button" type="button" disabled={isPending} onClick={onStart}>
          Demarrer la mission
        </button>
        <MissionSafetyActions isPending={isPending} onAbort={onAbort} />
      </div>
    );
  }

  if (instruction.action === "REMOVE_BLOCKER" && !mission.stopRequestedAt && !mission.requiresReplanning) {
    return (
      <div className="pallet-exit-mission-actions">
        {primaryPalletCode && (
          <MissionScanConfirmation key={`${primaryPalletCode}:remove`} label={`J'ai sorti ${primaryPalletCode}`}
            disabled={isPending} allowManual={allowManual} onConfirm={verification=>onRemove(primaryPalletCode,verification)} />
        )}
        <AlternativePalletButtons
          label="Autre palette bloqueuse sous les yeux"
          actionLabel="Préparer le retrait de"
          palletCodes={instruction.availablePalletCodes.filter((code) => code !== primaryPalletCode)}
          disabled={isPending}
          onChoose={setChosenPalletCode}
        />
        <MissionSafetyActions isPending={isPending} onAbort={onAbort} />
      </div>
    );
  }

  if(instruction.action==="PREPARE_TARGET" && !mission.stopRequestedAt && !mission.requiresReplanning){
    return <div className="pallet-exit-mission-actions">{primaryPalletCode&&mission.preparationPositionCode&&<MissionPreparationConfirmation key={`${mission.code}:${mission.version}:${primaryPalletCode}`} palletCode={primaryPalletCode} positionCode={mission.preparationPositionCode} disabled={isPending} allowManual={allowManual} onConfirm={(source,destination)=>onShipTarget(primaryPalletCode,source,destination)}/>}<MissionSafetyActions isPending={isPending} onAbort={onAbort}/></div>;
  }

  if (instruction.action === "SHIP_TARGET" && !mission.stopRequestedAt && !mission.requiresReplanning) {
    return (
      <div className="pallet-exit-mission-actions">
        {primaryPalletCode && (
          <MissionScanConfirmation key={`${primaryPalletCode}:ship`} label={`J'ai sorti la cible ${primaryPalletCode}`}
            disabled={isPending} allowManual={allowManual} onConfirm={verification=>onShipTarget(primaryPalletCode,verification)} />
        )}
        <AlternativePalletButtons
          label="Autre cible disponible"
          actionLabel="Préparer la sortie de"
          palletCodes={instruction.availablePalletCodes.filter((code) => code !== primaryPalletCode)}
          disabled={isPending}
          onChoose={setChosenPalletCode}
        />
        <MissionSafetyActions isPending={isPending} onAbort={onAbort} />
      </div>
    );
  }

  if (instruction.action === "RESTACK") {
    return (
      <div className="pallet-exit-mission-actions">
        {primaryPalletCode && destination && (
          <div className="pallet-exit-restack-card">
            <p className="summary-kicker">Remise proposee</p>
            <h3>
              {primaryPalletCode} vers {destination.toLocationCode}
            </h3>
            <p>
              Rack {destination.rackLabel} - niveau {destination.level} - profondeur {destination.depth}
            </p>
            <LocationAddress code={destination.toLocationCode} label="Adresse de remise" compact />
            <MissionScanConfirmation key={`${primaryPalletCode}:${destination.toLocationCode}`} label="Palette remise a cet emplacement"
              disabled={isPending} allowManual={allowManual} onConfirm={verification=>onRestack(primaryPalletCode,destination.toLocationCode,restackDraft?.missionVersion ?? mission.version,verification)} />
            <button className="secondary-button" type="button" disabled={isPending} onClick={onShowRejectReasons}>
              Emplacement impossible
            </button>
          </div>
        )}

        {primaryPalletCode && !destination && <>
          {restackDraft && <p className="form-message error" role="alert">
            Aucune case compatible pour {primaryPalletCode}. Signalez le problème ou arrêtez la mission.
          </p>}
          <button type="button" className="primary-button ui-button" disabled={isPending}
            onClick={() => onPrepareRestack(primaryPalletCode)}>
            {restackDraft ? "Chercher à nouveau" : `Préparer la remise de ${primaryPalletCode}`}
          </button>
        </>}

        {showRejectReasons && destination && (
          <div className="pallet-exit-reject-reasons" aria-label="Raisons emplacement impossible">
            <div className="section-title-row">
              <h3>Pourquoi cet emplacement ne va pas ?</h3>
              <button className="ghost-button" type="button" onClick={onHideRejectReasons}>
                Fermer
              </button>
            </div>
            <div className="pallet-exit-reject-grid">
              {rejectionReasons.map((reason) => (
                <button
                  key={reason.value}
                  className="secondary-button"
                  type="button"
                  disabled={isPending}
                  onClick={() => onRejectLocation(destination.toLocationCode, reason.value)}
                >
                  {reason.label}
                </button>
              ))}
            </div>
          </div>
        )}

        <AlternativePalletButtons
          label="Je remets une autre palette deja sortie"
          actionLabel="Préparer la remise de"
          palletCodes={instruction.availablePalletCodes.filter((code) => code !== primaryPalletCode)}
          disabled={isPending}
          onChoose={onPrepareRestack}
        />
        <MissionSafetyActions isPending={isPending} onAbort={onAbort} />
      </div>
    );
  }

  if (instruction.action === "NEEDS_RECOUNT") {
    return (
      <div><p className="form-message error" role="alert">
        Rack incertain : ne plus utiliser les positions exactes avant recomptage superviseur.
      </p><MissionSafetyActions isPending={isPending} onAbort={onAbort} /></div>
    );
  }

  if (mission.status !== "CLOSED" && mission.status !== "ABORTED") {
    return <div><p role="alert">La mission exige un contrôle avant toute nouvelle action terrain.</p>
      <MissionSafetyActions isPending={isPending} onAbort={onAbort} /></div>;
  }

  return (
    <p className="form-message success" role="status">
      Mission terminee.
    </p>
  );
}

function AlternativePalletButtons({
  label,
  actionLabel,
  palletCodes,
  disabled,
  onChoose,
}: {
  readonly label: string;
  readonly actionLabel: string;
  readonly palletCodes: readonly string[];
  readonly disabled: boolean;
  readonly onChoose: (palletCode: string) => void;
}): ReactElement | null {
  if (palletCodes.length === 0) {
    return null;
  }

  return (
    <div className="pallet-exit-alternative-buttons">
      <p>{label}</p>
      <div>
        {palletCodes.map((palletCode) => (
          <button key={palletCode} className="secondary-button" type="button" disabled={disabled} onClick={() => onChoose(palletCode)}>
            {actionLabel} {palletCode}
          </button>
        ))}
      </div>
    </div>
  );
}

function MissionSafetyActions({
  isPending,
  onAbort,
}: {
  readonly isPending: boolean;
  readonly onAbort: (reason: AbortReason) => void;
}): ReactElement {
  return (
    <div className="pallet-exit-safety-actions">
      <button className="ghost-button" type="button" disabled={isPending} onClick={() => onAbort("PALLET_NOT_FOUND")}>
        Palette non trouvee
      </button>
      <button className="ghost-button danger" type="button" disabled={isPending} onClick={() => onAbort("SAFETY_STOP")}>
        Stop securite
      </button>
    </div>
  );
}

/** Le responsable vérifie physiquement chaque palette hors rack avant de réautoriser uniquement sa remise. */
function MissionRecoveryForm({ mission, isPending, onRecover }: {
  readonly mission: PalletExitMissionDetails;
  readonly isPending: boolean;
  readonly onRecover: (reason: string, confirmedOutsidePalletCodes: string[]) => void;
}): ReactElement {
  const [reason, setReason] = useState("");
  const [confirmed, setConfirmed] = useState<string[]>([]);
  const outside = mission.pallets.filter(pallet => pallet.isRemoved && !pallet.isRestacked && !pallet.isShipped).map(pallet => pallet.code);
  useEffect(() => { setConfirmed([]); setReason(""); }, [mission.code, mission.version]);
  return <form className="form-panel" aria-label="Reprise supervisée des remises" onSubmit={event => {
    event.preventDefault();
    if (outside.every(code => confirmed.includes(code)) && reason.trim()) onRecover(reason.trim(), confirmed);
  }}>
    <h3>Reprise supervisée des remises</h3>
    <p>Contrôlez l'identité et la position physique des palettes déjà sorties. La reprise autorise seulement leur rangement.</p>
    {outside.map(code => <label className="checkbox-field" key={code}><input type="checkbox" aria-label={`Palette hors rack contrôlée ${code}`}
      checked={confirmed.includes(code)} onChange={event => setConfirmed(current => event.target.checked ? [...current, code] : current.filter(value => value !== code))} />{code} contrôlée hors rack</label>)}
    <label className="field"><span>Motif du contrôle terrain</span><input aria-label="Motif reprise remises" required value={reason} onChange={event => setReason(event.target.value)} /></label>
    <button className="primary-button" type="submit" disabled={isPending || !reason.trim() || !outside.every(code => confirmed.includes(code))}>Reprendre les remises contrôlées</button>
  </form>;
}

function MissionMetricCard({
  label,
  value,
  detail,
}: {
  readonly label: string;
  readonly value: string;
  readonly detail: string;
}): ReactElement {
  return (
    <div className="pallet-exit-mission-metric">
      <span>{label}</span>
      <strong>{value}</strong>
      <small>{detail}</small>
    </div>
  );
}

function buildMissionMetrics(mission: PalletExitMissionDetails | null): Array<{ label: string; value: string; detail: string }> {
  if (!mission) {
    return [];
  }

  const removed = mission.removedPalletCodes.length;
  const restacked = mission.restackedPalletCodes.length;
  const shipped = mission.purpose==="ORDER_PREPARATION"?(mission.preparedPalletCodes?.length??0):mission.shippedPalletCodes.length;

  return [
    {
      label: "Cibles",
      value: `${shipped}/${mission.targetPalletCodes.length}`,
      detail: mission.purpose==="ORDER_PREPARATION"?"préparées au quai, aucun départ":"sorties stock",
    },
    {
      label: "Bloqueurs",
      value: `${removed}/${mission.blockerPalletCodes.length}`,
      detail: "sortis temporairement",
    },
    {
      label: "Remise",
      value: `${restacked}/${removed}`,
      detail: "sans retour arriere",
    },
  ];
}

function formatMissionStatus(status: PalletExitMissionSummary["status"]): string {
  switch (status) {
    case "READY":
      return "Prete";
    case "IN_PROGRESS":
      return "En cours";
    case "WAITING_RESTACK":
      return "Remise rack";
    case "CLOSED":
      return "Terminee";
    case "ABORTED":
      return "Annulee";
    case "NEEDS_RECOUNT":
      return "Rack incertain";
    default:
      return status;
  }
}

/** Je traduis le code serveur en geste terrain, sans changer l'action autorisée. */
function formatMissionAction(action: PalletExitMissionDetails["nextInstruction"]["action"]): string {
  const labels: Record<typeof action, string> = { START: "Démarrage", REMOVE_BLOCKER: "Retrait temporaire",
    SHIP_TARGET: "Sortie définitive",PREPARE_TARGET:"Préparation au quai", RESTACK: "Remise en rack", CLOSE: "Terminée", NEEDS_RECOUNT: "Contrôle terrain" };
  return labels[action];
}
