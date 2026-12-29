/**
 * Je valide les preuves locales avant leur entrée sur disque Windows. Le pont ne transforme
 * aucune quantité ni aucun corps déjà envoyé ; seuls des champs métier bornés sont conservés.
 * La validation métier finale, les droits et l'audit restent toujours du côté de l'API.
 */
import { validateReceptionKey, validateReceptionScope } from "./reception-intent-store";

export const mutationKinds = ["MOVE", "CORRECTION", "RECLASSIFICATION", "BATCH_QUALITY", "RECEIPT_CREATE", "RECEIPT_CHECK", "RECEIPT_CLOSE", "WORKFLOW"] as const;
export type MutationKind = typeof mutationKinds[number];
export interface NativeMutationIntent { scope: string; kind: MutationKind; entityCode: string; request: Record<string, unknown> & { idempotencyKey: string }; }
export interface NativePalletDraft { scope: string; revision: number; updatedAt: string; data: Record<string, unknown>; }

/** Une portée est une identité logique, jamais un chemin ; seuls trois espaces de workflow existent. */
export function validateRecoveryScope(value: unknown): asserts value is string {
  if (typeof value !== "string") throw invalidRecovery();
  const parts = value.split(":");
  if (parts.length > 3 || (parts.length === 3 && !["inventory", "outbounds", "transfers"].includes(parts[2]!))) throw invalidRecovery();
  validateReceptionScope(parts.slice(0, 2).join(":"));
}
export function validateMutationKind(value: unknown): asserts value is MutationKind {
  if (!mutationKinds.includes(value as MutationKind)) throw invalidRecovery();
}
export function invalidRecovery(): Error { return new Error("Impossible : la preuve locale est invalide. Conservez les données et faites vérifier ce poste."); }
export function recoveryRecord(value: unknown, keys: readonly string[]): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value) || Object.keys(value).some(key => !keys.includes(key))) throw invalidRecovery();
  return value as Record<string, unknown>;
}
function boundedText(value: unknown, max: number, empty = false): value is string {
  // eslint-disable-next-line no-control-regex -- Je refuse volontairement les caractères de contrôle, tout en conservant tabulations et retours à la ligne.
  return typeof value === "string" && (empty || value.length > 0) && value.length <= max && !/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/u.test(value);
}
const common = ["idempotencyKey", "expectedVersion", "reason"];
const requestKeys: Record<Exclude<MutationKind, "WORKFLOW">, readonly string[]> = {
  // Le rapprochement d'un mouvement utilise uniquement sa clé, sans enregistrer le motif ni les adresses.
  MOVE: ["idempotencyKey"],
  CORRECTION: [...common, "siteId", "zoneId", "sscc", "grossWeightKg", "heightMm", "palletSupportId", "palletCharacteristicIds", "storageCategoryId", "status", "items"],
  RECLASSIFICATION: [...common, "siteId", "zoneId", "sourceLineId", "quantity", "targetQualityStatus", "targetNetWeightKg"],
  BATCH_QUALITY: [...common, "qualityStatus"],
  RECEIPT_CREATE: ["idempotencyKey", "siteId", "externalReference", "sourceSystem", "reason"],
  RECEIPT_CHECK: ["idempotencyKey", "expectedPalletVersion", "grossWeightKg", "heightMm", "reason"],
  RECEIPT_CLOSE: common,
};
// Cette liste ne contient que des noms de champs métier : un token, cookie, chemin disque ou URL n'est pas un champ accepté.
const nestedKeys = ["productId", "quantity", "lotNumber", "dlc", "netWeightKg", "qualityStatus", "id", "lineId", "proposalId", "planId", "selectedPalletCodes", "palletCode", "positionCode", "expectedPalletVersion", "verification", "mode", "locationCode", "manualReason", "sourceLineId", "emptyRemoved"];
const workflowKeys = [...common, "siteId", "zoneId", "sourceSiteId", "destinationSiteId", "palletCodes", "externalReference", "sourceSystem", "destination", "requestedDepartureAt", "lines", "plans", "destinations", "verification", "verifications", "items", "palletCode", "expectedPalletVersion", "condition", "grossWeightKg", "heightMm", "expectedSessionVersion", "locationCode", "quantities", "notes", "status", "title", "description", "severity", "missionCode", "assignedTo", "decision", "removalVerification"];
const workflowPaths: Record<string, RegExp> = {
  transfers: /^\/transfers(?:\/[1-9][0-9]*\/(?:dispatch|receive|check|report-missing|cancel|acknowledge-exception))?$/u,
  outbounds: /^\/outbound-orders(?:\/[1-9][0-9]*\/(?:allocate|depart|cancel|allocations\/[1-9][0-9]*\/(?:prepare|load)))?$/u,
  inventory: /^\/(?:inventory\/sessions(?:\/[1-9][0-9]*\/(?:observations|close))?|anomalies(?:\/[1-9][0-9]*\/(?:assign|decide))?)$/u,
};

/** Je borne aussi chaque niveau JSON pour qu'un renderer ne transforme pas une sauvegarde en dépôt arbitraire. */
function validateJson(value: unknown, depth = 0): void {
  if (depth > 8) throw invalidRecovery();
  if (value === null || typeof value === "boolean") return;
  if (typeof value === "string") { if (!boundedText(value, 4096, true)) throw invalidRecovery(); return; }
  if (typeof value === "number") { if (!Number.isFinite(value) || Math.abs(value) > Number.MAX_SAFE_INTEGER) throw invalidRecovery(); return; }
  if (Array.isArray(value)) { if (value.length > 500) throw invalidRecovery(); for (const item of value) validateJson(item, depth + 1); return; }
  const record = recoveryRecord(value, nestedKeys);
  for (const child of Object.values(record)) validateJson(child, depth + 1);
}

/** Je conserve exactement l'UUID, le domaine, l'entité et le corps initial sans corriger une preuve douteuse. */
export function validateMutationIntent(value: unknown): asserts value is NativeMutationIntent {
  const intent = recoveryRecord(value, ["scope", "kind", "entityCode", "request"]);
  validateRecoveryScope(intent.scope); validateMutationKind(intent.kind);
  if (!boundedText(intent.entityCode, 240) || (intent.kind === "WORKFLOW") !== (intent.scope.split(":").length === 3)) throw invalidRecovery();
  const request = recoveryRecord(intent.request, intent.kind === "WORKFLOW" ? ["path", "body", "idempotencyKey"] : requestKeys[intent.kind]);
  validateReceptionKey(request.idempotencyKey);
  if (intent.kind === "WORKFLOW") {
    const namespace = intent.scope.split(":")[2]!;
    if (typeof request.path !== "string" || !workflowPaths[namespace]?.test(request.path)) throw invalidRecovery();
    const body = recoveryRecord(request.body, workflowKeys);
    if (body.idempotencyKey !== request.idempotencyKey) throw invalidRecovery();
    for (const field of Object.values(body)) validateJson(field);
  } else for (const field of Object.values(request)) validateJson(field);
  if (JSON.stringify(intent).length > 64_000) throw invalidRecovery();
}

/** L'ancienne clé IndexedDB doit correspondre exactement ; seul ce champ technique connu est retiré. */
export function mutationFromLegacy(value: unknown): NativeMutationIntent {
  const record = recoveryRecord(value, ["storageKey", "scope", "kind", "entityCode", "request"]);
  if (record.storageKey !== `${String(record.scope)}:${String(record.kind)}`) throw invalidRecovery();
  const { storageKey: _storageKey, ...intent } = record;
  void _storageKey; validateMutationIntent(intent); return intent;
}

/** Un brouillon peut être incomplet : je vérifie sa forme, jamais une quantité métier encore non confirmée. */
export function validateNativeDraftData(value: unknown): asserts value is Record<string, unknown> {
  const data = recoveryRecord(value, ["form", "characteristicIds", "operationScope", "rackCode", "level", "depth"]);
  const form = recoveryRecord(data.form, ["palletSupportId", "storageCategoryId", "grossWeightKg", "heightMm", "items"]);
  if ([form.palletSupportId, form.storageCategoryId, form.grossWeightKg, form.heightMm].some(item => !boundedText(item, 240, true)) || !Array.isArray(form.items) || form.items.length < 1 || form.items.length > 20) throw invalidRecovery();
  for (const value of form.items) {
    const line = recoveryRecord(value, ["productId", "productLabel", "unitLabel", "quantity", "lotNumber", "dlc", "netWeightKg", "qualityStatus"]);
    if (Object.keys(line).length !== 8 || Object.values(line).some(item => !boundedText(item, 240, true)) || !["OK", "QUARANTINE", "DAMAGED", "BLOCKED"].includes(String(line.qualityStatus))) throw invalidRecovery();
  }
  const scope = recoveryRecord(data.operationScope, ["siteId", "zoneId"]);
  if (Object.values(scope).some(id => !boundedText(id, 80, true)) || !boundedText(data.rackCode, 120, true)
      || !Array.isArray(data.characteristicIds) || data.characteristicIds.length > 10 || data.characteristicIds.some(id => !boundedText(id, 80, true))
      || !Number.isInteger(data.level) || Number(data.level) < 1 || Number(data.level) > 20 || !Number.isInteger(data.depth) || Number(data.depth) < 1 || Number(data.depth) > 30 || JSON.stringify(data).length > 32_000) throw invalidRecovery();
}
export function validateNativeDraft(value: unknown): asserts value is NativePalletDraft {
  const draft = recoveryRecord(value, ["scope", "revision", "updatedAt", "data"]); validateReceptionScope(draft.scope);
  if (!Number.isSafeInteger(draft.revision) || Number(draft.revision) < 1 || !boundedText(draft.updatedAt, 40) || !Number.isFinite(Date.parse(draft.updatedAt))) throw invalidRecovery();
  validateNativeDraftData(draft.data);
}
