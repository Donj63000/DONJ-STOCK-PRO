/**
 * Je fournis uniquement aux tests un catalogue simule, comme s'il avait ete cree par une entreprise.
 * Les valeurs ne sont jamais chargees par l'application et ne remplacent pas un referentiel serveur.
 */
import type { CatalogueEntryDto, ListCatalogueEntriesQuery, ProductDto } from "@rack-stock-pro/contracts";

export const testCatalogueEntries: CatalogueEntryDto[] = [
  ["unit-kg", "UNIT", "kg"], ["pieces", "UNIT", "pieces"],
  ["CARTON", "FAMILY", "Carton"], ["FILM", "FAMILY", "Film"], ["RUBAN", "FAMILY", "Ruban"],
  ["PLAQUES", "FORMAT", "Plaques"], ["ROULEAU", "FORMAT", "Rouleau"], ["LOT4", "FORMAT", "Lot de 4"], ["50_M", "FORMAT", "50 m"],
  ["STANDARD", "STORAGE_CATEGORY", "Standard"], ["FRAGILE", "STORAGE_CATEGORY", "Fragile"], ["DRY", "STORAGE_CATEGORY", "Au sec"],
  ["EPAL_1_EURO", "SUPPORT", "Palette Europe"], ["H1_PLASTIC_1200_800", "SUPPORT", "Palette plastique"],
].map(([id, kind, label]) => ({ id: id!, kind: kind as CatalogueEntryDto["kind"], label: label!, widthMm: kind === "SUPPORT" ? 1200 : null, depthMm: kind === "SUPPORT" ? 800 : null, heightMm: null, version: 1, archivedAt: null }));

export const testCatalogueProducts: ProductDto[] = [{ id: "product-default", reference: "REFERENCE-LIBRE", name: "Produit choisi par l'entreprise", unitId: "unit-kg", unitLabel: "kg", familyId: null, familyLabel: null, formatId: null, formatLabel: null, version: 1, archivedAt: null, unitLockedAt: null }];

export function testListCatalogueEntries(query: ListCatalogueEntriesQuery = {}) {
  const items = testCatalogueEntries.filter((entry) => !query.kind || entry.kind === query.kind);
  return Promise.resolve({ items, total: items.length, page: 1, pageSize: 100 });
}
export function testListProducts() { return Promise.resolve({ items: testCatalogueProducts, total: testCatalogueProducts.length, page: 1, pageSize: 50 }); }
