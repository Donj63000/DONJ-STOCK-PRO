/**
 * Commentaire pedagogique :
 * Ce fichier concerne l interface utilisateur React utilisee sur PC et mobile.
 * Le composant React affiche ou prepare une action, mais ne devient jamais source de verite du stock.
 * Je commente ce code pour rendre l intention lisible et eviter les modifications futures dangereuses.
 * Les commentaires expliquent l intention metier sans changer le comportement du code.
 */
import type { FormEvent, ReactElement } from "react";
import { useEffect, useMemo, useState } from "react";
import type {
  ConfirmLabelPrintJobBatchItem,
  CreateLabelPrintJobRequest,
  LabelCodeFormatDto,
  LabelPrintJobResponse,
  LabelPrintJobSummary,
  LabelPrintJobStatusDto,
  LabelSizePresetDto,
  LabelTemplateDto,
  LabelTypeDto,
  RackEditorSummary,
} from "@rack-stock-pro/contracts";
import { palletCodeInputPattern, parseScannedCode } from "@rack-stock-pro/domain";
import { CheckCircle2, History, Printer, QrCode, ScanLine, Tag } from "lucide-react";
import {
  confirmLabelPrintJobBatch,
  createLocationLabelPrintBatch,
  createLocationLabelPrintJob,
  createPalletLabelPrintJob,
  createRackLabelPrintJob,
  isDemoPrefillEnabled,
  listRacks,
  listLocationLabelPrintJobs,
  listPalletLabelPrintJobs,
  listRackLabelPrintJobs,
} from "./apiClient";
import { PrintableLabels } from "./PrintableLabels";
import { FirstPalletLabelsView } from "./ReceptionLabelActions";
import type { NavigationProtection, UiCapabilities } from "./uiCapabilities";

type MessageKind = "success" | "error";
type LabelCreationMode = "GENERAL" | "BY_TYPE";
type GeneralLabelTarget = LabelTypeDto;
type FinalPrintStatus = Extract<LabelPrintJobStatusDto, "PRINTED" | "FAILED" | "CANCELLED">;

interface FormMeta {
  printerName: string;
  reason: string;
}

interface LabelHistoryTarget {
  labelType: LabelTypeDto;
  targetCode: string;
}

export function LabelsView(props: {capabilities?:Partial<UiCapabilities>;onNavigationProtectionChange?:(protection:NavigationProtection|null)=>void}): ReactElement {
  if (props.capabilities?.canPrintLabels !== true && props.capabilities?.canPrintFirstPalletLabel === true) return <FirstPalletLabelsView />;
  return <ManagedLabelsView {...props} />;
}

/** Je conserve l'atelier de réimpression et les planches d'emplacements pour les seuls responsables autorisés. */
function ManagedLabelsView({capabilities,onNavigationProtectionChange}:{capabilities?:Partial<UiCapabilities>;onNavigationProtectionChange?:(protection:NavigationProtection|null)=>void}): ReactElement {
  const [meta, setMeta] = useState<FormMeta>({ printerName: "", reason: "" });
  const [creationMode, setCreationMode] = useState<LabelCreationMode>("GENERAL");
  const [generalTarget, setGeneralTarget] = useState<GeneralLabelTarget>("PALLET");
  const [codeFormat, setCodeFormat] = useState<LabelCodeFormatDto>("QR_AND_BARCODE");
  const [sizePreset, setSizePreset] = useState<LabelSizePresetDto>("STANDARD_90X50");
  const [customWidthMm, setCustomWidthMm] = useState(90);
  const [customHeightMm, setCustomHeightMm] = useState(50);
  const [palletCode, setPalletCode] = useState(() => (isDemoPrefillEnabled() ? "PAL-2026-000001" : ""));
  const [rackAisle, setRackAisle] = useState("");
  const [rackBay, setRackBay] = useState(1);
  const [locationAisle, setLocationAisle] = useState("");
  const [locationBay, setLocationBay] = useState(1);
  const [locationLevel, setLocationLevel] = useState(1);
  const [locationDepth, setLocationDepth] = useState(1);
  const [batchAisle, setBatchAisle] = useState("");
  const [batchBayFrom, setBatchBayFrom] = useState(1);
  const [batchBayTo, setBatchBayTo] = useState(1);
  const [batchLevels, setBatchLevels] = useState<number[]>([1]);
  const [batchDepths, setBatchDepths] = useState<number[]>([1]);
  const [labelJobs, setLabelJobs] = useState<LabelPrintJobResponse[]>([]);
  const [labelHistory, setLabelHistory] = useState<LabelPrintJobResponse[]>([]);
  const [historyTargetCode, setHistoryTargetCode] = useState<string | null>(null);
  const [printedJobIds, setPrintedJobIds] = useState<string[]>([]);
  const [verifiedPrintCodes, setVerifiedPrintCodes] = useState<Record<string, string>>({});
  const [finalPrintStatus, setFinalPrintStatus] = useState<FinalPrintStatus>("PRINTED");
  const [finalPrintReason, setFinalPrintReason] = useState("");
  const [message, setMessage] = useState<string | null>(null);
  const [messageKind, setMessageKind] = useState<MessageKind>("success");
  const [isLoading, setIsLoading] = useState(false);
  const canPrint = capabilities?.canPrintLabels === true;
  useEffect(()=>{onNavigationProtectionChange?.({pending:isLoading,uncertain:false});return()=>onNavigationProtectionChange?.(null);},[isLoading,onNavigationProtectionChange]);
  const [isHistoryLoading, setIsHistoryLoading] = useState(false);
  const [rackOptions, setRackOptions] = useState<RackEditorSummary[]>([]);

  const aisleOptions = useMemo(() => buildAisleOptions(rackOptions), [
    batchAisle,
    locationAisle,
    rackAisle,
    rackOptions,
  ]);
  const rackBayOptions = useMemo(() => buildBayOptions(rackOptions, rackAisle), [
    rackAisle,
    rackBay,
    rackOptions,
  ]);
  const locationBayOptions = useMemo(() => buildBayOptions(rackOptions, locationAisle), [
    locationAisle,
    locationBay,
    rackOptions,
  ]);
  const batchBayOptions = useMemo(() => buildBayOptions(rackOptions, batchAisle), [
    batchAisle,
    batchBayFrom,
    rackOptions,
  ]);
  const locationDimensions = readRackDimensions(findRackOption(rackOptions, locationAisle, locationBay));
  const batchDimensions = readRackDimensions(findRackOption(rackOptions, batchAisle, batchBayFrom));
  const rackCode = buildRackCode(rackAisle, rackBay);
  const locationCode = buildLocationCode({
    aisle: locationAisle,
    bay: locationBay,
    level: locationLevel,
    depth: locationDepth,
  });
  const pendingPrintJobs = labelJobs.filter((labelJob) => labelJob.job.status === "REQUESTED");
  const requiredVerificationJobs = selectRequiredPrintVerificationJobs(pendingPrintJobs);
  const isPrintConfirmationDisabled =
    pendingPrintJobs.length === 0 ||
    isLoading ||
    (finalPrintStatus === "PRINTED" &&
      (pendingPrintJobs.some((labelJob) => !printedJobIds.includes(labelJob.job.id)) ||
        requiredVerificationJobs.some((labelJob) => !isVerifiedPrintCodeMatching(labelJob, verifiedPrintCodes[labelJob.job.id])))) ||
    ((finalPrintStatus === "FAILED" || finalPrintStatus === "CANCELLED") && finalPrintReason.trim().length === 0);
  const lastLabelJob = labelJobs.length > 0 ? labelJobs[labelJobs.length - 1] : null;
  const historyTarget = lastLabelJob
    ? readHistoryTargetFromJob(lastLabelJob.job)
    : readCurrentHistoryTarget(creationMode, generalTarget, palletCode, rackCode, locationCode);
  const resolvedLabelSize = resolveLabelSize(sizePreset, customWidthMm, customHeightMm);
  const summaryLabelSize = lastLabelJob
    ? { widthMm: lastLabelJob.job.widthMm, heightMm: lastLabelJob.job.heightMm }
    : resolvedLabelSize;
  const summaryCodeFormat = lastLabelJob?.job.codeFormat ?? codeFormat;
  const generalSummary =
    generalTarget === "PALLET" ? palletCode : generalTarget === "RACK" ? rackCode : locationCode;

  useEffect(() => {
    let isCurrent = true;

    async function loadRackOptions(): Promise<void> {
      try {
        const response = await listRacks();

        if (!isCurrent) {
          return;
        }

        setRackOptions(response.racks);
        const firstRack = response.racks.find((rack) => rack.archivedAt === null);

        if (firstRack) {
          const nextRackAisle = findRackByAisle(response.racks, rackAisle) ? rackAisle : rackGroupCode(firstRack);
          const nextLocationAisle = findRackByAisle(response.racks, locationAisle) ? locationAisle : rackGroupCode(firstRack);
          const nextBatchAisle = findRackByAisle(response.racks, batchAisle) ? batchAisle : rackGroupCode(firstRack);

          setRackAisle(nextRackAisle);
          setLocationAisle(nextLocationAisle);
          setBatchAisle(nextBatchAisle);
          setRackBay((currentBay) => normalizeBay(response.racks, nextRackAisle, currentBay));
          setLocationBay((currentBay) => normalizeBay(response.racks, nextLocationAisle, currentBay));
          setBatchBayFrom((currentBay) => normalizeBay(response.racks, nextBatchAisle, currentBay));
          setBatchBayTo((currentBay) => normalizeBay(response.racks, nextBatchAisle, currentBay));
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

  function readPrintJobRequest(template: LabelTemplateDto): CreateLabelPrintJobRequest {
    // Je construis une demande commune pour toutes les etiquettes afin de garder les memes controles
    // de format, taille, imprimante et motif quel que soit le type de cible.
    const baseRequest = {
      printerName: meta.printerName.trim(),
      reason: meta.reason.trim(),
      template,
      codeFormat,
    };

    if (sizePreset === "CUSTOM") {
      // Une taille personnalisee est validee cote interface pour guider l'utilisateur,
      // mais le backend garde aussi la validation officielle avant de creer le job.
      const customSize = validateCustomLabelSize(customWidthMm, customHeightMm, codeFormat);

      return {
        ...baseRequest,
        sizePreset: "CUSTOM",
        widthMm: customSize.widthMm,
        heightMm: customSize.heightMm,
      };
    }

    return {
      ...baseRequest,
      sizePreset,
    };
  }

  async function prepareGeneralLabel(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();

    await runLabelAction(async () => {
      // La preparation cree un travail d'impression auditable.
      // Elle ne genere pas un nouvel identifiant palette : elle imprime le code stable existant.
      const request = readPrintJobRequest("GENERAL");

      if (generalTarget === "PALLET") {
        return [await createPalletLabelPrintJob(palletCode.trim(), request)];
      }

      if (generalTarget === "RACK") {
        validateRackSelection(rackOptions, rackAisle, rackBay);
        return [await createRackLabelPrintJob(rackCode, request)];
      }

      validateLocationSelection(rackOptions, locationAisle, locationBay, locationLevel, locationDepth);
      return [await createLocationLabelPrintJob(locationCode, request)];
    });
  }

  async function preparePalletLabel(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    await runLabelAction(async () => [await createPalletLabelPrintJob(palletCode.trim(), readPrintJobRequest("PALLET"))]);
  }

  async function prepareRackLabel(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    await runLabelAction(async () => {
      validateRackSelection(rackOptions, rackAisle, rackBay);
      return [await createRackLabelPrintJob(rackCode, readPrintJobRequest("RACK"))];
    });
  }

  async function prepareLocationLabel(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    await runLabelAction(async () => {
      validateLocationSelection(rackOptions, locationAisle, locationBay, locationLevel, locationDepth);
      return [await createLocationLabelPrintJob(locationCode, readPrintJobRequest("LOCATION"))];
    });
  }

  async function prepareLocationBatch(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    await runLabelAction(async () => {
      // Pour un lot d'emplacements, je valide d'abord la plage locale afin d'eviter
      // une erreur evidente avant l'appel API. Le serveur reverifie ensuite les racks reels.
      validateLocationBatchSelection(batchBayFrom, batchBayTo, batchLevels, batchDepths);
      validateLocationBatchAgainstRacks(rackOptions, batchAisle, batchBayFrom, batchBayTo, batchLevels, batchDepths);
      const response = await createLocationLabelPrintBatch({
        ...readBatchAddress(rackOptions, batchAisle, batchBayFrom),
        bayFrom: batchBayFrom,
        bayTo: batchBayTo,
        levels: batchLevels,
        depths: batchDepths,
        ...readPrintJobRequest("LOCATION"),
      });

      return response.jobs;
    });
  }

  async function runLabelAction(action: () => Promise<LabelPrintJobResponse[]>): Promise<boolean> {
    if (!canPrint || isLoading) return false;
    // Toutes les creations d'etiquettes passent par ce helper pour remettre l'etat de verification a zero.
    // Cela evite de reutiliser par erreur un scan de controle d'une impression precedente.
    setIsLoading(true);
    setMessage(null);

    try {
      const jobs = await action();
      setLabelJobs(jobs);
      setPrintedJobIds([]);
      setVerifiedPrintCodes({});
      setFinalPrintStatus("PRINTED");
      setFinalPrintReason("");
      setMessage(jobs.length === 1 ? "Etiquette prete a imprimer." : `${jobs.length} etiquettes pretes a imprimer.`);
      setMessageKind("success");
      return true;
    } catch (error) {
      setMessage(readOperatorErrorMessage(error, "Impossible : la preparation des etiquettes a echoue."));
      setMessageKind("error");
      return false;
    } finally {
      setIsLoading(false);
    }
  }

  async function loadCurrentLabelHistory(): Promise<void> {
    if (!historyTarget) {
      setMessage("Impossible : choisissez une cible d'etiquette avant de consulter l'historique.");
      setMessageKind("error");
      return;
    }

    await loadLabelHistory(historyTarget);
  }

  async function loadLabelHistory(target: LabelHistoryTarget): Promise<void> {
    // L'historique permet de savoir qui a imprime ou reimprime une etiquette.
    // C'est important car une mauvaise etiquette peut envoyer un operateur au mauvais emplacement.
    setIsHistoryLoading(true);
    setMessage(null);

    try {
      const response = await listLabelHistory(target);

      setLabelHistory(response.jobs);
      setHistoryTargetCode(target.targetCode);
      setMessage(
        response.total === 0
          ? `Aucune ancienne etiquette pour ${target.targetCode}.`
          : `${response.total} etiquette${response.total > 1 ? "s" : ""} dans l'historique de ${target.targetCode}.`,
      );
      setMessageKind("success");
    } catch (error) {
      setMessage(readOperatorErrorMessage(error, "Impossible : l'historique d'etiquettes n'a pas pu etre charge."));
      setMessageKind("error");
    } finally {
      setIsHistoryLoading(false);
    }
  }

  async function reprepareLabelFromHistory(labelJob: LabelPrintJobResponse): Promise<void> {
    const target = readHistoryTargetFromJob(labelJob.job);
    const prepared = await runLabelAction(async () => [await createLabelPrintJobFromHistory(labelJob.job)]);

    if (!prepared) {
      return;
    }

    await loadLabelHistory(target);
    setMessage(`Etiquette ${target.targetCode} reprise depuis l'historique.`);
    setMessageKind("success");
  }

  async function listLabelHistory(target: LabelHistoryTarget): Promise<{ jobs: LabelPrintJobResponse[]; total: number }> {
    if (target.labelType === "PALLET") {
      return listPalletLabelPrintJobs(target.targetCode);
    }

    if (target.labelType === "RACK") {
      return listRackLabelPrintJobs(target.targetCode);
    }

    return listLocationLabelPrintJobs(target.targetCode);
  }

  async function createLabelPrintJobFromHistory(job: LabelPrintJobSummary): Promise<LabelPrintJobResponse> {
    const request = buildPrintJobRequestFromHistory(job, meta);

    if (job.labelType === "PALLET") {
      return createPalletLabelPrintJob(job.targetCode, request);
    }

    if (job.labelType === "RACK") {
      return createRackLabelPrintJob(job.targetCode, request);
    }

    return createLocationLabelPrintJob(job.targetCode, request);
  }

  async function confirmPreparedPrintJobs(): Promise<void> {
    if (!canPrint || isLoading) return;
    // La confirmation d'impression est volontairement separee de la preparation.
    // On evite ainsi de marquer une etiquette comme imprimee alors que l'operateur n'a pas lance ou controle l'impression.
    if (pendingPrintJobs.length === 0) {
      setMessage("Impossible : aucune impression en attente a confirmer.");
      setMessageKind("error");
      return;
    }

    if (finalPrintStatus === "PRINTED" && pendingPrintJobs.some((labelJob) => !printedJobIds.includes(labelJob.job.id))) {
      setMessage("Impossible : lancez l'impression navigateur avant de confirmer.");
      setMessageKind("error");
      return;
    }

    if (finalPrintStatus === "PRINTED") {
      // Pour une impression reussie, je demande un scan de controle sur les jobs sensibles.
      // Le scan verifie que le code imprime correspond bien a la cible attendue.
      const invalidControl = requiredVerificationJobs.find(
        (labelJob) => !isVerifiedPrintCodeMatching(labelJob, verifiedPrintCodes[labelJob.job.id]),
      );

      if (invalidControl) {
        setMessage(`Impossible : controle scan attendu pour ${invalidControl.job.targetCode}.`);
        setMessageKind("error");
        return;
      }
    }

    if ((finalPrintStatus === "FAILED" || finalPrintStatus === "CANCELLED") && finalPrintReason.trim().length === 0) {
      setMessage("Impossible : saisissez un motif pour une impression echouee ou annulee.");
      setMessageKind("error");
      return;
    }

    setIsLoading(true);
    setMessage(null);

    try {
      // La confirmation groupee est envoyee au backend, qui historise le resultat.
      // L'interface ne modifie pas directement le statut d'impression sans reponse serveur.
      const verifiedCodes: ConfirmLabelPrintJobBatchItem[] = requiredVerificationJobs.map((labelJob) => ({
        jobId: labelJob.job.id,
        verifiedCode: verifiedPrintCodes[labelJob.job.id] ?? "",
      }));
      const response = await confirmLabelPrintJobBatch({
        jobIds: pendingPrintJobs.map((labelJob) => labelJob.job.id),
        status: finalPrintStatus,
        ...(finalPrintStatus === "PRINTED" ? { verifiedCodes } : { reason: finalPrintReason.trim() }),
      });
      const confirmedJobs = response.jobs;

      const confirmedJobsById = new Map(confirmedJobs.map((labelJob) => [labelJob.job.id, labelJob]));

      setLabelJobs((currentJobs) =>
        currentJobs.map((labelJob) => confirmedJobsById.get(labelJob.job.id) ?? labelJob),
      );
      setVerifiedPrintCodes({});
      setFinalPrintReason("");
      setMessage(readPrintStatusSuccessMessage(finalPrintStatus, confirmedJobs.length));
      setMessageKind("success");
    } catch (error) {
      setMessage(readOperatorErrorMessage(error, "Impossible : la confirmation d'impression a echoue."));
      setMessageKind("error");
    } finally {
      setIsLoading(false);
    }
  }

  function changeRackAisle(nextAisle: string): void {
    setRackAisle(nextAisle);
    setRackBay(readFirstBay(rackOptions, nextAisle, rackBay));
  }

  function printPreparedLabels(): void {
    if (!canPrint) return;
    // L'impression navigateur ne prouve pas que le papier est bon.
    // Je marque seulement que le bouton imprimer a ete lance ; la confirmation finale reste separee.
    window.print();
    setPrintedJobIds(labelJobs.map((labelJob) => labelJob.job.id));
  }

  function changeLocationAisle(nextAisle: string): void {
    const nextBay = readFirstBay(rackOptions, nextAisle, locationBay);
    const nextDimensions = readRackDimensions(findRackOption(rackOptions, nextAisle, nextBay));

    setLocationAisle(nextAisle);
    setLocationBay(nextBay);
    setLocationLevel((currentLevel) => clampNumber(currentLevel, 1, nextDimensions.levels));
    setLocationDepth((currentDepth) => clampNumber(currentDepth, 1, nextDimensions.depths));
  }

  function changeBatchAisle(nextAisle: string): void {
    const nextBay = readFirstBay(rackOptions, nextAisle, batchBayFrom);
    const nextDimensions = readRackDimensions(findRackOption(rackOptions, nextAisle, nextBay));

    setBatchAisle(nextAisle);
    setBatchBayFrom(nextBay);
    setBatchBayTo(nextBay);
    setBatchLevels((currentLevels) => clampNumberList(currentLevels, nextDimensions.levels));
    setBatchDepths((currentDepths) => clampNumberList(currentDepths, nextDimensions.depths));
  }

  function changeLocationBay(nextBay: number): void {
    const nextDimensions = readRackDimensions(findRackOption(rackOptions, locationAisle, nextBay));

    setLocationBay(nextBay);
    setLocationLevel((currentLevel) => clampNumber(currentLevel, 1, nextDimensions.levels));
    setLocationDepth((currentDepth) => clampNumber(currentDepth, 1, nextDimensions.depths));
  }

  function changeBatchBayFrom(nextBay: number): void {
    const nextDimensions = readRackDimensions(findRackOption(rackOptions, batchAisle, nextBay));

    setBatchBayFrom(nextBay);
    setBatchBayTo((currentBayTo) => Math.max(nextBay, currentBayTo));
    setBatchLevels((currentLevels) => clampNumberList(currentLevels, nextDimensions.levels));
    setBatchDepths((currentDepths) => clampNumberList(currentDepths, nextDimensions.depths));
  }

  function changeBatchBayTo(nextBay: number): void {
    setBatchBayTo(Math.max(batchBayFrom, nextBay));
  }

  if (!canPrint) return <section className="workspace" aria-label="Étiquettes"><p className="ui-message info">La préparation et la réimpression des étiquettes sont réservées aux responsables stock et administrateurs.</p></section>;
  return (
    <section className="workspace labels-workspace" aria-labelledby="labels-title">
      <header className="workspace-header">
        <div>
          <h2 id="labels-title">Préparer une impression</h2>
          <p>Choisissez le format puis renseignez le code ou l’emplacement à étiqueter.</p>
        </div>
        <div className="status-chip status-chip-info" aria-label="Mode etiquettes">
          Identifiants enregistrés
        </div>
      </header>

      <div className="labels-layout">
        <fieldset className="labels-main ui-form-fieldset" aria-label="Creation etiquettes" disabled={isLoading}>
          <article className="form-panel">
            <div className="section-title-row">
              <h2>Paramètres d’impression</h2>
              <span className="ui-badge">Préparation et impression tracées</span>
            </div>
            <div className="field-grid two-columns">
              <label className="field">
                <span>Imprimante</span>
                <input
                  aria-label="Nom imprimante etiquette"
                  autoComplete="off"
                  placeholder="Navigateur"
                  type="text"
                  value={meta.printerName}
                  onChange={(event) => setMeta((current) => ({ ...current, printerName: event.target.value }))}
                />
              </label>
              <label className="field">
                <span>Motif</span>
                <input
                  aria-label="Motif impression etiquette"
                  autoComplete="off"
                  placeholder="Création, réimpression…"
                  type="text"
                  value={meta.reason}
                  onChange={(event) => setMeta((current) => ({ ...current, reason: event.target.value }))}
                />
              </label>
            </div>
            <div className="label-options-grid">
              <fieldset className="segmented-field">
                <legend>Type d’étiquette</legend>
                <div className="segmented-buttons">
                  <button
                    aria-pressed={creationMode === "GENERAL"}
                    className={creationMode === "GENERAL" ? "is-active" : ""}
                    type="button"
                    onClick={() => setCreationMode("GENERAL")}
                  >
                    Étiquette générale
                  </button>
                  <button
                    aria-pressed={creationMode === "BY_TYPE"}
                    className={creationMode === "BY_TYPE" ? "is-active" : ""}
                    type="button"
                    onClick={() => setCreationMode("BY_TYPE")}
                  >
                    Étiquettes par type
                  </button>
                </div>
              </fieldset>

              <fieldset className="segmented-field">
                <legend>Code imprimé</legend>
                <div className="segmented-buttons">
                  <button
                    aria-pressed={codeFormat === "QR_AND_BARCODE"}
                    className={codeFormat === "QR_AND_BARCODE" ? "is-active" : ""}
                    type="button"
                    onClick={() => setCodeFormat("QR_AND_BARCODE")}
                  >
                    QR + code-barres
                  </button>
                  <button
                    aria-pressed={codeFormat === "QR_ONLY"}
                    className={codeFormat === "QR_ONLY" ? "is-active" : ""}
                    type="button"
                    onClick={() => setCodeFormat("QR_ONLY")}
                  >
                    QR seul
                  </button>
                  <button
                    aria-pressed={codeFormat === "BARCODE_ONLY"}
                    className={codeFormat === "BARCODE_ONLY" ? "is-active" : ""}
                    type="button"
                    onClick={() => setCodeFormat("BARCODE_ONLY")}
                  >
                    Code-barres seul
                  </button>
                </div>
              </fieldset>

              <div className="field label-format-field">
                <span>Format</span>
                <select
                  aria-label="Format etiquette"
                  value={sizePreset}
                  onChange={(event) => setSizePreset(event.target.value as LabelSizePresetDto)}
                >
                  <option value="STANDARD_90X50">90 x 50 mm</option>
                  <option value="COMPACT_60X40">60 x 40 mm</option>
                  <option value="LARGE_100X60">100 x 60 mm</option>
                  <option value="CUSTOM">Personnalise</option>
                </select>
              </div>
              {sizePreset === "CUSTOM" && (
                <div className="field-grid two-columns label-custom-size-grid">
                  <label className="field">
                    <span>Largeur mm</span>
                    <input
                      aria-label="Largeur etiquette personnalisee"
                      max={150}
                      min={30}
                      step={0.1}
                      type="number"
                      value={customWidthMm}
                      onChange={(event) => setCustomWidthMm(Number(event.target.value))}
                    />
                  </label>
                  <label className="field">
                    <span>Hauteur mm</span>
                    <input
                      aria-label="Hauteur etiquette personnalisee"
                      max={210}
                      min={20}
                      step={0.1}
                      type="number"
                      value={customHeightMm}
                      onChange={(event) => setCustomHeightMm(Number(event.target.value))}
                    />
                  </label>
                </div>
              )}
            </div>
          </article>

          {creationMode === "GENERAL" ? (
            <form className="form-panel labels-general-panel" onSubmit={(event) => void prepareGeneralLabel(event)}>
              <LabelSectionTitle title="Étiquette générale" summary={generalSummary} />
              <label className="field">
                <span>Cible</span>
                <select
                  aria-label="Type cible etiquette generale"
                  value={generalTarget}
                  onChange={(event) => setGeneralTarget(event.target.value as GeneralLabelTarget)}
                >
                  <option value="PALLET">Palette</option>
                  <option value="RACK">Rack / travee</option>
                  <option value="LOCATION">Emplacement</option>
                </select>
              </label>
              {generalTarget === "PALLET" && (
                <label className="field">
                  <span>Code palette</span>
                  <input
                    aria-label="Code palette etiquette generale"
                    autoComplete="off"
                    pattern={palletCodeInputPattern}
                    required
                    type="text"
                    value={palletCode}
                    onChange={(event) => setPalletCode(event.target.value)}
                  />
                </label>
              )}
              {generalTarget === "RACK" && (
                <div className="field-grid two-columns">
                  <AisleSelect
                    label="Allee rack etiquette generale"
                    value={rackAisle}
                    options={aisleOptions}
                    onChange={changeRackAisle}
                  />
                  <NumberSelect
                    label="Travee rack etiquette generale"
                    value={rackBay}
                    options={rackBayOptions}
                    onChange={setRackBay}
                  />
                </div>
              )}
              {generalTarget === "LOCATION" && (
                <div className="field-grid four-columns">
                  <AisleSelect
                    label="Allee emplacement etiquette generale"
                    value={locationAisle}
                    options={aisleOptions}
                    onChange={changeLocationAisle}
                  />
                  <NumberSelect
                    label="Travee emplacement etiquette generale"
                    value={locationBay}
                    options={locationBayOptions}
                    onChange={setLocationBay}
                  />
                  <NumberSelect
                    label="Niveau emplacement etiquette generale"
                    value={locationLevel}
                    options={range(1, locationDimensions.levels)}
                    onChange={setLocationLevel}
                  />
                  <NumberSelect
                    label="Profondeur emplacement etiquette generale"
                    value={locationDepth}
                    options={range(1, locationDimensions.depths)}
                    onChange={setLocationDepth}
                  />
                </div>
              )}
              <SubmitLabelButton ariaLabel="Preparer etiquette generale" disabled={isLoading} />
            </form>
          ) : (
          <div className="labels-form-grid">
            <form className="form-panel" onSubmit={(event) => void preparePalletLabel(event)}>
              <LabelSectionTitle title="Palette" summary="PAL-AAAA suivi de 6 à 9 chiffres" />
              <label className="field">
                <span>Code palette</span>
                <input
                  aria-label="Code palette etiquette"
                  autoComplete="off"
                  pattern={palletCodeInputPattern}
                  required
                  type="text"
                  value={palletCode}
                  onChange={(event) => setPalletCode(event.target.value)}
                />
              </label>
              <SubmitLabelButton ariaLabel="Preparer etiquette palette" disabled={isLoading} />
            </form>

            <form className="form-panel" onSubmit={(event) => void prepareRackLabel(event)}>
              <LabelSectionTitle title="Rack / travee" summary={rackCode} />
              <div className="field-grid two-columns">
                <AisleSelect
                  label="Allee rack etiquette"
                  value={rackAisle}
                  options={aisleOptions}
                  onChange={changeRackAisle}
                />
                <NumberSelect
                  label="Travee rack etiquette"
                  value={rackBay}
                  options={rackBayOptions}
                  onChange={setRackBay}
                />
              </div>
              <SubmitLabelButton ariaLabel="Preparer etiquette rack" disabled={isLoading} />
            </form>

            <form className="form-panel" onSubmit={(event) => void prepareLocationLabel(event)}>
              <LabelSectionTitle title="Emplacement" summary={locationCode} />
              <div className="field-grid four-columns">
                <AisleSelect
                  label="Allee emplacement etiquette"
                  value={locationAisle}
                  options={aisleOptions}
                  onChange={changeLocationAisle}
                />
                <NumberSelect
                  label="Travee emplacement etiquette"
                  value={locationBay}
                  options={locationBayOptions}
                  onChange={changeLocationBay}
                />
                <NumberSelect
                  label="Niveau emplacement etiquette"
                  value={locationLevel}
                  options={range(1, locationDimensions.levels)}
                  onChange={setLocationLevel}
                />
                <NumberSelect
                  label="Profondeur emplacement etiquette"
                  value={locationDepth}
                  options={range(1, locationDimensions.depths)}
                  onChange={setLocationDepth}
                />
              </div>
              <SubmitLabelButton ariaLabel="Preparer etiquette emplacement" disabled={isLoading} />
            </form>

            <form className="form-panel labels-batch-panel" onSubmit={(event) => void prepareLocationBatch(event)}>
              <LabelSectionTitle title="Planche emplacements" summary={formatBatchSummary(batchAisle, batchBayFrom, batchBayTo)} />
              <div className="field-grid three-columns">
                <AisleSelect
                  label="Allee planche etiquette"
                  value={batchAisle}
                  options={aisleOptions}
                  onChange={changeBatchAisle}
                />
                <NumberSelect
                  label="Travee debut planche"
                  value={batchBayFrom}
                  options={batchBayOptions}
                  onChange={changeBatchBayFrom}
                />
                <NumberSelect
                  label="Travee fin planche"
                  value={batchBayTo}
                  options={batchBayOptions}
                  onChange={changeBatchBayTo}
                />
              </div>
              <CheckboxNumberGroup
                legend="Niveaux planche"
                values={range(1, batchDimensions.levels)}
                selectedValues={batchLevels}
                onChange={setBatchLevels}
              />
              <CheckboxNumberGroup
                legend="Profondeurs planche"
                values={range(1, batchDimensions.depths)}
                selectedValues={batchDepths}
                onChange={setBatchDepths}
              />
              <SubmitLabelButton
                ariaLabel="Preparer planche emplacements"
                disabled={isLoading}
                label="Preparer planche"
              />
            </form>
          </div>
          )}

          {message && (
            <p className={`form-message ${messageKind}`} role={messageKind === "error" ? "alert" : "status"}>
              {message}
            </p>
          )}
        </fieldset>

        <aside className="summary-panel labels-print-panel" aria-label="Planche etiquettes courante">
          <p className="summary-kicker"><Tag size={16} aria-hidden="true" />Planche courante</p>
          <h2>{labelJobs.length > 0 ? `${labelJobs.length} étiquette${labelJobs.length > 1 ? "s" : ""}` : "Aucune étiquette"}</h2>
          {/* Je décris l'action attendue sans déduire qu'une impression physique a réussi. */}
          <div className="labels-guidance no-print" role="status">
            {labelJobs.length === 0 ? <><QrCode size={22} aria-hidden="true" />Préparez une étiquette pour afficher ici le code à imprimer.</>
              : pendingPrintJobs.length ? <><ScanLine size={22} aria-hidden="true" />Imprimez la planche puis contrôlez les codes sur papier avant de confirmer.</>
              : <><CheckCircle2 size={22} aria-hidden="true" />Le contrôle de cette planche est terminé. Consultez son historique pour retrouver les résultats.</>}
          </div>
          <dl>
            <div>
              <dt>En attente</dt>
              <dd>{pendingPrintJobs.length}</dd>
            </div>
            <div>
              <dt>Dernier code</dt>
              <dd>{lastLabelJob?.label.code ?? "-"}</dd>
            </div>
            <div>
              <dt>Code imprimé</dt>
              <dd>{readCodeFormatLabel(summaryCodeFormat)}</dd>
            </div>
            <div>
              <dt>Format</dt>
              <dd>{formatLabelSize(summaryLabelSize.widthMm, summaryLabelSize.heightMm)}</dd>
            </div>
          </dl>
          <div className="labels-print-actions no-print">
            <button
              className="secondary-button"
              type="button"
              disabled={!historyTarget || isHistoryLoading}
              onClick={() => void loadCurrentLabelHistory()}
            >
              <History size={18} aria-hidden="true" />
              Historique des étiquettes
            </button>
            <button className="secondary-button" type="button" disabled={labelJobs.length === 0 || isLoading} onClick={printPreparedLabels}>
              <Printer size={18} aria-hidden="true" />
              Imprimer
            </button>
            <button
              className="primary-button"
              type="button"
              disabled={isPrintConfirmationDisabled}
              onClick={() => void confirmPreparedPrintJobs()}
            >
              <CheckCircle2 size={18} aria-hidden="true" />
              Confirmer impression
            </button>
          </div>
          {pendingPrintJobs.length > 0 && (
            <div className="print-control-panel no-print" aria-label="Controle scan impression">
              <label className="field">
                <span>Statut final</span>
                <select
                  aria-label="Statut final impression"
                  value={finalPrintStatus}
                  onChange={(event) => setFinalPrintStatus(event.target.value as FinalPrintStatus)}
                >
                  <option value="PRINTED">Imprimé et contrôlé</option>
                  <option value="FAILED">Échec de l’impression</option>
                  <option value="CANCELLED">Impression annulée</option>
                </select>
              </label>
              {finalPrintStatus === "PRINTED" ? (
                <>
                  <p className="print-control-copy">
                    Scannez les étiquettes demandées dans la liste ci-dessous.
                  </p>
                  {requiredVerificationJobs.map((labelJob, index) => (
                    <label key={labelJob.job.id} className="field">
                      <span>
                        Controle {index + 1}/{requiredVerificationJobs.length} - {labelJob.job.targetCode}
                      </span>
                      <input
                        aria-label={`Code controle ${labelJob.job.targetCode}`}
                        autoComplete="off"
                        type="text"
                        aria-invalid={Boolean(verifiedPrintCodes[labelJob.job.id]?.trim()) && !isVerifiedPrintCodeMatching(labelJob, verifiedPrintCodes[labelJob.job.id])}
                        value={verifiedPrintCodes[labelJob.job.id] ?? ""}
                        onChange={(event) =>
                          setVerifiedPrintCodes((current) => ({
                            ...current,
                            [labelJob.job.id]: event.target.value,
                          }))
                        }
                      />
                      {verifiedPrintCodes[labelJob.job.id]?.trim() && !isVerifiedPrintCodeMatching(labelJob, verifiedPrintCodes[labelJob.job.id]) &&
                        <span className="field-mismatch" role="alert">Code différent. Relisez l’étiquette de {labelJob.job.targetCode}.</span>}
                    </label>
                  ))}
                </>
              ) : (
                <label className="field">
                  <span>Motif</span>
                  <input
                    aria-label="Motif statut impression"
                    autoComplete="off"
                    type="text"
                    value={finalPrintReason}
                    onChange={(event) => setFinalPrintReason(event.target.value)}
                  />
                </label>
              )}
            </div>
          )}
          {historyTargetCode && (
            <section className="labels-history-panel no-print" aria-label="Historique etiquettes">
              <div className="section-title-row">
                <h3>Anciennes étiquettes</h3>
                <span>{historyTargetCode}</span>
              </div>
              {isHistoryLoading ? (
                <p className="stock-state">Chargement de l'historique...</p>
              ) : labelHistory.length === 0 ? (
                <p className="stock-state">Aucune étiquette dans l’historique de cette cible.</p>
              ) : (
                <ul className="labels-history-list">
                  {labelHistory.map((labelJob) => (
                    <li key={labelJob.job.id} className="labels-history-item">
                      <div className="labels-history-meta">
                        <strong>{readLabelStatusLabel(labelJob.job.status)}</strong>
                        <span>{formatHistoryDate(labelJob.job.createdAt)}</span>
                        <small>
                          {readCodeFormatLabel(labelJob.job.codeFormat)} -{" "}
                          {formatLabelSize(labelJob.job.widthMm, labelJob.job.heightMm)}
                        </small>
                      </div>
                      <button
                        className="secondary-button"
                        type="button"
                        disabled={isLoading}
                        onClick={() => void reprepareLabelFromHistory(labelJob)}
                      >
                        <QrCode size={17} aria-hidden="true" />
                        Repreparer
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </section>
          )}
          {labelJobs.length > 0 && <PrintableLabels labelJobs={labelJobs} />}
        </aside>
      </div>
    </section>
  );
}

function LabelSectionTitle({ title, summary }: { readonly title: string; readonly summary: string }): ReactElement {
  return (
    <div className="section-title-row">
      <h2>{title}</h2>
      <span>{summary}</span>
    </div>
  );
}

function SubmitLabelButton({
  ariaLabel,
  disabled,
  label = "Preparer etiquette",
}: {
  readonly ariaLabel: string;
  readonly disabled: boolean;
  readonly label?: string;
}): ReactElement {
  return (
    <button className="secondary-button" type="submit" aria-label={ariaLabel} disabled={disabled}>
      <QrCode size={18} aria-hidden="true" />
      {label}
    </button>
  );
}

// Je conserve site et zone dans la selection pour distinguer deux allees portant le meme code.
function rackGroupCode(rack: RackEditorSummary): string {
  return `${rack.siteCode}-${rack.zoneCode}-${rack.aisle}`;
}

function buildAisleOptions(racks: readonly RackEditorSummary[]): string[] {
  return [...new Set(racks.filter((rack) => rack.archivedAt === null).map(rackGroupCode))]
    .sort((left, right) => left.localeCompare(right));
}

// Je ne construis une demande d'impression qu'a partir d'un rack reel de cette installation.
function validateRackSelection(racks: readonly RackEditorSummary[], group: string, bay: number): RackEditorSummary {
  const rack = findRackOption(racks, group, bay);
  if (!rack) throw new Error("Choisissez un rack existant avant de preparer une etiquette.");
  return rack;
}

function readBatchAddress(racks: readonly RackEditorSummary[], group: string, bay: number): Pick<RackEditorSummary, "siteCode" | "zoneCode" | "aisle"> {
  const rack = validateRackSelection(racks, group, bay);
  return { siteCode: rack.siteCode, zoneCode: rack.zoneCode, aisle: rack.aisle };
}

function buildBayOptions(racks: readonly RackEditorSummary[], aisle: string): number[] {
  const normalizedAisle = aisle.trim().toUpperCase();
  const bays = racks
    .filter((rack) => rack.archivedAt === null && rackGroupCode(rack) === normalizedAisle)
    .map((rack) => rack.bay);
  const uniqueBays = new Set(bays);

  return [...uniqueBays].sort((left, right) => left - right);
}

function findRackOption(
  racks: readonly RackEditorSummary[],
  aisle: string,
  bay: number,
): RackEditorSummary | undefined {
  const normalizedAisle = aisle.trim().toUpperCase();

  return racks.find((rack) => rack.archivedAt === null && rackGroupCode(rack) === normalizedAisle && rack.bay === bay);
}

function findRackByAisle(racks: readonly RackEditorSummary[], aisle: string): RackEditorSummary | undefined {
  const normalizedAisle = aisle.trim().toUpperCase();

  return racks.find((rack) => rack.archivedAt === null && rackGroupCode(rack) === normalizedAisle);
}

function readFirstBay(racks: readonly RackEditorSummary[], aisle: string, fallback: number): number {
  return buildBayOptions(racks, aisle)[0] ?? fallback;
}

function normalizeBay(racks: readonly RackEditorSummary[], aisle: string, currentBay: number): number {
  const bays = buildBayOptions(racks, aisle);

  return bays.includes(currentBay) ? currentBay : (bays[0] ?? currentBay);
}

function readRackDimensions(rack: RackEditorSummary | undefined): { levels: number; depths: number } {
  return {
    levels: Math.max(rack?.levels ?? 1, 1),
    depths: Math.max(rack?.depths ?? 1, 1),
  };
}

function AisleSelect({
  label,
  value,
  options,
  onChange,
}: {
  readonly label: string;
  readonly value: string;
  readonly options: readonly string[];
  readonly onChange: (value: string) => void;
}): ReactElement {
  return (
    <label className="field">
      <span>Site / zone / allee</span>
      <select required aria-label={label} value={value} onChange={(event) => onChange(event.target.value)}>
        <option value="">Choisir une allee de stockage</option>
        {options.map((option) => (
          <option key={option} value={option}>
            {option}
          </option>
        ))}
      </select>
    </label>
  );
}

function NumberSelect({
  label,
  value,
  options,
  onChange,
}: {
  readonly label: string;
  readonly value: number;
  readonly options: readonly number[];
  readonly onChange: (value: number) => void;
}): ReactElement {
  return (
    <label className="field">
      <span>{label.includes("Travee") ? "Travee" : label.includes("Niveau") ? "Niveau" : "Profondeur"}</span>
      <select aria-label={label} value={value} onChange={(event) => onChange(Number(event.target.value))}>
        {options.map((option) => (
          <option key={option} value={option}>
            {option.toString().padStart(2, "0")}
          </option>
        ))}
      </select>
    </label>
  );
}

function CheckboxNumberGroup({
  legend,
  values,
  selectedValues,
  onChange,
}: {
  readonly legend: string;
  readonly values: readonly number[];
  readonly selectedValues: readonly number[];
  readonly onChange: (values: number[]) => void;
}): ReactElement {
  return (
    <fieldset className="checkbox-group labels-checkbox-grid">
      <legend>{legend}</legend>
      {values.map((value) => (
        <label key={value} className="checkbox-field">
          <input
            aria-label={`${legend} ${value}`}
            checked={selectedValues.includes(value)}
            type="checkbox"
            onChange={() => onChange(toggleSelectedNumber(selectedValues, value))}
          />
          {value.toString().padStart(2, "0")}
        </label>
      ))}
    </fieldset>
  );
}

function toggleSelectedNumber(currentValues: readonly number[], value: number): number[] {
  if (currentValues.includes(value)) {
    const nextValues = currentValues.filter((currentValue) => currentValue !== value);
    return nextValues.length === 0 ? [value] : nextValues;
  }

  return [...currentValues, value].sort((left, right) => left - right);
}

function buildRackCode(aisle: string, bay: number): string {
  return aisle ? `${aisle}-${bay.toString().padStart(2, "0")}` : "";
}

function buildLocationCode({
  aisle,
  bay,
  level,
  depth,
}: {
  readonly aisle: string;
  readonly bay: number;
  readonly level: number;
  readonly depth: number;
}): string {
  return aisle ? `${buildRackCode(aisle, bay)}-N${level}-P${depth.toString().padStart(2, "0")}` : "";
}

function formatBatchSummary(aisle: string, bayFrom: number, bayTo: number): string {
  return aisle ? `${buildRackCode(aisle, bayFrom)} — ${buildRackCode(aisle, bayTo)}` : "Aucun rack configure";
}

function resolveLabelSize(
  sizePreset: LabelSizePresetDto,
  customWidthMm: number,
  customHeightMm: number,
): { widthMm: number; heightMm: number } {
  if (sizePreset === "COMPACT_60X40") {
    return { widthMm: 60, heightMm: 40 };
  }

  if (sizePreset === "LARGE_100X60") {
    return { widthMm: 100, heightMm: 60 };
  }

  if (sizePreset === "CUSTOM") {
    return { widthMm: customWidthMm, heightMm: customHeightMm };
  }

  return { widthMm: 90, heightMm: 50 };
}

function validateCustomLabelSize(
  widthMm: number,
  heightMm: number,
  codeFormat: LabelCodeFormatDto,
): { widthMm: number; heightMm: number } {
  const normalizedWidth = normalizeMillimeterValue(widthMm);
  const normalizedHeight = normalizeMillimeterValue(heightMm);

  if (normalizedWidth < 30 || normalizedWidth > 150) {
    throw new Error("Impossible : la largeur personnalisee doit etre comprise entre 30 et 150 mm.");
  }

  if (normalizedHeight < 20 || normalizedHeight > 210) {
    throw new Error("Impossible : la hauteur personnalisee doit etre comprise entre 20 et 210 mm.");
  }

  if (codeFormat === "QR_AND_BARCODE" && (normalizedWidth < 60 || normalizedHeight < 40)) {
    throw new Error("Impossible : QR + code-barres demande au moins 60 x 40 mm pour rester lisible.");
  }

  if (codeFormat === "QR_ONLY" && (normalizedWidth < 35 || normalizedHeight < 35)) {
    throw new Error("Impossible : un QR seul demande au moins 35 x 35 mm pour rester lisible.");
  }

  if (codeFormat === "BARCODE_ONLY" && (normalizedWidth < 50 || normalizedHeight < 25)) {
    throw new Error("Impossible : un code-barres seul demande au moins 50 x 25 mm pour rester lisible.");
  }

  return { widthMm: normalizedWidth, heightMm: normalizedHeight };
}

function normalizeMillimeterValue(value: number): number {
  if (!Number.isFinite(value)) {
    throw new Error("Impossible : le format personnalise est invalide.");
  }

  return Math.round(value * 10) / 10;
}

function validateLocationBatchSelection(
  bayFrom: number,
  bayTo: number,
  levels: readonly number[],
  depths: readonly number[],
): void {
  if (bayFrom > bayTo) {
    throw new Error("Impossible : la plage de travees est invalide.");
  }

  const labelCount = (bayTo - bayFrom + 1) * levels.length * depths.length;

  if (labelCount > 120) {
    throw new Error("Impossible : la planche depasse 120 etiquettes.");
  }
}

function validateLocationSelection(
  racks: readonly RackEditorSummary[],
  aisle: string,
  bay: number,
  level: number,
  depth: number,
): void {
  const rack = findRackOption(racks, aisle, bay);

  if (!rack) {
    throw new Error("Impossible : le rack selectionne n'existe pas dans la configuration PostgreSQL.");
  }

  if (level < 1 || level > rack.levels || depth < 1 || depth > rack.depths) {
    throw new Error("Impossible : l'emplacement selectionne depasse les dimensions du rack.");
  }
}

function validateLocationBatchAgainstRacks(
  racks: readonly RackEditorSummary[],
  aisle: string,
  bayFrom: number,
  bayTo: number,
  levels: readonly number[],
  depths: readonly number[],
): void {
  for (let bay = bayFrom; bay <= bayTo; bay += 1) {
    const rack = findRackOption(racks, aisle, bay);
    const rackLabel = `${aisle}${bay.toString().padStart(2, "0")}`;

    if (!rack) {
      throw new Error(`Impossible : le rack ${rackLabel} est absent de PostgreSQL.`);
    }

    if (levels.some((level) => level > rack.levels) || depths.some((depth) => depth > rack.depths)) {
      throw new Error(`Impossible : la planche depasse les dimensions du rack ${rackLabel}.`);
    }
  }
}

function clampNumber(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), max);
}

function clampNumberList(values: readonly number[], max: number): number[] {
  const clampedValues = values.map((value) => clampNumber(value, 1, max));
  const uniqueValues = [...new Set(clampedValues)];

  return uniqueValues.length > 0 ? uniqueValues : [1];
}

function readCodeFormatLabel(codeFormat: LabelCodeFormatDto): string {
  if (codeFormat === "QR_ONLY") {
    return "QR seul";
  }

  if (codeFormat === "BARCODE_ONLY") {
    return "Code-barres seul";
  }

  return "QR + code-barres";
}

function formatLabelSize(widthMm: number, heightMm: number): string {
  return `${widthMm} x ${heightMm} mm`;
}

function readCurrentHistoryTarget(
  creationMode: LabelCreationMode,
  generalTarget: GeneralLabelTarget,
  palletCode: string,
  rackCode: string,
  locationCode: string,
): LabelHistoryTarget | null {
  if (creationMode !== "GENERAL") {
    const normalizedPalletCode = palletCode.trim();

    return normalizedPalletCode ? { labelType: "PALLET", targetCode: normalizedPalletCode } : null;
  }

  if (generalTarget === "PALLET") {
    const normalizedPalletCode = palletCode.trim();

    return normalizedPalletCode ? { labelType: "PALLET", targetCode: normalizedPalletCode } : null;
  }

  if (generalTarget === "RACK") {
    return rackCode ? { labelType: "RACK", targetCode: rackCode } : null;
  }

  return locationCode ? { labelType: "LOCATION", targetCode: locationCode } : null;
}

function readHistoryTargetFromJob(job: LabelPrintJobSummary): LabelHistoryTarget {
  return {
    labelType: job.labelType,
    targetCode: job.targetCode,
  };
}

function buildPrintJobRequestFromHistory(
  job: LabelPrintJobSummary,
  meta: FormMeta,
): CreateLabelPrintJobRequest {
  const printerName = meta.printerName.trim() || job.printerName || undefined;
  const reason = meta.reason.trim() || job.reason || "Reimpression depuis historique";
  const baseRequest = {
    ...(printerName ? { printerName } : {}),
    reason,
    template: job.template,
    codeFormat: job.codeFormat,
  };

  if (job.sizePreset === "CUSTOM") {
    return {
      ...baseRequest,
      sizePreset: "CUSTOM",
      widthMm: job.widthMm,
      heightMm: job.heightMm,
    };
  }

  return {
    ...baseRequest,
    sizePreset: job.sizePreset,
  };
}

function readLabelStatusLabel(status: LabelPrintJobStatusDto): string {
  if (status === "PRINTED") {
    return "Imprimee";
  }

  if (status === "FAILED") {
    return "Echec";
  }

  if (status === "CANCELLED") {
    return "Annulee";
  }

  return "En attente";
}

function formatHistoryDate(value: string): string {
  const date = new Date(value);

  if (Number.isNaN(date.getTime())) {
    return "-";
  }

  return new Intl.DateTimeFormat("fr-FR", {
    dateStyle: "short",
    timeStyle: "short",
  }).format(date);
}

function selectRequiredPrintVerificationJobs(
  pendingPrintJobs: readonly LabelPrintJobResponse[],
): LabelPrintJobResponse[] {
  if (pendingPrintJobs.length <= 3) {
    return [...pendingPrintJobs];
  }

  const middleIndex = Math.floor(pendingPrintJobs.length / 2);
  const selectedJobs = [
    pendingPrintJobs[0],
    pendingPrintJobs[middleIndex],
    pendingPrintJobs[pendingPrintJobs.length - 1],
  ];

  return selectedJobs.filter((labelJob): labelJob is LabelPrintJobResponse => Boolean(labelJob));
}

function isVerifiedPrintCodeMatching(labelJob: LabelPrintJobResponse, rawCode: string | undefined): boolean {
  if (!rawCode) {
    return false;
  }

  return parseScannedCode(rawCode).parsedCode?.code === labelJob.job.targetCode;
}

function readPrintStatusSuccessMessage(status: FinalPrintStatus, count: number): string {
  if (status === "FAILED") {
    return count === 1 ? "Impression marquee en echec." : "Impressions marquees en echec.";
  }

  if (status === "CANCELLED") {
    return count === 1 ? "Impression annulee." : "Impressions annulees.";
  }

  return count === 1 ? "Impression controlee et confirmee." : "Impressions controlees et confirmees.";
}

function range(start: number, end: number): number[] {
  const values: number[] = [];

  for (let value = start; value <= end; value += 1) {
    values.push(value);
  }

  return values;
}

function readOperatorErrorMessage(error: unknown, fallbackMessage: string): string {
  if (!(error instanceof Error)) {
    return fallbackMessage;
  }

  if (/stack|trace|syntax|typeerror|failed to fetch|networkerror/iu.test(error.message)) {
    return fallbackMessage;
  }

  return error.message || fallbackMessage;
}
