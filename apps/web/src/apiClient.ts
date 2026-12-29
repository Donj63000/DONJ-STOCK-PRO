/**
 * Commentaire pedagogique :
 * Ce fichier concerne l interface utilisateur React utilisee sur PC et mobile.
 * Le fichier garde une responsabilite limitee pour que le projet reste maintenable.
 * Je commente ce code pour rendre l intention lisible et eviter les modifications futures dangereuses.
 * Les commentaires expliquent l intention metier sans changer le comportement du code.
 */
import type {
  AbortPalletExitMissionRequest,
  AuthSessionResponse,
  CalculatePalletExitRequest,
  CalculatePalletExitResponse,
  ArchiveRackRequest,
  ArchivePalletCharacteristicRequest,
  ConfirmPalletExitRequest,
  ConfirmPalletExitResponse,
  ConfirmLabelPrintJobBatchRequest,
  ConfirmLabelPrintJobRequest,
  CorrectPalletRequest,
  CorrectPalletResponse,
  CreatePalletExitMissionRequest,
  CreatePalletExitMissionResponse,
  CreatePalletRequest,
  CreatePalletResponse,
  CreatePalletCharacteristicRequest,
  CreateLabelPrintJobRequest,
  CreateRackRequest,
  CreateLocationLabelPrintBatchRequest,
  CreateLocationLabelPrintJobRequest,
  DatabaseHealthResponse,
  HealthResponse,
  LabelPrintBatchResponse,
  LabelPrintJobBatchConfirmationResponse,
  LabelPrintJobHistoryResponse,
  LabelPrintJobResponse,
  ListRacksQuery,
  ListRacksResponse,
  ListPalletExitMissionsResponse,
  ListPalletExitMissionsQuery,
  ListPalletCharacteristicsQuery,
  ListPalletCharacteristicsResponse,
  ListPalletsQuery,
  ListPalletsResponse,
  LoginRequest,
  MovePalletRequest,
  MovePalletResponse,
  PalletCharacteristicMutationResponse,
  MovePalletSuggestionRequest,
  MovePalletSuggestionResponse,
  PalletExitMissionDetails,
  PalletExitMissionMutationResponse,
  PalletExitMissionRestackSuggestionResponse,
  RecoverPalletExitMissionRestackRequest,
  PutawaySuggestionRequest,
  PutawaySuggestionResponse,
  RackMapResponse,
  RackEditorDetails,
  ResolveRackLocationArchiveRequest,
  RackAuditResponse,
  RackCsvImportRequest,
  RackCsvImportResponse,
  RackMutationResponse,
  RackMapQueryDto,
  RackSimulationResponse,
  RejectPalletExitMissionLocationRequest,
  RemovePalletExitMissionPalletRequest,
  RestackPalletExitMissionPalletRequest,
  RestoreRackRequest,
  RestorePalletCharacteristicRequest,
  ScanResolveRequest,
  ScanResolveResponse,
  ShipPalletExitMissionTargetRequest,
  StartPalletExitMissionRequest,
  StockPalletDetails,
  UpdatePalletCharacteristicRequest,
  UpdateRackLocationRequest,
  UpdateRackRequest,
} from "@rack-stock-pro/contracts";
import { clearStockViewContexts } from "./stockViewContext";

const localApiBaseUrl = "http://127.0.0.1:3000";
const apiBaseUrl = readApiBaseUrl();
const apiTimeoutMs = readApiTimeoutMs();
const apiUnavailableMessage =
  "Connexion au serveur interrompue. Vérifiez le réseau et le résultat de la dernière opération avant de réessayer.";
const csrfCookieName = "rsp_csrf";
const safeHttpMethods = new Set(["GET", "HEAD", "OPTIONS"]);
let sessionCsrfToken: string | null = null;
let sessionGeneration = 0;

/** Je vide le jeton en mémoire dès que le poste se verrouille ; une réponse ancienne ne doit pas le rétablir. */
export function clearSessionCredentials(): void {
  clearStockViewContexts();
  sessionGeneration += 1;
  sessionCsrfToken = null;
}

/** Je garde le jeton de session en mémoire, y compris quand le cookie appartient à un autre hôte API. */
async function readSessionResponse(response: Response, generation: number): Promise<AuthSessionResponse> {
  const session = (await response.json()) as AuthSessionResponse;
  if (generation === sessionGeneration) {
    sessionCsrfToken = typeof session.csrfToken === "string" ? session.csrfToken : null;
  }
  return session;
}

interface ApiErrorPayload {
  creationRejectedKey?: string;
  code?: string;
  error?: string;
  message?: string;
}

interface RawApiErrorPayload {
  creationRejectedKey?: string;
  code?: string;
  error?: string;
  message?: string | string[];
}

export class ApiClientError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code: string | null,
    readonly creationRejectedKey?: string,
  ) {
    super(message);
    this.name = "ApiClientError";
  }
}

interface ImportMetaEnvSubset {
  readonly DEV?: boolean;
  readonly MODE?: string;
  readonly VITE_API_BASE_URL?: string;
  readonly VITE_API_TIMEOUT_MS?: string;
  readonly VITE_DESKTOP_MODE?: string;
  readonly VITE_ENABLE_DETAILED_HEALTH?: string;
  readonly VITE_DEMO_PREFILL?: string;
}

export async function login(request: LoginRequest): Promise<AuthSessionResponse> {
  const generation = ++sessionGeneration;
  const response = await fetchApi(`${apiBaseUrl}/auth/login`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-RackPro-Login": "1",
    },
    body: JSON.stringify(request),
  });

  if (!response.ok) {
    throw await createApiClientError(response, "Impossible : la connexion a echoue.");
  }

  return readSessionResponse(response, generation);
}

/**
 * Je demande au conteneur DonJDevRackPro.exe une session locale normale, sans envoyer de mot de passe.
 * Le secret n'est pas dans ce bundle : Electron l'ajoute au dernier moment sur cette seule requete.
 */
export async function createDesktopSession(): Promise<AuthSessionResponse> {
  const generation = ++sessionGeneration;
  const response = await fetchApi(`${apiBaseUrl}/auth/desktop-session`, {
    method: "POST",
  });

  if (!response.ok) {
    throw await createApiClientError(response, "Impossible d’ouvrir la session locale de DONJ STOCK PRO.");
  }

  return readSessionResponse(response, generation);
}

export function isDesktopMode(): boolean {
  const value = (import.meta.env as unknown as ImportMetaEnvSubset).VITE_DESKTOP_MODE?.trim().toLowerCase();

  return value === "1" || value === "true" || value === "yes" || value === "on";
}

export async function getCurrentSession(): Promise<AuthSessionResponse> {
  const generation = sessionGeneration;
  const response = await fetchApi(`${apiBaseUrl}/auth/session`);

  if (!response.ok) {
    throw await createApiClientError(response, "Impossible : la session n'a pas pu etre controlee.");
  }

  return readSessionResponse(response, generation);
}

export async function logout(): Promise<void> {
  const response = await fetchApi(`${apiBaseUrl}/auth/logout`, {
    method: "POST",
  });

  if (!response.ok) {
    throw await createApiClientError(response, "Impossible : la deconnexion a echoue.");
  }
  clearSessionCredentials();
}

export async function getHealth(): Promise<HealthResponse> {
  const response = await fetchApi(`${apiBaseUrl}/health`);

  if (!response.ok) {
    const payload = await readErrorPayload(response);
    throw new Error(payload.message ?? "Impossible : l'etat de l'API n'a pas pu etre controle.");
  }

  return (await response.json()) as HealthResponse;
}

export async function getDatabaseHealth(): Promise<DatabaseHealthResponse> {
  const response = await fetchApi(`${apiBaseUrl}/health/db`);

  if (!response.ok) {
    const payload = await readErrorPayload(response);
    throw new Error(payload.message ?? "Impossible : l'etat PostgreSQL n'a pas pu etre controle.");
  }

  return (await response.json()) as DatabaseHealthResponse;
}

export function isDetailedHealthEnabled(): boolean {
  const env = import.meta.env as unknown as ImportMetaEnvSubset;
  const value = env.VITE_ENABLE_DETAILED_HEALTH?.trim().toLowerCase();

  return value === "1" || value === "true" || value === "yes" || value === "on";
}

export async function createPallet(request: CreatePalletRequest): Promise<CreatePalletResponse> {
  const response = await fetchApi(`${apiBaseUrl}/pallets`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
    },
    body: JSON.stringify(request),
  });

  if (!response.ok) {
    throw await createApiClientError(response, "Impossible : la palette n'a pas pu etre ajoutee.");
  }

  return (await response.json()) as CreatePalletResponse;
}

export async function suggestPutawayLocations(
  request: PutawaySuggestionRequest,
): Promise<PutawaySuggestionResponse> {
  const response = await fetchApi(`${apiBaseUrl}/pallets/putaway-suggestions`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
    },
    body: JSON.stringify(request),
  });

  if (!response.ok) {
    const payload = await readErrorPayload(response);
    throw new Error(payload.message ?? "Impossible : aucune proposition de rangement n'a pu etre calculee.");
  }

  return (await response.json()) as PutawaySuggestionResponse;
}

export async function listPallets(query: ListPalletsQuery): Promise<ListPalletsResponse> {
  const url = buildApiUrl("/pallets");

  appendQueryParam(url, "siteId", query.siteId);
  appendQueryParam(url, "zoneId", query.zoneId);
  appendQueryParam(url, "scopeMode", query.scopeMode);

  appendQueryParam(url, "q", query.q);
  appendQueryParam(url, "status", query.status);
  appendQueryParam(url, "productId", query.productId);
  appendQueryParam(url, "familyId", query.familyId);
  appendQueryParam(url, "formatId", query.formatId);
  appendQueryParam(url, "storageCategoryId", query.storageCategoryId);
  appendQueryParam(url, "palletSupportId", query.palletSupportId);
  appendQueryArrayParam(url, "palletCharacteristicIds", query.palletCharacteristicIds);
  appendQueryParam(url, "lotNumber", query.lotNumber);
  appendQueryParam(url, "dlcFrom", query.dlcFrom);
  appendQueryParam(url, "dlcTo", query.dlcTo);
  appendQueryParam(url, "grossWeightMinKg", query.grossWeightMinKg);
  appendQueryParam(url, "grossWeightMaxKg", query.grossWeightMaxKg);
  appendQueryParam(url, "netWeightMinKg", query.netWeightMinKg);
  appendQueryParam(url, "netWeightMaxKg", query.netWeightMaxKg);
  appendQueryParam(url, "heightMinMm", query.heightMinMm);
  appendQueryParam(url, "heightMaxMm", query.heightMaxMm);
  appendQueryParam(url, "isMixed", query.isMixed);
  appendQueryParam(url, "aisle", query.aisle);
  appendQueryParam(url, "page", query.page);
  appendQueryParam(url, "pageSize", query.pageSize);

  const response = await fetchApi(url.toString());

  if (!response.ok) {
    const payload = await readErrorPayload(response);
    throw new Error(payload.message ?? "Impossible : le stock n'a pas pu etre consulte.");
  }

  return (await response.json()) as ListPalletsResponse;
}

export async function listPalletCharacteristics(
  query: ListPalletCharacteristicsQuery = {},
): Promise<ListPalletCharacteristicsResponse> {
  const url = buildApiUrl("/pallet-characteristics");

  appendQueryParam(url, "q", query.q);
  appendQueryParam(url, "includeArchived", query.includeArchived === true ? "true" : undefined);

  const response = await fetchApi(url.toString());

  if (!response.ok) {
    const payload = await readErrorPayload(response);
    throw new Error(payload.message ?? "Impossible : les caracteristiques n'ont pas pu etre consultees.");
  }

  return (await response.json()) as ListPalletCharacteristicsResponse;
}

export async function createPalletCharacteristic(
  request: CreatePalletCharacteristicRequest,
): Promise<PalletCharacteristicMutationResponse> {
  const response = await fetchApi(`${apiBaseUrl}/pallet-characteristics`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
    },
    body: JSON.stringify(request),
  });

  if (!response.ok) {
    const payload = await readErrorPayload(response);
    throw new Error(payload.message ?? "Impossible : la caracteristique n'a pas pu etre creee.");
  }

  return (await response.json()) as PalletCharacteristicMutationResponse;
}

export async function updatePalletCharacteristic(
  id: string,
  request: UpdatePalletCharacteristicRequest,
): Promise<PalletCharacteristicMutationResponse> {
  const response = await fetchApi(`${apiBaseUrl}/pallet-characteristics/${encodeURIComponent(id)}`, {
    method: "PATCH",
    headers: {
      "Content-Type": "application/json",
    },
    body: JSON.stringify(request),
  });

  if (!response.ok) {
    const payload = await readErrorPayload(response);
    throw new Error(payload.message ?? "Impossible : la caracteristique n'a pas pu etre modifiee.");
  }

  return (await response.json()) as PalletCharacteristicMutationResponse;
}

export async function archivePalletCharacteristic(
  id: string,
  request: ArchivePalletCharacteristicRequest,
): Promise<PalletCharacteristicMutationResponse> {
  const response = await fetchApi(`${apiBaseUrl}/pallet-characteristics/${encodeURIComponent(id)}`, {
    method: "DELETE",
    headers: {
      "Content-Type": "application/json",
    },
    body: JSON.stringify(request),
  });

  if (!response.ok) {
    const payload = await readErrorPayload(response);
    throw new Error(payload.message ?? "Impossible : la caracteristique n'a pas pu etre archivee.");
  }

  return (await response.json()) as PalletCharacteristicMutationResponse;
}

export async function restorePalletCharacteristic(
  id: string,
  request: RestorePalletCharacteristicRequest = {},
): Promise<PalletCharacteristicMutationResponse> {
  const response = await fetchApi(`${apiBaseUrl}/pallet-characteristics/${encodeURIComponent(id)}/restore`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
    },
    body: JSON.stringify(request),
  });

  if (!response.ok) {
    const payload = await readErrorPayload(response);
    throw new Error(payload.message ?? "Impossible : la caracteristique n'a pas pu etre restauree.");
  }

  return (await response.json()) as PalletCharacteristicMutationResponse;
}

export async function getPalletDetails(code: string): Promise<StockPalletDetails> {
  const response = await fetchApi(`${apiBaseUrl}/pallets/${encodeURIComponent(code)}`);

  if (!response.ok) {
    const payload = await readErrorPayload(response);
    throw new Error(payload.message ?? "Impossible : la palette n'a pas pu etre chargee.");
  }

  return (await response.json()) as StockPalletDetails;
}

export async function correctPallet(code: string, request: CorrectPalletRequest): Promise<CorrectPalletResponse> {
  const response = await fetchApi(`${apiBaseUrl}/pallets/${encodeURIComponent(code)}/corrections`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
    },
    body: JSON.stringify(request),
  });

  if (!response.ok) {
    const payload = await readErrorPayload(response);
    throw new Error(payload.message ?? "Impossible : la correction de palette a echoue.");
  }

  return (await response.json()) as CorrectPalletResponse;
}

export async function calculatePalletExit(
  request: CalculatePalletExitRequest,
): Promise<CalculatePalletExitResponse> {
  // La préparation conserve une preuve serveur ; une simple consultation GET ne peut pas autoriser la sortie.
  const response = await fetchApi(buildApiUrl("/pallets/exit-proposals").toString(), {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(request),
  });

  if (!response.ok) {
    const payload = await readErrorPayload(response);
    throw new Error(payload.message ?? "Impossible : le calcul de sortie palette a echoue.");
  }

  return (await response.json()) as CalculatePalletExitResponse;
}

/** Je retrouve une réception après une réponse perdue, sans créer une nouvelle palette. */
export async function getPalletCreationResult(idempotencyKey: string): Promise<CreatePalletResponse | null> {
  const response = await fetchApi(buildApiUrl(`/pallets/creation-intents/${encodeURIComponent(idempotencyKey)}`).toString());
  if (!response.ok) throw await createApiClientError(response, "Impossible : la récupération de réception a échoué.");
  return (await response.json()) as CreatePalletResponse | null;
}

export async function confirmPalletExit(
  request: ConfirmPalletExitRequest,
): Promise<ConfirmPalletExitResponse> {
  const response = await fetchApi(buildApiUrl("/pallets/exit-calculation/confirm").toString(), {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
    },
    body: JSON.stringify(request),
  });

  if (!response.ok) {
    const payload = await readErrorPayload(response);
    throw new Error(payload.message ?? "Impossible : la validation de sortie stock a echoue.");
  }

  return (await response.json()) as ConfirmPalletExitResponse;
}

export async function createPalletExitMission(
  request: CreatePalletExitMissionRequest,
): Promise<CreatePalletExitMissionResponse> {
  const response = await fetchApi(buildApiUrl("/pallet-exit-missions").toString(), {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
    },
    body: JSON.stringify(request),
  });

  if (!response.ok) {
    throw await createApiClientError(response, "Impossible : la mission sortie palette n'a pas pu etre creee.");
  }

  return (await response.json()) as CreatePalletExitMissionResponse;
}

export async function listPalletExitMissions(query: ListPalletExitMissionsQuery = {}): Promise<ListPalletExitMissionsResponse> {
  const url = buildApiUrl("/pallet-exit-missions");
  for (const [key, value] of Object.entries(query)) if (value !== undefined) url.searchParams.set(key, String(value));
  const response = await fetchApi(url.toString());

  if (!response.ok) {
    throw await createApiClientError(response, "Impossible : les missions sortie palette n'ont pas pu etre consultees.");
  }

  return (await response.json()) as ListPalletExitMissionsResponse;
}

export async function getPalletExitMission(mission: string): Promise<PalletExitMissionDetails> {
  const path = `/pallet-exit-missions/${encodeURIComponent(mission)}` as `/${string}`;
  const response = await fetchApi(buildApiUrl(path).toString());

  if (!response.ok) {
    throw await createApiClientError(response, "Impossible : la mission sortie palette n'a pas pu etre consultee.");
  }

  return (await response.json()) as PalletExitMissionDetails;
}

export async function startPalletExitMission(
  mission: string,
  request: StartPalletExitMissionRequest,
): Promise<PalletExitMissionMutationResponse> {
  return mutatePalletExitMission(mission, "start", request, "Impossible : la mission sortie palette n'a pas pu demarrer.");
}

export async function removePalletExitMissionPallet(
  mission: string,
  request: RemovePalletExitMissionPalletRequest,
): Promise<PalletExitMissionMutationResponse> {
  return mutatePalletExitMission(
    mission,
    "remove",
    request,
    "Impossible : la palette bloqueuse n'a pas pu etre declaree sortie.",
  );
}

export async function shipPalletExitMissionTarget(
  mission: string,
  request: ShipPalletExitMissionTargetRequest,
): Promise<PalletExitMissionMutationResponse> {
  return mutatePalletExitMission(
    mission,
    "ship-target",
    request,
    "Impossible : la palette cible n'a pas pu etre sortie.",
  );
}

export async function restackPalletExitMissionPallet(
  mission: string,
  request: RestackPalletExitMissionPalletRequest,
): Promise<PalletExitMissionMutationResponse> {
  return mutatePalletExitMission(
    mission,
    "restack",
    request,
    "Impossible : la palette n'a pas pu etre remise en rack.",
  );
}

/** Je demande une destination à afficher ; cette lecture ne réserve rien et ne remet aucune palette. */
export async function suggestPalletExitMissionRestack(mission: string, palletCode: string): Promise<PalletExitMissionRestackSuggestionResponse> {
  const path = `/pallet-exit-missions/${encodeURIComponent(mission)}/restack-suggestion` as `/${string}`;
  const url = buildApiUrl(path);
  url.searchParams.set("palletCode", palletCode);
  const response = await fetchApi(url.toString());
  if (!response.ok) throw await createApiClientError(response, "Impossible : la remise n'a pas pu être préparée.");
  return (await response.json()) as PalletExitMissionRestackSuggestionResponse;
}

/** Le responsable confirme le contrôle terrain avant de reprendre les remises d'une mission arrêtée. */
export function recoverPalletExitMissionRestack(mission: string, request: RecoverPalletExitMissionRestackRequest): Promise<PalletExitMissionMutationResponse> {
  return mutatePalletExitMission(mission, "resume-restack", request, "Impossible : les remises n'ont pas pu reprendre.");
}

export async function rejectPalletExitMissionLocation(
  mission: string,
  request: RejectPalletExitMissionLocationRequest,
): Promise<PalletExitMissionMutationResponse> {
  return mutatePalletExitMission(
    mission,
    "reject-location",
    request,
    "Impossible : l'emplacement n'a pas pu etre refuse.",
  );
}

export async function abortPalletExitMission(
  mission: string,
  request: AbortPalletExitMissionRequest,
): Promise<PalletExitMissionMutationResponse> {
  return mutatePalletExitMission(
    mission,
    "abort",
    request,
    "Impossible : la mission sortie palette n'a pas pu etre arretee.",
  );
}

async function mutatePalletExitMission(
  mission: string,
  action: string,
  request: unknown,
  fallbackMessage: string,
): Promise<PalletExitMissionMutationResponse> {
  const path = `/pallet-exit-missions/${encodeURIComponent(mission)}/${action}` as `/${string}`;

  const response = await fetchApi(buildApiUrl(path).toString(), {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
    },
    body: JSON.stringify(request),
  });

  if (!response.ok) {
    throw await createApiClientError(response, fallbackMessage);
  }

  return (await response.json()) as PalletExitMissionMutationResponse;
}

/** La vérification légère inclut l'heure du serveur. Un retour incomplet ne
 * doit jamais donner l'impression que le stock affiché est encore à jour. */
export async function getRackMapCursor(signal: AbortSignal): Promise<{ cursor: string; checkedAt: string }> {
  const url = buildApiUrl("/storage-locations/rack-map/cursor");
  const response = await fetchApi(url.toString(), { signal, cache: "no-store" });
  if (!response.ok) throw await createApiClientError(response, "La vérification de la carte a échoué.");
  const data = await response.json() as { cursor?: unknown; checkedAt?: unknown } | null;
  if (!data || typeof data.cursor !== "string" || !data.cursor ||
      typeof data.checkedAt !== "string" || !Number.isFinite(Date.parse(data.checkedAt))) {
    throw new Error("Le serveur n’a pas confirmé la date du stock.");
  }
  return { cursor: data.cursor, checkedAt: data.checkedAt };
}

/** Un changement de secteur peut interrompre une lecture volumineuse en cours. */
export async function getRackMap(query: RackMapQueryDto = {}, signal?: AbortSignal): Promise<RackMapResponse> {
  const url = buildApiUrl("/storage-locations/rack-map");

  appendQueryParam(url, "sector", query.sector);
  appendQueryParam(url, "siteCode", query.siteCode);
  appendQueryParam(url, "zoneCode", query.zoneCode);
  appendQueryParam(url, "aisle", query.aisle);
  appendQueryParam(url, "bay", query.bay);

  const response = await fetchApi(url.toString(), { signal: signal ?? null, cache: "no-store" });
  if (!response.ok) throw await createApiClientError(response, "Impossible de consulter la carte des racks.");
  return (await response.json()) as RackMapResponse;
}

export async function listRacks(query: ListRacksQuery = {}): Promise<ListRacksResponse> {
  const url = buildApiUrl("/racks");

  appendQueryParam(url, "q", query.q);
  appendQueryParam(url, "siteCode", query.siteCode);
  appendQueryParam(url, "zoneCode", query.zoneCode);
  appendQueryParam(url, "aisle", query.aisle);
  appendQueryParam(url, "status", query.status);
  appendQueryParam(url, "storageCategoryId", query.storageCategoryId);
  appendQueryParam(url, "includeArchived", query.includeArchived === true ? "true" : undefined);

  const response = await fetchApi(url.toString());

  if (!response.ok) {
    const payload = await readErrorPayload(response);
    throw new Error(payload.message ?? "Impossible : la liste des racks n'a pas pu etre chargee.");
  }

  return (await response.json()) as ListRacksResponse;
}

export async function getRackDetails(rackCode: string): Promise<RackEditorDetails> {
  const response = await fetchApi(`${apiBaseUrl}/racks/${encodeURIComponent(rackCode)}`);

  if (!response.ok) {
    const payload = await readErrorPayload(response);
    throw new Error(payload.message ?? "Impossible : le rack n'a pas pu etre charge.");
  }

  return (await response.json()) as RackEditorDetails;
}

export async function createRack(request: CreateRackRequest): Promise<RackMutationResponse> {
  const response = await fetchApi(`${apiBaseUrl}/racks`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
    },
    body: JSON.stringify(request),
  });

  if (!response.ok) {
    const payload = await readErrorPayload(response);
    throw new Error(payload.message ?? "Impossible : le rack n'a pas pu etre cree.");
  }

  return (await response.json()) as RackMutationResponse;
}

export async function simulateCreateRack(request: CreateRackRequest): Promise<RackSimulationResponse> {
  const response = await fetchApi(`${apiBaseUrl}/racks/preview`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
    },
    body: JSON.stringify(request),
  });

  if (!response.ok) {
    const payload = await readErrorPayload(response);
    throw new Error(payload.message ?? "Impossible : la simulation du rack a echoue.");
  }

  return (await response.json()) as RackSimulationResponse;
}

export async function updateRack(rackCode: string, request: UpdateRackRequest): Promise<RackMutationResponse> {
  const response = await fetchApi(`${apiBaseUrl}/racks/${encodeURIComponent(rackCode)}`, {
    method: "PATCH",
    headers: {
      "Content-Type": "application/json",
    },
    body: JSON.stringify(request),
  });

  if (!response.ok) {
    const payload = await readErrorPayload(response);
    throw new Error(payload.message ?? "Impossible : le rack n'a pas pu etre modifie.");
  }

  return (await response.json()) as RackMutationResponse;
}

export async function simulateUpdateRack(
  rackCode: string,
  request: UpdateRackRequest,
): Promise<RackSimulationResponse> {
  const response = await fetchApi(`${apiBaseUrl}/racks/${encodeURIComponent(rackCode)}/preview`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
    },
    body: JSON.stringify(request),
  });

  if (!response.ok) {
    const payload = await readErrorPayload(response);
    throw new Error(payload.message ?? "Impossible : la simulation du rack a echoue.");
  }

  return (await response.json()) as RackSimulationResponse;
}

export async function archiveRack(
  rackCode: string,
  request: ArchiveRackRequest = {},
): Promise<RackMutationResponse> {
  const response = await fetchApi(`${apiBaseUrl}/racks/${encodeURIComponent(rackCode)}`, {
    method: "DELETE",
    headers: {
      "Content-Type": "application/json",
    },
    body: JSON.stringify(request),
  });

  if (!response.ok) {
    const payload = await readErrorPayload(response);
    throw new Error(payload.message ?? "Impossible : le rack n'a pas pu etre archive.");
  }

  return (await response.json()) as RackMutationResponse;
}

export async function restoreRack(
  rackCode: string,
  request: RestoreRackRequest = {},
): Promise<RackMutationResponse> {
  const response = await fetchApi(`${apiBaseUrl}/racks/${encodeURIComponent(rackCode)}/restore`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
    },
    body: JSON.stringify(request),
  });

  if (!response.ok) {
    const payload = await readErrorPayload(response);
    throw new Error(payload.message ?? "Impossible : le rack n'a pas pu etre restaure.");
  }

  return (await response.json()) as RackMutationResponse;
}

export async function updateRackLocation(
  rackCode: string,
  locationCode: string,
  request: UpdateRackLocationRequest,
): Promise<RackMutationResponse> {
  const response = await fetchApi(
    `${apiBaseUrl}/racks/${encodeURIComponent(rackCode)}/locations/${encodeURIComponent(locationCode)}`,
    {
      method: "PATCH",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify(request),
    },
  );

  if (!response.ok) {
    const payload = await readErrorPayload(response);
    throw new ApiClientError(payload.message ?? "Impossible : l'emplacement n'a pas pu etre modifie.", response.status, payload.code ?? null);
  }

  return (await response.json()) as RackMutationResponse;
}

/** Je transmets une déclaration administrative explicite, sans demander ici une remise en service. */
export async function resolveRackLocationArchive(rackCode: string, locationCode: string,
  request: ResolveRackLocationArchiveRequest): Promise<RackMutationResponse> {
  const response = await fetchApi(`${apiBaseUrl}/racks/${encodeURIComponent(rackCode)}/locations/${encodeURIComponent(locationCode)}/resolve-archive`, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(request),
  });
  if (!response.ok) {
    const payload = await readErrorPayload(response);
    throw new ApiClientError(payload.message ?? "Impossible : l'archive n'a pas pu être résolue.", response.status, payload.code ?? null);
  }
  return (await response.json()) as RackMutationResponse;
}

export async function getRackAudit(rackCode: string): Promise<RackAuditResponse> {
  const response = await fetchApi(`${apiBaseUrl}/racks/${encodeURIComponent(rackCode)}/audit`);

  if (!response.ok) {
    const payload = await readErrorPayload(response);
    throw new Error(payload.message ?? "Impossible : l'historique du rack n'a pas pu etre charge.");
  }

  return (await response.json()) as RackAuditResponse;
}

export async function exportRacksCsv(): Promise<string> {
  const response = await fetchApi(`${apiBaseUrl}/racks/export.csv`);

  if (!response.ok) {
    const payload = await readErrorPayload(response);
    throw new Error(payload.message ?? "Impossible : l'export CSV des racks a echoue.");
  }

  return await response.text();
}

export async function importRacksCsv(request: RackCsvImportRequest): Promise<RackCsvImportResponse> {
  const response = await fetchApi(`${apiBaseUrl}/racks/import`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
    },
    body: JSON.stringify(request),
  });

  if (!response.ok) {
    const payload = await readErrorPayload(response);
    throw new Error(payload.message ?? "Impossible : l'import CSV des racks a echoue.");
  }

  return (await response.json()) as RackCsvImportResponse;
}

export async function resolveScannedCode(request: ScanResolveRequest): Promise<ScanResolveResponse> {
  // Le frontend demande seulement au serveur d'identifier le code scanne.
  // Une identification ne vaut pas autorisation de mouvement ou de sortie.
  const response = await fetchApi(`${apiBaseUrl}/scan/resolve`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
    },
    body: JSON.stringify(request),
  });

  if (!response.ok) {
    const payload = await readErrorPayload(response);
    throw new Error(payload.message ?? "Impossible : le code scanne n'a pas pu etre resolu.");
  }

  return (await response.json()) as ScanResolveResponse;
}

/** La destination historique peut différer de la dernière position enregistrée depuis. */
export interface MoveProof {
  readonly result: MovePalletResponse;
  readonly currentLocationCode: string | null;
  readonly currentVersion: number;
}

/** Une consultation ne rejoue jamais la commande, même lorsque le serveur ne retrouve aucune preuve. */
export async function getMoveProof(key: string): Promise<MoveProof> {
  const response = await fetchApi(buildApiUrl(`/pallets/move-intents/${encodeURIComponent(key)}`).toString(), {
    method: "GET",
    cache: "no-store",
  });
  if (!response.ok) throw await createApiClientError(response, "La preuve du déplacement reste indisponible.");
  return (await response.json()) as MoveProof;
}

export async function movePallet(code: string, request: MovePalletRequest): Promise<MovePalletResponse> {
  // Le mouvement de palette est envoye au backend, qui possede les transactions, verrous et audits.
  // Le client API ne tente pas de reproduire les regles critiques cote navigateur.
  const response = await fetchApi(`${apiBaseUrl}/pallets/${encodeURIComponent(code)}/move`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
    },
    body: JSON.stringify(request),
  });

  if (!response.ok) {
    // Le poste distingue un refus connu d'une réponse perdue pour conserver la même intention uniquement lorsque son résultat est incertain.
    throw await createApiClientError(response, "Impossible : le deplacement de palette a echoue.");
  }

  return (await response.json()) as MovePalletResponse;
}

export async function suggestMoveLocations(
  code: string,
  request: MovePalletSuggestionRequest = {},
): Promise<MovePalletSuggestionResponse> {
  // Les suggestions restent une aide : elles peuvent devenir obsoletes avant la confirmation.
  // Le vrai mouvement doit donc toujours repasser par movePallet.
  const response = await fetchApi(`${apiBaseUrl}/pallets/${encodeURIComponent(code)}/move-suggestions`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
    },
    body: JSON.stringify(request),
  });

  if (!response.ok) {
    const payload = await readErrorPayload(response);
    throw new Error(payload.message ?? "Impossible : aucune proposition de mouvement n'a pu etre calculee.");
  }

  return (await response.json()) as MovePalletSuggestionResponse;
}

export async function createPalletLabelPrintJob(
  code: string,
  request: CreateLabelPrintJobRequest = {},
): Promise<LabelPrintJobResponse> {
  const response = await fetchApi(`${apiBaseUrl}/labels/pallets/${encodeURIComponent(code)}/print-jobs`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
    },
    body: JSON.stringify(request),
  });

  if (!response.ok) {
    const payload = await readErrorPayload(response);
    throw new Error(payload.message ?? "Impossible : l'etiquette palette n'a pas pu etre preparee.");
  }

  return (await response.json()) as LabelPrintJobResponse;
}

export async function listPalletLabelPrintJobs(code: string): Promise<LabelPrintJobHistoryResponse> {
  const response = await fetchApi(`${apiBaseUrl}/labels/pallets/${encodeURIComponent(code)}/print-jobs`);

  if (!response.ok) {
    const payload = await readErrorPayload(response);
    throw new Error(payload.message ?? "Impossible : l'historique d'etiquettes palette n'a pas pu etre charge.");
  }

  return (await response.json()) as LabelPrintJobHistoryResponse;
}

export async function createRackLabelPrintJob(
  rackCode: string,
  request: CreateLabelPrintJobRequest = {},
): Promise<LabelPrintJobResponse> {
  const response = await fetchApi(`${apiBaseUrl}/labels/racks/${encodeURIComponent(rackCode)}/print-jobs`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
    },
    body: JSON.stringify(request),
  });

  if (!response.ok) {
    const payload = await readErrorPayload(response);
    throw new Error(payload.message ?? "Impossible : l'etiquette rack n'a pas pu etre preparee.");
  }

  return (await response.json()) as LabelPrintJobResponse;
}

export async function listRackLabelPrintJobs(rackCode: string): Promise<LabelPrintJobHistoryResponse> {
  const response = await fetchApi(`${apiBaseUrl}/labels/racks/${encodeURIComponent(rackCode)}/print-jobs`);

  if (!response.ok) {
    const payload = await readErrorPayload(response);
    throw new Error(payload.message ?? "Impossible : l'historique d'etiquettes rack n'a pas pu etre charge.");
  }

  return (await response.json()) as LabelPrintJobHistoryResponse;
}

export async function createLocationLabelPrintJob(
  code: string,
  request: CreateLocationLabelPrintJobRequest = {},
): Promise<LabelPrintJobResponse> {
  const response = await fetchApi(`${apiBaseUrl}/labels/locations/${encodeURIComponent(code)}/print-jobs`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
    },
    body: JSON.stringify(request),
  });

  if (!response.ok) {
    const payload = await readErrorPayload(response);
    throw new Error(payload.message ?? "Impossible : l'etiquette emplacement n'a pas pu etre preparee.");
  }

  return (await response.json()) as LabelPrintJobResponse;
}

export async function listLocationLabelPrintJobs(code: string): Promise<LabelPrintJobHistoryResponse> {
  const response = await fetchApi(`${apiBaseUrl}/labels/locations/${encodeURIComponent(code)}/print-jobs`);

  if (!response.ok) {
    const payload = await readErrorPayload(response);
    throw new Error(payload.message ?? "Impossible : l'historique d'etiquettes emplacement n'a pas pu etre charge.");
  }

  return (await response.json()) as LabelPrintJobHistoryResponse;
}

export async function createLocationLabelPrintBatch(
  request: CreateLocationLabelPrintBatchRequest,
): Promise<LabelPrintBatchResponse> {
  const response = await fetchApi(`${apiBaseUrl}/labels/locations/print-jobs/batch`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
    },
    body: JSON.stringify(request),
  });

  if (!response.ok) {
    const payload = await readErrorPayload(response);
    throw new Error(payload.message ?? "Impossible : la planche d'etiquettes n'a pas pu etre preparee.");
  }

  return (await response.json()) as LabelPrintBatchResponse;
}

export async function confirmLabelPrintJob(
  jobId: string,
  request: ConfirmLabelPrintJobRequest = {},
): Promise<LabelPrintJobResponse> {
  const response = await fetchApi(`${apiBaseUrl}/labels/print-jobs/${encodeURIComponent(jobId)}/confirm`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
    },
    body: JSON.stringify(request),
  });

  if (!response.ok) {
    const payload = await readErrorPayload(response);
    throw new Error(payload.message ?? "Impossible : la confirmation d'impression a echoue.");
  }

  return (await response.json()) as LabelPrintJobResponse;
}

export async function confirmLabelPrintJobBatch(
  request: ConfirmLabelPrintJobBatchRequest,
): Promise<LabelPrintJobBatchConfirmationResponse> {
  const response = await fetchApi(`${apiBaseUrl}/labels/print-jobs/batch-confirm`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
    },
    body: JSON.stringify(request),
  });

  if (!response.ok) {
    const payload = await readErrorPayload(response);
    throw new Error(payload.message ?? "Impossible : la confirmation groupee a echoue.");
  }

  return (await response.json()) as LabelPrintJobBatchConfirmationResponse;
}

/** Je partage le transport authentifié : les nouveaux écrans gardent délai, cookies et CSRF. */
export async function apiRequest<T>(path: `/${string}`, init: RequestInit = {}): Promise<T> {
  const headers = new Headers(init.headers);
  if (init.body && !headers.has("Content-Type")) headers.set("Content-Type", "application/json");
  const response = await fetchApi(buildApiUrl(path), { ...init, headers });
  if (!response.ok) throw await createApiClientError(response, "Impossible : la demande a échoué.");
  return response.json() as Promise<T>;
}

/** Un export est signé par l'empreinte des octets transmis. Analyser puis
 * réécrire le JSON détruirait les espaces et pourrait arrondir les nombres.
 * La même session protégée reste indispensable à chaque téléchargement. */
export async function downloadBusinessExport(id: string): Promise<ArrayBuffer> {
  const response = await fetchApi(buildApiUrl(`/exports/${encodeURIComponent(id)}/download`), { cache: "no-store" });
  if (!response.ok) throw await createApiClientError(response, "Le téléchargement a échoué. Vérifiez la disponibilité du fichier.");
  return response.arrayBuffer();
}

async function fetchApi(input: RequestInfo | URL, init: RequestInit = {}): Promise<Response> {
  // Toutes les requetes passent par ce wrapper pour appliquer les memes garanties :
  // cookies de session, CSRF sur les mutations, timeout et message d'indisponibilite comprehensible.
  const controller = new AbortController();
  const timeoutId = window.setTimeout(() => controller.abort(), apiTimeoutMs);
  const cleanupExternalAbort = linkAbortSignals(init.signal, controller);
  const method = readRequestMethod(input, init);

  try {
    const response = await fetch(input, {
      ...init,
      credentials: init.credentials ?? "include",
      headers: buildHeaders(init.headers, method),
      signal: controller.signal,
    });
    // Je ne transporte aucune donnée dans ce signal : les vues relisent leur propre périmètre authentifié.
    const requestUrl = input instanceof Request ? input.url : String(input);
    if (response.ok && !safeHttpMethods.has(method) && /\/(pallets|pallet-exit-missions|racks)(\/|$)/u.test(requestUrl)) {
      window.dispatchEvent(new Event("rackpro:stock-changed"));
    }
    return response;
  } catch (error) {
    if (error instanceof DOMException && error.name === "AbortError") {
      throw new Error(`${apiUnavailableMessage} Délai d’attente dépassé.`, { cause: error });
    }

    throw new Error(apiUnavailableMessage, { cause: error });
  } finally {
    window.clearTimeout(timeoutId);
    cleanupExternalAbort();
  }
}

async function readErrorPayload(response: Response): Promise<ApiErrorPayload> {
  try {
    // Les API peuvent renvoyer un message simple ou une liste de messages de validation.
    // Je normalise tout en une chaine lisible pour l'operateur.
    const payload = (await response.json()) as RawApiErrorPayload;
    const normalizedPayload: ApiErrorPayload = {};
    if (typeof payload.creationRejectedKey === "string") normalizedPayload.creationRejectedKey = payload.creationRejectedKey;

    if (typeof payload.code === "string") {
      normalizedPayload.code = payload.code;
    }

    if (typeof payload.error === "string") {
      normalizedPayload.error = payload.error;
    }

    if (Array.isArray(payload.message)) {
      normalizedPayload.message = payload.message.join(" ");
    } else if (typeof payload.message === "string") {
      normalizedPayload.message = payload.message;
    }

    return normalizedPayload;
  } catch {
    return {};
  }
}

async function createApiClientError(response: Response, fallbackMessage: string): Promise<ApiClientError> {
  const payload = await readErrorPayload(response);

  return new ApiClientError(payload.message ?? fallbackMessage, response.status, payload.code ?? null, payload.creationRejectedKey);
}

function buildHeaders(headersInit: HeadersInit | undefined, method: string): Headers {
  const headers = new Headers(headersInit);

  if (!headers.has("Accept")) {
    headers.set("Accept", "application/json");
  }

  if (!safeHttpMethods.has(method) && !headers.has("X-CSRF-Token")) {
    // Le bootstrap fournit le jeton même si le cookie appartient à un autre hôte API.
    // Le cookie reste un secours pour les anciens appelants ; aucun jeton n'est enregistré sur le disque.
    const csrfToken = sessionCsrfToken ?? readCookieValue(csrfCookieName);

    if (csrfToken) {
      headers.set("X-CSRF-Token", csrfToken);
    }
  }

  return headers;
}

function readRequestMethod(input: RequestInfo | URL, init: RequestInit): string {
  const explicitMethod = init.method?.trim();

  if (explicitMethod) {
    return explicitMethod.toUpperCase();
  }

  if (typeof Request !== "undefined" && input instanceof Request) {
    return input.method.toUpperCase();
  }

  return "GET";
}

function readCookieValue(name: string): string | null {
  if (typeof document === "undefined") {
    return null;
  }

  const encodedName = `${encodeURIComponent(name)}=`;
  const cookie = document.cookie
    .split(";")
    .map((part) => part.trim())
    .find((part) => part.startsWith(encodedName));

  if (!cookie) {
    return null;
  }

  const rawValue = cookie.slice(encodedName.length);

  try {
    return decodeURIComponent(rawValue);
  } catch {
    return rawValue;
  }
}

export function isDemoPrefillEnabled(): boolean {
  const env = import.meta.env as unknown as ImportMetaEnvSubset;
  const value = env.VITE_DEMO_PREFILL?.trim().toLowerCase();

  return value === "1" || value === "true" || value === "yes" || value === "on";
}

function linkAbortSignals(
  externalSignal: AbortSignal | null | undefined,
  controller: AbortController,
): () => void {
  if (!externalSignal) {
    return () => undefined;
  }

  if (externalSignal.aborted) {
    controller.abort(externalSignal.reason);
    return () => undefined;
  }

  const abortListener = (): void => {
    controller.abort(externalSignal.reason);
  };

  externalSignal.addEventListener("abort", abortListener, { once: true });

  return () => {
    externalSignal.removeEventListener("abort", abortListener);
  };
}

function readApiBaseUrl(): string {
  const env = import.meta.env as unknown as ImportMetaEnvSubset;

  // Je lie l'edition Windows a l'API de sa fenetre : une configuration Vite/intranet
  // reutilisee pendant le build ne doit ni casser la session locale ni envoyer le stock ailleurs.
  if (isDesktopMode()) {
    return normalizeApiBaseUrl(window.location.origin);
  }

  if (env.MODE === "test") {
    return localApiBaseUrl;
  }

  const configuredApiBaseUrl = env.VITE_API_BASE_URL?.trim();

  if (configuredApiBaseUrl) {
    return normalizeApiBaseUrl(configuredApiBaseUrl);
  }

  if (env.DEV === true) {
    return normalizeApiBaseUrl("/api");
  }

  return normalizeApiBaseUrl(window.location.origin);
}

function normalizeApiBaseUrl(value: string): string {
  if (value.startsWith("/")) {
    return normalizeRelativeApiBaseUrl(value);
  }

  let url: URL;

  try {
    url = new URL(value);
  } catch {
    throw new Error("VITE_API_BASE_URL doit etre une URL http(s) ou un chemin absolu comme /api.");
  }

  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new Error("VITE_API_BASE_URL doit utiliser http ou https.");
  }

  return url.toString().replace(/\/+$/u, "");
}

function normalizeRelativeApiBaseUrl(value: string): string {
  if (value.startsWith("//")) {
    throw new Error("VITE_API_BASE_URL ne doit pas etre une URL relative au protocole.");
  }

  const url = new URL(value, "http://rack-stock-pro.local");

  if (url.search.length > 0 || url.hash.length > 0) {
    throw new Error("VITE_API_BASE_URL relatif ne doit pas contenir query string ni ancre.");
  }

  return url.pathname.replace(/\/+$/u, "");
}

function buildApiUrl(path: `/${string}`): URL {
  return new URL(`${apiBaseUrl}${path}`, window.location.origin);
}

function readApiTimeoutMs(): number {
  const env = import.meta.env as unknown as ImportMetaEnvSubset;
  const rawValue = env.VITE_API_TIMEOUT_MS?.trim();

  if (!rawValue) {
    return 10_000;
  }

  if (!/^[0-9]+$/u.test(rawValue)) {
    throw new Error("VITE_API_TIMEOUT_MS doit etre un entier positif.");
  }

  const timeoutMs = Number(rawValue);

  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1_000 || timeoutMs > 60_000) {
    throw new Error("VITE_API_TIMEOUT_MS doit etre compris entre 1000 et 60000.");
  }

  return timeoutMs;
}

function appendQueryParam(url: URL, key: string, value: boolean | number | string | null | undefined): void {
  if (value === undefined || value === null || value === "") {
    return;
  }

  url.searchParams.set(key, String(value));
}

function appendQueryArrayParam(url: URL, key: string, values: readonly string[] | undefined): void {
  if (!values || values.length === 0) {
    return;
  }

  for (const value of values) {
    if (value.trim()) {
      url.searchParams.append(key, value);
    }
  }
}
