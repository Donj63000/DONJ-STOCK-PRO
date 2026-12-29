/**
 * Je charge les referentiels par pages pour garder les formulaires utilisables avec un grand catalogue.
 * Je rejette une reponse devenue obsolete quand la recherche ou la page change.
 */
import { useCallback, useEffect, useState } from "react";
import type { CatalogueEntryDto, CatalogueEntryKind } from "@rack-stock-pro/contracts";
import { listCatalogueEntries } from "./catalogueApi";

export function useDebouncedSearch(value: string): string {
  const [search, setSearch] = useState(value);
  useEffect(() => {
    const timer = window.setTimeout(() => setSearch(value), 250);
    return () => window.clearTimeout(timer);
  }, [value]);
  return search;
}

export function useCatalogueEntries(kind?: CatalogueEntryKind, q = "") {
  const [entries, setEntries] = useState<CatalogueEntryDto[]>([]);
  const [page, setPage] = useState(1);
  const [total, setTotal] = useState(0);
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [revision, setRevision] = useState(0);
  const search = useDebouncedSearch(q.trim());
  const reload = useCallback(() => setRevision((value) => value + 1), []);
  useEffect(() => setPage(1), [kind, search]);
  useEffect(() => {
    let current = true;
    setIsLoading(true);
    setError(null);
    void listCatalogueEntries({ ...(kind ? { kind } : {}), ...(search ? { q: search } : {}), page, pageSize: 100 })
      .then((response) => {
        if (current) { setEntries(response.items); setTotal(response.total); }
      })
      .catch((failure: unknown) => {
        if (current) { setEntries([]); setTotal(0); setError(failure instanceof Error ? failure.message : "Catalogue indisponible."); }
      })
      .finally(() => { if (current) setIsLoading(false); });
    return () => { current = false; };
  }, [kind, page, revision, search]);
  return { entries, page, setPage, total, isLoading, error, reload };
}
