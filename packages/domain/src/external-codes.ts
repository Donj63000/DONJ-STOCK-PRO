/**
 * Je reconnais un périmètre GS1 limité et publié : un seul AI 00 (SSCC) ou AI 01 (GTIN).
 * La clé de contrôle prouve le format, pas l'identité réelle ; seule une association explicite en base résout l'objet.
 * Les autres séquences GS1 sont refusées, sans retirer leurs séparateurs ni deviner un lot ou une quantité.
 */
export type ExternalCodeKind = "ALIAS" | "GS1_SSCC" | "GS1_GTIN";
export interface ParsedExternalCode { kind: ExternalCodeKind; value: string }
export interface ExternalCodeParseResult { code: ParsedExternalCode | null; error: "INVALID_EXTERNAL_CODE" | "INVALID_GS1_CHECK_DIGIT" | "UNSUPPORTED_GS1_PAYLOAD" | null }

/** Je calcule la clé modulo 10 GS1 en partant du dernier chiffre utile, avec les poids alternés 3 et 1. */
export function hasValidGs1CheckDigit(value: string): boolean {
  if (!/^\d+$/u.test(value) || value.length < 2) return false;
  let sum = 0;
  for (let index = value.length - 2, weight = 3; index >= 0; index--, weight = weight === 3 ? 1 : 3) sum += Number(value[index]) * weight;
  return (10 - sum % 10) % 10 === Number(value.at(-1));
}

export function parseExternalCode(raw: unknown): ExternalCodeParseResult {
  if (typeof raw !== "string" || raw.trim().length < 1 || raw.length > 128) return fail("INVALID_EXTERNAL_CODE");
  const value = raw.trim();
  // Les identifiants AIM sont acceptés seulement devant l'unique élément GS1 réellement pris en charge.
  const payload = value.replace(/^\](?:C1|d2)/u, "");
  const sscc = /^(?:\(00\)|00|SSCC:)(\d{18})$/u.exec(payload)?.[1] ?? (/^\d{18}$/u.test(payload) ? payload : null);
  const gtin = /^(?:\(01\)|01|GTIN:)(\d{14})$/u.exec(payload)?.[1] ?? (/^\d{14}$/u.test(payload) ? payload : null);
  const digits = sscc ?? gtin;
  if (digits) return hasValidGs1CheckDigit(digits) ? { code: { kind: sscc ? "GS1_SSCC" : "GS1_GTIN", value: digits }, error: null } : fail("INVALID_GS1_CHECK_DIGIT");
  if (value.startsWith("]") || value.startsWith("(") || /^(?:00|01)\d/u.test(value) || value.includes(String.fromCharCode(29)) || /^(SSCC|GTIN):/iu.test(value)) return fail("UNSUPPORTED_GS1_PAYLOAD");
  if (!/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,79}$/u.test(value) || value.includes("..") || value.includes("://") || /^(?:javascript|data):/iu.test(value)) return fail("INVALID_EXTERNAL_CODE");
  return { code: { kind: "ALIAS", value: value.toUpperCase() }, error: null };
}
function fail(error: NonNullable<ExternalCodeParseResult["error"]>): ExternalCodeParseResult { return { code: null, error }; }
