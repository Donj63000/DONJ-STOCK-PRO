/**
 * Je recherche les produits par nom ou reference avec une pagination serveur.
 * Je conserve le libelle selectionne pendant les recherches pour ne jamais remplacer un produit silencieusement.
 */
import { useEffect, useId, useState, type ReactElement } from "react";
import type { ProductDto } from "@rack-stock-pro/contracts";
import { listProducts } from "./catalogueApi";
import { useDebouncedSearch } from "./useCatalogue";

interface Props {
  label: string;
  value: string;
  onChange: (id: string, product: ProductDto | null) => void;
  selectedLabel?: string | undefined;
  disabled?: boolean;
  optional?: boolean;
}

export function ProductSelector({ label, value, onChange, selectedLabel, disabled = false, optional = false }: Props): ReactElement {
  const id = useId();
  const [query, setQuery] = useState("");
  const [page, setPage] = useState(1);
  const [items, setItems] = useState<ProductDto[]>([]);
  const [total, setTotal] = useState(0);
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const search = useDebouncedSearch(query.trim());
  useEffect(() => setPage(1), [search]);
  useEffect(() => {
    let current = true;
    setIsLoading(true);
    setError(null);
    void listProducts({ ...(search ? { q: search } : {}), page, pageSize: 50 })
      .then((response) => { if (current) { setItems(response.items); setTotal(response.total); } })
      .catch((failure: unknown) => { if (current) { setItems([]); setTotal(0); setError(failure instanceof Error ? failure.message : "Produits indisponibles."); } })
      .finally(() => { if (current) setIsLoading(false); });
    return () => { current = false; };
  }, [page, search]);
  return <div className="field catalogue-selector">
    <label htmlFor={id}>{label}</label>
    <input aria-label={`Rechercher : ${label}`} placeholder="Nom ou référence" value={query} onChange={(event) => setQuery(event.target.value)} disabled={disabled} />
    <select id={id} aria-label={label} value={value} disabled={disabled || isLoading} onChange={(event) => {
      const nextId = event.target.value;
      onChange(nextId, items.find((product) => product.id === nextId) ?? null);
    }}>
      <option value="">{optional ? "Tous les produits" : "Choisir un produit"}</option>
      {value && !items.some((product) => product.id === value) && <option value={value}>{selectedLabel ?? "Produit actuel hors liste"}</option>}
      {items.map((product) => <option key={product.id} value={product.id}>{product.reference} — {product.name} ({product.unitLabel})</option>)}
    </select>
    {!isLoading && !error && total === 0 && <small>Aucun produit. Un responsable peut compléter le catalogue.</small>}
    {error && <span role="alert">{error}</span>}
    {total > 50 && <div className="pagination"><button type="button" disabled={page === 1 || isLoading} onClick={() => setPage(page - 1)}>Precedent</button><span>Page {page}</span><button type="button" disabled={page * 50 >= total || isLoading} onClick={() => setPage(page + 1)}>Suivant</button></div>}
  </div>;
}
