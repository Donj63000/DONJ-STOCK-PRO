/**
 * Je laisse choisir une valeur creee par l'entreprise, sans exemple preselectionne.
 * La recherche paginee reste disponible et la valeur serveur actuelle reste lisible hors page.
 */
import { useEffect, useId, useState, type ReactElement } from "react";
import type { CatalogueEntryKind } from "@rack-stock-pro/contracts";
import { useCatalogueEntries } from "./useCatalogue";

interface Props {
  kind: CatalogueEntryKind;
  label: string;
  value: string;
  onChange: (id: string) => void;
  onLabelChange?: ((label: string) => void) | undefined;
  selectedLabel?: string | undefined;
  optional?: boolean;
  emptyLabel?: string;
  disabled?: boolean;
}

export function CatalogueEntrySelector({ kind, label, value, onChange, selectedLabel, onLabelChange, optional = false, disabled = false, emptyLabel }: Props): ReactElement {
  const id = useId();
  const [q, setQuery] = useState("");
  const { entries, isLoading, error, page, setPage, total, reload } = useCatalogueEntries(kind, q);
  // Le récapitulatif reprend le libellé déjà chargé. Une recherche sur une autre
  // page ne doit pas remplacer le nom connu par un identifiant technique.
  const currentLabel = entries.find(entry => entry.id === value)?.label;
  useEffect(() => {
    if (!value) onLabelChange?.("");
    else if (currentLabel) onLabelChange?.(currentLabel);
  }, [value, currentLabel, onLabelChange]);
  return <div className="field catalogue-selector">
    <label htmlFor={id}>{label}{optional ? " (facultatif)" : ""}</label>
    <input aria-label={`Rechercher : ${label}`} placeholder="Rechercher dans le catalogue" value={q} onChange={(event) => setQuery(event.target.value)} disabled={disabled} />
    <select id={id} aria-label={label} value={value} disabled={disabled || isLoading} onChange={(event) => onChange(event.target.value)}>
      <option value="">{emptyLabel ?? (optional ? "Non renseigné" : "Choisir une valeur")}</option>
      {value && !entries.some((entry) => entry.id === value) && <option value={value}>{selectedLabel ?? "Valeur actuelle hors liste"}</option>}
      {entries.map((entry) => <option key={entry.id} value={entry.id}>{entry.label}</option>)}
    </select>
    {!isLoading && !error && total === 0 && <small>Aucune valeur. Un responsable peut compléter le catalogue.</small>}
    {error && <span role="alert">{error} <button type="button" onClick={reload}>Réessayer</button></span>}
    {total > 100 && <div className="pagination"><button type="button" disabled={page === 1 || isLoading} onClick={() => setPage(page - 1)}>Precedent</button><span>Page {page}</span><button type="button" disabled={page * 100 >= total || isLoading} onClick={() => setPage(page + 1)}>Suivant</button></div>}
  </div>;
}
