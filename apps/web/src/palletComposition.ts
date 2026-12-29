/**
 * Je prepare la composition libre des palettes sans confondre quantites et kilogrammes.
 * Les controles rapides evitent les saisies incompletes ; le serveur reste responsable du stock.
 */
import type { CreatePalletItemRequest, PalletItemQualityStatusDto, StockPalletItemSummary } from "@rack-stock-pro/contracts";

export interface PalletCompositionLine {
  productId: string;
  productLabel: string;
  unitLabel: string;
  quantity: string;
  lotNumber: string;
  dlc: string;
  netWeightKg: string;
  qualityStatus: PalletItemQualityStatusDto;
}
export interface PalletComposition {
  palletSupportId: string;
  storageCategoryId: string;
  grossWeightKg: string;
  heightMm: string;
  items: PalletCompositionLine[];
}
export function emptyCompositionLine(): PalletCompositionLine {
  return { productId: "", productLabel: "", unitLabel: "", quantity: "", lotNumber: "", dlc: "", netWeightKg: "", qualityStatus: "OK" };
}
export function emptyComposition(): PalletComposition {
  return { palletSupportId: "", storageCategoryId: "", grossWeightKg: "", heightMm: "", items: [emptyCompositionLine()] };
}
/** Seule la qualité propre à la ligne est corrigible. Un lot bloqué
 * garde sa décision indépendante, même si on rectifie le poids du support. */
export function compositionLineFromItem(item: StockPalletItemSummary): PalletCompositionLine {
  return { productId: item.productId, productLabel: `${item.productReference} — ${item.productName}`, unitLabel: item.unitLabel, quantity: item.quantity,
    lotNumber: item.batchLotNumber ?? "", dlc: item.dlc?.slice(0, 10) ?? "", netWeightKg: item.netWeightKg ?? "", qualityStatus: item.lineQualityStatus ?? item.qualityStatus };
}
/** Je transforme les champs vides en absence reelle, sans fabriquer de lot ou de masse. */
export function compositionItemRequest(item: PalletCompositionLine): CreatePalletItemRequest {
  return { productId: item.productId, quantity: item.quantity.trim(), lotNumber: item.lotNumber.trim().toUpperCase() || null,
    dlc: item.dlc || null, netWeightKg: item.netWeightKg.trim() || null };
}
function isPositiveDecimal(value: string): boolean {
  return /^\d+(?:\.\d{1,3})?$/u.test(value.trim()) && Number(value) > 0 && Number(value) <= 999999999.999;
}
/** Je somme seulement les masses renseignees, jamais les quantites d'unites differentes. */
export function knownNetWeight(items: readonly PalletCompositionLine[]): number | null {
  const known = items.filter((item) => item.netWeightKg.trim() !== "");
  return known.length ? known.reduce((sum, item) => sum + Math.round(Number(item.netWeightKg) * 1000), 0) / 1000 : null;
}
/** La réception au quai peut conserver une mesure encore inconnue ; toute autre admission reste strictement mesurée. */
export function validateComposition(form: PalletComposition, options: {allowUnknownPhysical?:boolean; editing?:boolean} = {}): string | null {
  if (!form.palletSupportId) return "Impossible : choisissez un support palette dans le catalogue.";
  if ((!options.allowUnknownPhysical || form.grossWeightKg.trim()) && !isPositiveDecimal(form.grossWeightKg)) return "Impossible : le poids brut doit etre positif, avec au maximum trois decimales.";
  const height = Number(form.heightMm);
  if ((!options.allowUnknownPhysical || form.heightMm.trim()) && (!Number.isInteger(height) || height < 1 || height > 10000)) return "Impossible : la hauteur totale chargee doit etre comprise entre 1 et 10000 mm.";
  if (form.items.length < 1 || form.items.length > 20) return "Impossible : une palette doit contenir entre 1 et 20 lignes.";
  const seen = new Set<string>();
  const dates = new Map<string, string>();
  for (const [index, item] of form.items.entries()) {
    if (!item.productId) return `Impossible : choisissez le produit de la ligne ${index + 1}.`;
    if (!isPositiveDecimal(item.quantity)) return `Impossible : la quantite de la ligne ${index + 1} doit etre positive, avec au maximum trois decimales.`;
    if (item.netWeightKg.trim() && !isPositiveDecimal(item.netWeightKg)) return `Impossible : la masse nette de la ligne ${index + 1} doit etre positive si elle est renseignee.`;
    const lot = item.lotNumber.trim().toUpperCase();
    if (lot && (lot.length > 64 || !/^[A-Z0-9][A-Z0-9._/ -]*$/u.test(lot))) return `Impossible : le numero de lot de la ligne ${index + 1} est invalide (64 caracteres maximum).`;
    if (item.dlc && (!/^\d{4}-\d{2}-\d{2}$/u.test(item.dlc) || !Number.isFinite(Date.parse(item.dlc)) || new Date(item.dlc).toISOString().slice(0, 10) !== item.dlc)) return `Impossible : la date de la ligne ${index + 1} est invalide.`;
    // Une ligne abîmée et une ligne conforme du même lot coexistent après
    // reclassement. Sans lot, la date distingue deux arrivages du même article.
    const batch = JSON.stringify([item.productId, lot]);
    if (lot && item.dlc) {
      if (dates.has(batch) && dates.get(batch) !== item.dlc) return "Deux dates différentes ont été saisies pour le même lot.";
      dates.set(batch, item.dlc);
    }
    const key = JSON.stringify([batch, lot ? "" : item.dlc, options.editing ? item.qualityStatus : "OK"]);
    if (seen.has(key)) return "La même ligne a été saisie deux fois. Regroupez ses quantités ou vérifiez le lot.";
    seen.add(key);
  }
  if (form.grossWeightKg.trim() && (knownNetWeight(form.items) ?? 0) > Number(form.grossWeightKg)) return "Impossible : les masses nettes connues depassent le poids brut.";
  return null;
}
