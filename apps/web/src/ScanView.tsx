/**
 * La saisie, la douchette et la caméra passent par la même identification.
 * Je distingue le dernier résultat vérifié d'un nouveau code en cours de
 * saisie. Seule la confirmation explicite peut enregistrer un déplacement.
 */
import { formatMeasure, formatWeights as describeWeights } from "./formatMeasure";
import type { FormEvent, ReactElement } from "react";
import { useEffect, useRef, useState } from "react";
import type {
  LabelPrintJobResponse,
  LabelPrintJobStatusDto,
  RackMapLocation,
  RackMapPalletSummary,
  ScanResolveResponse,
  StockPalletDetails,
  StockPalletItemSummary,
} from "@rack-stock-pro/contracts";
import { parseScannedCode } from "@rack-stock-pro/domain";
import { useOperationSites } from "./operationScope";
import { destinationIssue, formatLocationAccessibility, formatLocationStatus, isReachable } from "./rackLocationAccess";
import { Camera, Check, CheckCircle2, Eye, Keyboard, Map, MapPin, MoveRight, Printer, ScanLine, ShieldCheck, Square } from "lucide-react";
import "./styles/operations.css";
import {
  confirmLabelPrintJob,
  createLocationLabelPrintJob,
  createPalletLabelPrintJob,
  createRackLabelPrintJob,
  resolveScannedCode,
} from "./apiClient";
import { FieldResult, UncertainMove, revealFieldResult, sourceProblem, useDestinationCheck } from "./MoveReview";
import { useMoveRecovery } from "./useMoveRecovery";
import { createIdempotencyKey, readOperatorErrorMessage } from "./operatorActionHelpers";
import { isMoveResultUncertain, type PendingMoveIntent } from "./moveIntent";
import { PrintableLabels } from "./PrintableLabels";
import {
  movementTypeLabels,
  palletStatusLabels,
} from "./productLabels";
import type { RackMapTarget } from "./RackMapView";
import type { NavigationProtection, UiCapabilities } from "./uiCapabilities";
import { LocationAddress } from "./LocationAddress";

interface ScanViewProps {
  onOpenReceipts?: () => void;
  onOpenTransfer?: (id: string) => void;
  onOpenMissions?: () => void;
  moveScope?: string | undefined;
  initialCode?: string | undefined;
  onViewRackMap: (target: RackMapTarget) => void;
  onMovePallet: (palletCode: string) => void;
  onReportAnomaly?: (context: { palletCode?: string; locationCode?: string }) => void;
  capabilities?: Partial<UiCapabilities>;
  onNavigationProtectionChange?: (protection: NavigationProtection | null) => void;
}

interface ScannerControls {
  stop: () => void;
}

type RackScanResponse = Extract<ScanResolveResponse, { kind: "RACK" }>;
type MessageKind = "success" | "error";
type FinalPrintStatus = Extract<LabelPrintJobStatusDto, "PRINTED" | "FAILED" | "CANCELLED">;

export function ScanView({ initialCode, onOpenReceipts, onOpenTransfer, onOpenMissions, onViewRackMap, onMovePallet, onReportAnomaly, capabilities = {}, moveScope, onNavigationProtectionChange }: ScanViewProps): ReactElement {
  const sites = useOperationSites();
  const [scanSiteId, setScanSiteId] = useState("");
  const [manualCode, setManualCode] = useState(initialCode ?? "");
  useEffect(() => { if (initialCode) { setManualCode(initialCode); setScanInputDirty(true); } }, [initialCode]);
  const [isScanInputDirty, setScanInputDirty] = useState(false);
  const [scanResult, setScanResult] = useState<ScanResolveResponse | null>(null);
  const [scanError, setScanError] = useState<string | null>(null);
  const [cameraError, setCameraError] = useState<string | null>(null);
  const [isResolving, setIsResolving] = useState(false);
  const [isCameraActive, setIsCameraActive] = useState(false);
  const [moveTargetCode, setMoveTargetCode] = useState("");
  const [moveReason, setMoveReason] = useState("");
  const [pendingMove, setPendingMove] = useState<PendingMoveIntent | null>(null);
  const [isMoveUncertain, setMoveUncertain] = useState(false);
  const resolveGenerationRef = useRef(0);
  const review = useDestinationCheck();
  const reviewRef = useRef<HTMLDivElement>(null);
  // Je garde l’ordre des codes terminés par Entrée, sans attendre la réponse pour accepter le suivant.
  const sourceRead = useRef<Promise<Extract<ScanResolveResponse, { kind: "PALLET" }> | null> | null>(null);
  useEffect(() => { if (pendingMove && !isMoveUncertain) revealFieldResult(reviewRef.current?.querySelector(".move-review") ?? null); }, [pendingMove, isMoveUncertain]);
  const [moveMessage, setMoveMessage] = useState<string | null>(null);
  const [moveMessageKind, setMoveMessageKind] = useState<MessageKind>("success");
  const [isMoving, setIsMoving] = useState(false);
  const [labelJob, setLabelJob] = useState<LabelPrintJobResponse | null>(null);
  const [labelMessage, setLabelMessage] = useState<string | null>(null);
  const [labelMessageKind, setLabelMessageKind] = useState<MessageKind>("success");
  const [isLabelLoading, setIsLabelLoading] = useState(false);
  const [isPrintAttempted, setIsPrintAttempted] = useState(false);
  const [verifiedLabelCode, setVerifiedLabelCode] = useState("");
  const [finalPrintStatus, setFinalPrintStatus] = useState<FinalPrintStatus>("PRINTED");
  const [finalPrintReason, setFinalPrintReason] = useState("");
  const manualInputRef = useRef<HTMLInputElement | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const controlsRef = useRef<ScannerControls | null>(null);
  const lastCameraCodeRef = useRef<string | null>(null);
  const cameraGenerationRef = useRef(0);
  const mountedRef = useRef(true);
  const recovery = useMoveRecovery(moveScope, !!capabilities.canMovePallet, pendingMove, isMoving, () => {
    // Après rapprochement je demande une nouvelle lecture, l'ancienne adresse peut avoir changé depuis.
    stopCamera(); resolveGenerationRef.current += 1;
    sourceRead.current = null; review.cancel();
    setIsResolving(false); setScanResult(null); setManualCode(""); setScanInputDirty(false); setScanError(null);
    setPendingMove(null); setMoveUncertain(false); setMoveTargetCode(""); setMoveReason(""); setMoveMessage(null);
  });

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      resolveGenerationRef.current += 1;
      stopCamera();
    };
  }, []);
  useEffect(() => {
    if (!isMoving && !isMoveUncertain) return;
    const warn = (event: BeforeUnloadEvent): void => { event.preventDefault(); event.returnValue = ""; };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [isMoving, isMoveUncertain]);
  // Je garde la demande capturée sur cet écran tant que le serveur n'a pas confirmé son résultat.
  useEffect(() => {
    onNavigationProtectionChange?.({ pending: isMoving || isLabelLoading, uncertain: isMoveUncertain });
    return () => onNavigationProtectionChange?.(null);
  }, [isMoving, isLabelLoading, isMoveUncertain, onNavigationProtectionChange]);

  async function resolveCode(code: string, origin: "manual" | "camera" | "selection" = "selection"): Promise<void> {
    if (isMoving || isMoveUncertain || isLabelLoading) return;
    // Une lecture choisie à la main ne doit pas être remplacée par une image arrivée en retard.
    if (origin !== "camera" && isCameraActive) stopCamera();
    const generation = ++resolveGenerationRef.current;
    // Le scan identifie un objet, mais ne valide pas une action critique.
    // Je demande donc a l'API de resoudre le code avant d'afficher les actions possibles.
    const normalizedCode = code.trim();

    if (!normalizedCode) {
      setScanError("Impossible : saisissez ou scannez un code.");
      return;
    }

    review.cancel();
    setIsResolving(true);
    setManualCode(normalizedCode);
    setCameraError(null);
    setScanInputDirty(true);
    setScanError(null);
    setMoveMessage(null);
    setPendingMove(null);
    setLabelJob(null);
    setLabelMessage(null);
    setIsPrintAttempted(false);
    setVerifiedLabelCode("");
    setFinalPrintStatus("PRINTED");
    setFinalPrintReason("");

    try {
      const previous = sourceRead.current;
      const reading = resolveScannedCode({ code: normalizedCode, ...(scanSiteId ? { siteId: scanSiteId } : {}) });
      // Une adresse peut revenir avant la palette du même geste. Seule cette adresse
      // dépend de la lecture précédente. Un produit ou un refus casse l’association.
      sourceRead.current = reading.then(response => {
        if (response.kind === "PALLET") return response;
        return response.kind === "LOCATION" ? previous : null;
      }, () => null);
      const response = await reading;
      const source = response.kind === "LOCATION" ? await previous : null;
      if (generation !== resolveGenerationRef.current) return;
      setScanInputDirty(false);

      // Flux terrain rapide : si une palette est deja affichee et que l'operateur scanne un emplacement,
      // je prepare seulement la destination. Le deplacement restera soumis a confirmation explicite.
      if (source && response.kind === "LOCATION" && capabilities.canMovePallet) {
        setScanResult(source);
        if (source.code !== scanResult?.code) setMoveReason("");
        setManualCode(response.code);
        const issue = destinationIssue(response.location, source.pallet.code);
        if (issue) {
          setMoveTargetCode("");
          setMoveMessage(`${issue} en ${response.code}${response.location.pallet ? " par " + response.location.pallet.code : ""}. Choisissez une autre destination.`);
          setMoveMessageKind("error");
          return;
        }
        setMoveTargetCode(response.code);
        setMoveMessage(`Destination retenue · ${response.code}`);
        setMoveMessageKind("success");
        return;
      }

      setScanResult(response);
      setPendingMove(null);
      setManualCode(response.code);
      setMoveTargetCode("");
      setMoveReason("");
    } catch (error) {
      if (generation !== resolveGenerationRef.current) return;
      setScanResult(null);
      setMoveTargetCode("");
      setMoveReason("");
      setScanError(readOperatorErrorMessage(error, "Lecture impossible. Vérifiez le code et réessayez."));
    } finally {
      if (generation === resolveGenerationRef.current) {
        setIsResolving(false);
        // La douchette garde son champ prêt. Une lecture caméra ne réouvre pas le clavier,
        // et une réponse tardive ne reprend jamais le focus à un motif déjà en cours de saisie.
        if (origin === "manual") focusManualInput(generation);
      }
    }
  }

  function handleManualSubmit(event: FormEvent<HTMLFormElement>): void {
    event.preventDefault();
    // La sélection remplace le premier code dès l’arrivée du premier caractère du suivant.
    manualInputRef.current?.select();
    void resolveCode(manualCode, "manual");
  }

  function focusManualInput(generation = resolveGenerationRef.current, force = false): void {
    window.setTimeout(() => {
      if (!mountedRef.current || generation !== resolveGenerationRef.current) return;
      const active = document.activeElement;
      const entryForm = manualInputRef.current?.form;
      if (!force && active && active !== document.body && active !== manualInputRef.current && !entryForm?.contains(active)) return;
      manualInputRef.current?.focus({ preventScroll: !force });
      manualInputRef.current?.select();
    }, 0);
  }

  /** Une nouvelle saisie n'est pas une identification : je suspends l'ancienne confirmation jusqu'à la lecture serveur. */
  function handleManualCodeChange(value: string): void {
    if (isMoving || isMoveUncertain || isLabelLoading) return;
    if (isCameraActive) stopCamera();
    resolveGenerationRef.current += 1;
    review.cancel();
    setMoveMessage(null);
    setManualCode(value);
    setScanInputDirty(true);
    setIsResolving(false);
    setPendingMove(null);
    setScanError(null);
  }

  /** Je ferme le lecteur et j'invalide les réponses en vol avant de changer de contexte.
   * Même un résultat différé portant le même code ne doit plus identifier l'ancien site. */
  function resetScan(): void {
    sourceRead.current = null;
    review.cancel();
    resolveGenerationRef.current += 1;
    stopCamera();
    lastCameraCodeRef.current = null;
    setManualCode("");
    setScanInputDirty(false);
    setScanResult(null);
    setIsResolving(false);
    setScanError(null);
    setCameraError(null);
    setPendingMove(null);
    setMoveTargetCode("");
    setMoveReason("");
    setMoveMessage(null);
    setLabelJob(null);
    setLabelMessage(null);
    setIsPrintAttempted(false);
    setVerifiedLabelCode("");
    setFinalPrintStatus("PRINTED");
    setFinalPrintReason("");
  }

  /** Je commence la palette suivante uniquement sur demande, sans mouvement ni perte d'une réponse incertaine. */
  function startNextScan(): void {
    if (isMoving || isMoveUncertain || isLabelLoading) return;
    resetScan();
    focusManualInput(resolveGenerationRef.current, true);
  }

  /** Un code externe peut identifier deux objets différents selon le site.
   * Je demande une nouvelle lecture explicite, sans ouvrir de force le clavier sur mobile. */
  function changeScanSite(siteId: string): void {
    if (isMoving || isMoveUncertain || isLabelLoading || isResolving || siteId === scanSiteId) return;
    resetScan();
    setScanSiteId(siteId);
    if (isCameraActive || scanResult || manualCode) {
      setMoveMessageKind("success");
      setMoveMessage("Site modifié. Relancez la caméra ou saisissez le code à nouveau.");
    }
  }

  function handleMoveTargetChange(value: string): void {
    if (isMoving || isMoveUncertain) return;
    review.cancel(); setMoveMessage(null);
    setMoveTargetCode(value);
    setPendingMove(null);
  }

  function handleMoveReasonChange(value: string): void {
    if (isMoving || isMoveUncertain) return;
    review.cancel();
    setMoveReason(value);
    setPendingMove(null);
  }

  async function startCamera(): Promise<void> {
    const video = videoRef.current;
    if (!video) {
      return;
    }
    const generation = ++cameraGenerationRef.current;
    const isCurrent = (): boolean => mountedRef.current && generation === cameraGenerationRef.current;
    controlsRef.current?.stop();
    controlsRef.current = null;

    // La camera est un confort de scan, pas une dependance obligatoire.
    // Les messages proposent toujours la saisie manuelle ou la douchette pour le travail terrain.
    setCameraError(null);
    lastCameraCodeRef.current = null;

    if (window.isSecureContext === false) {
      setCameraError(
        "La caméra nécessite une connexion HTTPS. Utilisez la saisie manuelle ou la douchette.",
      );
      return;
    }

    if (!navigator.mediaDevices?.getUserMedia) {
      setCameraError("Aucune caméra compatible sur cet appareil. Utilisez la saisie manuelle ou la douchette.");
      return;
    }

    setIsCameraActive(true);

    try {
      const { BrowserMultiFormatReader } = await import("@zxing/browser");
      if (!isCurrent()) return;
      const reader = new BrowserMultiFormatReader();
      const callback = (result: { getText: () => string } | undefined, _error: unknown, scanControls: ScannerControls): void => {
        if (!isCurrent()) {
          scanControls.stop();
          return;
        }
        const text = result?.getText();

        // Je bloque les doublons consecutifs pour eviter qu'une camera lise plusieurs fois le meme QR
        // et declenche plusieurs resolutions pendant que l'operateur tient encore la palette devant l'objectif.
        if (!text || text === lastCameraCodeRef.current) {
          return;
        }

        lastCameraCodeRef.current = text;
        cameraGenerationRef.current += 1;
        scanControls.stop();
        controlsRef.current = null;
        setIsCameraActive(false);
        void resolveCode(text, "camera");
      };
      let controls: ScannerControls;

      try {
        controls = await reader.decodeFromConstraints(
          {
            audio: false,
            video: {
              facingMode: { ideal: "environment" },
            },
          },
          video,
          callback,
        );
      } catch {
        // Un refus tardif après Arrêter ne doit pas lancer une nouvelle demande de caméra.
        if (!isCurrent()) return;
        controls = await reader.decodeFromVideoDevice(undefined, video, callback);
      }

      if (!isCurrent()) controls.stop();
      else controlsRef.current = controls;
    } catch (error) {
      if (!isCurrent()) return;
      controlsRef.current = null;
      setIsCameraActive(false);
      setCameraError(readCameraErrorMessage(error));
    }
  }

  function stopCamera(): void {
    cameraGenerationRef.current += 1;
    controlsRef.current?.stop();
    controlsRef.current = null;
    // Je libère aussi une piste déjà attachée à la vidéo, même si ZXing n'a pas encore rendu ses contrôles.
    const stream = videoRef.current?.srcObject;
    if (stream && "getTracks" in stream) stream.getTracks().forEach(track => track.stop());
    if (mountedRef.current) setIsCameraActive(false);
  }

  function prepareMove(event: FormEvent<HTMLFormElement>): void {
    event.preventDefault();
    if (!capabilities.canMovePallet || isMoving || isMoveUncertain || isResolving || isScanInputDirty || isLabelLoading) return;

    // La preparation cree une confirmation locale avec une cle d'idempotence.
    // Le vrai mouvement reste execute cote API, dans une transaction de stock.
    if (scanResult?.kind !== "PALLET") {
      setMoveMessage("Impossible : scannez d'abord une palette.");
      setMoveMessageKind("error");
      return;
    }

    const parsedTarget = parseScannedCode(moveTargetCode);

    if (parsedTarget.parsedCode?.kind !== "LOCATION") {
      setMoveMessage("Impossible : scannez ou saisissez un emplacement complet comme destination.");
      setMoveMessageKind("error");
      setPendingMove(null);
      return;
    }

    const source = scanResult.pallet;
    if (sourceProblem(source, scanResult.sourceAccess) || pendingMove) return;
    const target = parsedTarget.parsedCode.code;
    setMoveMessage(null);
    void review.check(source, target, () => {
      setPendingMove({
        palletCode: source.code,
        sourceLocationCode: source.currentLocationCode,
        sourceVersion: source.version,
        toLocationCode: target,
        reason: moveReason.trim() || null,
        idempotencyKey: createIdempotencyKey("scan"),
      });
    }, reason => {
      setMoveMessage(reason);
      setMoveMessageKind("error");
    });
  }

  async function confirmMove(): Promise<void> {
    if (!capabilities.canMovePallet || !pendingMove || !recovery.canSubmit || isMoving || isResolving || isScanInputDirty || isLabelLoading) {
      return;
    }

    // La confirmation envoie la demande au serveur avec la meme cle d'idempotence.
    // Si le reseau double l'appel, le backend peut reconnaitre qu'il s'agit de la meme action.
    stopCamera();
    setIsMoving(true);
    setMoveMessage(null);

    try {
      const response = await recovery.send(pendingMove);
      if (!response) return;
      if (!mountedRef.current) return;
      // Je termine la mutation dès sa réussite. Une lecture indisponible ensuite ne transforme jamais ce mouvement en échec.
      setPendingMove(null);
      setMoveUncertain(false);
      setMoveTargetCode("");
      setMoveReason("");
      setMoveMessage(`Palette ${response.palletCode} déplacée vers ${response.toLocationCode}.`);
      setMoveMessageKind("success");
      const generation = ++resolveGenerationRef.current;
      try {
        const refreshed = await resolveScannedCode({ code: response.palletCode });
        if (generation !== resolveGenerationRef.current) return;
        sourceRead.current = Promise.resolve(refreshed.kind === "PALLET" ? refreshed : null);
        setScanResult(refreshed);
        setManualCode(refreshed.code);
        setScanInputDirty(false);
      } catch {
        if (generation !== resolveGenerationRef.current) return;
        sourceRead.current = null;
        setScanResult(null);
        setMoveMessage(`Palette ${response.palletCode} déplacée vers ${response.toLocationCode}. Scannez de nouveau la palette pour actualiser sa fiche.`);
      }
    } catch (error) {
      if (!mountedRef.current) return;
      const uncertain = isMoveUncertain || isMoveResultUncertain(error);
      setMoveUncertain(uncertain);
      if (!uncertain) setPendingMove(null);
      setMoveMessage(readOperatorErrorMessage(error, "Impossible : le deplacement a echoue."));
      setMoveMessageKind("error");
    } finally {
      if (mountedRef.current) setIsMoving(false);
    }
  }

  async function prepareLabelPrint(): Promise<void> {
    if (!capabilities.canPrintLabels || !scanResult || scanResult.kind === "PRODUCT" || isMoving || isMoveUncertain || isResolving || isScanInputDirty || isLabelLoading) {
      return;
    }

    setIsLabelLoading(true);
    setLabelMessage(null);
    setIsPrintAttempted(false);
    setVerifiedLabelCode("");
    setFinalPrintStatus("PRINTED");
    setFinalPrintReason("");

    try {
      const response =
        scanResult.kind === "PALLET"
          ? await createPalletLabelPrintJob(scanResult.pallet.code)
          : scanResult.kind === "RACK"
            ? await createRackLabelPrintJob(scanResult.rack.rackCode)
            : await createLocationLabelPrintJob(scanResult.kind === "POSITION" ? scanResult.position.code : scanResult.location.code);

      setLabelJob(response);
      setLabelMessage("Etiquette prete a imprimer.");
      setLabelMessageKind("success");
    } catch (error) {
      setLabelMessage(readOperatorErrorMessage(error, "Impossible : l'etiquette n'a pas pu etre preparee."));
      setLabelMessageKind("error");
    } finally {
      setIsLabelLoading(false);
    }
  }

  async function confirmPrint(status: FinalPrintStatus = finalPrintStatus): Promise<void> {
    if (!capabilities.canPrintLabels || !labelJob || labelJob.job.status !== "REQUESTED") {
      return;
    }

    if (status === "PRINTED" && !isPrintAttempted) {
      setLabelMessage("Impossible : lancez l'impression navigateur avant de confirmer.");
      setLabelMessageKind("error");
      return;
    }

    if (status === "PRINTED" && !isVerifiedLabelCodeMatching(labelJob, verifiedLabelCode)) {
      setLabelMessage(`Impossible : controle scan attendu pour ${labelJob.job.targetCode}.`);
      setLabelMessageKind("error");
      return;
    }

    if ((status === "FAILED" || status === "CANCELLED") && finalPrintReason.trim().length === 0) {
      setLabelMessage("Impossible : saisissez un motif pour une impression echouee ou annulee.");
      setLabelMessageKind("error");
      return;
    }

    setIsLabelLoading(true);
    setLabelMessage(null);

    try {
      const response = await confirmLabelPrintJob(labelJob.job.id, {
        status,
        ...(status === "PRINTED" ? { verifiedCode: verifiedLabelCode } : { reason: finalPrintReason.trim() }),
      });
      setLabelJob(response);
      setIsPrintAttempted(false);
      setVerifiedLabelCode("");
      setFinalPrintReason("");
      setLabelMessage(readPrintStatusSuccessMessage(status));
      setLabelMessageKind("success");
    } catch (error) {
      setLabelMessage(readOperatorErrorMessage(error, "Impossible : la confirmation a echoue."));
      setLabelMessageKind("error");
    } finally {
      setIsLabelLoading(false);
    }
  }

  function printPreparedLabel(): void {
    if (!labelJob || labelJob.job.status !== "REQUESTED") return;
    window.print();
    setIsPrintAttempted(true);
  }

  const problem = scanResult?.kind === "PALLET" && !isScanInputDirty
    ? sourceProblem(scanResult.pallet, scanResult.sourceAccess) : null;
  // Dès qu'une destination est lue, je rapproche la préparation de la réponse du scanner.
  // Le formulaire et son bouton unique restent accessibles pour une saisie au clavier.
  const quickTarget = Boolean(moveMessage && moveMessageKind === "success" && moveTargetCode && !pendingMove
    && !problem && !isScanInputDirty && !isMoveUncertain && capabilities.canMovePallet);
  const printableTarget = Boolean(scanResult) && scanResult?.kind !== "PRODUCT" && Boolean(capabilities.canPrintLabels) && !isScanInputDirty;

  return (
    <section className="workspace scan-workspace ops-task" aria-labelledby="scan-title">
      <header className="workspace-header">
        <div>
          <h2 id="scan-title">Lecture d’un code</h2>
        </div>
        <div className="status-chip status-chip-info" aria-label="Mode scan">
          <ShieldCheck size={17} aria-hidden="true"/>Confirmation requise
        </div>
      </header>

      {!isMoveUncertain && recovery.notice}
      <ol className="ui-steps operator-steps" aria-label="Étapes du scan">
        <li data-done={!!scanResult&&!isScanInputDirty} aria-current={!scanResult || isScanInputDirty ? "step" : undefined}><span>{scanResult&&!isScanInputDirty ? <Check size={16} aria-label="Terminé"/> : 1}</span>Identifier</li>
        <li data-done={!!pendingMove&&!isScanInputDirty} aria-current={scanResult && !pendingMove && !isScanInputDirty ? "step" : undefined}><span>{pendingMove&&!isScanInputDirty ? <Check size={16} aria-label="Terminé"/> : 2}</span>Choisir</li>
        <li aria-current={pendingMove&&!isScanInputDirty ? "step" : undefined}><span>3</span>Confirmer</li>
      </ol>

      <div className="scan-layout">
        <div className="scan-main" aria-label="Saisie scan" ref={reviewRef}>
          <form className="form-panel scan-entry-panel" data-current={!scanResult||isScanInputDirty} onSubmit={handleManualSubmit}>
            <div className="section-title-row">
              <h2><ScanLine size={21} aria-hidden="true"/>Code scanné</h2>
              <span>QR · Code-barres · Douchette</span>
            </div>
            {cameraError && <FieldResult error className="form-message error">{cameraError}</FieldResult>}
            {scanError && <FieldResult error className="form-message error">{scanError}</FieldResult>}
            <div className="ops-scan-fields">
            <label className="field">
              <span>{scanResult?.kind === "PALLET" && capabilities.canMovePallet ? "Scanner une destination ou une autre palette" : "Code palette, emplacement ou rack"}</span>
              <input
                data-scan-entry="true"
                aria-label="Code scan manuel"
                autoComplete="off"
                ref={manualInputRef}
                inputMode="text"
                placeholder="Ex. PAL-2026-000001"
                type="text"
                value={manualCode}
                disabled={isMoving || isMoveUncertain || isLabelLoading}
                autoFocus
                onChange={(event) => handleManualCodeChange(event.target.value)}
                onFocus={(event) => event.currentTarget.select()}
              />
            </label>
            <label className="field scan-site"><span>Site des codes externes</span>
              <select aria-label="Site des codes externes" value={scanSiteId} disabled={isResolving || isMoving || isMoveUncertain || isLabelLoading} onChange={event => changeScanSite(event.target.value)}>
                <option value="">Tous les sites</option>
                {sites.map(site => <option key={site.id} value={site.id}>{site.code} — {site.name}</option>)}
              </select>
            </label>
            </div>
            <div className="scan-actions">
              <button className="primary-button" type="submit" disabled={isResolving || isMoving || isMoveUncertain || isLabelLoading}>
                <Keyboard size={18} aria-hidden="true" />
                Lire le code
              </button>
              <button
                className="secondary-button"
                type="button"
                disabled={isResolving || isCameraActive || isMoving || isMoveUncertain || isLabelLoading}
                onClick={() => void startCamera()}
              >
                <Camera size={18} aria-hidden="true" />
                Caméra arrière
              </button>
              <button className="secondary-button ops-camera-stop" type="button" disabled={!isCameraActive} onClick={stopCamera}>
                <Square size={17} aria-hidden="true" />
                Stop
              </button>
              <button className="secondary-button ops-reset" type="button" disabled={isMoving || isMoveUncertain || isLabelLoading} onClick={startNextScan}>
                Scanner la palette suivante
              </button>
            </div>
            {!scanResult && !isScanInputDirty && <p className="helper-text">Entrée identifie le code. Seule une confirmation enregistre le déplacement.</p>}
            {isResolving && <p className="helper-text" role="status">Lecture en cours… Vous pouvez scanner le code suivant.</p>}
            {isScanInputDirty && !isResolving && !scanError && <p className="ui-message info" role="status">Code à identifier : <strong>{manualCode || "saisie en cours"}</strong>. {scanResult?.kind === "PALLET" && <>La palette affichée reste {scanResult.pallet.code}. </>}Appuyez sur Entrée.</p>}
          </form>

          <section className={`form-panel camera-panel ${isCameraActive ? "camera-active" : "camera-inactive"}`} aria-label="Camera scan" data-secondary={!!(scanResult || scanError || cameraError || isResolving)}>
            <video ref={videoRef} className="scan-video" muted playsInline />
            <div className="camera-status">
              <ScanLine size={19} aria-hidden="true" />
              {isCameraActive ? "Caméra active" : "Caméra arrêtée"}
            </div>
          </section>

          {isMoveUncertain ? <UncertainMove intent={pendingMove} notice={recovery.notice} canRetry={recovery.canSubmit && !isMoving}
            retry={() => void confirmMove()} /> : problem ? (
            <FieldResult error className="form-message error">{problem}
              {scanResult?.kind === "PALLET" && scanResult.pallet.receiptState === "WAITING_CHECK" && onOpenReceipts &&
                <button className="secondary-button" type="button" onClick={onOpenReceipts}>Contrôler au quai</button>}
              {scanResult?.kind === "PALLET" && scanResult.pallet.transferId && onOpenTransfer &&
                <button className="secondary-button" type="button" onClick={() => {
                  if (scanResult.pallet.transferId) onOpenTransfer(scanResult.pallet.transferId);
                }}>Ouvrir le bon de transfert</button>}
              {scanResult?.kind === "PALLET" && scanResult.pallet.missionReserved && onOpenMissions &&
                <button className="secondary-button" type="button" onClick={onOpenMissions}>Voir les missions</button>}
              {scanResult?.kind === "PALLET" && (!scanResult.pallet.locationKind || scanResult.pallet.locationKind === "RACK_SLOT") && buildPalletRackMapTarget(scanResult.pallet) &&
                <button className="secondary-button" type="button" onClick={() => {
                  const target = buildPalletRackMapTarget(scanResult.pallet);
                  if (target) onViewRackMap(target);
                }}>Voir la travée</button>}
            </FieldResult>
          ) : moveMessage && !pendingMove && (
            <FieldResult error={moveMessageKind === "error"} className={`form-message ${moveMessageKind}`}>
              {moveMessage}
              {quickTarget && <button className="primary-button" type="submit" form="scan-move-target"
                disabled={isResolving || isMoving || isLabelLoading || review.checking}>Préparer</button>}
            </FieldResult>
          )}
          {review.checking && <p role="status">Vérification de la destination…</p>}

          {labelMessage && (
            <p className={`form-message ${labelMessageKind}`} role="status">
              {labelMessage}
            </p>
          )}

          {scanResult && (
            <ScanResultPanel
              result={scanResult}
              quickTarget={quickTarget}
              moveTargetCode={moveTargetCode}
              moveReason={moveReason}
              pendingMove={pendingMove}
              isMoving={isMoving || isLabelLoading}
              isResolving={isResolving || isScanInputDirty || review.checking}
              isMoveUncertain={isMoveUncertain}
              canConfirmMove={recovery.canSubmit}
              canMovePallet={!!capabilities.canMovePallet && !problem}
              printableTarget={printableTarget}
              isLabelLoading={isLabelLoading || isMoving || isMoveUncertain || isResolving}
              labelJob={labelJob}
              isPrintAttempted={isPrintAttempted}
              verifiedLabelCode={verifiedLabelCode}
              finalPrintStatus={finalPrintStatus}
              finalPrintReason={finalPrintReason}
              onMoveTargetChange={handleMoveTargetChange}
              onMoveReasonChange={handleMoveReasonChange}
              onPrepareMove={prepareMove}
              onConfirmMove={() => void confirmMove()}
              onPrepareLabelPrint={() => void prepareLabelPrint()}
              onConfirmPrint={(status) => void confirmPrint(status)}
              onPrintLabel={printPreparedLabel}
              onVerifiedLabelCodeChange={setVerifiedLabelCode}
              onFinalPrintStatusChange={setFinalPrintStatus}
              onFinalPrintReasonChange={setFinalPrintReason}
              onViewRackMap={onViewRackMap}
              onMovePallet={onMovePallet}
              onConsultPallet={(palletCode) => void resolveCode(palletCode)}
            />
          )}
          {onReportAnomaly && scanResult && !isScanInputDirty && (capabilities.canCreatePallet || capabilities.canMovePallet || capabilities.canCorrectPallet) && <button type="button" disabled={isMoving || isMoveUncertain || isResolving || isLabelLoading} onClick={() => onReportAnomaly(scanResult.kind === "PALLET" ? { palletCode: scanResult.code, ...(scanResult.pallet.currentLocationCode ? { locationCode: scanResult.pallet.currentLocationCode } : {}) } : scanResult.kind === "LOCATION" || scanResult.kind === "POSITION" ? { locationCode: scanResult.code } : {})}>Signaler un problème sur cet objet</button>}
        </div>

        <aside className="summary-panel scan-help-panel" aria-label="Resultat scan courant" aria-live="polite">
          <p className="summary-kicker"><ScanLine size={18} aria-hidden="true"/>Dernier scan</p>
          <h2>{scanResult ? scanResult.code : "Aucun code"}</h2>
          {!scanResult && <p className="ops-scan-help">Lisez une étiquette pour voir ce qu’elle identifie. Vous pouvez aussi saisir le code à la main.</p>}
          <dl>
            {scanResult && <div>
              <dt>Type</dt>
              <dd>{formatScanKind(scanResult.kind)}</dd>
            </div>}
            <div>
              <dt>État</dt>
              <dd>{isResolving ? "Lecture…" : isScanInputDirty ? "Code à identifier" : scanError ? "Lecture à vérifier" : scanResult ? "Identifié" : "Prêt"}</dd>
            </div>
          </dl>
        </aside>
      </div>
    </section>
  );
}

function ScanResultPanel({
  quickTarget,
  result,
  moveTargetCode,
  moveReason,
  pendingMove,
  isMoving,
  isResolving,
  isMoveUncertain,
  canConfirmMove,
  canMovePallet,
  printableTarget,
  isLabelLoading,
  labelJob,
  isPrintAttempted,
  verifiedLabelCode,
  finalPrintStatus,
  finalPrintReason,
  onMoveTargetChange,
  onMoveReasonChange,
  onPrepareMove,
  onConfirmMove,
  onPrepareLabelPrint,
  onConfirmPrint,
  onPrintLabel,
  onVerifiedLabelCodeChange,
  onFinalPrintStatusChange,
  onFinalPrintReasonChange,
  onViewRackMap,
  onMovePallet,
  onConsultPallet,
}: {
  readonly quickTarget: boolean;
  readonly result: ScanResolveResponse;
  readonly moveTargetCode: string;
  readonly moveReason: string;
  readonly pendingMove: PendingMoveIntent | null;
  readonly isMoving: boolean;
  readonly isResolving: boolean;
  readonly isMoveUncertain: boolean;
  readonly canConfirmMove: boolean;
  readonly canMovePallet: boolean;
  readonly printableTarget: boolean;
  readonly isLabelLoading: boolean;
  readonly labelJob: LabelPrintJobResponse | null;
  readonly isPrintAttempted: boolean;
  readonly verifiedLabelCode: string;
  readonly finalPrintStatus: FinalPrintStatus;
  readonly finalPrintReason: string;
  readonly onMoveTargetChange: (value: string) => void;
  readonly onMoveReasonChange: (value: string) => void;
  readonly onPrepareMove: (event: FormEvent<HTMLFormElement>) => void;
  readonly onConfirmMove: () => void;
  readonly onPrepareLabelPrint: () => void;
  readonly onConfirmPrint: (status: FinalPrintStatus) => void;
  readonly onPrintLabel: () => void;
  readonly onVerifiedLabelCodeChange: (value: string) => void;
  readonly onFinalPrintStatusChange: (value: FinalPrintStatus) => void;
  readonly onFinalPrintReasonChange: (value: string) => void;
  readonly onViewRackMap: (target: RackMapTarget) => void;
  readonly onMovePallet: (palletCode: string) => void;
  readonly onConsultPallet: (palletCode: string) => void;
}): ReactElement {
  return (
    <section className="scan-result-grid" aria-label="Detail scan">
      {result.resolvedFrom && <p>Code externe {result.resolvedFrom.value} · {result.resolvedFrom.codeKind}. Objet associé : {result.code}.</p>}
      {result.kind === "PRODUCT" && <section className="ui-panel"><h3>Produit : {result.product.name}</h3><p>Référence {result.product.reference} · unité {result.product.unitLabel} · {result.product.archivedAt ? "Archivé" : "Actif"}</p><p>Ce code identifie un produit. Choisissez une palette et vérifiez son lot avant toute opération de stock.</p></section>}
      {result.kind === "PALLET" && (
        <PalletScanDetails
          pallet={result.pallet}
          quickTarget={quickTarget}
          moveTargetCode={moveTargetCode}
          moveReason={moveReason}
          pendingMove={pendingMove}
          isMoving={isMoving}
          isResolving={isResolving}
          isMoveUncertain={isMoveUncertain}
          canConfirmMove={canConfirmMove}
          canMovePallet={canMovePallet}
          onMoveTargetChange={onMoveTargetChange}
          onMoveReasonChange={onMoveReasonChange}
          onPrepareMove={onPrepareMove}
          onConfirmMove={onConfirmMove}
          onViewRackMap={onViewRackMap}
          onMovePallet={onMovePallet}
        />
      )}

      {result.kind === "LOCATION" && <LocationScanDetails location={result.location} onViewRackMap={onViewRackMap} />}
      {result.kind === "POSITION" && <section className="ui-panel"><h3>{result.position.kind === "TRANSFER_DOCK" ? "Quai de transfert" : result.position.kind === "SHIPPING_DOCK" ? "Position de départ" : "Position de réception"} : {result.position.label}</h3>
        <p>{result.position.code} — site {result.position.siteCode}, zone {result.position.zoneCode}</p>
        <p>État : {result.position.status}. {result.position.kind === "TRANSFER_DOCK" ? "La réception du transfert reste distincte d'un rangement en rack." : result.position.kind === "SHIPPING_DOCK" ? "La préparation au quai reste distincte du départ effectif." : "Une réception au quai reste distincte d'un rangement en rack."}</p>
        <p>Capacité : {result.position.maxWeightKg ?? "Non renseignée"} kg ; hauteur limite : {result.position.heightMm ?? "Non renseignée"} mm.</p>
        {result.position.palletCode && <button type="button" className="secondary-button" onClick={()=>onConsultPallet(result.position.palletCode!)}>Consulter {result.position.palletCode}</button>}
      </section>}

      {result.kind === "RACK" && (
        <RackScanDetails rack={result.rack} onViewRackMap={onViewRackMap} onConsultPallet={onConsultPallet} />
      )}

      {printableTarget && (
        <details className="ui-disclosure scan-print-secondary">
          <summary>Étiquettes et contrôle d'impression</summary>
        <PrintPanel
          labelJob={labelJob}
          isLoading={isLabelLoading}
          isPrintAttempted={isPrintAttempted}
          verifiedLabelCode={verifiedLabelCode}
          finalPrintStatus={finalPrintStatus}
          finalPrintReason={finalPrintReason}
          onPrepareLabelPrint={onPrepareLabelPrint}
          onConfirmPrint={onConfirmPrint}
          onPrintLabel={onPrintLabel}
          onVerifiedLabelCodeChange={onVerifiedLabelCodeChange}
          onFinalPrintStatusChange={onFinalPrintStatusChange}
          onFinalPrintReasonChange={onFinalPrintReasonChange}
        />
        </details>
      )}
    </section>
  );
}

function PalletScanDetails({
  quickTarget,
  pallet,
  moveTargetCode,
  moveReason,
  pendingMove,
  isMoving,
  isResolving,
  isMoveUncertain,
  canConfirmMove,
  canMovePallet,
  onMoveTargetChange,
  onMoveReasonChange,
  onPrepareMove,
  onConfirmMove,
  onViewRackMap,
  onMovePallet,
}: {
  readonly quickTarget: boolean;
  readonly pallet: StockPalletDetails;
  readonly moveTargetCode: string;
  readonly moveReason: string;
  readonly pendingMove: PendingMoveIntent | null;
  readonly isMoving: boolean;
  readonly isResolving: boolean;
  readonly isMoveUncertain: boolean;
  readonly canConfirmMove: boolean;
  readonly canMovePallet: boolean;
  readonly onMoveTargetChange: (value: string) => void;
  readonly onMoveReasonChange: (value: string) => void;
  readonly onPrepareMove: (event: FormEvent<HTMLFormElement>) => void;
  readonly onConfirmMove: () => void;
  readonly onViewRackMap: (target: RackMapTarget) => void;
  readonly onMovePallet: (palletCode: string) => void;
}): ReactElement {
  const mapTarget = buildPalletRackMapTarget(pallet);

  return (
    <article className="form-panel scan-detail-panel" aria-label="Detail palette scannee">
      <div className="stock-detail-heading">
        <div>
          <p className="summary-kicker">Palette</p>
          <h2>{pallet.code}</h2>
        </div>
        <span className={`stock-status stock-status-${pallet.status.toLowerCase()}`}>
          {palletStatusLabels[pallet.status]}
        </span>
      </div>

      <LocationAddress code={pallet.currentLocationCode} label="Emplacement actuel" />
      <p className="operator-pallet-essential">{formatPalletProductLine(pallet)} · {formatPalletWeights(pallet)} · {formatHeightMm(pallet.heightMm)}</p>

      {canMovePallet && <>
      <form id="scan-move-target" className="scan-move-form" onSubmit={onPrepareMove}>
        <div className="section-title-row">
          <h2><MapPin size={20} aria-hidden="true"/>Choisir la destination</h2>
          <span>Palette identifiée · {pallet.code}</span>
        </div>
        <label className="field">
          <span>Destination</span>
          <input
            aria-label="Emplacement destination"
            autoComplete="off"
            placeholder="DEPOT-RESERVE-A1-30-N1-P05"
            type="text"
            value={moveTargetCode}
            disabled={isMoving || isMoveUncertain}
            onChange={(event) => onMoveTargetChange(event.target.value)}
          />
        </label>
        <label className="field">
          <span>Motif <small>Facultatif</small></span>
          <input
            aria-label="Motif deplacement"
            autoComplete="off"
            placeholder="Rangement, correction terrain..."
            type="text"
            value={moveReason}
            disabled={isMoving || isMoveUncertain}
            onChange={(event) => onMoveReasonChange(event.target.value)}
          />
        </label>
        <div className="move-review">
        {pendingMove && !isMoveUncertain && <section className="ui-confirmation operator-confirmation" aria-label="Confirmation mouvement capturée">
          <h3><ShieldCheck size={20} aria-hidden="true"/>Vérifier et confirmer</h3>
          <p>Palette <strong>{pendingMove.palletCode}</strong></p>
          <LocationAddress code={pendingMove.sourceLocationCode} label="Depuis" />
          <LocationAddress code={pendingMove.toLocationCode} label="Vers" />
          {pendingMove.reason && <p>Motif : {pendingMove.reason}</p>}
        </section>}
        {!isMoveUncertain && <div className="scan-actions">
          {!quickTarget && <button className={pendingMove ? "secondary-button" : "primary-button"} type="submit" disabled={!!pendingMove || !moveTargetCode.trim() || isMoving || isResolving}>
            <MoveRight size={18} aria-hidden="true" />
            Préparer
          </button>}
          <button className={pendingMove ? "primary-button" : "secondary-button"} type="button" disabled={!pendingMove || !canConfirmMove || isMoving || isResolving} onClick={onConfirmMove}>
            <CheckCircle2 size={18} aria-hidden="true" />
            Confirmer
          </button>
        </div>}
        </div>
      </form>
      </>}

      <details className="ui-disclosure operator-secondary-details" aria-label="Détails de la palette scannée">
        <summary>Détails, lots et contenu de la palette</summary>
        <DetailList items={[
          ["SSCC", pallet.sscc ?? "-"],
          ["Produit", formatPalletProductLine(pallet)],
          ["Palette mixte", pallet.isMixed ? "Oui" : "Non"],
          ["Catégorie de stockage", pallet.storageCategoryLabel ?? "-"],
          ["Support", pallet.palletSupportLabel ?? "-"],
          ["Lot(s)", formatLotSummary(pallet)],
          ["DLC", formatDlcSummary(pallet)],
          ["Poids", formatPalletWeights(pallet)],
          ["Hauteur", formatHeightMm(pallet.heightMm)],
          ["Emplacement", formatPalletLocation(pallet)],
          ["Dernier mouvement", formatLastMovement(pallet)],
          ["Version donnees", `v${pallet.version}`],
          ["Creation", formatDateTime(pallet.createdAt)],
          ["Mise a jour", formatDateTime(pallet.updatedAt)],
        ]} />
        <PalletItemsTable items={pallet.items} title="Contenu detaille de la palette" />
        <div className="scan-actions">
          {mapTarget && <button className="secondary-button" type="button" disabled={isMoving || isMoveUncertain || isResolving} onClick={() => onViewRackMap(mapTarget)}>
            <Map size={18} aria-hidden="true" />Voir dans la carte
          </button>}
          {canMovePallet && <button className="secondary-button" type="button" disabled={isMoving || isMoveUncertain || isResolving} onClick={() => onMovePallet(pallet.code)}>
            <MoveRight size={18} aria-hidden="true" />Mouvement de palette
          </button>}
        </div>
      </details>
    </article>
  );
}

function LocationScanDetails({
  location,
  onViewRackMap,
}: {
  readonly location: RackMapLocation;
  readonly onViewRackMap: (target: RackMapTarget) => void;
}): ReactElement {
  return (
    <article className="form-panel scan-detail-panel" aria-label="Detail emplacement scanne">
      <p className="summary-kicker">Emplacement</p>
      <h2>{location.code}</h2>
      <DetailList
        items={[
          ["Statut", formatLocationStatus(location.status)],
          ["Rack", `${location.aisle}-${location.bay.toString().padStart(2, "0")}`],
          ["Niveau / profondeur", `${formatLocationLevel(location)} / P${location.depth.toString().padStart(2, "0")}`],
          ["Mode acces", formatRackAccessMode(location.rackAccessMode)],
          ["Statut rack", formatLocationStatus(location.rackStatus)],
          ["Catégorie de stockage acceptée", (location.storageCategoryLabel ?? "-")],
          ["Limites", formatLocationLimits(location)],
          ["Coordonnees", formatLocationCoordinates(location)],
          ["Palette", location.pallet?.code ?? "Vide"],
          ["Accessibilité", formatLocationAccessibility(location)],
        ]}
      />
      {location.pallet && (
        <div className="location-pallet-block">
          <h3>Palette presente</h3>
          <DetailList
            items={[
              ["Palette", location.pallet.code],
              ["Produit", formatPalletProductLine(location.pallet)],
              ["Statut", palletStatusLabels[location.pallet.status]],
              ["Catégorie de stockage", (location.pallet.storageCategoryLabel ?? "-")],
              ["Support", (location.pallet.palletSupportLabel ?? "-")],
              ["Lot(s)", formatLotSummary(location.pallet)],
              ["DLC", formatDlcSummary(location.pallet)],
              ["Poids", formatPalletWeights(location.pallet)],
            ]}
          />
          <PalletItemsTable items={location.pallet.items} title="Contenu palette" />
        </div>
      )}
      <button className="secondary-button" type="button" onClick={() => onViewRackMap(buildLocationRackMapTarget(location))}>
        <Map size={18} aria-hidden="true" />
        Voir dans la carte
      </button>
    </article>
  );
}

function RackScanDetails({
  rack,
  onViewRackMap,
  onConsultPallet,
}: {
  readonly rack: RackScanResponse["rack"];
  readonly onViewRackMap: (target: RackMapTarget) => void;
  readonly onConsultPallet: (palletCode: string) => void;
}): ReactElement {
  const sortedLocations = sortRackLocations(rack.locations);
  const occupiedLocations = sortedLocations.filter((location) => location.pallet);

  return (
    <article className="form-panel scan-detail-panel" aria-label="Contenu rack scanne">
      <div className="stock-detail-heading">
        <div>
          <p className="summary-kicker">Rack scanne</p>
          <h2>{rack.rackCode}</h2>
        </div>
        <span className="stock-status">
          {rack.occupiedLocations}/{rack.totalLocations} occupes
        </span>
      </div>

      <div className="rack-metrics-grid" aria-label={`Synthese ${rack.rackCode}`}>
        <RackMetricCard label="Palettes" value={rack.palletCount.toString()} />
        <RackMetricCard label="Vides" value={rack.emptyLocations.toString()} />
        <RackMetricCard label="Disponibles" value={rack.availableLocations.toString()} />
        <RackMetricCard label="Bloques" value={rack.blockedLocations.toString()} />
        <RackMetricCard label="Non accessibles" value={rack.inaccessiblePalletCount.toString()} />
      </div>

      <DetailList
        items={[
          ["Libelle", rack.label],
          ["Rack / travee", `${rack.aisle}-${rack.bay.toString().padStart(2, "0")}`],
          ["Poids brut total", `${rack.totalGrossWeightKg} kg`],
          ["Poids net total", rack.totalNetWeightKg === null ? "Non renseigne ou incomplet" : `${rack.totalNetWeightKg} kg`],
          ["Derniere lecture", formatDateTime(rack.generatedAt)],
        ]}
      />

      <button className="secondary-button" type="button" onClick={() => onViewRackMap(buildRackMapTargetFromRack(rack))}>
        <Map size={18} aria-hidden="true" />
        Voir dans la carte
      </button>

      <section className="rack-pallet-consult-section" aria-label={`Palettes presentes ${rack.rackCode}`}>
        <div className="section-title-row">
          <h2>Palettes presentes</h2>
          <span>{occupiedLocations.length} palette(s)</span>
        </div>

        {occupiedLocations.length === 0 ? (
          <p className="stock-state">Aucune palette presente dans ce rack.</p>
        ) : (
          <div className="rack-pallet-consult-list">
            {occupiedLocations.map((location) => {
              const pallet = location.pallet;

              if (!pallet) {
                return null;
              }

              return (
                <article key={location.id} className="rack-pallet-consult-card">
                  <div className="rack-pallet-consult-heading">
                    <div>
                      <p className="summary-kicker">{formatShortLocation(location)}</p>
                      <h3>{pallet.code}</h3>
                    </div>
                    <span className={`stock-status stock-status-${pallet.status.toLowerCase()}`}>
                      {palletStatusLabels[pallet.status]}
                    </span>
                  </div>

                  <div className="rack-pallet-consult-meta">
                    <span>{formatPalletProductLine(pallet)}</span>
                    <span>{(pallet.palletSupportLabel ?? "-")}</span>
                    <span>Lot : {formatLotSummary(pallet)}</span>
                    <span>DLC : {formatDlcSummary(pallet)}</span>
                    <span>{formatPalletWeights(pallet)}</span>
                    <span>{formatLocationAccessibility(location)}</span>
                  </div>

                  <div className="scan-actions">
                    <button
                      className="primary-button"
                      type="button"
                      aria-label={`Consulter la palette ${pallet.code} depuis le rack scanne`}
                      onClick={() => onConsultPallet(pallet.code)}
                    >
                      <Eye size={18} aria-hidden="true" />
                      Voir palette
                    </button>
                    <button
                      className="secondary-button"
                      type="button"
                      aria-label={`Voir la palette ${pallet.code} dans la carte 3D`}
                      onClick={() => onViewRackMap(buildLocationRackMapTarget(location))}
                    >
                      <Map size={18} aria-hidden="true" />
                      Voir dans la carte
                    </button>
                  </div>
                </article>
              );
            })}
          </div>
        )}
      </section>

      <div className="section-title-row">
        <h2>Emplacements du rack</h2>
        <span>{rack.totalLocations} position(s)</span>
      </div>

      <div className="rack-content-list rack-content-list-detailed" aria-label={`Occupation ${rack.rackCode}`}>
        {sortedLocations.map((location) => {
          const pallet = location.pallet;

          return (
            <button
              key={location.id}
              className={`rack-content-item ${readRackContentItemClass(location)}`}
              type="button"
              onClick={() => onViewRackMap(buildLocationRackMapTarget(location))}
            >
              <strong>{formatShortLocation(location)}</strong>
              <span>{pallet?.code ?? formatLocationStatus(location.status)}</span>
              <small>{formatLocationAccessibility(location)}</small>

              {pallet ? (
                <div className="rack-content-details">
                  <span>{formatPalletProductLine(pallet)}</span>
                  <span>Statut : {palletStatusLabels[pallet.status]}</span>
                  <span>Support : {(pallet.palletSupportLabel ?? "-")}</span>
                  <span>Lot : {formatLotSummary(pallet)}</span>
                  <span>DLC : {formatDlcSummary(pallet)}</span>
                  <span>{formatPalletWeights(pallet)}</span>
                  {pallet.items.length > 1 && <span>{pallet.items.length} lignes produit</span>}
                </div>
              ) : (
                <div className="rack-content-details">
                  <span>Emplacement vide</span>
                  <span>{formatLocationLimits(location)}</span>
                </div>
              )}
            </button>
          );
        })}
      </div>
    </article>
  );
}

function RackMetricCard({ label, value }: { readonly label: string; readonly value: string }): ReactElement {
  return (
    <div className="rack-metric-card">
      <span>{label}</span>
      <strong>{value}</strong>
    </div>
  );
}

function PalletItemsTable({
  items,
  title,
}: {
  readonly items: readonly StockPalletItemSummary[];
  readonly title: string;
}): ReactElement {
  if (items.length === 0) {
    return (
      <div className="scan-items-table-wrapper">
        <h3>{title}</h3>
        <p className="stock-state">Aucune ligne produit rattachee a cette palette.</p>
      </div>
    );
  }

  return (
    <div className="scan-items-table-wrapper">
      <h3>{title}</h3>
      <table className="scan-items-table">
        <thead>
          <tr>
            <th>Produit</th>
            <th>Reference</th>
            <th>Lot</th>
            <th>DLC</th>
            <th>Quantite</th>
            <th>Masse nette connue</th>
            <th>Qualite</th>
          </tr>
        </thead>
        <tbody>
          {items.map((item, index) => (
            <tr key={`${item.productReference}-${item.batchLotNumber ?? "sans-lot"}-${index}`}>
              <td>{formatItemProduct(item)}</td>
              <td>{item.productReference}</td>
              <td>{item.batchLotNumber ?? "-"}</td>
              <td>{formatDate(item.dlc)}</td>
              <td>{formatMeasure(item.quantity)} {item.unitLabel}</td>
              <td>{item.netWeightKg === null ? "Non renseignée" : `${formatMeasure(item.netWeightKg)} kg`}</td>
              <td>{formatQualityStatus(item.qualityStatus)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function PrintPanel({
  labelJob,
  isLoading,
  isPrintAttempted,
  verifiedLabelCode,
  finalPrintStatus,
  finalPrintReason,
  onPrepareLabelPrint,
  onConfirmPrint,
  onPrintLabel,
  onVerifiedLabelCodeChange,
  onFinalPrintStatusChange,
  onFinalPrintReasonChange,
}: {
  readonly labelJob: LabelPrintJobResponse | null;
  readonly isLoading: boolean;
  readonly isPrintAttempted: boolean;
  readonly verifiedLabelCode: string;
  readonly finalPrintStatus: FinalPrintStatus;
  readonly finalPrintReason: string;
  readonly onPrepareLabelPrint: () => void;
  readonly onConfirmPrint: (status: FinalPrintStatus) => void;
  readonly onPrintLabel: () => void;
  readonly onVerifiedLabelCodeChange: (value: string) => void;
  readonly onFinalPrintStatusChange: (value: FinalPrintStatus) => void;
  readonly onFinalPrintReasonChange: (value: string) => void;
}): ReactElement {
  const isConfirmationDisabled =
    !labelJob ||
    labelJob.job.status !== "REQUESTED" ||
    isLoading ||
    (finalPrintStatus === "PRINTED" &&
      (!isPrintAttempted || !isVerifiedLabelCodeMatching(labelJob, verifiedLabelCode))) ||
    ((finalPrintStatus === "FAILED" || finalPrintStatus === "CANCELLED") && finalPrintReason.trim().length === 0);

  return (
    <article className="form-panel print-panel no-print" aria-label="Impression etiquette">
      <div className="section-title-row">
        <h2>Etiquette</h2>
        <span>QR + Code 128</span>
      </div>
      <div className="scan-actions">
        <button className="secondary-button" type="button" disabled={isLoading} onClick={onPrepareLabelPrint}>
          <Printer size={18} aria-hidden="true" />
          Preparer etiquette
        </button>
        <button className="secondary-button" type="button" disabled={!labelJob || labelJob.job.status !== "REQUESTED"} onClick={onPrintLabel}>
          <Printer size={18} aria-hidden="true" />
          Imprimer
        </button>
        <button
          className="primary-button"
          type="button"
          disabled={isConfirmationDisabled}
          onClick={() => onConfirmPrint(finalPrintStatus)}
        >
          <CheckCircle2 size={18} aria-hidden="true" />
          Confirmer impression
        </button>
      </div>
      {labelJob && labelJob.job.status === "REQUESTED" && (
        <div className="print-control-panel" aria-label="Controle scan etiquette">
          <label className="field">
            <span>Statut final</span>
            <select
              aria-label="Statut final etiquette scannee"
              value={finalPrintStatus}
              onChange={(event) => onFinalPrintStatusChange(event.target.value as FinalPrintStatus)}
            >
              <option value="PRINTED">Imprime et controle</option>
              <option value="FAILED">Echec impression</option>
              <option value="CANCELLED">Impression annulee</option>
            </select>
          </label>
          {finalPrintStatus === "PRINTED" ? (
            <label className="field">
              <span>Code controle - {labelJob.job.targetCode}</span>
              <input
                aria-label="Code controle etiquette imprimee"
                autoComplete="off"
                type="text"
                value={verifiedLabelCode}
                onChange={(event) => onVerifiedLabelCodeChange(event.target.value)}
                aria-invalid={!!verifiedLabelCode.trim() && !isVerifiedLabelCodeMatching(labelJob, verifiedLabelCode)}
              />
              {verifiedLabelCode.trim() && !isVerifiedLabelCodeMatching(labelJob, verifiedLabelCode) &&
                <span className="field-mismatch" role="alert">Code différent. Relisez l’étiquette de {labelJob.job.targetCode}.</span>}
            </label>
          ) : (
            <label className="field">
              <span>Motif</span>
              <input
                aria-label="Motif statut etiquette imprimee"
                autoComplete="off"
                type="text"
                value={finalPrintReason}
                onChange={(event) => onFinalPrintReasonChange(event.target.value)}
              />
            </label>
          )}
        </div>
      )}
      {labelJob && <PrintableLabels labelJobs={[labelJob]} />}
    </article>
  );
}

function DetailList({ items }: { readonly items: ReadonlyArray<readonly [string, string]> }): ReactElement {
  return (
    <dl className="scan-detail-list">
      {items.map(([label, value]) => (
        <div key={label}>
          <dt>{label}</dt>
          <dd>{value}</dd>
        </div>
      ))}
    </dl>
  );
}

function buildPalletRackMapTarget(pallet: StockPalletDetails): RackMapTarget | null {
  if (!pallet.currentLocationCode) {
    return null;
  }

  return {
    palletCode: pallet.code,
    locationCode: pallet.currentLocationCode,
    ...(pallet.aisle ? { aisle: pallet.aisle } : {}),
    ...(pallet.bay === null ? {} : { bay: pallet.bay }),
    ...(pallet.level === null ? {} : { level: pallet.level }),
    ...(pallet.depth === null ? {} : { depth: pallet.depth }),
  };
}

function buildLocationRackMapTarget(location: RackMapLocation): RackMapTarget {
  return {
    palletCode: location.pallet?.code ?? "",
    locationCode: location.code,
    aisle: location.aisle,
    bay: location.bay,
    level: location.level,
    depth: location.depth,
  };
}

function buildRackMapTargetFromRack(rack: RackScanResponse["rack"]): RackMapTarget {
  return {
    rackCode: rack.rackCode,
    aisle: rack.aisle,
    bay: rack.bay,
  };
}

function formatScanKind(kind: ScanResolveResponse["kind"]): string {
  if (kind === "PRODUCT") return "Produit";
  if(kind==="POSITION")return "Position de réception";
  if (kind === "PALLET") {
    return "Palette";
  }

  if (kind === "RACK") {
    return "Rack";
  }

  return "Emplacement";
}

type PalletDisplaySummary = StockPalletDetails | RackMapPalletSummary;

/** Le libellé conserve le produit même lorsque le catalogue n'a pas de format. */
function formatPalletProductLine(pallet: PalletDisplaySummary): string {
  if (pallet.isMixed) {
    const itemCount = pallet.items.length;

    return itemCount > 0 ? `Palette mixte (${itemCount} lignes)` : "Palette mixte";
  }

  const product = pallet.productName ?? pallet.productReference ?? "Produit non renseigné";
  return pallet.formatId && pallet.formatLabel ? `${product} · ${pallet.formatLabel}` : product;
}

function formatPalletWeights(pallet: PalletDisplaySummary): string {
  return describeWeights(pallet.grossWeightKg, pallet.netWeightKg);
}

function formatLotSummary(pallet: PalletDisplaySummary): string {
  if (pallet.items.length > 1) {
    return pallet.items.map((item) => item.batchLotNumber ?? "-").join(" / ");
  }

  return pallet.batchLotNumber ?? pallet.items[0]?.batchLotNumber ?? "-";
}

function formatDlcSummary(pallet: PalletDisplaySummary): string {
  if (pallet.items.length > 1) {
    return [...new Set(pallet.items.map((item) => formatDate(item.dlc)))].join(" / ");
  }

  return formatDate(pallet.dlc ?? pallet.items[0]?.dlc ?? null);
}

function formatItemProduct(item: StockPalletItemSummary): string {
  const product = item.productName;
  const format = item.formatId ? (item.formatLabel ?? "-") : null;

  return format ? `${product} - ${format}` : product;
}

function formatQualityStatus(status: StockPalletItemSummary["qualityStatus"]): string {
  if (status === "OK") {
    return "OK";
  }

  if (status === "QUARANTINE") {
    return "Quarantaine";
  }

  if (status === "DAMAGED") {
    return "Endommage";
  }

  return "Bloque";
}

function formatPalletLocation(pallet: StockPalletDetails): string {
  if (!pallet.currentLocationCode) {
    return "Sans emplacement";
  }

  const rackDetails =
    pallet.aisle && pallet.bay !== null && pallet.level !== null && pallet.depth !== null
      ? `Rack ${pallet.aisle}-${pallet.bay.toString().padStart(2, "0")} / N${pallet.level} / P${pallet.depth
          .toString()
          .padStart(2, "0")}`
      : "Rack non detaille";

  return `${pallet.currentLocationCode} (${rackDetails})`;
}

function formatHeightMm(value: number | null): string {
  return value === null ? "-" : `${value} mm`;
}

function formatLastMovement(pallet: StockPalletDetails): string {
  if (!pallet.lastMovementType || !pallet.lastMovementAt) {
    return "-";
  }

  return `${movementTypeLabels[pallet.lastMovementType]} le ${formatDateTime(pallet.lastMovementAt)}`;
}

function formatDate(value: string | null): string {
  if (!value) {
    return "-";
  }

  return new Intl.DateTimeFormat("fr-FR").format(new Date(`${value}T00:00:00`));
}

function formatDateTime(value: string | null): string {
  if (!value) {
    return "-";
  }

  const date = new Date(value);

  if (Number.isNaN(date.getTime())) {
    return "-";
  }

  return new Intl.DateTimeFormat("fr-FR", {
    dateStyle: "short",
    timeStyle: "short",
  }).format(date);
}

function formatShortLocation(location: RackMapLocation): string {
  return `${formatLocationLevel(location)}-P${location.depth.toString().padStart(2, "0")}`;
}

function formatLocationLevel(location: Pick<RackMapLocation, "level" | "isGroundLevel">): string {
  return location.isGroundLevel ? "Sol" : `N${location.level}`;
}

function formatRackAccessMode(mode: RackMapLocation["rackAccessMode"]): string {
  if (mode === "SINGLE_SIDE_LIFO") {
    return "Profondeur";
  }

  if (mode === "DOUBLE_SIDE") {
    return "Double face";
  }

  if (mode === "DRIVE_IN") {
    return "Drive-in";
  }

  if (mode === "PUSH_BACK") {
    return "Push-back";
  }

  return "Libre";
}

function formatLocationLimits(location: RackMapLocation): string {
  const maxWeight = formatLocationWeightLimit(location);
  const height = location.heightMm ? `${location.heightMm} mm hauteur utile` : "Hauteur non renseignee";

  return `${maxWeight} / ${height}`;
}

function formatLocationWeightLimit(location: RackMapLocation): string {
  if (location.isGroundLevel && location.maxWeightKg === null) {
    return "Sans limite poids";
  }

  return location.maxWeightKg ? `${location.maxWeightKg} kg max` : "Poids max non renseigne";
}

function formatLocationCoordinates(location: RackMapLocation): string {
  const coordinates = [location.xMm, location.yMm, location.zMm];

  if (coordinates.every((coordinate) => coordinate === null)) {
    return "-";
  }

  return `x=${formatCoordinate(location.xMm)}, y=${formatCoordinate(location.yMm)}, z=${formatCoordinate(location.zMm)}`;
}

function formatCoordinate(value: number | null): string {
  return value === null ? "-" : `${value} mm`;
}

function sortRackLocations(locations: readonly RackMapLocation[]): RackMapLocation[] {
  return [...locations].sort((left, right) => {
    if (left.level !== right.level) {
      return left.level - right.level;
    }

    return left.depth - right.depth;
  });
}

function readRackContentItemClass(location: RackMapLocation): string {
  if (location.pallet) {
    return isReachable(location) ? "occupied" : "occupied blocked";
  }

  return isReachable(location) ? "available" : "blocked";
}

function isVerifiedLabelCodeMatching(labelJob: LabelPrintJobResponse, rawCode: string): boolean {
  if (!rawCode.trim()) {
    return false;
  }

  return parseScannedCode(rawCode).parsedCode?.code === labelJob.job.targetCode;
}

function readPrintStatusSuccessMessage(status: FinalPrintStatus): string {
  if (status === "FAILED") {
    return "Échec de l’impression signalé.";
  }

  if (status === "CANCELLED") {
    return "Impression annulée.";
  }

  return "Impression contrôlée et confirmée.";
}

function readCameraErrorMessage(error: unknown): string {
  if (error instanceof DOMException) {
    if (error.name === "NotAllowedError" || error.name === "PermissionDeniedError") {
      return "Accès à la caméra refusé. Autorisez-la dans le navigateur ou utilisez la saisie manuelle ou la douchette.";
    }

    if (error.name === "NotFoundError" || error.name === "DevicesNotFoundError") {
      return "Aucune caméra détectée sur cet appareil. Utilisez la saisie manuelle ou la douchette.";
    }

    if (error.name === "NotReadableError" || error.name === "TrackStartError") {
      return "Caméra occupée. Fermez les autres applications qui l’utilisent puis réessayez.";
    }

    if (error.name === "SecurityError") {
      return "Caméra bloquée. Ouvrez l’application en HTTPS ou utilisez la douchette.";
    }
  }

  return "Caméra indisponible. Utilisez la saisie manuelle ou la douchette.";
}
