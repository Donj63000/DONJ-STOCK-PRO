/**
 * Je sépare la lecture du code, le choix d'une place et la confirmation.
 * Même après une coupure, la reprise conserve la même demande pour éviter
 * d'inscrire deux mouvements à partir d'un seul geste du cariste.
 */
import { formatMeasure } from "./formatMeasure";
import type { FormEvent, ReactElement } from "react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type {
  PutawaySuggestion,
  RackMapLocation,
  RackMapResponse,
  StockPalletDetails,
} from "@rack-stock-pro/contracts";
import { parseScannedCode } from "@rack-stock-pro/domain";
import { Box, Check, CheckCircle2, Keyboard, Map as MapIcon, MapPin, MoveRight, Package, ShieldCheck, Sparkles } from "lucide-react";
import "./styles/operations.css";
import { getPalletDetails, getRackMap, resolveScannedCode, suggestMoveLocations } from "./apiClient";
import { FieldResult, UncertainMove, revealFieldResult, sourceProblem, useDestinationCheck, type SourceAccess } from "./MoveReview";
import { useMoveRecovery } from "./useMoveRecovery";
import { createIdempotencyKey, readOperatorErrorMessage } from "./operatorActionHelpers";
import { isMoveResultUncertain, type PendingMoveIntent } from "./moveIntent";
import {
  movementTypeLabels,
  palletStatusLabels,
} from "./productLabels";
import { RackMapCanvas, type RackMapCanvasHighlight } from "./RackMapCanvas";
import { getRackKey } from "./rackMapProjection";
import { destinationIssue, formatLocationStatus } from "./rackLocationAccess";
import { RackMapContextSelector, readRackMapContext, useRackMapContext } from "./rackMapContext";
import { RackSectorNavigation } from "./RackSectorNavigation";
import type { NavigationProtection, UiCapabilities } from "./uiCapabilities";
import { LocationAddress } from "./LocationAddress";
import { useOperationSites } from "./operationScope";

interface MovePalletViewProps {
  readonly moveScope?: string | undefined;
  readonly initialPalletCode?: string | null;
  readonly onOpenReceipts?: () => void;
  readonly capabilities?: Partial<UiCapabilities>;
  readonly onNavigationProtectionChange?: (protection: NavigationProtection | null) => void;
}

type MessageKind = "success" | "error";

export function MovePalletView({ initialPalletCode = null, onOpenReceipts, capabilities = {}, moveScope, onNavigationProtectionChange }: MovePalletViewProps): ReactElement {
  const [palletCodeInput, setPalletCodeInput] = useState(initialPalletCode ?? "");
  const palletInputRef = useRef<HTMLInputElement | null>(null);
  const [pallet, setPallet] = useState<StockPalletDetails | null>(null);
  const [access, setAccess] = useState<SourceAccess>();
  const problem = pallet ? sourceProblem(pallet, access) : null;
  const review = useDestinationCheck();
  const reviewRef = useRef<HTMLDivElement>(null);
  const allowMove = !!capabilities.canMovePallet && !problem;
  const [destinationCode, setDestinationCode] = useState("");
  const [reason, setReason] = useState("");
  const [pendingMove, setPendingMove] = useState<PendingMoveIntent | null>(null);
  const [isMoveUncertain, setMoveUncertain] = useState(false);
  const sourceGeneration = useRef(0);
  const suggestionGeneration = useRef(0);
  const mounted = useRef(true);
  const [suggestions, setSuggestions] = useState<PutawaySuggestion[]>([]);
  const sites = useOperationSites();
  const initialContext = useMemo(() => readRackMapContext(destinationCode) ??
    readRackMapContext(suggestions[0]?.locationCode) ?? readRackMapContext(pallet?.currentLocationCode),
  [destinationCode, suggestions, pallet?.currentLocationCode]);
  const { context, choices, chooseContext, error: contextError } = useRackMapContext(initialContext);
  const mapGeneration = useRef(0);
  const [suggestionMessage, setSuggestionMessage] = useState<string | null>(null);
  const [rackMap, setRackMap] = useState<RackMapResponse | null>(null);
  const [selectedLocationId, setSelectedLocationId] = useState<string | null>(null);
  const [selectedRackKey, setSelectedRackKey] = useState<string | null>(null);
  const [isPalletLoading, setIsPalletLoading] = useState(false);
  const [isSuggesting, setIsSuggesting] = useState(false);
  const [isMapLoading, setIsMapLoading] = useState(false);
  const [isMoving, setIsMoving] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [messageKind, setMessageKind] = useState<MessageKind>("success");
  const recovery = useMoveRecovery(moveScope, !!capabilities.canMovePallet, pendingMove, isMoving, () => {
    // La preuve distingue l'ancienne destination de l'adresse actuelle. Toute fiche plus ancienne doit être relue.
    sourceGeneration.current += 1; suggestionGeneration.current += 1; mapGeneration.current += 1;
    setPendingMove(null); setMoveUncertain(false); setMessage(null);
    setPallet(null); setPalletCodeInput(""); setDestinationCode(""); setReason("");
    setSuggestions([]); setSuggestionMessage(null); setRackMap(null);
    setIsPalletLoading(false); setIsSuggesting(false); setIsMapLoading(false);
  });

  // Je garde le récapitulatif et ses commandes ensemble, même avec la barre tactile.
  useEffect(() => {
    if (pendingMove && !isMoveUncertain) revealFieldResult(reviewRef.current);
  }, [pendingMove, isMoveUncertain]);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; mapGeneration.current += 1; sourceGeneration.current += 1; suggestionGeneration.current += 1; };
  }, []);
  useEffect(() => {
    if (!isMoving && !isMoveUncertain) return;
    const warn = (event: BeforeUnloadEvent): void => { event.preventDefault(); event.returnValue = ""; };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [isMoving, isMoveUncertain]);
  // Je signale uniquement une écriture engagée ou une réponse incertaine ; la déconnexion reste gérée par la session.
  useEffect(() => {
    onNavigationProtectionChange?.({ pending: isMoving, uncertain: isMoveUncertain });
    return () => onNavigationProtectionChange?.(null);
  }, [isMoving, isMoveUncertain, onNavigationProtectionChange]);

  useEffect(() => {
    mapGeneration.current += 1;
    setRackMap(null);
    setSelectedLocationId(null);
    setSelectedRackKey(null);
    setIsMapLoading(false);
  }, [context?.siteCode, context?.zoneCode]);

  useEffect(() => {
    if (!initialPalletCode) {
      return;
    }

    setPalletCodeInput(initialPalletCode);
    void loadPallet(initialPalletCode);
  }, [initialPalletCode]);

  const selectedLocation = useMemo(
    () => rackMap?.locations.find((location) => location.id === selectedLocationId) ?? null,
    [rackMap?.locations, selectedLocationId],
  );
  const highlights = useMemo(() => buildSuggestionHighlights(rackMap?.locations ?? [], suggestions), [
    rackMap?.locations,
    suggestions,
  ]);

  async function loadPallet(code: string): Promise<void> {
    // Je charge la palette depuis l'API pour afficher l'etat courant reel.
    // L'ecran ne se contente pas du texte scanne, car le statut ou l'emplacement peuvent avoir change.
    if (isMoving || isMoveUncertain) return;
    review.cancel();
    const generation = ++sourceGeneration.current;
    suggestionGeneration.current += 1;
    setIsSuggesting(false);
    const normalizedCode = code.trim();

    if (!normalizedCode) {
      setMessage("Impossible : saisissez ou scannez une palette.");
      setMessageKind("error");
      return;
    }

    setIsPalletLoading(true);
    setMessage(null);
    setPendingMove(null);
    setSuggestions([]);
    setSuggestionMessage(null);

    try {
      const response = await resolveScannedCode({ code: normalizedCode });
      if (generation !== sourceGeneration.current) return;

      if (response.kind !== "PALLET") {
        setPallet(null);
        setMessage("Impossible : le code scanne n'est pas une palette.");
        setMessageKind("error");
        return;
      }

      setAccess(response.sourceAccess);
      setPallet(response.pallet);
      setPendingMove(null);
      setPalletCodeInput(response.pallet.code);
      setDestinationCode("");
      setReason("");
      setMessage(`Palette ${response.pallet.code} chargee.`);
      setMessageKind("success");
    } catch (error) {
      if (generation !== sourceGeneration.current) return;
      setPallet(null);
      setMessage(readOperatorErrorMessage(error, "Impossible : la palette n'a pas pu etre chargee."));
      setMessageKind("error");
    } finally {
      if (generation === sourceGeneration.current) setIsPalletLoading(false);
    }
  }

  function handlePalletSubmit(event: FormEvent<HTMLFormElement>): void {
    event.preventDefault();
    void loadPallet(palletCodeInput);
  }

  /** Le texte saisi n'est pas une palette identifiée : j'efface l'ancienne source et ses aides dès son édition. */
  function handlePalletCodeChange(value: string): void {
    if (isMoving || isMoveUncertain) return;
    review.cancel();
    setAccess(undefined);
    sourceGeneration.current += 1;
    suggestionGeneration.current += 1;
    mapGeneration.current += 1;
    setPalletCodeInput(value);
    setPallet(null);
    setIsPalletLoading(false);
    setIsSuggesting(false);
    setIsMapLoading(false);
    setPendingMove(null);
    setDestinationCode("");
    setReason("");
    setSuggestions([]);
    setSuggestionMessage(null);
    setRackMap(null);
    setSelectedLocationId(null);
    setSelectedRackKey(null);
    setMessage(null);
  }

  /** La palette suivante commence par un geste local explicite ; une écriture incertaine ne peut jamais être oubliée. */
  function startNextPallet(): void {
    if (isMoving || isMoveUncertain) return;
    handlePalletCodeChange("");
    palletInputRef.current?.focus();
    palletInputRef.current?.select();
  }

  function handleDestinationChange(value: string): void {
    if (isMoving || isMoveUncertain) return;
    review.cancel();
    setMessage(null);
    setDestinationCode(value);
    setPendingMove(null);
  }

  function handleReasonChange(value: string): void {
    if (isMoving || isMoveUncertain) return;
    review.cancel();
    setReason(value);
    setPendingMove(null);
  }

  async function handleSuggestLocations(): Promise<void> {
    if (!allowMove || isMoving || isMoveUncertain || isPalletLoading || review.checking) return;
    if (!pallet) {
      setMessage("Impossible : chargez d'abord une palette.");
      setMessageKind("error");
      return;
    }

    setIsSuggesting(true);
    setMessage(null);
    setSuggestionMessage(null);
    setPendingMove(null);
    const generation = ++suggestionGeneration.current;

    try {
      // Les suggestions viennent du backend : elles tiennent compte des statuts, profondeurs,
      // poids et blocages. L'interface ne fait qu'afficher ces recommandations.
      const source = readRackMapContext(pallet.currentLocationCode);
      const sourceSite = sites.find(site => site.code === source?.siteCode);
      const response = await suggestMoveLocations(pallet.code, { limit: 5, ...(sourceSite ? { siteId: sourceSite.id } : {}) });
      if (generation !== suggestionGeneration.current) return;

      setSuggestions(response.recommendations);
      setSuggestionMessage(response.message);
      setMessage(
        response.recommendations.length > 0
          ? `${response.recommendations.length} emplacement(s) propose(s).`
          : (response.message ?? "Aucune proposition disponible."),
      );
      setMessageKind(response.recommendations.length > 0 ? "success" : "error");
    } catch (error) {
      if (generation !== suggestionGeneration.current) return;
      setSuggestions([]);
      setSuggestionMessage(null);
      setMessage(readOperatorErrorMessage(error, "Impossible : aucune proposition de mouvement n'a pu etre calculee."));
      setMessageKind("error");
    } finally {
      if (generation === suggestionGeneration.current) setIsSuggesting(false);
    }
  }

  async function handleLoadRackMap(sector?: number): Promise<void> {
    if (isMoving || isMoveUncertain || isPalletLoading) return;
    if (!context) {
      setMessage("Choisissez un site et une zone avant de charger la carte.");
      setMessageKind("error");
      return;
    }
    const generation = ++mapGeneration.current;
    // La carte est une projection visuelle de la base. Elle aide a choisir,
    // mais elle ne remplace jamais la validation serveur du mouvement.
    setIsMapLoading(true);
    setMessage(null);

    try {
      // Une destination complète suffit à charger sa travée, même si elle se
      // trouve au dernier secteur. Une navigation volontaire reste prioritaire.
      const target = parseScannedCode(destinationCode).parsedCode;
      const focus = sector === undefined && target?.kind === "LOCATION" &&
        target.siteCode === context.siteCode && target.zoneCode === context.zoneCode
        ? { aisle: target.aisle, bay: target.bay } : {};
      const response = await getRackMap({ siteCode: context.siteCode, zoneCode: context.zoneCode,
        ...focus,
        ...(sector && sector > 1 ? {sector} : {}) });
      if (generation !== mapGeneration.current) return;
      response.locations = response.locations.filter(location =>
        location.siteCode === context.siteCode && location.zoneCode === context.zoneCode);
      const destination = destinationCode.trim().toUpperCase();
      const selected = response.locations.find((location) => location.code === destination) ?? null;

      setRackMap(response);
      setSelectedLocationId(selected?.id ?? null);
      setSelectedRackKey(selected ? getRackKey(selected) : null);
    } catch (error) {
      if (generation !== mapGeneration.current) return;
      setRackMap(null);
      setSelectedLocationId(null);
      setSelectedRackKey(null);
      setMessage(readOperatorErrorMessage(error, "Impossible : la carte racks n'a pas pu etre chargee."));
      setMessageKind("error");
    } finally {
      if (generation === mapGeneration.current) setIsMapLoading(false);
    }
  }

  const handleSelectLocation = useCallback((locationId: string, rackKey: string): void => {
    if (isMoving || isMoveUncertain || isPalletLoading) return;
    setSelectedLocationId(locationId);
    setSelectedRackKey(rackKey);
  }, [isMoving, isMoveUncertain, isPalletLoading]);

  const handleSelectRack = useCallback((rackKey: string | null): void => {
    if (isMoving || isMoveUncertain || isPalletLoading) return;
    setSelectedLocationId(null);
    setSelectedRackKey(rackKey);
  }, [isMoving, isMoveUncertain, isPalletLoading]);

  const handleClearSelection = useCallback((): void => {
    if (isMoving || isMoveUncertain || isPalletLoading) return;
    setSelectedLocationId(null);
    setSelectedRackKey(null);
  }, [isMoving, isMoveUncertain, isPalletLoading]);

  function chooseDestination(code: string): void {
    if (isMoving || isMoveUncertain || isPalletLoading) return;
    // Choisir une destination depuis une suggestion ou la carte ne deplace rien.
    // Cela remplit seulement le formulaire pour garder une confirmation claire.
    review.cancel();
    setDestinationCode(code);
    setPendingMove(null);
    setMessage(`Destination ${code} selectionnee. Preparez le mouvement avant confirmation.`);
    setMessageKind("success");
  }

  function prepareMove(event: FormEvent<HTMLFormElement>): void {
    event.preventDefault();
    if (!allowMove || isMoving || isMoveUncertain || isPalletLoading || pendingMove || review.checking) return;

    // Je normalise et verifie le code emplacement avant de creer la confirmation locale.
    // Le serveur refera tous les controles critiques au moment de confirmer.
    if (!pallet) {
      setMessage("Impossible : chargez d'abord une palette.");
      setMessageKind("error");
      return;
    }

    const parsedLocation = parseScannedCode(destinationCode).parsedCode;

    if (parsedLocation?.kind !== "LOCATION") {
      setMessage("Impossible : scannez ou saisissez un emplacement complet comme destination.");
      setMessageKind("error");
      setPendingMove(null);
      return;
    }

    setMessage(null);
    void review.check(pallet, parsedLocation.code, () => {
      setDestinationCode(parsedLocation.code);
      setPendingMove({
        palletCode: pallet.code,
        sourceLocationCode: pallet.currentLocationCode,
        sourceVersion: pallet.version,
        toLocationCode: parsedLocation.code,
        reason: reason.trim() || null,
        idempotencyKey: createIdempotencyKey("move"),
      });
    }, reason => {
      setMessage(reason);
      setMessageKind("error");
    });
  }

  async function confirmMove(): Promise<void> {
    if (!capabilities.canMovePallet || !pendingMove || !recovery.canSubmit || isMoving || isPalletLoading) {
      return;
    }

    // La confirmation est l'unique moment ou l'ecran demande un changement de stock.
    // Apres succes, je relis la palette pour afficher l'etat valide par le serveur.
    setIsMoving(true);
    setMessage(null);

    try {
      const response = await recovery.send(pendingMove);
      if (!response) return;
      if (!mounted.current) return;
      // La réussite du POST clôt l'intention avant la lecture : un rafraîchissement en panne ne doit jamais inviter à refaire le mouvement.
      setPendingMove(null);
      setMoveUncertain(false);
      setAccess(undefined);
      setDestinationCode("");
      setReason("");
      setSuggestions([]);
      setSuggestionMessage(null);
      setMessage(`Palette ${response.palletCode} déplacée vers ${response.toLocationCode}.`);
      setMessageKind("success");

      try {
        const updatedPallet = await getPalletDetails(response.palletCode);
        if (!mounted.current) return;
        setPallet(updatedPallet);
        setPalletCodeInput(updatedPallet.code);
      } catch {
        if (!mounted.current) return;
        setPallet(null);
        setMessage(`Palette ${response.palletCode} déplacée vers ${response.toLocationCode}. Rechargez la palette pour actualiser sa fiche.`);
      }

      if (rackMap) {
        void handleLoadRackMap();
      }
    } catch (error) {
      if (!mounted.current) return;
      const uncertain = isMoveUncertain || isMoveResultUncertain(error);
      setMoveUncertain(uncertain);
      if (!uncertain) setPendingMove(null);
      setMessage(readOperatorErrorMessage(error, "Impossible : le deplacement de palette a echoue."));
      setMessageKind("error");
    } finally {
      if (mounted.current) setIsMoving(false);
    }
  }

  return (
    <section className="workspace move-pallet-workspace ops-task" aria-labelledby="move-pallet-title">
      <header className="workspace-header">
        <div>
          <h2 id="move-pallet-title">Déplacement contrôlé</h2>
        </div>
        <div className="status-chip status-chip-info"><ShieldCheck size={17} aria-hidden="true"/>Confirmation obligatoire</div>
      </header>

      {!isMoveUncertain && recovery.notice}
      <ol className="ui-steps operator-steps" aria-label="Étapes du déplacement">
        <li data-done={!!pallet} aria-current={!pallet ? "step" : undefined}><span>{pallet ? <Check size={16} aria-label="Terminé"/> : 1}</span>Palette</li>
        <li data-done={!!pendingMove} aria-current={pallet && !pendingMove ? "step" : undefined}><span>{pendingMove ? <Check size={16} aria-label="Terminé"/> : 2}</span>Destination</li>
        <li aria-current={pendingMove ? "step" : undefined}><span>3</span>Confirmer</li>
      </ol>
      {!capabilities.canMovePallet && <p className="ui-message" role="status">Votre rôle permet la consultation. Le déplacement nécessite une autorisation terrain.</p>}

      <div className="move-pallet-layout">
        <section className="move-pallet-main" aria-label="Preparation mouvement palette">
          <form className="form-panel move-pallet-load-panel" data-current={!pallet} onSubmit={handlePalletSubmit}>
            <div className="section-title-row">
              <h2><Package size={20} aria-hidden="true"/>Identifier la palette</h2>
              <button className="secondary-button ops-reset" type="button" disabled={isMoving || isMoveUncertain} onClick={startNextPallet}>Nouvelle palette</button>
            </div>
            <div className="ops-load-row">
            <label className="field">
              <span>Code palette</span>
              <input
                aria-label="Code palette a deplacer"
                autoComplete="off"
                ref={palletInputRef}
                inputMode="text"
                placeholder="PAL-2026-000001"
                type="text"
                value={palletCodeInput}
                disabled={isMoving || isMoveUncertain}
                onChange={(event) => handlePalletCodeChange(event.target.value)}
              />
            </label>
            <button className="primary-button" type="submit" disabled={isPalletLoading || isMoving || isMoveUncertain}>
              <Keyboard size={18} aria-hidden="true" />
              Charger palette
            </button>
            </div>
            <p className="helper-text">Scannez ou saisissez le code, puis appuyez sur Entrée pour charger la palette.</p>
            {!pallet && palletCodeInput && !isPalletLoading && <p className="ui-message info" role="status">Code à identifier : <strong>{palletCodeInput}</strong>. Chargez la palette avant de choisir sa destination.</p>}
          </form>

          {problem ? <FieldResult error className="form-message error">{problem}
            {pallet?.receiptState === "WAITING_CHECK" && onOpenReceipts &&
              <button type="button" className="secondary-button" onClick={onOpenReceipts}>Contrôler au quai</button>}
          </FieldResult> : message && !isMoveUncertain && !pendingMove && (
            <FieldResult className={`form-message ${messageKind}`} error={messageKind === "error"}>{message}</FieldResult>
          )}

          {pallet && <PalletSummaryPanel pallet={pallet} />}

          {allowMove && <form className="form-panel move-pallet-destination-panel" data-current={!!pallet&&!pendingMove} onSubmit={prepareMove}>
            <div className="section-title-row">
              <h2><MapPin size={20} aria-hidden="true"/>Choisir la destination</h2>
            </div>
            <p className="helper-text">Saisissez l’adresse complète ou choisissez un emplacement proposé par le serveur.</p>
            <div className="move-pallet-actions">
              <button className="secondary-button" type="button" disabled={!pallet || isSuggesting || isPalletLoading || isMoving || isMoveUncertain} onClick={() => void handleSuggestLocations()}>
                <Sparkles size={18} aria-hidden="true" />
                Suggerer un emplacement
              </button>
            </div>

            {suggestionMessage && (
              <p className="helper-text" role="status">
                {suggestionMessage}
              </p>
            )}

            {suggestions.length > 0 && (
              <div className="putaway-suggestions move-suggestions" aria-label="Suggestions de mouvement">
                {suggestions.map((suggestion, index) => (
                  <button
                    key={suggestion.locationCode}
                    className="putaway-suggestion"
                    type="button"
                    disabled={isMoving || isMoveUncertain || isPalletLoading}
                    onClick={() => chooseDestination(suggestion.locationCode)}
                  >
                    <span className="putaway-suggestion-rank">#{index + 1}</span>
                    <div>
                      <LocationAddress code={suggestion.locationCode} compact />
                      <p>{suggestion.reason}</p>
                      <small>
                        Rack {suggestion.aisle}-{suggestion.bay.toString().padStart(2, "0")} / N{suggestion.level} / P
                        {suggestion.depth.toString().padStart(2, "0")}
                      </small>
                      {suggestion.warnings.length > 0 && <small>{suggestion.warnings.join(" ")}</small>}
                    </div>
                  </button>
                ))}
              </div>
            )}

            <label className="field">
              <span>Emplacement de destination</span>
              <input
                aria-label="Emplacement destination mouvement"
                autoComplete="off"
                inputMode="text"
                placeholder="DEPOT-RESERVE-A1-30-N1-P05"
                type="text"
                value={destinationCode}
                disabled={isMoving || isMoveUncertain}
                onChange={(event) => handleDestinationChange(event.target.value)}
              />
            </label>
            <label className="field">
              <span>Motif <small>Facultatif</small></span>
              <input
                aria-label="Motif mouvement palette"
                autoComplete="off"
                placeholder="Rangement, correction terrain..."
                type="text"
                value={reason}
                disabled={isMoving || isMoveUncertain}
                onChange={(event) => handleReasonChange(event.target.value)}
              />
            </label>
            <div className="move-review" ref={reviewRef}>
            {isMoveUncertain ? <UncertainMove intent={pendingMove} notice={recovery.notice} canRetry={recovery.canSubmit && !isMoving}
              retry={() => void confirmMove()} /> : <>
            {pendingMove && (
            <article className="summary-panel ui-confirmation operator-confirmation move-pallet-confirm-panel" aria-label="Confirmation mouvement">
              <h3><ShieldCheck size={20} aria-hidden="true"/>Vérifier et confirmer</h3>
              <h2>{pendingMove.palletCode}</h2>
              <dl>
                <div>
                  <dt>Depuis</dt>
                  <dd><LocationAddress code={pendingMove.sourceLocationCode} compact /></dd>
                </div>
                <div>
                  <dt>Vers</dt>
                  <dd><LocationAddress code={pendingMove.toLocationCode} compact /></dd>
                </div>
                <div>
                  <dt>Motif</dt>
                  <dd>{pendingMove.reason ?? "-"}</dd>
                </div>
              </dl>
            </article>
          )}
            {review.checking && <p role="status">Vérification de la destination…</p>}
            <div className="move-pallet-actions">
              <button className={pendingMove ? "secondary-button" : "primary-button"} type="submit"
                disabled={!pallet || !destinationCode.trim() || isMoving || !!pendingMove || isPalletLoading || review.checking}>
                <MoveRight size={18} aria-hidden="true" />
                Préparer le mouvement
              </button>
              <button className={pendingMove ? "primary-button" : "secondary-button"} type="button" disabled={!pendingMove || !recovery.canSubmit || isMoving || isPalletLoading} onClick={() => void confirmMove()}>
                <CheckCircle2 size={18} aria-hidden="true" />
                Confirmer le mouvement
              </button>
            </div>
            </>}
            </div>
          </form>}
          {pallet && <PalletTechnicalDetails pallet={pallet} />}
        </section>

        <aside className="move-pallet-map-panel" aria-label="Selection carte racks">
          <div className="pallet-exit-map-heading">
            <div>
              <h2><Box size={20} aria-hidden="true"/>Carte des emplacements</h2>
            </div>
            {rackMap && <span>{rackMap.locations.length} emplacements</span>}
          </div>
          <RackMapContextSelector context={context} choices={choices} onChange={chooseContext} label="Site et zone destination" />
          {contextError && <p className="form-message error" role="alert">{contextError}</p>}
          {capabilities.canMovePallet && <button className="secondary-button" type="button" disabled={isMapLoading || isMoving || isMoveUncertain || isPalletLoading} onClick={() => void handleLoadRackMap()}>
            <MapIcon size={18} aria-hidden="true" />Charger carte 3D
          </button>}
          <p className="pallet-exit-map-copy">
            Choisissez une case sur la carte pour préparer le trajet. Le serveur vérifie la destination à la confirmation.
          </p>

          {isMapLoading && <p className="stock-state">Chargement de la carte 3D...</p>}

          {rackMap && (
            <>
              <RackSectorNavigation options={rackMap.options}
                disabled={isMapLoading || isMoving || isMoveUncertain || isPalletLoading}
                onChange={sector => void handleLoadRackMap(sector)} />
              <div className="move-pallet-map-canvas">
                <RackMapCanvas
                  locations={rackMap.locations}
                  selectedLocationId={selectedLocationId}
                  selectedRackKey={selectedRackKey}
                  highlights={highlights}
                  onSelectLocation={handleSelectLocation}
                  onSelectRack={handleSelectRack}
                  onClearSelection={handleClearSelection}
                />
              </div>
              <SelectedLocationPanel location={selectedLocation} movingPalletCode={pallet?.code ?? null} disabled={isMoving || isMoveUncertain || isPalletLoading} onChoose={chooseDestination} />
            </>
          )}
        </aside>
      </div>
    </section>
  );
}

function PalletSummaryPanel({ pallet }: { readonly pallet: StockPalletDetails }): ReactElement {
  // Je garde l'identité et l'adresse sous les yeux ; les renseignements secondaires viennent après le geste terrain.
  return (
    <article className="form-panel move-pallet-summary-panel" aria-label="Palette chargee">
      <div className="stock-detail-heading">
        <div>
          <p className="summary-kicker">Palette chargée</p>
          <h2>{pallet.code}</h2>
        </div>
        <span className={`stock-status stock-status-${pallet.status.toLowerCase()}`}>
          {palletStatusLabels[pallet.status]}
        </span>
      </div>
      <LocationAddress code={pallet.currentLocationCode} label="Emplacement actuel" />
      <p className="operator-pallet-essential">{formatPalletProductLine(pallet)} · {pallet.grossWeightKg ? `${formatMeasure(pallet.grossWeightKg)} kg` : "Poids inconnu"} · {pallet.heightMm ?? "-"} mm</p>
    </article>
  );
}

/** Le cariste peut consulter les informations complètes sans que celles-ci repoussent la destination hors de l'écran. */
function PalletTechnicalDetails({ pallet }: { readonly pallet: StockPalletDetails }): ReactElement {
  return (
    <details className="ui-disclosure operator-secondary-details" aria-label="Détails de la palette chargée">
      <summary>Détails, lots et mesures de la palette</summary>
      <dl className="scan-detail-list">
        <div>
          <dt>Produit</dt>
          <dd>{formatPalletProductLine(pallet)}</dd>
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
          <dt>Lots</dt>
          <dd>{formatLotSummary(pallet)}</dd>
        </div>
        <div>
          <dt>Poids / hauteur</dt>
          <dd>
            {pallet.grossWeightKg ? `${formatMeasure(pallet.grossWeightKg)} kg` : "Poids inconnu"} / {pallet.heightMm ? `${pallet.heightMm} mm` : "-"}
          </dd>
        </div>
        <div>
          <dt>Dernier mouvement</dt>
          <dd>{formatLastMovement(pallet)}</dd>
        </div>
      </dl>
    </details>
  );
}

function SelectedLocationPanel({
  location,
  movingPalletCode,
  disabled,
  onChoose,
}: {
  readonly location: RackMapLocation | null;
  readonly movingPalletCode: string | null;
  readonly disabled: boolean;
  readonly onChoose: (code: string) => void;
}): ReactElement {
  if (!location) {
    return <p className="stock-state">Selectionnez un emplacement dans la carte.</p>;
  }

  const issue = destinationIssue(location, movingPalletCode);

  return (
    <article className="move-pallet-selected-location" aria-label="Emplacement selectionne">
      <p className="summary-kicker">Emplacement selectionne</p>
      <LocationAddress code={location.code} label="Destination choisie dans la carte" />
      <dl className="scan-detail-list">
        <div>
          <dt>Statut</dt>
          <dd>{formatLocationStatus(location.status)}</dd>
        </div>
        <div>
          <dt>Palette</dt>
          <dd>{location.pallet?.code ?? "Vide"}</dd>
        </div>
        <div>
          <dt>Position</dt>
          <dd>
            Rack {location.aisle}-{location.bay.toString().padStart(2, "0")} / N{location.level} / P
            {location.depth.toString().padStart(2, "0")}
          </dd>
        </div>
      </dl>
      <button className="primary-button" type="button" disabled={issue !== null || disabled} onClick={() => onChoose(location.code)}>
        <CheckCircle2 size={18} aria-hidden="true" />
        Choisir cet emplacement
      </button>
      {issue && <p className="helper-text">{issue}. Choisissez une autre destination.</p>}
    </article>
  );
}

function buildSuggestionHighlights(
  locations: readonly RackMapLocation[],
  suggestions: readonly PutawaySuggestion[],
): RackMapCanvasHighlight[] {
  const suggestionByLocationCode = new Map(suggestions.map((suggestion, index) => [suggestion.locationCode, index]));

  return locations.flatMap<RackMapCanvasHighlight>((location) => {
    const index = suggestionByLocationCode.get(location.code);

    if (index === undefined) {
      return [];
    }

    return [{ locationId: location.id, kind: index === 0 ? "recommended" : "alternative" }];
  });
}

/** Le format facultatif ne remplace jamais le nom ou la référence du produit. */
function formatPalletProductLine(pallet: StockPalletDetails): string {
  if (pallet.isMixed) {
    return pallet.items.length > 0 ? `Palette mixte (${pallet.items.length} lignes)` : "Palette mixte";
  }

  const product = pallet.productName ?? pallet.productReference ?? "Produit non renseigné";
  return pallet.formatId && pallet.formatLabel ? `${product} · ${pallet.formatLabel}` : product;
}

function formatLotSummary(pallet: StockPalletDetails): string {
  if (pallet.items.length > 1) {
    return pallet.items.map((item) => item.batchLotNumber ?? "-").join(" / ");
  }

  return pallet.batchLotNumber ?? pallet.items[0]?.batchLotNumber ?? "-";
}

function formatLastMovement(pallet: StockPalletDetails): string {
  if (!pallet.lastMovementType || !pallet.lastMovementAt) {
    return "-";
  }

  return `${movementTypeLabels[pallet.lastMovementType]} le ${formatDateTime(pallet.lastMovementAt)}`;
}

function formatDateTime(value: string): string {
  const date = new Date(value);

  if (Number.isNaN(date.getTime())) {
    return "-";
  }

  return new Intl.DateTimeFormat("fr-FR", {
    dateStyle: "short",
    timeStyle: "short",
  }).format(date);
}
