/**
 * Commentaire pedagogique :
 * Ce fichier concerne les regles metier pures partagees entre backend et frontend.
 * Le fichier garde une responsabilite limitee pour que le projet reste maintenable.
 * Je commente ce code pour rendre l intention lisible et eviter les modifications futures dangereuses.
 * Les commentaires expliquent l intention metier sans changer le comportement du code.
 */
export type ScannedCodeKind = "PALLET" | "LOCATION" | "RACK" | "POSITION";
/** Une position hors rack possède une adresse stable, sans niveau ni profondeur inventés. */
export interface ParsedPositionCode { kind:"POSITION";rawValue:string;code:string;siteCode:string;zoneCode:string;positionCode:string; }

export interface ParsedPalletCode {
  kind: "PALLET";
  rawValue: string;
  code: string;
}

export interface ParsedLocationCode {
  kind: "LOCATION";
  rawValue: string;
  code: string;
  siteCode: string;
  zoneCode: string;
  aisle: string;
  bay: number;
  level: number;
  depth: number;
}

export interface ParsedRackCode {
  kind: "RACK";
  rawValue: string;
  code: string;
  siteCode: string;
  zoneCode: string;
  aisle: string;
  bay: number;
}

export type ParsedScannedCode = ParsedPalletCode | ParsedLocationCode | ParsedRackCode | ParsedPositionCode;

export type ScanCodeParseErrorCode = "INVALID_TYPE" | "EMPTY" | "TOO_LONG" | "DANGEROUS_VALUE" | "UNKNOWN_FORMAT";

export interface ScanCodeParseError {
  code: ScanCodeParseErrorCode;
  message: string;
}

export interface ScanCodeParseResult {
  parsedCode: ParsedScannedCode | null;
  error: ScanCodeParseError | null;
}

const maxScannedCodeLength = 96;
/** Les formulaires et le scan acceptent les étiquettes historiques. À partir du million
 * je conserve tous les chiffres, sans zéro supplémentaire devant le numéro. */
export const palletCodeInputPattern = "PAL-[0-9]{4}-(?:[0-9]{6}|[1-9][0-9]{6,8})";
const palletCodePattern = new RegExp(`^${palletCodeInputPattern}$`, "u");
const locationCodePattern =
  /^([A-Z0-9]+)-([A-Z0-9]+)-([A-Z0-9]+)-([0-9]{2})-N([1-9][0-9]*)-P(0[1-9]|[1-9][0-9])$/u;
const rackCodePattern = /^([A-Z0-9]+)-([A-Z0-9]+)-([A-Z0-9]+)-([0-9]{2})$/u;

/**
 * Je transforme une valeur scannee ou saisie en code reconnu par le metier.
 *
 * Point important : scanner ne veut pas dire "autoriser". Cette fonction identifie seulement
 * une palette, un emplacement ou un rack. Les actions critiques restent validees plus tard
 * par l'API, avec utilisateur, role, transaction et audit.
 */
export function parseScannedCode(value: unknown): ScanCodeParseResult {
  /**
   * Je traite la saisie comme non fiable.
   * Un QR peut etre abime, colle au mauvais endroit, copie, ou contenir une valeur dangereuse.
   */
  if (typeof value !== "string") {
    return failure("INVALID_TYPE", "Code non reconnu. Saisissez le code manuellement.");
  }

  const rawValue = value.trim();

  if (rawValue.length === 0) {
    return failure("EMPTY", "Code non reconnu. Saisissez le code manuellement.");
  }

  if (rawValue.length > maxScannedCodeLength) {
    return failure("TOO_LONG", "Code non reconnu : la valeur scannee est trop longue.");
  }

  if (containsDangerousScanValue(rawValue)) {
    return failure("DANGEROUS_VALUE", "Code non reconnu. Verifiez l'etiquette ou saisissez le code manuellement.");
  }

  const code = normalizeScannedPayload(rawValue);

  /**
   * L'ordre de reconnaissance est volontaire :
   * palette complete d'abord, emplacement complet ensuite, rack/travee enfin.
   * Cela evite qu'un code long soit classe trop tot comme code court.
   */
  if (palletCodePattern.test(code)) {
    return success({ kind: "PALLET", rawValue, code });
  }
  const positionMatch=/^POS-([A-Z0-9]+)-([A-Z0-9]+)-([A-Z][A-Z0-9]{0,11})$/u.exec(code);
  if(positionMatch)return success({kind:"POSITION",rawValue,code,siteCode:requireMatch(positionMatch[1]),zoneCode:requireMatch(positionMatch[2]),positionCode:requireMatch(positionMatch[3])});

  const locationMatch = locationCodePattern.exec(code);

  if (locationMatch) {
    return success({
      kind: "LOCATION",
      rawValue,
      code,
      siteCode: requireMatch(locationMatch[1]),
      zoneCode: requireMatch(locationMatch[2]),
      aisle: requireMatch(locationMatch[3]),
      bay: Number(locationMatch[4]),
      level: Number(locationMatch[5]),
      depth: Number(locationMatch[6]),
    });
  }

  const rackMatch = rackCodePattern.exec(code);

  if (rackMatch) {
    return success({
      kind: "RACK",
      rawValue,
      code,
      siteCode: requireMatch(rackMatch[1]),
      zoneCode: requireMatch(rackMatch[2]),
      aisle: requireMatch(rackMatch[3]),
      bay: Number(rackMatch[4]),
    });
  }

  return failure("UNKNOWN_FORMAT", "Code non reconnu. Verifiez l'etiquette ou saisissez le code manuellement.");
}

export function isScannedPalletCode(value: unknown): value is string {
  return parseScannedCode(value).parsedCode?.kind === "PALLET";
}

export function isScannedLocationCode(value: unknown): value is string {
  return parseScannedCode(value).parsedCode?.kind === "LOCATION";
}

export function isScannedRackCode(value: unknown): value is string {
  return parseScannedCode(value).parsedCode?.kind === "RACK";
}

function normalizeScannedPayload(rawValue: string): string {
  /**
   * Je retire les espaces et caracteres de controle qui peuvent venir d'une douchette clavier.
   * Je garde ensuite un format majuscule stable pour que la camera, la douchette et la saisie
   * manuelle donnent le meme resultat.
   */
  const compactCode = Array.from(rawValue)
    .filter((character) => {
      const codePoint = character.codePointAt(0) ?? 0;

      return codePoint > 31 && codePoint !== 127 && !/\s/u.test(character);
    })
    .join("")
    .toUpperCase();
  const prefixedCodeMatch = /^(?:PALLET|LOCATION|EMPLACEMENT|RACK):(.+)$/u.exec(compactCode);

  return prefixedCodeMatch?.[1] ?? compactCode;
}

function success(parsedCode: ParsedScannedCode): ScanCodeParseResult {
  return { parsedCode, error: null };
}

function failure(code: ScanCodeParseErrorCode, message: string): ScanCodeParseResult {
  return { parsedCode: null, error: { code, message } };
}

function containsDangerousScanValue(value: string): boolean {
  /**
   * Un QR ne doit jamais ouvrir une URL, executer du JavaScript ou transporter un chemin.
   * Je refuse donc ces motifs avant meme de tenter une resolution metier.
   */
  const normalizedValue = value.toLowerCase();

  return (
    normalizedValue.includes("://") ||
    normalizedValue.includes("javascript:") ||
    normalizedValue.includes("data:") ||
    /[<>{}[\]\\]/u.test(value) ||
    value.includes("..") ||
    value.includes("/") ||
    value.includes("|")
  );
}

function requireMatch(value: string | undefined): string {
  if (!value) {
    throw new Error("Segment de code scanne introuvable.");
  }

  return value;
}
