/**
 * Je permets à l'administrateur de configurer les racks à partir des mesures et lieux de son entreprise.
 * Les codes de site et zone restent visibles pour distinguer les lieux qui portent le même nom.
 * Le serveur simule et valide chaque changement physique ; l'aperçu reste une aide de lecture.
 */
import type { FormEvent, KeyboardEvent, ReactElement } from "react";
import { useEffect, useId, useMemo, useRef, useState } from "react";
import {
  Archive,
  ArrowDownToLine,
  ArrowRightToLine,
  Box,
  Info,
  Copy,
  FileDown,
  FileUp,
  Grid3X3,
  History,
  Pencil,
  Plus,
  Printer,
  RefreshCcw,
  RotateCcw,
  Save,
  Search,
  Trash2,
  Warehouse,
  Wand2,
} from "lucide-react";
import type {
  CreateRackRequest,
  ListRacksQuery,
  RackAuditEntry,
  RackCsvImportResponse,
  RackAccessModeDto,
  RackEditorDetails,
  RackEditorLocationSummary,
  RackEditorArchivedLocation,
  ResolveRackLocationArchiveRequest,
  RackEditorSummary,
  RackMapLocation,
  RackSimulationResponse,
  RackZoneCodeDto,
  StorageLocationStatusDto,
  UpdateRackLocationRequest,
  UpdateRackRequest,
} from "@rack-stock-pro/contracts";
import { calculateRackLocationCoordinates } from "@rack-stock-pro/domain";
import {
  archiveRack,
  createLocationLabelPrintBatch,
  createLocationLabelPrintJob,
  createRack,
  createRackLabelPrintJob,
  exportRacksCsv,
  getRackAudit,
  getRackDetails,
  ApiClientError,
  resolveRackLocationArchive,
  importRacksCsv,
  listRacks,
  restoreRack,
  simulateCreateRack,
  simulateUpdateRack,
  updateRack,
  updateRackLocation,
} from "./apiClient";
import { getInstallation } from "./installationApi";
import type { InstallationDto } from "@rack-stock-pro/contracts";
import { CatalogueEntrySelector } from "./CatalogueEntrySelector";
import { RackMapCanvas } from "./RackMapCanvas";
import { RackEditorSketch } from "./RackEditorSketch";
import { getRackKey } from "./rackMapProjection";
import { isLocalStockDemo } from "./viewNavigation";
import { UiDialog } from "./ui";
import type { NavigationProtection, UiCapabilities } from "./uiCapabilities";
import "./styles/editor.css";

type RackFormMode = "create" | "edit";
type RackEditorTab = "form" | "locations" | "simulation" | "history" | "csv";
type RackKind = "" | "DEEP" | "SIDE";

type RackFormState = {
  readonly siteCode: string;
  readonly firstLevelOnGround: string;
  readonly storageCategoryLabel: string;
  readonly zoneCode: RackZoneCodeDto;
  readonly rackKind: RackKind;
  readonly aisle: string;
  readonly bay: string;
  readonly status: StorageLocationStatusDto;
  readonly accessMode: RackAccessModeDto | "";
  readonly storageCategoryId: string;
  readonly maxWeightKg: string;
  readonly levels: string;
  readonly depths: string;
  readonly locationWidthMm: string;
  readonly locationDepthMm: string;
  readonly locationHeightMm: string;
  readonly locationMaxWeightKg: string;
  readonly xOriginMm: string;
  readonly yOriginMm: string;
  readonly zOriginMm: string;
  readonly xStepMm: string;
  readonly yStepMm: string;
  readonly zStepMm: string;
  readonly measurementSource: string;
  readonly measurementsConfirmed: string;
  readonly reason: string;
};

type LocationFormState = {
  readonly status: StorageLocationStatusDto;
  readonly widthMm: string;
  readonly depthMm: string;
  readonly heightMm: string;
  readonly maxWeightKg: string;
  readonly xMm: string;
  readonly yMm: string;
  readonly zMm: string;
  readonly reason: string;
};

const rackKindOptions: Array<{ id: RackKind; label: string; description: string }> = [
  {
    id: "DEEP",
    label: "Rack en profondeur",
    description: "Les palettes forment une file. La dernière palette entrée sort en premier.",
  },
  {
    id: "SIDE",
    label: "Accès direct",
    description: "Chaque place est accessible directement, sans ordre de remplissage imposé.",
  },
];

const rackStatuses: StorageLocationStatusDto[] = [
  "AVAILABLE",
  "OCCUPIED",
  "RESERVED",
  "BLOCKED",
  "MAINTENANCE",
  "DISABLED",
];
const rackEditableStatuses: StorageLocationStatusDto[] = [
  "AVAILABLE",
  "RESERVED",
  "BLOCKED",
  "MAINTENANCE",
  "DISABLED",
];
const rackAccessModes: RackAccessModeDto[] = ["SINGLE_SIDE_LIFO", "FREE"];
const allEditorTabs: Array<{ id: RackEditorTab; label: string; Icon: typeof Pencil }> = [
  { id: "form", label: "Formulaire", Icon: Pencil },
  { id: "locations", label: "Emplacements", Icon: Grid3X3 },
  { id: "simulation", label: "Simulation", Icon: Wand2 },
  { id: "history", label: "Historique", Icon: History },
  { id: "csv", label: "Import/Export", Icon: FileUp },
];

export const initialRackForm: RackFormState = {
  siteCode: "",
  firstLevelOnGround: "false",
  storageCategoryLabel: "",
  zoneCode: "",
  rackKind: "",
  aisle: "",
  bay: "1",
  status: "AVAILABLE",
  accessMode: "",
  storageCategoryId: "",
  maxWeightKg: "",
  levels: "",
  depths: "",
  locationWidthMm: "",
  locationDepthMm: "",
  locationHeightMm: "",
  locationMaxWeightKg: "",
  xOriginMm: "1400",
  yOriginMm: "0",
  zOriginMm: "0",
  xStepMm: "0",
  yStepMm: "1300",
  zStepMm: "1800",
  measurementSource: "",
  measurementsConfirmed: "false",
  reason: "Configuration rack",
};

type EditorSite = InstallationDto["sites"][number];

/** Je propose des lieux connus et regroupe les codes homonymes pour conserver un filtre global sans ambiguïté. */
function buildZoneFilterOptions(sites: readonly EditorSite[], siteCode: string): Array<{ code: string; label: string }> {
  const labelsByCode = new Map<string, string[]>();
  for (const site of sites) {
    if (siteCode && site.code !== siteCode) continue;
    for (const zone of site.zones) {
      const labels = labelsByCode.get(zone.code) ?? [];
      labels.push(siteCode ? zone.name : `${zone.name} (${site.code})`);
      labelsByCode.set(zone.code, labels);
    }
  }
  return [...labelsByCode].map(([code, labels]) => ({ code, label: `${code} — ${labels.join(" / ")}` }));
}

/** Je garde la signature séparée de la modification d'une case. Toute nouvelle
 * version remonte ce formulaire vide afin de ne jamais réutiliser un accord. */
function MeasurementConfirmation({ rack, disabled, onConfirm }: {
  rack: RackEditorDetails;
  disabled: boolean;
  onConfirm: (request: UpdateRackRequest) => Promise<void>;
}): ReactElement {
  const [source, setSource] = useState("");
  const [confirmed, setConfirmed] = useState(false);
  const [capacity, setCapacity] = useState("");
  const needsCapacity = !rack.maxWeightKg && (!rack.firstLevelOnGround || rack.levels > 1);
  const geometry = rack.geometryDefaults;
  const exceptions = rack.locations.filter(location => location.geometryOverride);
  const allowed = confirmed && source.trim().length >= 3 && (!needsCapacity || capacity.trim() !== "");
  return <form className="rack-attestation" aria-label="Validation des mesures" onSubmit={event => {
    event.preventDefault();
    if (!allowed || disabled) return;
    void onConfirm({
      expectedVersion: rack.version,
      reason: "Validation des mesures de la travée",
      measurementAttestation: { source: source.trim() },
      ...(needsCapacity ? { maxWeightKg: capacity.trim().replace(",", ".") } : {}),
    });
  }}>
    <strong>Mesures à valider avant tout rangement</strong>
    <p>Vérifiez sur place les {rack.totalLocations} emplacements de {rack.rackCode}.
      {geometry && ` Dimensions de référence en mm · ${geometry.locationWidthMm} × ${geometry.locationDepthMm} × ${geometry.locationHeightMm}.`}
      {rack.maxWeightKg && ` Charge maximale de la travée · ${rack.maxWeightKg} kg.`}</p>
    {exceptions.length > 0 && <details>
      <summary>Mesures particulières à vérifier ({exceptions.length})</summary>
      <ul>{exceptions.map(location => <li key={location.id}>{location.code} · {location.widthMm} × {location.depthMm} × {location.heightMm} mm
        {location.maxWeightKg && ` · ${location.maxWeightKg} kg`} · {location.overrideReason}</li>)}</ul>
    </details>}
    {needsCapacity && <label>Charge maximale de la travée (kg)
      <input name="capacity" required inputMode="decimal" value={capacity} disabled={disabled}
        onChange={event => { setCapacity(event.target.value); setConfirmed(false); }} />
    </label>}
    <label>Source du relevé
      <input name="source" required maxLength={240} value={source} disabled={disabled}
        placeholder="Ex. relevé terrain daté" onChange={event => { setSource(event.target.value); setConfirmed(false); }} />
    </label>
    <label className="rack-attestation-agreement">
      <input type="checkbox" checked={confirmed} required disabled={disabled}
        onChange={event => setConfirmed(event.target.checked)} />
      J’ai vérifié les dimensions, les charges et les exceptions de cette travée.
    </label>
    <button className="primary-button" type="submit" disabled={!allowed || disabled}>Valider les mesures</button>
  </form>;
}

export function RackEditorView({capabilities,onNavigationProtectionChange}:{capabilities?:Partial<UiCapabilities>;onNavigationProtectionChange?:(protection:NavigationProtection|null)=>void}): ReactElement {
  const [sites, setSites] = useState<EditorSite[]>([]);
  useEffect(() => {
    let active = true;
    void getInstallation().then((value) => { if (active) setSites(value.sites); }).catch((cause: unknown) => { if (active) setError(readErrorMessage(cause, "Impossible : la configuration des sites est indisponible.")); });
    return () => { active = false; };
  }, []);
  const [racks, setRacks] = useState<RackEditorSummary[]>([]);
  const [selectedRack, setSelectedRack] = useState<RackEditorDetails | null>(null);
  const [rackRefreshRequired, setRackRefreshRequired] = useState(false);
  const [rackForReview, setRackForReview] = useState<RackEditorDetails | null>(null);
  const [selectedLocation, setSelectedLocation] = useState<RackEditorLocationSummary | null>(null);
  const [locationForm, setLocationForm] = useState<LocationFormState | null>(null);
  const [locationRefreshRequired, setLocationRefreshRequired] = useState(false);
  const [formMode, setFormMode] = useState<RackFormMode>("create");
  // Les deux éditions partagent maintenant les mêmes contrôles de grille.
  // Une archive se consulte sans présenter de formulaire de modification.
  const demo = isLocalStockDemo();
  const editorTabs = selectedRack?.archivedAt
    ? allEditorTabs.filter(tab => tab.id === "locations" || tab.id === "history" || tab.id === "csv")
    : allEditorTabs;
  const [decision, setDecision] = useState<RackEditorSummary | null>(null);
  const [decisionReason, setDecisionReason] = useState("");
  const busyCsv = useRef(false);
  const notice = useRef<HTMLParagraphElement>(null);
  const [activeTab, setActiveTab] = useState<RackEditorTab>("form");
  const panelId = useId();
  const [form, setForm] = useState<RackFormState>(initialRackForm);
  const [filters, setFilters] = useState<ListRacksQuery>({});
  const [draftFilters, setDraftFilters] = useState({
    q: "",
    siteCode: "",
    zoneCode: "",
    aisle: "",
    status: "",
    storageCategoryId: "",
    includeArchived: false,
  });
  const zoneFilterOptions = useMemo(() => buildZoneFilterOptions(sites, draftFilters.siteCode), [sites, draftFilters.siteCode]);
  const [simulation, setSimulation] = useState<RackSimulationResponse | null>(null);
  const [auditEntries, setAuditEntries] = useState<RackAuditEntry[]>([]);
  const [csvText, setCsvText] = useState("");
  const [rackExport, setRackExport] = useState<string | null>(null);
  const [csvResult, setCsvResult] = useState<RackCsvImportResponse | null>(null);
  const [csvPreview, setCsvPreview] = useState<{ csv: string; token: string } | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const canManage = capabilities?.canManageRacks === true;
  const canCommitCsv = csvResult?.dryRun === true && csvResult.canCommit && csvPreview?.csv === csvText;
  const csvContextVersionRef = useRef(0);
  // Si les droits changent pendant l'écran, un ancien accord ne peut pas réactiver la confirmation à leur retour.
  useEffect(() => { csvContextVersionRef.current += 1; setCsvPreview(null); }, [canManage]);
  useEffect(()=>{onNavigationProtectionChange?.({pending:isSubmitting,uncertain:false});return()=>onNavigationProtectionChange?.(null);},[isSubmitting,onNavigationProtectionChange]);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  // Un message perdu au-dessus de la grille peut faire répéter une opération.
  useEffect(() => {
    if (error || message) notice.current?.scrollIntoView?.({ block: "nearest" });
  }, [message, error, isSubmitting]);
  const listRequestIdRef = useRef(0);
  const detailsRequestIdRef = useRef(0);

  const preview = useMemo(() => buildRackPreview(form), [form]);
  const selectedLocationGrid = useMemo(() => buildLocationGrid(selectedRack), [selectedRack]);

  useEffect(() => {
    void refreshRacks(filters);
  }, [filters]);

  async function refreshRacks(nextFilters: ListRacksQuery = filters): Promise<void> {
    const requestId = listRequestIdRef.current + 1;
    listRequestIdRef.current = requestId;
    setIsLoading(true);
    setError(null);

    try {
      const response = await listRacks(nextFilters);
      if (listRequestIdRef.current !== requestId) {
        return;
      }

      setRacks(response.racks);

      setSelectedRack((currentRack) => {
        if (!currentRack || response.racks.some((rack) => rack.rackCode === currentRack.rackCode)) {
          return currentRack;
        }

        clearSelection();
        return null;
      });
    } catch (loadError) {
      if (listRequestIdRef.current !== requestId) {
        return;
      }

      setError(readErrorMessage(loadError, "Impossible : les racks n'ont pas pu être chargés."));
    } finally {
      if (listRequestIdRef.current === requestId) {
        setIsLoading(false);
      }
    }
  }

  async function openRackForEdit(rack: RackEditorSummary): Promise<void> {
    const requestId = detailsRequestIdRef.current + 1;
    detailsRequestIdRef.current = requestId;
    setError(null);
    setMessage(null);
    setIsSubmitting(true);

    try {
      const details = await getRackDetails(rack.rackCode);
      if (detailsRequestIdRef.current !== requestId) {
        return;
      }

      setSelectedRack(details);
      setRackRefreshRequired(false);
      setRackForReview(null);
      setSelectedLocation(null);
      setLocationForm(null);
      setFormMode("edit");
      setActiveTab(details.archivedAt || (demo && !details.measurementAttestation) ? "locations" : "form");
      setSimulation(null);
      setForm(buildFormFromRack(details));
      setAuditEntries([]);
    } catch (loadError) {
      if (detailsRequestIdRef.current !== requestId) {
        return;
      }

      setError(readErrorMessage(loadError, "Impossible : le rack n'a pas pu être ouvert."));
    } finally {
      if (detailsRequestIdRef.current === requestId) {
        setIsSubmitting(false);
      }
    }
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    if (!canManage || isSubmitting || rackRefreshRequired || selectedRack?.archivedAt) return;
    setError(null);
    setMessage(null);
    setIsSubmitting(true);

    try {
      if (formMode === "create") {
        const result = await createRack(buildCreateRequest(form));
        applyRackResult(result.rack);
        await refreshRacks(filters);
        // J'annonce la fin lorsque la liste est également prête, pour que l'opérateur puisse poursuivre sa navigation.
        setMessage(`Rack ${result.rack.rackCode} créé avec ${result.rack.totalLocations} ${result.rack.totalLocations > 1 ? "emplacements" : "emplacement"}.`);
        return;
      }

      if (!selectedRack) {
        throw new Error("Impossible : aucun rack n'est sélectionné.");
      }

      const result = await updateRack(selectedRack.rackCode, buildUpdateRequest(form, selectedRack));
      applyRackResult(result.rack);
      await refreshRacks(filters);
      setMessage(`Rack ${result.rack.rackCode} enregistré.`);
    } catch (submitError) {
      setError(readErrorMessage(submitError, "Impossible : l'enregistrement du rack a échoué."));
      flagRackVersionConflict(submitError);
    } finally {
      setIsSubmitting(false);
    }
  }

  async function handleSimulation(): Promise<void> {
    if (!canManage || isSubmitting || rackRefreshRequired || selectedRack?.archivedAt) return;
    setError(null);
    setMessage(null);
    setIsSubmitting(true);

    try {
      const result =
        formMode === "create"
          ? await simulateCreateRack(buildCreateRequest(form))
          : await simulateUpdateRack(requireSelectedRack().rackCode, buildUpdateRequest(form, requireSelectedRack()));

      setSimulation(result);
      setActiveTab("simulation");
      setMessage(rackSimulationHint(result));
    } catch (simulationError) {
      setError(readErrorMessage(simulationError, "Impossible : la simulation du rack a échoué."));
      flagRackVersionConflict(simulationError);
    } finally {
      setIsSubmitting(false);
    }
  }

  /** Je garde le brouillon intact après conflit et bloque sa réémission tant que les nouvelles valeurs n'ont pas été relues. */
  function flagRackVersionConflict(cause: unknown): void {
    if (cause instanceof ApiClientError && cause.code === "RACK_VERSION_CONFLICT") {
      setRackRefreshRequired(true);
      setRackForReview(null);
      setSimulation(null);
    }
  }

  /** La lecture expose l'état actuel sans remplacer la saisie ni rejouer la sauvegarde. */
  async function handleRefreshRack(): Promise<void> {
    if (!selectedRack || isSubmitting) return;
    setIsSubmitting(true);
    setError(null);
    try {
      setRackForReview(await getRackDetails(selectedRack.rackCode));
      setMessage("Valeurs actuelles chargées. Relisez-les avant de reprendre votre brouillon conservé.");
    } catch (cause) {
      setError(readErrorMessage(cause, "Impossible : les valeurs actuelles du rack n'ont pas pu être relues."));
    } finally { setIsSubmitting(false); }
  }

  /** Après accord explicite, je garde seulement les champs saisis ; les autres suivent les valeurs actuelles relues. */
  function handleResumeRackDraft(): void {
    if (!selectedRack || !rackForReview || rackForReview.archivedAt || isSubmitting) return;
    const initial = buildFormFromRack(selectedRack);
    const next = buildFormFromRack(rackForReview);
    for (const field of Object.keys(form) as Array<keyof RackFormState>) {
      if (form[field] !== initial[field]) Object.assign(next, { [field]: form[field] });
    }
    setSelectedRack(rackForReview);
    setForm(next);
    setRackForReview(null);
    setRackRefreshRequired(false);
    setSimulation(null);
    setMessage("Brouillon repris après relecture. Vérifiez puis simulez et enregistrez explicitement vos modifications.");
  }

  /** La décision est liée à la travée visible, même si la liste change.
   * L'opérateur saisit lui-même la raison consignée dans l'historique. */
  function prepareDecision(rack: RackEditorSummary): void {
    if (!canManage || isSubmitting || (!rack.archivedAt && rack.activePalletCount > 0)) return;
    setDecisionReason("");
    setDecision(rack);
  }

  async function handleArchiveRack(rack: RackEditorSummary, reason: string): Promise<void> {
    if (!canManage || isSubmitting || rack.activePalletCount > 0) return;
    setError(null);
    setMessage(null);
    setIsSubmitting(true);

    try {
      await archiveRack(rack.rackCode, { reason, expectedVersion: rack.version });
      setMessage(`Rack ${rack.rackCode} archivé.`);

      if (selectedRack?.rackCode === rack.rackCode) {
        clearSelection();
      }

      await refreshRacks(filters);
    } catch (archiveError) {
      setError(readErrorMessage(archiveError, "Impossible : le rack n'a pas pu être archivé."));
    } finally {
      setIsSubmitting(false);
    }
  }

  async function handleRestoreRack(rack: RackEditorSummary, reason: string): Promise<void> {
    if (!canManage || isSubmitting) return;
    setError(null);
    setMessage(null);
    setIsSubmitting(true);

    try {
      const result = await restoreRack(rack.rackCode, { reason, expectedVersion: rack.version });
      setMessage(`Rack ${rack.rackCode} restauré.${result.rack.measurementAttestation ? "" : " Vérifiez ses mesures avant de ranger."}`);
      applyRackResult(result.rack);
      setActiveTab(result.rack.measurementAttestation ? "form" : "locations");
      await refreshRacks(filters);
    } catch (restoreError) {
      setError(readErrorMessage(restoreError, "Impossible : le rack n'a pas pu être restauré."));
      // J'ouvre le diagnostic des anciennes cases sans retenter une restauration refusée.
      try { const details = await getRackDetails(rack.rackCode); applyRackResult(details); setActiveTab("locations"); } catch { /* Le refus reste visible si le diagnostic réseau échoue. */ }
    } finally {
      setIsSubmitting(false);
    }
  }

  async function handleSaveLocation(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    if (!canManage || isSubmitting || locationRefreshRequired) return;

    if (!selectedRack || !selectedLocation || !locationForm) {
      return;
    }

    setError(null);
    setMessage(null);
    setIsSubmitting(true);

    try {
      const request = buildLocationUpdateRequest(locationForm, selectedLocation);
      const result = await updateRackLocation(selectedRack.rackCode, selectedLocation.code, request);
      setMessage(`Emplacement ${selectedLocation.code} enregistré.`);
      applyRackResult(result.rack);
      setSelectedLocation(result.rack.locations.find((location) => location.code === selectedLocation.code) ?? null);
    } catch (locationError) {
      setError(readErrorMessage(locationError, "Impossible : l'emplacement n'a pas pu être modifié."));
      if (locationError instanceof ApiClientError && locationError.code === "RACK_LOCATION_VERSION_CONFLICT") setLocationRefreshRequired(true);
    } finally {
      setIsSubmitting(false);
    }
  }

  /** Je ne valide que le relevé de la version affichée. Après un conflit, une
   * nouvelle lecture est indispensable avant de pouvoir confirmer à nouveau. */
  async function attestMeasurements(request: UpdateRackRequest): Promise<void> {
    if (!canManage || !selectedRack || selectedRack.archivedAt || isSubmitting || rackRefreshRequired ||
      selectedRack.measurementAttestation || selectedRack.version !== request.expectedVersion) return;
    setIsSubmitting(true);
    setError(null);
    setMessage(null);
    try {
      const { rack } = await updateRack(selectedRack.rackCode, request);
      applyRackResult(rack);
      await refreshRacks(filters);
      setMessage(`Mesures du rack ${rack.rackCode} validées. Les restrictions de chaque emplacement restent actives.`);
    } catch (cause) {
      flagRackVersionConflict(cause);
      setError(readErrorMessage(cause, "La validation a échoué. Relisez le rack avant de réessayer."));
    } finally {
      setIsSubmitting(false);
    }
  }

  /** Je relis après conflit, puis laisse l'administrateur vérifier le formulaire actuel avant un nouvel enregistrement. */
  async function handleRefreshLocation(): Promise<void> {
    if (!selectedRack || !selectedLocation || isSubmitting) return;
    setIsSubmitting(true);
    setError(null);
    setMessage(null);
    try {
      const details = await getRackDetails(selectedRack.rackCode);
      const location = details.locations.find(value => value.code === selectedLocation.code);
      applyRackResult(details);
      if (!location) {
        setError("Cette case a été retirée du plan. Consultez les emplacements archivés.");
        return;
      }
      chooseLocation(location);
      // Je garde les cotes proposées qui n'ont pas changé ailleurs. Les
      // nouvelles restrictions du responsable restent toujours prioritaires.
      if (locationForm) {
        const previous = buildLocationForm(selectedLocation);
        const fresh = { ...buildLocationForm(location) };
        for (const key of ["widthMm", "depthMm", "heightMm", "xMm", "yMm", "zMm", "maxWeightKg", "reason"] as const) {
          if (previous[key] === fresh[key]) fresh[key] = locationForm[key];
        }
        setLocationForm(fresh);
      }
      setMessage("Valeurs actuelles chargées. Vérifiez votre modification et les restrictions en vigueur avant d’enregistrer.");
    } catch (cause) { setError(readErrorMessage(cause, "Impossible : les valeurs actuelles n'ont pas pu être relues.")); }
    finally { setIsSubmitting(false); }
  }

  /** Une résolution conserve l'archive et sa version ; la remise en service reste une action distincte. */
  async function handleResolveArchive(location: RackEditorArchivedLocation, request: ResolveRackLocationArchiveRequest): Promise<void> {
    if (!selectedRack || !canManage || isSubmitting) return;
    setIsSubmitting(true); setError(null);
    try {
      const result = await resolveRackLocationArchive(selectedRack.rackCode, location.code, request);
      applyRackResult(result.rack);
      setMessage(`État déclaré pour ${location.code}. La case reste archivée jusqu'à une restauration explicite.`);
    } catch (cause) { setError(readErrorMessage(cause, "Impossible : cette archive n'a pas pu être résolue.")); }
    finally { setIsSubmitting(false); }
  }

  async function handleLoadAudit(): Promise<void> {
    if (!selectedRack) {
      setError("Impossible : sélectionnez un rack pour consulter son historique.");
      return;
    }

    setError(null);
    setIsSubmitting(true);

    try {
      const result = await getRackAudit(selectedRack.rackCode);
      setAuditEntries(result.entries);
      setActiveTab("history");
    } catch (auditError) {
      setError(readErrorMessage(auditError, "Impossible : l'historique du rack n'a pas pu être chargé."));
    } finally {
      setIsSubmitting(false);
    }
  }

  async function handlePrintRackLabel(): Promise<void> {
    if (capabilities?.canPrintLabels !== true || isSubmitting) return;
    if (!selectedRack) {
      setError("Impossible : sélectionnez un rack pour préparer son étiquette.");
      return;
    }

    setError(null);
    setMessage(null);
    setIsSubmitting(true);

    try {
      await createRackLabelPrintJob(selectedRack.rackCode, { reason: "Etiquette rack depuis editeur" });
      setMessage(`Étiquette rack ${selectedRack.rackCode} préparée.`);
    } catch (printError) {
      setError(readErrorMessage(printError, "Impossible : l'étiquette rack n'a pas pu être préparée."));
    } finally {
      setIsSubmitting(false);
    }
  }

  async function handlePrintLocationLabel(): Promise<void> {
    if (capabilities?.canPrintLabels !== true || isSubmitting) return;
    if (!selectedLocation) {
      setError("Impossible : sélectionnez un emplacement pour préparer son étiquette.");
      return;
    }

    setError(null);
    setMessage(null);
    setIsSubmitting(true);

    try {
      await createLocationLabelPrintJob(selectedLocation.code, { reason: "Etiquette emplacement depuis editeur" });
      setMessage(`Étiquette ${selectedLocation.code} préparée.`);
    } catch (printError) {
      setError(readErrorMessage(printError, "Impossible : l'étiquette emplacement n'a pas pu être préparée."));
    } finally {
      setIsSubmitting(false);
    }
  }

  async function handlePrintRackLocations(): Promise<void> {
    if (capabilities?.canPrintLabels !== true || isSubmitting) return;
    if (!selectedRack) {
      setError("Impossible : sélectionnez un rack pour préparer ses étiquettes.");
      return;
    }

    setError(null);
    setMessage(null);
    setIsSubmitting(true);

    try {
      await createLocationLabelPrintBatch({
        siteCode: selectedRack.siteCode,
        zoneCode: selectedRack.zoneCode,
        aisle: selectedRack.aisle,
        bayFrom: selectedRack.bay,
        bayTo: selectedRack.bay,
        levels: buildRange(selectedRack.levels),
        depths: buildRange(selectedRack.depths),
        reason: "Etiquettes emplacements depuis editeur",
      });
      setMessage(`Étiquettes des emplacements ${selectedRack.rackCode} préparées.`);
    } catch (printError) {
      setError(readErrorMessage(printError, "Impossible : les étiquettes emplacements n'ont pas pu être préparées."));
    } finally {
      setIsSubmitting(false);
    }
  }

  /** Un fichier refusé invalide le précédent aperçu, même si sa lecture
   * échoue. On ne peut jamais confirmer par erreur le fichier précédent. */
  async function openCsv(file?: File): Promise<void> {
    if (!file || !canManage || isSubmitting || busyCsv.current) return;
    handleChangeCsv("");
    const current = csvContextVersionRef.current;
    if (file.size > 250_000) {
      setError("Découpez le fichier en lots de 200 lignes et 250 000 octets au maximum.");
      return;
    }
    busyCsv.current = true;
    setIsSubmitting(true);
    try {
      const raw = new TextDecoder("utf-8", { fatal: true }).decode(await file.arrayBuffer());
      if (current !== csvContextVersionRef.current) return;
      if (!raw.trim() || raw.includes("\0")) {
        setError("Choisissez un fichier CSV non vide, enregistré en UTF-8.");
        return;
      }
      handleChangeCsv(raw);
      setMessage("Fichier chargé. Vérifiez le contenu avant de l’appliquer.");
    } catch {
      if (current === csvContextVersionRef.current) setError("Fichier illisible. Enregistrez-le en CSV UTF-8 avant de le sélectionner.");
    } finally { busyCsv.current = false; setIsSubmitting(false); }
  }

  async function handleExportCsv(): Promise<void> {
    if (!canManage || isSubmitting || busyCsv.current) return;
    busyCsv.current = true;
    const current = ++csvContextVersionRef.current;
    setError(null);
    setMessage(null);
    setIsSubmitting(true);

    try {
      const csv = await exportRacksCsv();
      if (current !== csvContextVersionRef.current) return;
      handleChangeCsv(csv);
      setRackExport(csv);
      setActiveTab("csv");
      setMessage("Export CSV chargé. Téléchargez le fichier ou vérifiez vos modifications.");
    } catch (csvError) {
      if (current !== csvContextVersionRef.current) return;
      setError(readErrorMessage(csvError, "Impossible : l'export CSV des racks a échoué."));
    } finally {
      busyCsv.current = false;
      setIsSubmitting(false);
    }
  }

  /** Je lie la confirmation au texte réellement relu, puis exige un nouvel aperçu après chaque tentative d'application. */
  async function handleImportCsv(dryRun: boolean): Promise<void> {
    if (!canManage || isSubmitting || busyCsv.current) return;
    if (!dryRun && (!canCommitCsv || !csvPreview)) return;
    if (new TextEncoder().encode(csvText).length > 250_000) {
      setError("Découpez le fichier en lots de 200 lignes et 250 000 octets au maximum.");
      return;
    }
    busyCsv.current = true;
    const previewToken = dryRun ? undefined : csvPreview?.token;
    const submittedCsv = csvText;
    const contextVersion = csvContextVersionRef.current;
    setCsvPreview(null);
    setError(null);
    setMessage(null);
    setIsSubmitting(true);

    try {
      const result = await importRacksCsv({
        csv: submittedCsv,
        dryRun,
        reason: "Import CSV racks",
        ...(previewToken ? { previewToken } : {}),
      });
      if (contextVersion !== csvContextVersionRef.current) return;
      setCsvResult(result);
      if (dryRun) {
        if (result.canCommit && result.previewToken) {
          setCsvPreview({ csv: submittedCsv, token: result.previewToken });
        }
        if (result.summary.invalidRows > 0) {
          setError("Aucune modification effectuée. Corrigez les lignes signalées dans le rapport.");
        } else if (result.canCommit && result.previewToken) {
          setMessage("Vérification terminée. Relisez le rapport avant d’appliquer l’import.");
        } else if (result.canCommit) {
          setError("L’accord du serveur est absent. Vérifiez le fichier à nouveau.");
        } else {
          setMessage("Ces lignes correspondent déjà au plan. Aucun changement à appliquer.");
        }
      } else if (result.applied === true) {
        if (selectedRack && result.rows.some(row => row.rackCode === selectedRack.rackCode && row.action)) {
          setRackRefreshRequired(true);
          setSimulation(null);
        }
        await refreshRacks(filters);
        setMessage("Import CSV appliqué. Vérifiez les mesures des racks concernés avant de ranger.");
      } else {
        setError("Import non appliqué. Consultez les erreurs et relancez un aperçu avant de confirmer.");
      }
    } catch (csvError) {
      if (contextVersion !== csvContextVersionRef.current) return;
      setError(readErrorMessage(csvError, "Impossible de vérifier le résultat de l’import.")
        + (!dryRun && !(csvError instanceof ApiClientError) ? " Relisez les racks avant de tenter un nouvel import." : ""));
    } finally {
      busyCsv.current = false;
      setIsSubmitting(false);
    }
  }

  /** Toute retouche du CSV retire l'accord précédent : je conserve seulement le texte à faire revérifier par le serveur. */
  function handleChangeCsv(value: string): void {
    csvContextVersionRef.current += 1;
    setCsvText(value);
    setRackExport(null);
    setCsvResult(null);
    setCsvPreview(null);
    setMessage(null);
    setError(null);
  }

  function applyFilters(): void {
    setFilters({
      ...(draftFilters.q.trim() ? { q: draftFilters.q.trim() } : {}),
      ...(draftFilters.siteCode ? { siteCode: draftFilters.siteCode } : {}),
      ...(draftFilters.zoneCode ? { zoneCode: draftFilters.zoneCode } : {}),
      ...(draftFilters.aisle.trim() ? { aisle: draftFilters.aisle.trim().toUpperCase() } : {}),
      ...(draftFilters.status ? { status: draftFilters.status as StorageLocationStatusDto } : {}),
      ...(draftFilters.storageCategoryId ? { storageCategoryId: draftFilters.storageCategoryId } : {}),
      ...(draftFilters.includeArchived ? { includeArchived: true } : {}),
    });
  }

  async function duplicateRack(rack: RackEditorSummary): Promise<void> {
    setError(null);
    setMessage(null);
    setIsSubmitting(true);

    try {
      const details = await getRackDetails(rack.rackCode);
      const nextBay = findNextBay(racks.filter((candidate) => candidate.siteCode === rack.siteCode && candidate.zoneCode === rack.zoneCode), rack.aisle, rack.bay);
      const sourceForm = buildFormFromRack(details);
      const rackPitchMm = estimateRackDuplicationPitchMm(details);
      const bayDelta = nextBay - rack.bay;
      const sourceXOrigin = readInteger(sourceForm.xOriginMm);

      setSelectedRack(null);
      setSelectedLocation(null);
      setLocationForm(null);
      setFormMode("create");
      setActiveTab("form");
      setSimulation(null);
      setAuditEntries([]);

      setForm({
        ...sourceForm,
        bay: String(nextBay),
        xOriginMm: String(sourceXOrigin + bayDelta * rackPitchMm),
        measurementSource: "",
        measurementsConfirmed: "false",
        reason: `Duplication de ${rack.rackCode}`,
      });

      setMessage(`Mode duplication depuis ${rack.rackCode}. Lancez la simulation avant création.`);
    } catch (duplicateError) {
      setError(readErrorMessage(duplicateError, "Impossible : le rack n'a pas pu être dupliqué."));
    } finally {
      setIsSubmitting(false);
    }
  }

  function resetForm(): void {
    clearSelection();
    setMessage(null);
    setError(null);
  }

  function clearSelection(): void {
    setSelectedRack(null);
    setRackRefreshRequired(false);
    setRackForReview(null);
    setSelectedLocation(null);
    setLocationForm(null);
    setFormMode("create");
    setActiveTab("form");
    setSimulation(null);
    setAuditEntries([]);
    setForm(initialRackForm);
  }

  function applyRackResult(rack: RackEditorDetails): void {
    setSelectedRack(rack);
    setRackRefreshRequired(false);
    setRackForReview(null);
    setSelectedLocation(null);
    setLocationForm(null);
    setLocationRefreshRequired(false);
    setFormMode("edit");
    if (demo || rack.archivedAt) setActiveTab("locations");
    setForm(buildFormFromRack(rack));
    setSimulation(null);
    setAuditEntries([]);
  }

  function chooseLocation(location: RackEditorLocationSummary): void {
    setSelectedLocation(location);
    setLocationForm(buildLocationForm(location));
    setLocationRefreshRequired(false);
  }

  function requireSelectedRack(): RackEditorDetails {
    if (!selectedRack) {
      throw new Error("Impossible : aucun rack n'est sélectionné.");
    }

    return selectedRack;
  }

  /** Je rends les onglets accessibles au clavier sans abandonner un enregistrement en cours. */
  function activateTab(id: RackEditorTab): void {
    if (isSubmitting) return;
    setActiveTab(id);
    if (id === "history") void handleLoadAudit();
  }
  function handleTabKeys(event: KeyboardEvent<HTMLDivElement>): void {
    if (isSubmitting || !["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
    const current = editorTabs.findIndex(tab => tab.id === activeTab);
    const index = event.key === "Home" ? 0 : event.key === "End" ? editorTabs.length - 1
      : (current + (event.key === "ArrowRight" ? 1 : -1) + editorTabs.length) % editorTabs.length;
    const tab = editorTabs[index];
    if (!tab) return;
    event.preventDefault();
    activateTab(tab.id);
    event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="tab"]')[index]?.focus();
  }
  if (!canManage) return <section className="workspace" aria-label="Éditeur de rack"><p className="ui-message info">La configuration des racks est réservée à un administrateur.</p></section>;

  return (
    <section className="rack-editor-workspace" aria-label="Éditeur de rack">
      {decision && <UiDialog open title={decision.archivedAt ? "Restaurer le rack" : "Archiver le rack"}
        onClose={() => setDecision(null)} closeDisabled={isSubmitting}>
        <form className="rack-decision" onSubmit={event => {
          event.preventDefault();
          const reason = decisionReason.trim();
          if (reason.length < 3 || isSubmitting) return;
          setDecision(null);
          void (decision.archivedAt ? handleRestoreRack(decision, reason) : handleArchiveRack(decision, reason));
        }}>
          <strong>{decision.rackCode}</strong>
          <p>{decision.archivedAt
            ? "Le serveur vérifiera le volume disponible et les restrictions de chaque case avant la remise en service."
            : `Les ${decision.totalLocations} emplacements disparaîtront du plan actif. Leur historique restera consultable. Les étiquettes en attente seront annulées.`}</p>
          <label>Motif de la décision
            <input data-dialog-focus aria-label="Motif de la décision" required minLength={3} maxLength={240} value={decisionReason}
              onChange={event => setDecisionReason(event.target.value)} />
          </label>
          <div className="rack-editor-actions-bar">
            <button type="button" className="secondary-button" onClick={() => setDecision(null)}>Annuler</button>
            <button type="submit" className="primary-button" disabled={decisionReason.trim().length < 3 || isSubmitting}>
              {decision.archivedAt ? "Confirmer la restauration" : "Confirmer l’archivage"}
            </button>
          </div>
        </form>
      </UiDialog>}
      <div className="rack-editor-toolbar form-panel">
        <div className="editor-intro">
          <h2>Retrouver un rack</h2>
          <p>Ouvrez une travée pour consulter ses emplacements ou dupliquez sa configuration.</p>
        </div>

        <div className="rack-editor-filter-grid" aria-label="Filtres racks">
          <label>
            Recherche
            <input
              type="search"
              value={draftFilters.q}
              onChange={(event) => setDraftFilters((current) => ({ ...current, q: event.target.value }))}
              placeholder="Code ou allée"
            />
          </label>
          <label>Site<select value={draftFilters.siteCode} onChange={(event) => setDraftFilters((current) => ({ ...current, siteCode: event.target.value, zoneCode: "" }))}><option value="">Tous</option>{sites.map((site) => <option key={site.id} value={site.code}>{site.code} — {site.name}</option>)}</select></label>
          <label>Zone<select value={draftFilters.zoneCode} onChange={(event) => setDraftFilters((current) => ({ ...current, zoneCode: event.target.value }))}><option value="">Toutes</option>{zoneFilterOptions.map(zone => <option key={zone.code} value={zone.code}>{zone.label}</option>)}</select></label>
          <label>
            Allée
            <input
              value={draftFilters.aisle}
              onChange={(event) => setDraftFilters((current) => ({ ...current, aisle: event.target.value }))}
              placeholder="A1"
            />
          </label>
          <label>
            Statut
            <select
              value={draftFilters.status}
              onChange={(event) => setDraftFilters((current) => ({ ...current, status: event.target.value }))}
            >
              <option value="">Tous</option>
              {rackStatuses.map((status) => (
                <option key={status} value={status}>
                  {formatStatus(status)}
                </option>
              ))}
            </select>
          </label>
          <CatalogueEntrySelector kind="STORAGE_CATEGORY" label="Catégorie de stockage" value={draftFilters.storageCategoryId} onChange={(value) => setDraftFilters((current) => ({ ...current, storageCategoryId: value }))} optional />
          <label className="rack-editor-check">
            <input
              type="checkbox"
              checked={draftFilters.includeArchived}
              onChange={(event) =>
                setDraftFilters((current) => ({ ...current, includeArchived: event.target.checked }))
              }
            />
            Archives
          </label>
          <button type="button" className="secondary-button" onClick={applyFilters}>
            <Search size={16} aria-hidden="true" />
            Filtrer
          </button>
          <button
            type="button"
            className="secondary-button"
            onClick={() => {
              setDraftFilters({ q: "", siteCode: "", zoneCode: "", aisle: "", status: "", storageCategoryId: "", includeArchived: false });
              setFilters({});
            }}
          >
            <RefreshCcw size={16} aria-hidden="true" />
            Réinitialiser
          </button>
        </div>
      </div>

      {message && !error && (
        <p ref={notice} className="form-message success rack-message" role="status">
          {message}
        </p>
      )}
      {error && (
        <p ref={notice} className="form-message error rack-message" role="alert">
          {error}
        </p>
      )}

      <div className="rack-editor-layout">
        <section className="stock-table-panel rack-editor-list" aria-label="Liste des racks">
          <div className="stock-table-toolbar">
            <strong>{racks.length} {racks.length > 1 ? "racks" : "rack"}</strong>
            {isLoading && <span>Chargement…</span>}
          </div>

          <div className="rack-editor-rack-list">
            {racks.map((rack) => (
              <article
                key={rack.id}
                className={`${selectedRack?.id === rack.id ? "selected-row" : ""} ${
                  rack.archivedAt ? "archived-row" : ""
                }`}
              >
                <button
                  type="button"
                  className="rack-editor-rack-main"
                  disabled={isSubmitting}
                  onClick={() => void openRackForEdit(rack)}
                >
                  <Warehouse size={18} aria-hidden="true" />
                  <span>
                    <strong>{rack.rackCode}</strong>
                    <small>
                      {rack.totalLocations} {rack.totalLocations > 1 ? "emplacements" : "emplacement"} · {rack.activePalletCount} {rack.activePalletCount > 1 ? "palettes" : "palette"}
                      {rack.archivedAt ? " · Archivé" : ""}
                    </small>
                  </span>
                </button>
                <span className={`rack-editor-status rack-editor-status-${rack.status === "AVAILABLE" && !rack.measurementAttestation ? "unchecked" : rack.status.toLowerCase()}`}>
                  {rack.status === "AVAILABLE" && !rack.measurementAttestation
                    ? "Mesures à valider" : formatStatus(rack.status)}
                </span>
                {rack.activePalletCount > 0 && (
                  <small className="rack-editor-inline-warning">Archivage impossible tant que le rack est occupé.</small>
                )}
                <div className="rack-editor-row-actions">
                  {!rack.archivedAt && <button
                    type="button"
                    className="secondary-button"
                    disabled={isSubmitting}
                    onClick={() => void openRackForEdit(rack)}
                  >
                    <Pencil size={15} aria-hidden="true" />
                    Modifier
                  </button>}
                  <button
                    type="button"
                    className="secondary-button"
                    disabled={isSubmitting}
                    onClick={() => {
                      void duplicateRack(rack);
                    }}
                  >
                    <Copy size={15} aria-hidden="true" />
                    Dupliquer
                  </button>
                  {rack.archivedAt ? (
                    <button
                      type="button"
                      className="secondary-button"
                      disabled={isSubmitting}
                      onClick={() => prepareDecision(rack)}
                    >
                      <RotateCcw size={15} aria-hidden="true" />
                      Restaurer
                    </button>
                  ) : (
                    <button
                      type="button"
                      className="secondary-button danger"
                      disabled={rack.activePalletCount > 0 || isSubmitting}
                      onClick={() => prepareDecision(rack)}
                    >
                      <Trash2 size={15} aria-hidden="true" />
                      Archiver
                    </button>
                  )}
                </div>
              </article>
            ))}

            {!isLoading && racks.length === 0 && (
              <p className="stock-state">Aucun rack ne correspond aux filtres actuels.</p>
            )}
          </div>
        </section>

        <section className="form-panel rack-editor-form-panel" aria-label="Configuration du rack" id={`${panelId}-editor`} tabIndex={-1}>
          <div className="rack-editor-form-heading">
            <div>
              <p className="summary-kicker">{formMode === "create" ? "Configuration" : selectedRack?.rackCode}</p>
              <h2>{activeTab === "csv" ? "Fichier de racks" : selectedRack?.archivedAt ? "Rack archivé"
                : formMode === "create" ? "Créer un rack" : activeTab === "locations" ? "Emplacements du rack" : "Modifier le rack"}</h2>
            </div>
            <button type="button" className="secondary-button" disabled={isSubmitting} onClick={resetForm}>
              <Plus size={16} aria-hidden="true" />
              Nouveau
            </button>
          </div>

          <a className="editor-jump" href={`#${panelId}-preview`}>{activeTab === "csv" ? "Aide sur le fichier" : "Voir l’aperçu"}</a>
          <div className="rack-editor-tabs ui-tabs" role="tablist" aria-label="Sections de l’éditeur" onKeyDown={handleTabKeys}>
            {editorTabs.map(({ id, label, Icon }) => (
              <button
                key={id}
                type="button"
                className={activeTab === id ? "active" : ""}
                role="tab"
                id={`${panelId}-${id}`}
                aria-controls={panelId}
                tabIndex={activeTab === id ? 0 : -1}
                disabled={isSubmitting}
                aria-selected={activeTab === id}
                onClick={() => activateTab(id)}
              >
                <Icon size={15} aria-hidden="true" />
                {label}
              </button>
            ))}
          </div>

          <div id={panelId} role="tabpanel" aria-labelledby={`${panelId}-${activeTab}`}>
          {activeTab === "form" && (
            <>
            {rackRefreshRequired && <section className="form-message" aria-label="Conflit de version du rack">
              <p>Le rack a changé. Votre brouillon est conservé et son enregistrement est suspendu.</p>
              <button type="button" className="secondary-button" disabled={isSubmitting} onClick={() => void handleRefreshRack()}>Relire les valeurs actuelles du rack</button>
              {rackForReview && <>
                <p>Version actuelle : {rackForReview.version}. {rackForReview.archivedAt ? "Le rack est archivé ; restaurez-le avant toute nouvelle édition." : "Comparez ces valeurs à votre brouillon avant de poursuivre."}</p>
                <dl>
                  <dt>Statut / mode</dt><dd>{formatStatus(rackForReview.status)} / {rackForReview.accessMode}</dd>
                  <dt>Catégorie / charge du rack</dt><dd>{rackForReview.storageCategoryLabel ?? "Aucune"} / {rackForReview.maxWeightKg ?? "Non renseignée"} kg</dd>
                  <dt>Grille / premier niveau au sol</dt><dd>{rackForReview.levels} niveaux, {rackForReview.depths} profondeurs / {rackForReview.firstLevelOnGround ? "Oui" : "Non"}</dd>
                  <dt>Dimensions / capacité des cases</dt><dd>{rackForReview.geometryDefaults ? `${rackForReview.geometryDefaults.locationWidthMm} × ${rackForReview.geometryDefaults.locationDepthMm} × ${rackForReview.geometryDefaults.locationHeightMm} mm / ${rackForReview.geometryDefaults.locationMaxWeightKg ?? "Non renseignée"} kg` : "Configuration requise"}</dd>
                  <dt>Origine / pas X, Y, Z</dt><dd>{rackForReview.geometryDefaults ? `${rackForReview.geometryDefaults.xOriginMm}, ${rackForReview.geometryDefaults.yOriginMm}, ${rackForReview.geometryDefaults.zOriginMm} / ${rackForReview.geometryDefaults.xStepMm}, ${rackForReview.geometryDefaults.yStepMm}, ${rackForReview.geometryDefaults.zStepMm} mm` : "Configuration requise"}</dd>
                </dl>
                <button type="button" className="secondary-button" disabled={isSubmitting || Boolean(rackForReview.archivedAt)} onClick={handleResumeRackDraft}>J’ai relu, reprendre mon brouillon</button>
              </>}
            </section>}
            <div className={`editor-measures${selectedRack?.measurementAttestation ? " is-attested" : ""}`} role="status">
              <Info size={17} aria-hidden="true" />
              {selectedRack?.measurementAttestation
                ? <div>
                  <span>{formatAttestation(selectedRack.measurementAttestation)}</span>
                  <details><summary>Compte ayant confirmé les mesures</summary>
                    <code>{selectedRack.measurementAttestation.attestedBy}</code>
                  </details>
                </div>
                : <span>{formMode === "create"
                  ? "Confirmez les mesures avant de ranger la première palette. Vous pouvez d’abord simuler la configuration."
                  : "Le stock reste visible. Confirmez les mesures avant de ranger de nouvelles palettes."}</span>}
            </div>
            <RackForm
              sites={sites}
              form={form}
              formMode={formMode}
              isSubmitting={isSubmitting || rackRefreshRequired}
              onSubmit={handleSubmit}
              onSimulate={handleSimulation}
              onUpdate={updateForm}
              onPatch={patchForm}
            />
            </>
          )}
          {selectedRack?.geometryConfigurationRequired && <p className="form-message" role="status">
            Configuration géométrique requise. Les emplacements actuels sont conservés ; définissez tous les paramètres avant une régénération ou une duplication.
          </p>}

          {activeTab === "locations" && (
            <section className="rack-editor-tab-panel" aria-label="Grille emplacements">
              {selectedRack && !selectedRack.archivedAt && canManage && !selectedRack.measurementAttestation && (
                rackRefreshRequired
                  ? <button className="secondary-button" type="button" disabled={isSubmitting}
                      onClick={() => void openRackForEdit(selectedRack)}>Relire la travée avant validation</button>
                  : <MeasurementConfirmation key={`${selectedRack.id}-${selectedRack.version}`}
                      rack={selectedRack} disabled={isSubmitting} onConfirm={attestMeasurements} />
              )}
              {!selectedRack ? (
                <p className="stock-state">Sélectionnez un rack pour afficher sa grille d'emplacements.</p>
              ) : (
                <>
                  {!selectedRack.archivedAt && <div className="rack-editor-actions-bar">
                    <button type="button" className="secondary-button" disabled={isSubmitting || capabilities?.canPrintLabels !== true} onClick={() => void handlePrintRackLocations()}>
                      <Printer size={16} aria-hidden="true" />
                      Étiquettes emplacements
                    </button>
                    <button type="button" className="secondary-button" disabled={isSubmitting || capabilities?.canPrintLabels !== true} onClick={() => void handlePrintRackLabel()}>
                      <Printer size={16} aria-hidden="true" />
                      Étiquette rack
                    </button>
                  </div>}

                  <div className="rack-editor-location-grid" style={{ gridTemplateColumns: `repeat(${selectedRack.depths}, minmax(84px, 1fr))` }}>
                    {selectedLocationGrid.map((location) => (
                      <button
                        key={location.code}
                        type="button"
                        disabled={isSubmitting}
                        className={`rack-editor-location-cell rack-editor-location-cell-${location.status.toLowerCase()} ${
                          selectedLocation?.code === location.code ? "selected" : ""
                        }`}
                        onClick={() => chooseLocation(location)}
                      >
                        <strong>{formatLocationPosition(location)}</strong>
                        <span>{formatStatus(location.status)}</span>
                        {location.palletCode ? <small>{location.palletCode}</small> : location.status !== "AVAILABLE" && <small>Sans palette</small>}
                        {location.geometryOverride && <em>Mesure spécifique</em>}
                      </button>
                    ))}
                  </div>

                  {selectedLocation && locationForm && (
                    <form className="rack-editor-location-form" onSubmit={(event) => void handleSaveLocation(event)}>
                      <fieldset className="ui-form-fieldset" disabled={isSubmitting}>
                      <div>
                        <p className="summary-kicker">Emplacement</p>
                        <h3>{selectedLocation.code}</h3>
                        {selectedLocation.status !== selectedLocation.localStatus && <p>État local · {formatStatus(selectedLocation.localStatus)}. {selectedLocation.status === "OCCUPIED"
                          ? `Palette présente · ${selectedLocation.palletCode}` : `Restriction du rack · ${formatStatus(selectedLocation.status)}`}.</p>}
                      </div>
                      <div className="rack-editor-form-grid">
                        <label>
                          Statut
                          <select
                            value={locationForm.status}
                            onChange={(event) => updateLocationForm("status", event.target.value)}
                          >
                            {rackEditableStatuses.map((status) => (
                              <option key={status} value={status}>
                                {formatStatus(status)}
                              </option>
                            ))}
                          </select>
                        </label>
                        <label>
                          Largeur mm
                          <input value={locationForm.widthMm} onChange={(event) => updateLocationForm("widthMm", event.target.value)} />
                        </label>
                        <label>
                          Profondeur mm
                          <input value={locationForm.depthMm} onChange={(event) => updateLocationForm("depthMm", event.target.value)} />
                        </label>
                        <label>
                          Hauteur mm
                          <input value={locationForm.heightMm} onChange={(event) => updateLocationForm("heightMm", event.target.value)} />
                        </label>
                        <label>
                          {selectedLocation.isGroundLevel ? "Capacité au sol kg" : "Poids max kg"}
                          <input value={locationForm.maxWeightKg} onChange={(event) => updateLocationForm("maxWeightKg", event.target.value)} />
                        </label>
                        <label>
                          X mm
                          <input value={locationForm.xMm} onChange={(event) => updateLocationForm("xMm", event.target.value)} />
                        </label>
                        <label>
                          Y mm
                          <input value={locationForm.yMm} onChange={(event) => updateLocationForm("yMm", event.target.value)} />
                        </label>
                        <label>
                          Z mm
                          <input value={locationForm.zMm} onChange={(event) => updateLocationForm("zMm", event.target.value)} />
                        </label>
                      </div>
                      <label className="rack-editor-reason">
                        Motif
                        <textarea
                          value={locationForm.reason}
                          onChange={(event) => updateLocationForm("reason", event.target.value)}
                          rows={3}
                          required
                        />
                      </label>
                      <div className="rack-editor-actions-bar">
                        <button type="submit" className="primary-button" disabled={isSubmitting || locationRefreshRequired}>
                          <Save size={17} aria-hidden="true" />
                          Enregistrer emplacement
                        </button>
                        {locationRefreshRequired && <button type="button" className="secondary-button" disabled={isSubmitting} onClick={() => void handleRefreshLocation()}>Relire les valeurs actuelles</button>}
                        <button type="button" className="secondary-button" disabled={isSubmitting || capabilities?.canPrintLabels !== true} onClick={() => void handlePrintLocationLabel()}>
                          <Printer size={16} aria-hidden="true" />
                          Étiquette emplacement
                        </button>
                      </div>
                      </fieldset>
                    </form>
                  )}
                  {(selectedRack.archivedLocations?.length ?? 0) > 0 && <div className="rack-editor-archives">
                    <h3>Emplacements archivés</h3>
                    <p>Ces cases restent conservées pour leur historique. Une ancienne archive inconnue exige un état constaté et un motif avant restauration.</p>
                    {selectedRack.archivedLocations?.map(location => <ArchiveResolutionForm key={`${location.id}-${location.version}`}
                      location={location} disabled={isSubmitting} onResolve={request => void handleResolveArchive(location, request)} />)}
                  </div>}
                </>
              )}
            </section>
          )}

          {activeTab === "simulation" && (
            <SimulationPanel simulation={simulation} preview={preview} onSimulate={handleSimulation} disabled={isSubmitting || rackRefreshRequired} />
          )}

          {activeTab === "history" && (
            <HistoryPanel entries={auditEntries} selectedRack={selectedRack} onRefresh={handleLoadAudit} disabled={isSubmitting} />
          )}

          {activeTab === "csv" && (
            <CsvPanel
              csvText={csvText}
              downloadable={rackExport === csvText}
              csvResult={csvResult}
              canCommit={canCommitCsv}
              disabled={isSubmitting}
              onChangeCsv={handleChangeCsv}
              onOpen={file => void openCsv(file)}
              onExport={handleExportCsv}
              onDryRun={() => void handleImportCsv(true)}
              onCommit={() => void handleImportCsv(false)}
            />
          )}
          </div>
        </section>

        <aside className="summary-panel rack-editor-preview-panel" aria-label="Aperçu du rack" id={`${panelId}-preview`} tabIndex={-1}>
          {activeTab === "csv" ? (
            <section className="rack-file-guide">
              <p className="summary-kicker">Reprise du plan</p>
              <h3>{csvResult ? "Contrôle du fichier" : "Préparer le fichier"}</h3>
              {csvResult && <strong>{csvResult.summary.rows} racks · {csvResult.rows.reduce((sum, row) => sum + (row.valid ? row.locationCount : 0), 0)} emplacements sur les lignes valides</strong>}
              <ol>
                <li>Exportez les racks pour obtenir le modèle de colonnes.</li>
                <li>Indiquez les dimensions en millimètres et les charges en kilogrammes.</li>
                <li>Vérifiez les lignes à créer, modifier ou restaurer avant de confirmer.</li>
              </ol>
              <p>Les cotes importées demandent une vérification sur place avant rangement.</p>
              <details><summary>Valeurs à utiliser</summary>
                <p><code>FREE</code> pour l’accès direct, <code>SINGLE_SIDE_LIFO</code> pour une file en profondeur à entrée unique.</p>
                <p>Pour le niveau 1, indiquez <code>true</code> s’il est au sol ou <code>false</code> s’il est surélevé.</p>
              </details>
            </section>
          ) : <RackLivePreview form={form} preview={preview} selectedRack={selectedRack} simulation={simulation} />}
          <a className="editor-jump" href={`#${panelId}-editor`}>Revenir à la configuration</a>
        </aside>
      </div>
    </section>
  );

  function updateForm(field: keyof RackFormState, value: string): void {
    setSimulation(null);
    setForm((current) => ({ ...current, [field]: value }));
  }

  function patchForm(updates: Partial<RackFormState>): void {
    setSimulation(null);
    setForm((current) => ({ ...current, ...updates }));
  }

  function updateLocationForm(field: keyof LocationFormState, value: string): void {
    setLocationForm((current) => (current ? { ...current, [field]: value } : current));
  }
}

/** Je propose une déclaration explicite pour les anciennes archives ; le choix prudent commence en maintenance. */
function ArchiveResolutionForm({ location, disabled, onResolve }: { location: RackEditorArchivedLocation; disabled: boolean;
  onResolve: (request: ResolveRackLocationArchiveRequest) => void }): ReactElement {
  const [status, setStatus] = useState<ResolveRackLocationArchiveRequest["localStatus"]>("MAINTENANCE");
  const [reason, setReason] = useState("");
  const origins = { UNKNOWN: "Origine inconnue", RACK_ARCHIVE: "Rack archivé", GEOMETRY_CHANGE: "Gabarit réduit", ADMIN_RESOLVED: "Déclaration supervisée" };
  return <form onSubmit={event => { event.preventDefault(); if (reason.trim()) onResolve({ expectedVersion: location.version, localStatus: status, reason: reason.trim() }); }}>
    <fieldset disabled={disabled}>
      <legend>{location.code}</legend>
      <p>{origins[location.archiveOrigin]} — {location.previousLocalStatus ? `État conservé : ${formatStatus(location.previousLocalStatus)}` : "État antérieur inconnu"}</p>
      {location.archiveOrigin === "UNKNOWN" && <>
        <label>État local constaté<select value={status} onChange={event => setStatus(event.target.value as ResolveRackLocationArchiveRequest["localStatus"])}>
          {(["MAINTENANCE", "BLOCKED", "DISABLED", "AVAILABLE"] as const).map(value => <option key={value} value={value}>{formatStatus(value)}</option>)}
        </select></label>
        <label>Motif de vérification<textarea required maxLength={240} value={reason} onChange={event => setReason(event.target.value)} /></label>
        <button type="submit" className="secondary-button">Déclarer l'état vérifié</button>
      </>}
    </fieldset>
  </form>;
}

function RackForm({
  sites,
  form,
  formMode,
  isSubmitting,
  onSubmit,
  onSimulate,
  onUpdate,
  onPatch,
}: {
  readonly sites: EditorSite[];
  readonly form: RackFormState;
  readonly formMode: RackFormMode;
  readonly isSubmitting: boolean;
  readonly onSubmit: (event: FormEvent<HTMLFormElement>) => Promise<void>;
  readonly onSimulate: () => Promise<void>;
  readonly onUpdate: (field: keyof RackFormState, value: string) => void;
  readonly onPatch: (updates: Partial<RackFormState>) => void;
}): ReactElement {
  return (
    <form className="rack-editor-form" noValidate onSubmit={(event) => void onSubmit(event)}>
      <fieldset className="rack-editor-fieldset rack-editor-quick-fieldset" disabled={isSubmitting}>
        <legend>1. Type et emplacement</legend>
        <div className="rack-editor-kind-grid" aria-label="Type de rack">
          {rackKindOptions.map((option) => (
            <button
              key={option.id}
              type="button"
              className={`rack-editor-kind-card ${form.rackKind === option.id ? "active" : ""}`}
              aria-pressed={form.rackKind === option.id}
              disabled={formMode === "edit" && option.id !== form.rackKind}
              onClick={() => {
                // Réappliquer le réglage de création d'un accès direct ramènerait
                // à tort une travée existante de plusieurs positions à une seule.
                if (option.id !== form.rackKind) onPatch(buildRackKindPatch(option.id, form));
              }}
            >
              {option.id === "DEEP" ? <ArrowRightToLine size={20} aria-hidden="true" /> : <ArrowDownToLine size={20} aria-hidden="true" />}
              <strong>{option.label}</strong>
              <span>{option.description}</span>
            </button>
          ))}
        </div>

        <div className="rack-editor-form-grid rack-editor-fast-grid">
          <label>Site<select value={form.siteCode} disabled={formMode === "edit"} required onChange={(event) => onPatch({ siteCode: event.target.value, zoneCode: "" })}><option value="">Choisir un site</option>{sites.map((site) => <option key={site.id} value={site.code}>{site.code} — {site.name}</option>)}</select></label>
          <label>Zone<select value={form.zoneCode} disabled={formMode === "edit" || !form.siteCode} required onChange={(event) => onUpdate("zoneCode", event.target.value)}><option value="">Choisir une zone</option>{(sites.find((site) => site.code === form.siteCode)?.zones ?? []).map((zone) => <option key={zone.id} value={zone.code}>{zone.code} — {zone.name}</option>)}</select></label>
          <label>
            Allée
            <input
              value={form.aisle}
              disabled={formMode === "edit"}
              onChange={(event) => onUpdate("aisle", event.target.value.toUpperCase())}
              maxLength={12}
              placeholder="A1"
              required
            />
          </label>
          <label>
            Travée
            <input
              type="number"
              min={1}
              max={99}
              value={form.bay}
              disabled={formMode === "edit"}
              onChange={(event) => onUpdate("bay", event.target.value)}
              required
            />
          </label>
          <label>
            Niveaux
            <input
              type="number"
              min={1}
              max={20}
              value={form.levels}
              onChange={(event) => onUpdate("levels", event.target.value)}
              required
            />
          </label>
          <label className="rack-editor-depth-field">
            Profondeur palettes
            <input
              type="number"
              min={1}
              max={30}
              value={form.depths}
              onChange={(event) => onUpdate("depths", event.target.value)}
              required
            />
          </label>
          <CatalogueEntrySelector kind="STORAGE_CATEGORY" label="Catégorie acceptée" value={form.storageCategoryId} selectedLabel={form.storageCategoryLabel} onChange={(value) => onUpdate("storageCategoryId", value)} optional />
          <label className="editor-full">Premier niveau<select value={form.firstLevelOnGround} onChange={(event) => onUpdate("firstLevelOnGround", event.target.value)}><option value="false">Sur lisses (capacité obligatoire)</option><option value="true">Posé au sol</option></select></label>
        </div>
        <p className="editor-hint">Comptez les niveaux de bas en haut. La profondeur indique le nombre de positions par niveau.</p>
      </fieldset>

      <fieldset className="rack-editor-fieldset" disabled={isSubmitting}>
        <legend>2. Accès et charges</legend>
        <div className="rack-editor-form-grid">
          <label>
            Statut
            <select value={form.status} onChange={(event) => onUpdate("status", event.target.value)}>
              {rackEditableStatuses.map((status) => (
                <option key={status} value={status}>
                  {formatStatus(status)}
                </option>
              ))}
            </select>
          </label>
          <label>
            Mode terrain
            <select value={form.accessMode} required onChange={(event) => {
              // La carte de type suit le choix explicite sans remplacer les mesures du rack.
              const accessMode = rackAccessModes.find(mode => mode === event.target.value) ?? "";
              onPatch({ accessMode, rackKind: readRackKindFromAccessMode(accessMode) });
            }}><option value="">Choisir la mécanique réelle</option>
              {rackAccessModes.map((accessMode) => (
                <option key={accessMode} value={accessMode}>
                  {formatAccessMode(accessMode)}
                </option>
              ))}
            </select>
          </label>
          <label>
            Poids max rack kg
            <input
              inputMode="decimal"
              value={form.maxWeightKg}
              onChange={(event) => onUpdate("maxWeightKg", event.target.value)}

            />
          </label>
          <label>
            Hauteur utile mm
            <input
              type="number"
              min={1}
              value={form.locationHeightMm}
              onChange={(event) => onUpdate("locationHeightMm", event.target.value)}
              required
            />
          </label>
          <label>
            Capacité emplacement kg
            <input
              inputMode="decimal"
              value={form.locationMaxWeightKg}
              onChange={(event) => onUpdate("locationMaxWeightKg", event.target.value)}
              required={form.firstLevelOnGround !== "true" || Number(form.levels) > 1}
            />
          </label>
        </div>
      </fieldset>

      <fieldset className="rack-editor-fieldset" disabled={isSubmitting}>
        <legend>3. Mesures et confirmation</legend>
        <div className="rack-editor-form-grid">
          <label>Largeur emplacement mm<input type="number" min={1} value={form.locationWidthMm} onChange={(event) => onUpdate("locationWidthMm", event.target.value)} required /></label>
          <label>Profondeur emplacement mm<input type="number" min={1} value={form.locationDepthMm} onChange={(event) => onUpdate("locationDepthMm", event.target.value)} required /></label>
          <label className="editor-full">Source du relevé<input value={form.measurementSource} maxLength={240} placeholder="Relevé terrain ou document de charge" onChange={(event) => onUpdate("measurementSource", event.target.value)} /></label>
          <label className="editor-full editor-confirm"><input type="checkbox" checked={form.measurementsConfirmed === "true"} onChange={(event) => onUpdate("measurementsConfirmed", String(event.target.checked))} />Je confirme les mesures, capacités, mécanique et exceptions de ce rack.</label>
        </div>
        <p className="editor-hint">Sans confirmation, le rack reste consultable et aucune nouvelle palette ne peut y entrer. Au sol, vous pouvez laisser la capacité vide. Toute limite indiquée s’applique.</p>
      </fieldset>
      <details className="rack-editor-advanced">
        <summary>Implantation 3D et espacement</summary>
        <fieldset className="rack-editor-fieldset" disabled={isSubmitting}>
          <legend>Implantation 3D</legend>
          <div className="rack-editor-form-grid">
            <label>
              X origine mm
              <input type="number" value={form.xOriginMm} onChange={(event) => onUpdate("xOriginMm", event.target.value)} required />
            </label>
            <label>
              Y origine mm
              <input type="number" value={form.yOriginMm} onChange={(event) => onUpdate("yOriginMm", event.target.value)} required />
            </label>
            <label>
              Z origine mm
              <input type="number" value={form.zOriginMm} onChange={(event) => onUpdate("zOriginMm", event.target.value)} required />
            </label>
            <label>
              Pas X mm
              <input type="number" value={form.xStepMm} onChange={(event) => onUpdate("xStepMm", event.target.value)} required />
            </label>
            <label>
              Pas Y mm
              <input type="number" value={form.yStepMm} onChange={(event) => onUpdate("yStepMm", event.target.value)} required />
            </label>
            <label>
              Pas Z mm
              <input type="number" value={form.zStepMm} onChange={(event) => onUpdate("zStepMm", event.target.value)} required />
            </label>
          </div>
        </fieldset>
      </details>

      <label className="rack-editor-reason">
        Motif
        <textarea value={form.reason} onChange={(event) => onUpdate("reason", event.target.value)} rows={3} required={formMode === "edit"} />
      </label>

      <div className="rack-editor-actions-bar">
        <button type="button" className="secondary-button" disabled={isSubmitting} onClick={() => void onSimulate()}>
          <Wand2 size={17} aria-hidden="true" />
          Simuler et vérifier
        </button>
        <button type="submit" className="primary-button" disabled={isSubmitting}>
          {formMode === "create" ? <Plus size={18} aria-hidden="true" /> : <Save size={18} aria-hidden="true" />}
          {formMode === "create" ? "Créer le rack" : "Enregistrer"}
        </button>
      </div>
    </form>
  );
}

function RackLivePreview({
  form,
  preview,
  selectedRack,
  simulation,
}: {
  readonly form: RackFormState;
  readonly preview: ReturnType<typeof buildRackPreview>;
  readonly selectedRack: RackEditorDetails | null;
  readonly simulation: RackSimulationResponse | null;
}): ReactElement {
  const levels = clamp(readIntegerOrFallback(form.levels, 1), 1, 20);
  const depths = clamp(readIntegerOrFallback(form.depths, 1), 1, 30);
  const canvasLocations = useMemo(() => {
    if (simulation?.rackCode === preview.rackCode) {
      return simulation.previewLocations.map((location) =>
        mapRackSimulationLocationToRackMapLocation(location, form, preview),
      );
    }

    return buildRackPreviewMapLocations(form, preview, selectedRack);
  }, [form, preview, selectedRack, simulation]);
  const [selectedLocationId, setSelectedLocationId] = useState<string | null>(null);
  const [selectedRackKey, setSelectedRackKey] = useState<string | null>(null);
  const [isPreviewOpen, setIsPreviewOpen] = useState(false);

  useEffect(() => {
    const firstLocation = canvasLocations[0] ?? null;

    if (!firstLocation) {
      setSelectedLocationId(null);
      setSelectedRackKey(null);
      return;
    }

    setSelectedRackKey((currentRackKey) => {
      if (currentRackKey && canvasLocations.some((location) => getRackKey(location) === currentRackKey)) {
        return currentRackKey;
      }

      return getRackKey(firstLocation);
    });
    setSelectedLocationId((currentLocationId) => {
      if (currentLocationId && canvasLocations.some((location) => location.id === currentLocationId)) {
        return currentLocationId;
      }

      return firstLocation.id;
    });
  }, [canvasLocations]);

  return (
    <div className="rack-editor-live-preview">
      <div>
        <p className="summary-kicker">Aperçu du rack</p>
        <h2>{preview.rackCode || "Votre future travée"}</h2>
        <p className="rack-editor-preview-subtitle">
          {!preview.rackCode ? "Précisez le site, la zone, l’allée et la travée pour obtenir le code du rack."
            : preview.locationCount ? `${levels} ${levels > 1 ? "niveaux" : "niveau"} × ${depths} ${depths > 1 ? "profondeurs" : "profondeur"}`
              : "Indiquez les niveaux et la profondeur pour voir les emplacements."}
        </p>
      </div>
      {!isPreviewOpen && <RackEditorSketch accessMode={form.accessMode}
        firstLevelOnGround={form.firstLevelOnGround === "true"}
        levels={preview.locationCount ? levels : 0} depths={preview.locationCount ? depths : 0} />}

      <button className="secondary-button ui-preview-toggle" type="button" aria-expanded={isPreviewOpen} onClick={() => setIsPreviewOpen(current => !current)}>
        <Box size={17} aria-hidden="true" />
        {isPreviewOpen ? "Masquer l’aperçu 3D" : "Afficher l’aperçu 3D (facultatif)"}
      </button>
      {isPreviewOpen && <div
        className="rack-editor-real-3d-stage"
        aria-label={preview.locationCount ? `Simulation 3D de ${levels} niveaux par ${depths} profondeurs` : "Illustration 3D provisoire"}
      >
        <RackMapCanvas
          locations={canvasLocations}
          selectedLocationId={selectedLocationId}
          selectedRackKey={selectedRackKey}
          onSelectLocation={(locationId, rackKey) => {
            setSelectedLocationId(locationId);
            setSelectedRackKey(rackKey);
          }}
          onSelectRack={(rackKey) => {
            setSelectedRackKey(rackKey);
            setSelectedLocationId(null);
          }}
          onClearSelection={() => {
            setSelectedLocationId(null);
            setSelectedRackKey(null);
          }}
        />
      </div>}

      <dl className="editor-addresses">
        <div>
          <dt>Emplacements</dt>
          <dd>{preview.locationCount || "À définir"}</dd>
        </div>
        {preview.firstLocationCode && <div>
          <dt>{preview.locationCount === 1 ? "Adresse" : "Premier"}</dt>
          <dd>{preview.firstLocationCode}</dd>
        </div>}
        {preview.lastLocationCode && preview.locationCount > 1 && <div>
          <dt>Dernier</dt>
          <dd>{preview.lastLocationCode}</dd>
        </div>}
        {selectedRack && <div>
          <dt>Occupation</dt>
          <dd>{selectedRack.activePalletCount} {selectedRack.activePalletCount > 1 ? "palettes" : "palette"}</dd>
        </div>}
      </dl>

      <p className="rack-editor-preview-warning">
        {isPreviewOpen && (!preview.locationCount || !preview.hasMeasurements)
          ? "Vue indicative. Complétez la grille et les dimensions pour visualiser le gabarit prévu."
          : selectedRack
            ? "L’occupation indique le dernier état enregistré. Les modifications restent provisoires jusqu’à leur validation."
            : "Utilisez la simulation pour vérifier votre configuration avant de créer le rack."}
      </p>

      {selectedRack && (
        <div className="rack-editor-location-preview">
          <strong>Rack sélectionné</strong>
          <ul>
            {selectedRack.locations.slice(0, 8).map((location) => (
              <li key={location.id}>
                <span>{location.code}</span>
                <small>
                  {formatStatus(location.status)}
                  {location.palletCode ? ` - ${location.palletCode}` : ""}
                  {location.geometryOverride ? " · Mesure spécifique" : ""}
                </small>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}

/** Le serveur peut autoriser la création tout en interdisant le rangement.
 * Je sépare ces deux décisions pour éviter une première entrée vouée au refus. */
export function rackSimulationHint(result: Pick<RackSimulationResponse, "canApply" | "issues">): string {
  if (!result.canApply) return "Configuration refusée. Corrigez les points bloquants puis relancez la simulation.";
  if (result.issues.some(issue => issue.code === "RACK_MEASUREMENTS_UNCONFIRMED")) {
    return "Configuration possible. Le rangement reste bloqué. Revenez au formulaire pour confirmer les mesures relevées sur place.";
  }
  return result.issues.some(issue => issue.severity === "warning")
    ? "Configuration possible. Vérifiez les avertissements avant de valider."
    : "Configuration possible. La simulation n’enregistre aucune modification.";
}

/** Je montre le relevé et son heure locale. L'identifiant du compte reste
 * consultable à la demande pour retrouver la preuve dans le journal. */
export function formatAttestation(proof: NonNullable<RackEditorDetails["measurementAttestation"]>): string {
  const date = new Date(proof.attestedAt);
  const moment = Number.isFinite(date.getTime())
    ? ` le ${date.toLocaleString("fr-FR", { dateStyle: "long", timeStyle: "short" })}` : "";
  return `Mesures confirmées${moment} — ${proof.source}. Confirmez à nouveau après toute modification physique.`;
}


function SimulationPanel({
  simulation,
  preview,
  onSimulate,
  disabled,
}: {
  readonly simulation: RackSimulationResponse | null;
  readonly preview: ReturnType<typeof buildRackPreview>;
  readonly onSimulate: () => Promise<void>;
  readonly disabled: boolean;
}): ReactElement {
  return (
    <section className="rack-editor-tab-panel" aria-label="Simulation rack">
      <div className="rack-editor-actions-bar">
        <button type="button" className="secondary-button" disabled={disabled} onClick={() => void onSimulate()}>
          <Wand2 size={16} aria-hidden="true" />
          {simulation ? "Relancer la simulation" : "Lancer la simulation"}
        </button>
      </div>
      {!simulation ? (
        <p className="stock-state">{preview.rackCode ? `Simulation à lancer pour ${preview.rackCode}.` : "Complétez le formulaire avant de lancer une simulation."}</p>
      ) : (
        <>
          <div className={`rack-editor-simulation-state ${simulation.canApply ? "ok" : "blocked"}`}>
            <strong>{simulation.canApply ? "Configuration possible" : "Configuration refusée"}</strong>
            <span>{simulation.rackCode}</span>
            {simulation.rackVersion !== null && <span>Version simulée : {simulation.rackVersion}</span>}
          </div>
          <dl className="rack-editor-impact-grid">
            <div>
              <dt>Créés</dt>
              <dd>{simulation.impact.locationsCreated}</dd>
            </div>
            <div>
              <dt>Modifiés</dt>
              <dd>{simulation.impact.locationsUpdated}</dd>
            </div>
            <div>
              <dt>Archivés</dt>
              <dd>{simulation.impact.locationsArchived}</dd>
            </div>
            <div>
              <dt>Étiquettes annulées</dt>
              <dd>{simulation.impact.labelsCancelled}</dd>
            </div>
          </dl>
          <div className="rack-editor-issue-list">
            {simulation.issues.length === 0 ? (
              <p>Aucune alerte détectée.</p>
            ) : (
              simulation.issues.map((issue) => (
                <article key={`${issue.code}-${issue.message}`} className={`rack-editor-issue-${issue.severity}`}>
                  <strong title={issue.code}>{issue.code === "RACK_MEASUREMENTS_UNCONFIRMED" ? "Mesures à confirmer"
                    : issue.severity === "blocking" ? "Point bloquant" : issue.severity === "warning" ? "À vérifier" : "Information"}</strong>
                  <span>{issue.message}</span>
                </article>
              ))
            )}
          </div>
          <div className="rack-editor-location-preview">
            <strong>Aperçu des emplacements</strong>
            <ul>
              {simulation.previewLocations.slice(0, 10).map((location) => (
                <li key={location.code}>
                  <span>{location.code}</span>
                  <small>
                    {formatStatus(location.status)}
                    {location.palletCode ? ` - ${location.palletCode}` : ""}
                    {location.geometryOverride ? " · Mesure spécifique conservée" : ""}
                  </small>
                </li>
              ))}
            </ul>
          </div>
        </>
      )}
    </section>
  );
}

function HistoryPanel({
  entries,
  selectedRack,
  onRefresh,
  disabled,
}: {
  readonly entries: RackAuditEntry[];
  readonly selectedRack: RackEditorDetails | null;
  readonly onRefresh: () => Promise<void>;
  readonly disabled: boolean;
}): ReactElement {
  return (
    <section className="rack-editor-tab-panel" aria-label="Historique rack">
      <div className="rack-editor-actions-bar">
        <button type="button" className="secondary-button" disabled={!selectedRack || disabled} onClick={() => void onRefresh()}>
          <History size={16} aria-hidden="true" />
          Actualiser historique
        </button>
      </div>
      {!selectedRack ? (
        <p className="stock-state">Sélectionnez un rack pour afficher l'historique.</p>
      ) : entries.length === 0 ? (
        <p className="stock-state">Aucune modification à afficher pour cette travée.</p>
      ) : (
        <ol className="rack-editor-history-list">
          {entries.map((entry) => (
            <li key={entry.id}>
              <strong>{formatAuditEvent(entry.eventType)}</strong>
              <span>{new Date(entry.createdAt).toLocaleString("fr-FR")}</span>
              <small>{formatAuditDetails(entry.details)}</small>
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}

/** Je garde l'aperçu et ses erreurs près du CSV ; seule une confirmation encore liée à cet aperçu active l'application. */
function CsvPanel({
  csvText,
  downloadable,
  csvResult,
  canCommit,
  disabled,
  onChangeCsv,
  onOpen,
  onExport,
  onDryRun,
  onCommit,
}: {
  readonly csvText: string;
  readonly downloadable: boolean;
  readonly csvResult: RackCsvImportResponse | null;
  readonly canCommit: boolean;
  readonly disabled: boolean;
  readonly onChangeCsv: (value: string) => void;
  readonly onOpen: (file?: File) => void;
  readonly onExport: () => Promise<void>;
  readonly onDryRun: () => void;
  readonly onCommit: () => void;
}): ReactElement {
  return (
    <section className="rack-editor-tab-panel" aria-label="Import export CSV">
      <p>Exportez les réglages généraux ou ouvrez un CSV UTF-8. Importez jusqu’à 200 racks à la fois, dans la limite de 250 000 octets. Les mesures particulières des cases figurent dans l’export métier.</p>
      <label className="rack-file">Ouvrir un fichier de racks
        <input type="file" accept=".csv,text/csv" disabled={disabled} onChange={event => {
          const file = event.currentTarget.files?.[0];
          event.currentTarget.value = "";
          onOpen(file);
        }} />
      </label>
      <div className="rack-editor-actions-bar">
        <button type="button" className="secondary-button" disabled={disabled} onClick={() => void onExport()}>
          <FileDown size={16} aria-hidden="true" />
          Exporter CSV
        </button>
        <button type="button" className="secondary-button" disabled={disabled || !downloadable || !csvText.trim()}
          onClick={() => downloadCsv("donj-stock-pro-racks.csv", csvText)}>
          <FileDown size={16} aria-hidden="true" />Télécharger le CSV
        </button>
        <button type="button" className="secondary-button" disabled={disabled || !csvText.trim()} onClick={onDryRun}>
          <FileUp size={16} aria-hidden="true" />
          Vérifier le fichier
        </button>
        <button type="button" className="primary-button" disabled={disabled || !canCommit} onClick={onCommit}>
          <Archive size={16} aria-hidden="true" />
          Appliquer l’import
        </button>
      </div>
      <textarea
        className="rack-editor-csv-textarea"
        aria-label="Contenu du fichier CSV à importer"
        disabled={disabled}
        value={csvText}
        onChange={(event) => onChangeCsv(event.target.value)}
        placeholder="rackCode;siteCode;zoneCode;aisle;bay;firstLevelOnGround;accessMode;storageCategoryId;..."
        rows={12}
      />
      {csvResult && (
        <div className="rack-editor-csv-result">
          <strong>{csvResult.summary.validRows} ligne(s) valide(s), {csvResult.summary.invalidRows} erreur(s)</strong>
          <p>{csvResult.applied ? "Import enregistré" : "Aperçu sans écriture"} · Créations {csvResult.summary.created} · Modifications {csvResult.summary.updated} · Restaurations {csvResult.summary.restored}</p>
          {csvResult.rows.some(row => row.measurementsRequired) && <p>Vérifiez les mesures avant le premier rangement dans les racks signalés.</p>}
          <ul>
            {csvResult.rows.map((row) => (
              <li key={row.rowNumber} className={row.valid ? "ok" : "error"}>
                Ligne {row.rowNumber} · {row.rackCode ?? "rack inconnu"} · {row.action ? ({ create: "Création", update: "Modification", restore: "Restauration" } as const)[row.action] : row.valid ? "Inchangé" : "Erreur"}
                {row.measurementsRequired ? " · Mesures à valider" : ""}{row.automaticCoordinates ? " · Coordonnées proposées" : ""}
                {row.errors.length > 0 ? ` - ${row.errors.join(" ")}` : ""}
              </li>
            ))}
          </ul>
          <button type="button" className="secondary-button"
            onClick={() => downloadCsv("rapport-import-racks.csv", buildRackCsvReport(csvResult))}>Télécharger le rapport complet</button>
        </div>
      )}
    </section>
  );
}

/** Le navigateur écrit le fichier localement. Le marqueur aide le tableur à
 * lire les accents et l'adresse temporaire est libérée après le clic. */
function downloadCsv(name: string, value: string): void {
  const url = URL.createObjectURL(new Blob(["\uFEFF", value.replace(/^\uFEFF/u, "")], { type: "text/csv;charset=utf-8" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** Je livre toutes les lignes du rapport et protège les cellules que le tableur pourrait interpréter comme formules. */
export function buildRackCsvReport(result: RackCsvImportResponse): string {
  const escape = (value: string): string => `"${(/^[=+\-@]/u.test(value.trimStart()) || /^[\t\r\n]/u.test(value) ? `'${value}` : value).replace(/"/gu, '""')}"`;
  return [["ligne", "rack", "valide", "action", "erreurs"], ...result.rows.map(row => [String(row.rowNumber), row.rackCode ?? "", row.valid ? "oui" : "non", row.action ?? "", row.errors.join(" | ")])].map(row => row.map(escape).join(";")).join("\r\n");
}

export function buildCreateRequest(form: RackFormState): CreateRackRequest {
  const accessMode = readExplicitAccessMode(form.accessMode);
  const measurementAttestation = readFormMeasurementAttestation(form);
  return {
    siteCode: form.siteCode,
    firstLevelOnGround: form.firstLevelOnGround === "true",
    zoneCode: form.zoneCode,
    aisle: form.aisle.trim().toUpperCase(),
    bay: readInteger(form.bay),
    status: form.status,
    accessMode,
    ...(measurementAttestation ? { measurementAttestation } : {}),
    storageCategoryId: form.storageCategoryId || null,
    maxWeightKg: form.maxWeightKg.trim() || null,
    levels: readInteger(form.levels),
    depths: readInteger(form.depths),
    locationWidthMm: readInteger(form.locationWidthMm),
    locationDepthMm: readInteger(form.locationDepthMm),
    locationHeightMm: readInteger(form.locationHeightMm),
    locationMaxWeightKg: form.locationMaxWeightKg.trim() || null,
    xOriginMm: readInteger(form.xOriginMm),
    yOriginMm: readInteger(form.yOriginMm),
    zOriginMm: readInteger(form.zOriginMm),
    xStepMm: readInteger(form.xStepMm),
    yStepMm: readInteger(form.yStepMm),
    zStepMm: readInteger(form.zStepMm),
    reason: form.reason.trim() || null,
  };
}

/** Je demande un choix réel de mécanique : une projection vide ne choisit jamais une règle de rangement. */
function readExplicitAccessMode(value: RackAccessModeDto | ""): RackAccessModeDto {
  if (!value) throw new Error("Impossible : choisissez la mécanique réelle du rack.");
  return value;
}

/** La case de confirmation reste décochée à chaque ouverture/copie ; aucune ancienne preuve ne devient nouvelle. */
function readFormMeasurementAttestation(form: RackFormState): { source: string } | undefined {
  if (form.measurementsConfirmed !== "true") return undefined;
  const source = form.measurementSource.trim();
  if (source.length < 3) throw new Error("Impossible : précisez la source du relevé des mesures.");
  return { source };
}

/** Je n'envoie que les champs modifiés : changer la catégorie ou le statut n'est jamais une demande de reconstruction des cases. */
export function buildUpdateRequest(form: RackFormState, rack: RackEditorDetails): UpdateRackRequest {
  const initial = buildFormFromRack(rack);
  const request: UpdateRackRequest = { expectedVersion: rack.version, reason: form.reason.trim() };
  const measurementAttestation = readFormMeasurementAttestation(form);
  if (measurementAttestation) request.measurementAttestation = measurementAttestation;
  if (form.status !== initial.status) request.status = form.status;
  if (form.accessMode !== initial.accessMode) request.accessMode = readExplicitAccessMode(form.accessMode);
  if (form.storageCategoryId !== initial.storageCategoryId) request.storageCategoryId = form.storageCategoryId || null;
  if (form.maxWeightKg.trim() !== initial.maxWeightKg.trim()) request.maxWeightKg = form.maxWeightKg.trim() || null;
  const numericGeometryFields = ["levels", "depths", "locationWidthMm", "locationDepthMm", "locationHeightMm",
    "xOriginMm", "yOriginMm", "zOriginMm", "xStepMm", "yStepMm", "zStepMm"] as const;
  const geometryChanged = numericGeometryFields.some(field => form[field] !== initial[field]) ||
    form.locationMaxWeightKg !== initial.locationMaxWeightKg || form.firstLevelOnGround !== initial.firstLevelOnGround;
  if (!rack.geometryDefaults && geometryChanged) {
    // Une ancienne structure ambiguë exige une définition complète explicite ; aucune valeur n'est tirée d'une case existante.
    if (numericGeometryFields.some(field => !form[field].trim())) throw new Error("Impossible : complétez la configuration géométrique du rack avant de régénérer ses emplacements.");
    for (const field of numericGeometryFields) request[field] = readInteger(form[field]);
    request.locationMaxWeightKg = form.locationMaxWeightKg.trim() || null;
  } else {
    for (const field of numericGeometryFields) if (form[field] !== initial[field]) request[field] = readInteger(form[field]);
    if (form.locationMaxWeightKg !== initial.locationMaxWeightKg) request.locationMaxWeightKg = form.locationMaxWeightKg.trim() || null;
  }
  if (form.firstLevelOnGround !== initial.firstLevelOnGround) request.firstLevelOnGround = form.firstLevelOnGround === "true";
  return request;
}

function buildLocationUpdateRequest(
  form: LocationFormState,
  location: RackEditorLocationSummary,
 ): UpdateRackLocationRequest {
  const initial = buildLocationForm(location);
  const request: UpdateRackLocationRequest = { expectedVersion: location.version, reason: form.reason.trim() };
  if (form.status !== initial.status) request.status = form.status;
  for (const field of ["widthMm", "depthMm", "heightMm", "xMm", "yMm", "zMm"] as const) {
    if (form[field].trim() !== initial[field].trim()) request[field] = readNullableInteger(form[field]);
  }
  if (form.maxWeightKg.trim() !== initial.maxWeightKg.trim()) request.maxWeightKg = form.maxWeightKg.trim() || null;
  return request;
}

/** Je lis les paramètres canoniques du rack et garde des champs vides lorsque l'administrateur doit encore les définir. */
export function buildFormFromRack(rack: RackEditorDetails): RackFormState {
  const geometry = rack.geometryDefaults;

  return {
    siteCode: rack.siteCode,
    firstLevelOnGround: String(rack.firstLevelOnGround),
    storageCategoryLabel: rack.storageCategoryLabel ?? "",
    zoneCode: rack.zoneCode,
    rackKind: readRackKindFromAccessMode(rack.accessMode),
    aisle: rack.aisle,
    bay: String(rack.bay),
    status: rack.status,
    accessMode: rack.accessMode,
    storageCategoryId: rack.storageCategoryId ?? "",
    maxWeightKg: rack.maxWeightKg ?? "",
    levels: String(Math.max(rack.levels, 1)),
    depths: String(Math.max(rack.depths, 1)),
    locationWidthMm: String(geometry?.locationWidthMm ?? ""),
    locationDepthMm: String(geometry?.locationDepthMm ?? ""),
    locationHeightMm: String(geometry?.locationHeightMm ?? ""),
    locationMaxWeightKg: geometry?.locationMaxWeightKg ?? "",
    xOriginMm: String(geometry?.xOriginMm ?? ""),
    yOriginMm: String(geometry?.yOriginMm ?? ""),
    zOriginMm: String(geometry?.zOriginMm ?? ""),
    xStepMm: String(geometry?.xStepMm ?? ""),
    yStepMm: String(geometry?.yStepMm ?? ""),
    zStepMm: String(geometry?.zStepMm ?? ""),
    measurementSource: "",
    measurementsConfirmed: "false",
    reason: "Modification rack",
  };
}

function buildLocationForm(location: RackEditorLocationSummary): LocationFormState {
  return {
    status: location.localStatus === "OCCUPIED" ? "BLOCKED" : location.localStatus,
    widthMm: String(location.widthMm ?? ""),
    depthMm: String(location.depthMm ?? ""),
    heightMm: String(location.heightMm ?? ""),
    maxWeightKg: location.maxWeightKg ?? "",
    xMm: String(location.xMm ?? ""),
    yMm: String(location.yMm ?? ""),
    zMm: String(location.zMm ?? ""),
    reason: location.overrideReason ?? "Modification emplacement rack",
  };
}

function formatLocationPosition(location: Pick<RackEditorLocationSummary, "level" | "depth" | "isGroundLevel">): string {
  const levelLabel = location.isGroundLevel ? "Sol" : `N${location.level}`;

  return `${levelLabel} P${formatTwoDigits(location.depth)}`;
}

function buildRackKindPatch(kind: RackKind, form: RackFormState): Partial<RackFormState> {
  if (kind === "SIDE") {
    return {
      rackKind: "SIDE",
      accessMode: "FREE",
      depths: "1",
      xStepMm: form.xStepMm === "0" ? "1400" : form.xStepMm,
      yStepMm: "0",
    };
  }

  return {
    rackKind: "DEEP",
    accessMode: "SINGLE_SIDE_LIFO",
    depths: form.depths,
    xStepMm: "0",
    yStepMm: form.yStepMm === "0" ? "1300" : form.yStepMm,
  };
}

/** Le nombre d'adresses P ne distingue pas un accès direct d'une file LIFO. */
function readRackKindFromAccessMode(accessMode: RackAccessModeDto | ""): RackKind {
  return accessMode === "SINGLE_SIDE_LIFO" ? "DEEP" : accessMode === "FREE" ? "SIDE" : "";
}

/** Je prépare seulement les libellés d'aperçu ; ils ne remplacent jamais l'adresse ou la géométrie persistée. */
export function buildRackPreview(form: RackFormState): {
  rackCode: string;
  zoneCode: RackZoneCodeDto;
  rackKindLabel: string;
  locationCount: number;
  hasMeasurements: boolean;
  firstLocationCode: string;
  lastLocationCode: string;
} {
  // Les valeurs de secours du dessin 3D n'annoncent jamais une adresse
  // ou un nombre de places avant la saisie des informations nécessaires.
  const bay = readIntegerOrFallback(form.bay, 0);
  const levels = readIntegerOrFallback(form.levels, 0);
  const depths = readIntegerOrFallback(form.depths, 0);
  const zoneCode = normalizeRackZoneCode(form.zoneCode);
  const rackCode = form.siteCode && zoneCode && form.aisle.trim() && bay > 0 && bay <= 99
    ? `${form.siteCode}-${zoneCode}-${form.aisle.trim().toUpperCase()}-${formatTwoDigits(bay)}` : "";
  const locationCount = levels <= 20 && depths <= 30 ? levels * depths : 0;

  return {
    rackCode,
    zoneCode,
    rackKindLabel: formatRackKind(form.rackKind),
    hasMeasurements: [form.locationWidthMm, form.locationDepthMm, form.locationHeightMm].every(value => readIntegerOrFallback(value, 0) > 0),
    locationCount,
    firstLocationCode: rackCode && locationCount ? `${rackCode}-N1-P01` : "",
    lastLocationCode: rackCode && locationCount ? `${rackCode}-N${levels}-P${formatTwoDigits(depths)}` : "",
  };
}

export function buildRackPreviewMapLocations(
  form: RackFormState,
  preview: ReturnType<typeof buildRackPreview>,
  selectedRack: RackEditorDetails | null,
): RackMapLocation[] {
  // Une structure historique sans défaut connu reste affichée telle quelle jusqu'à sa configuration explicite.
  if (selectedRack && !selectedRack.geometryDefaults) {
    return selectedRack.locations.map(location => mapRackSimulationLocationToRackMapLocation(location, form, preview));
  }
  const bay = readIntegerOrFallback(form.bay, 1);
  const levels = clamp(readIntegerOrFallback(form.levels, 1), 1, 20);
  const depths = clamp(readIntegerOrFallback(form.depths, 1), 1, 30);
  const geometry = {
    xOriginMm: readCoordinateOrFallback(form.xOriginMm, 0),
    yOriginMm: readCoordinateOrFallback(form.yOriginMm, 0),
    zOriginMm: readCoordinateOrFallback(form.zOriginMm, 0),
    xStepMm: readCoordinateOrFallback(form.xStepMm, 0),
    yStepMm: readCoordinateOrFallback(form.yStepMm, 1300),
    zStepMm: readCoordinateOrFallback(form.zStepMm, 1800),
  };
  const widthMm = readIntegerOrFallback(form.locationWidthMm, 1200);
  const depthMm = readIntegerOrFallback(form.locationDepthMm, 1200);
  const heightMm = readIntegerOrFallback(form.locationHeightMm, 1600);
  const existingByCode = new Map((selectedRack?.locations ?? []).map((location) => [location.code, location]));
  const locations: RackMapLocation[] = [];

  for (let level = 1; level <= levels; level += 1) {
    for (let depth = 1; depth <= depths; depth += 1) {
      const code = `${preview.rackCode}-N${level}-P${formatTwoDigits(depth)}`;
      const existing = existingByCode.get(code);
      const coordinates = calculateRackLocationCoordinates(geometry, level, depth);
      const preserveOverride = existing?.geometryOverride === true;

      locations.push({
        id: existing?.id ?? `preview-${code}`,
        code,
        status: existing?.status ?? "AVAILABLE",
        siteCode: form.siteCode,
        zoneCode: preview.zoneCode,
        aisle: form.aisle.trim().toUpperCase() || "A",
        bay,
        level,
        depth,
        isGroundLevel: form.firstLevelOnGround === "true" && level === 1,
        rackAccessMode: form.accessMode || "FREE",
        rackStatus: form.status,
        storageCategoryId: form.storageCategoryId || null,
        storageCategoryLabel: form.storageCategoryLabel || null,
        widthMm: preserveOverride ? existing.widthMm : widthMm,
        depthMm: preserveOverride ? existing.depthMm : depthMm,
        heightMm: preserveOverride ? existing.heightMm : heightMm,
        maxWeightKg: preserveOverride
          ? existing.maxWeightKg
          : form.locationMaxWeightKg.trim() || null,
        xMm: preserveOverride ? existing.xMm : coordinates.xMm,
        yMm: preserveOverride ? existing.yMm : coordinates.yMm,
        zMm: preserveOverride ? existing.zMm : coordinates.zMm,
        zReference: existing?.zReference ?? (isLocalStockDemo() ? "CENTER" : "BASE"),
        pallet: existing?.palletCode ? buildRackPreviewPallet(existing.palletCode, form.storageCategoryId) : null,
        isAccessible: true,
        blockedByPalletCodes: [],
      });
    }
  }

  return locations;
}

function mapRackSimulationLocationToRackMapLocation(
  location: RackEditorLocationSummary,
  form: RackFormState,
  preview: ReturnType<typeof buildRackPreview>,
): RackMapLocation {
  return {
    id: location.id,
    code: location.code,
    status: location.status,
    siteCode: form.siteCode,
    zoneCode: preview.zoneCode,
    aisle: form.aisle.trim().toUpperCase() || "A",
    bay: readIntegerOrFallback(form.bay, 1),
    level: location.level,
    depth: location.depth,
    isGroundLevel: location.isGroundLevel,
    rackAccessMode: form.accessMode || "FREE",
    rackStatus: form.status,
    storageCategoryId: form.storageCategoryId || null,
        storageCategoryLabel: form.storageCategoryLabel || null,
    widthMm: location.widthMm,
    depthMm: location.depthMm,
    heightMm: location.heightMm,
    maxWeightKg: location.maxWeightKg,
    xMm: location.xMm,
    yMm: location.yMm,
    zMm: location.zMm,
    zReference: location.zReference ?? "BASE",
    pallet: location.palletCode ? buildRackPreviewPallet(location.palletCode, form.storageCategoryId) : null,
    isAccessible: true,
    blockedByPalletCodes: [],
  };
}

function buildRackPreviewPallet(
  palletCode: string,
  storageCategoryId: string,
): NonNullable<RackMapLocation["pallet"]> {
  return {
    id: `preview-${palletCode}`,
    code: palletCode,
    status: "IN_STOCK",
    productReference: null,
    productName: null,
    productId: null,
    familyId: null, familyLabel: null, formatId: null, formatLabel: null,
    storageCategoryId: storageCategoryId || null, storageCategoryLabel: null,
    palletSupportId: "", palletSupportLabel: "",
    palletCharacteristics: [],
    batchLotNumber: null,
    dlc: null,
    grossWeightKg: null,
    heightMm: null,
    netWeightKg: null,
    items: [],
    isMixed: false,
  };
}

function buildLocationGrid(rack: RackEditorDetails | null): RackEditorLocationSummary[] {
  if (!rack) {
    return [];
  }

  return [...rack.locations].sort((left, right) => left.level - right.level || left.depth - right.depth);
}

/** Je décale une copie depuis les dimensions générales connues, sans recopier une exception ni inventer une configuration historique. */
export function estimateRackDuplicationPitchMm(rack: RackEditorDetails): number {
  const geometry = rack.geometryDefaults;
  if (!geometry) throw new Error("Impossible : définissez la configuration géométrique du rack avant sa duplication.");
  const rackWidth = Math.abs(geometry.xStepMm) * (geometry.depths - 1) + geometry.locationWidthMm;
  const safetyGapMm = 200;

  return Math.max(Math.ceil(rackWidth + safetyGapMm), 1400);
}

function findNextBay(racks: readonly RackEditorSummary[], aisle: string, currentBay: number): number {
  const usedBays = new Set(racks.filter((rack) => rack.aisle === aisle && !rack.archivedAt).map((rack) => rack.bay));

  for (let bay = currentBay + 1; bay <= 99; bay += 1) {
    if (!usedBays.has(bay)) {
      return bay;
    }
  }

  return currentBay;
}

function buildRange(max: number): number[] {
  return Array.from({ length: Math.max(max, 0) }, (_, index) => index + 1);
}

function clamp(value: number, minimum: number, maximum: number): number {
  return Math.min(Math.max(value, minimum), maximum);
}

function readInteger(value: string): number {
  const numericValue = Number(value);

  if (!value.trim() || !Number.isSafeInteger(numericValue)) {
    throw new Error("Impossible : les valeurs numériques du rack sont invalides.");
  }

  return numericValue;
}

function readNullableInteger(value: string): number | null {
  if (!value.trim()) {
    return null;
  }

  return readInteger(value);
}

function readIntegerOrFallback(value: string, fallback: number): number {
  const numericValue = Number(value);

  if (!Number.isInteger(numericValue) || numericValue < 1) {
    return fallback;
  }

  return numericValue;
}

/** Les coordonnées et pas peuvent être nuls ou négatifs : je ne les remplace pas par un pas positif de secours. */
function readCoordinateOrFallback(value: string, fallback: number): number {
  return value.trim() && Number.isSafeInteger(Number(value)) ? Number(value) : fallback;
}

function formatTwoDigits(value: number): string {
  return value.toString().padStart(2, "0");
}

function formatStatus(status: StorageLocationStatusDto): string {
  const labels: Record<StorageLocationStatusDto, string> = {
    AVAILABLE: "Disponible",
    OCCUPIED: "Occupé",
    RESERVED: "Réservé",
    BLOCKED: "Bloqué",
    MAINTENANCE: "Maintenance",
    DISABLED: "Désactivé",
  };

  return labels[status];
}

function normalizeRackZoneCode(value: string): string { return value.trim().toUpperCase(); }

function formatRackKind(kind: RackKind): string {
  return kind === "DEEP" ? "Rack en profondeur" : kind === "SIDE" ? "Accès direct" : "";
}

function formatAccessMode(accessMode: RackAccessModeDto): string {
  const labels: Record<RackAccessModeDto, string> = {
    SINGLE_SIDE_LIFO: "Profondeur",
    DOUBLE_SIDE: "Double face",
    DRIVE_IN: "Drive-in",
    PUSH_BACK: "Push-back",
    FREE: "Libre",
  };

  return labels[accessMode];
}

function formatAuditEvent(eventType: string): string {
  const labels: Record<string, string> = {
    RACK_CREATED: "Création du rack",
    RACK_UPDATED: "Modification rack",
    RACK_ARCHIVED: "Archivage rack",
    RACK_RESTORED: "Restauration rack",
    RACK_LOCATION_UPDATED: "Modification emplacement",
    RACK_IMPORT_COMMITTED: "Import CSV",
    LABEL_PRINT_CANCELLED: "Étiquette annulée",
  };

  return labels[eventType] ?? eventType;
}

function formatAuditDetails(details: Record<string, unknown>): string {
  const reason = typeof details.reason === "string" ? details.reason : null;
  const source = typeof details.source === "string" ? details.source : null;

  return [reason, source].filter(Boolean).join(" - ") || "Audit sans motif detaille.";
}

function readErrorMessage(error: unknown, fallback: string): string {
  return error instanceof Error ? error.message : fallback;
}
