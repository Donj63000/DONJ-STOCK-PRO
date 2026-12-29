/**
 * Je rassemble les appels du catalogue personnalisable de l'entreprise.
 * Je reutilise le client securise de l'application pour conserver session, CSRF et erreurs metier.
 */
import type {
  ArchiveCatalogueRequest, CatalogueEntryMutationResponse, CreateCatalogueEntryRequest,
  CreateProductRequest, ListCatalogueEntriesQuery, ListCatalogueEntriesResponse,
  ListProductsQuery, ListProductsResponse, ProductMutationResponse, RestoreCatalogueRequest,
  UpdateCatalogueEntryRequest, UpdateProductRequest,
} from "@rack-stock-pro/contracts";
import { apiRequest } from "./apiClient";

/** Je transporte seulement les filtres declares, sans construire de SQL dans le navigateur. */
function queryString(query: object): string {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) {
    if (value !== undefined && value !== null && value !== "") params.set(key, String(value));
  }
  return params.size ? `?${params.toString()}` : "";
}

export function listCatalogueEntries(query: ListCatalogueEntriesQuery = {}): Promise<ListCatalogueEntriesResponse> {
  return apiRequest(`/catalogue/entries${queryString(query)}`);
}
export function listProducts(query: ListProductsQuery = {}): Promise<ListProductsResponse> {
  return apiRequest(`/catalogue/products${queryString(query)}`);
}
function jsonMutation(method: string, body: object): RequestInit {
  return { method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) };
}
export function createCatalogueEntry(body: CreateCatalogueEntryRequest): Promise<CatalogueEntryMutationResponse> {
  return apiRequest("/catalogue/entries", jsonMutation("POST", body));
}
export function updateCatalogueEntry(id: string, body: UpdateCatalogueEntryRequest): Promise<CatalogueEntryMutationResponse> {
  return apiRequest(`/catalogue/entries/${encodeURIComponent(id)}`, jsonMutation("PATCH", body));
}
export function archiveCatalogueEntry(id: string, body: ArchiveCatalogueRequest): Promise<CatalogueEntryMutationResponse> {
  return apiRequest(`/catalogue/entries/${encodeURIComponent(id)}/archive`, jsonMutation("POST", body));
}
export function restoreCatalogueEntry(id: string, body: RestoreCatalogueRequest): Promise<CatalogueEntryMutationResponse> {
  return apiRequest(`/catalogue/entries/${encodeURIComponent(id)}/restore`, jsonMutation("POST", body));
}
export function createProduct(body: CreateProductRequest): Promise<ProductMutationResponse> {
  return apiRequest("/catalogue/products", jsonMutation("POST", body));
}
export function updateProduct(id: string, body: UpdateProductRequest): Promise<ProductMutationResponse> {
  return apiRequest(`/catalogue/products/${encodeURIComponent(id)}`, jsonMutation("PATCH", body));
}
export function archiveProduct(id: string, body: ArchiveCatalogueRequest): Promise<ProductMutationResponse> {
  return apiRequest(`/catalogue/products/${encodeURIComponent(id)}/archive`, jsonMutation("POST", body));
}
export function restoreProduct(id: string, body: RestoreCatalogueRequest): Promise<ProductMutationResponse> {
  return apiRequest(`/catalogue/products/${encodeURIComponent(id)}/restore`, jsonMutation("POST", body));
}
