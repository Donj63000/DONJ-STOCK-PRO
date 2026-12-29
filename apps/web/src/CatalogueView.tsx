/**
 * Je donne aux responsables la gestion des produits, unites, familles, formats et supports de leur entreprise.
 * Je garde les archivages motives et les versions serveur : les palettes historiques restent tracables.
 */
import { useCallback, useEffect, useId, useRef, useState, type FormEvent, type KeyboardEvent, type ReactElement } from "react";
import { BookOpenCheck, ChevronRight } from "lucide-react";
import type { CatalogueEntryDto, CatalogueEntryKind, ProductDto } from "@rack-stock-pro/contracts";
import {
  archiveCatalogueEntry, archiveProduct, createCatalogueEntry, createProduct, listCatalogueEntries,
  listProducts, restoreCatalogueEntry, restoreProduct, updateCatalogueEntry, updateProduct,
} from "./catalogueApi";
import { CatalogueEntrySelector } from "./CatalogueEntrySelector";
import { useDebouncedSearch } from "./useCatalogue";
import type { NavigationProtection } from "./uiCapabilities";

const kinds: ReadonlyArray<{ kind: CatalogueEntryKind; label: string }> = [
  { kind: "UNIT", label: "Unités" }, { kind: "FAMILY", label: "Familles" },
  { kind: "FORMAT", label: "Formats" }, { kind: "SUPPORT", label: "Supports palettes" },
  { kind: "STORAGE_CATEGORY", label: "Catégories de stockage" },
];
const emptyProduct = { reference: "", name: "", unitId: "", familyId: "", formatId: "" };
const emptyEntry = { label: "", widthMm: "", depthMm: "", heightMm: "" };

interface CatalogueViewProps {
  readonly canManage?: boolean;
  readonly onNavigationProtectionChange?: (protection: NavigationProtection | null) => void;
  readonly onDirtyStateChange?: (hasUnsavedChanges: boolean) => void;
}

/** Je protège la saisie du responsable sans conserver un brouillon après fermeture du navigateur. */
export function CatalogueView({ canManage = false, onNavigationProtectionChange, onDirtyStateChange }: CatalogueViewProps): ReactElement {
  const [tab, setTab] = useState<"PRODUCT" | CatalogueEntryKind>("PRODUCT");
  const [q, setQuery] = useState("");
  const [page, setPage] = useState(1);
  const [includeArchived, setIncludeArchived] = useState(false);
  const [entries, setEntries] = useState<CatalogueEntryDto[]>([]);
  const [products, setProducts] = useState<ProductDto[]>([]);
  const [total, setTotal] = useState(0);
  const [editing, setEditing] = useState<CatalogueEntryDto | ProductDto | null>(null);
  const [productForm, setProductForm] = useState(emptyProduct);
  const [entryForm, setEntryForm] = useState(emptyEntry);
  const [reason, setReason] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [revision, setRevision] = useState(0);
  const panelId = useId();
  const editorRef = useRef<HTMLFormElement>(null);
  const search = useDebouncedSearch(q.trim());
  const reload = useCallback(() => setRevision((current) => current + 1), []);
  const hasUnsavedChanges = canManage && catalogueFormIsDirty(tab, editing, productForm, entryForm, reason);
  // Je distingue un formulaire modifié d'un envoi incertain : aucun brouillon n'accorde un droit serveur.
  useEffect(() => {
    onDirtyStateChange?.(hasUnsavedChanges);
    return () => onDirtyStateChange?.(false);
  }, [hasUnsavedChanges, onDirtyStateChange]);
  useEffect(() => {
    if (!hasUnsavedChanges) return;
    const warnBeforeClose = (event: BeforeUnloadEvent): void => { event.preventDefault(); event.returnValue = ""; };
    window.addEventListener("beforeunload", warnBeforeClose);
    return () => window.removeEventListener("beforeunload", warnBeforeClose);
  }, [hasUnsavedChanges]);
  useEffect(()=>{onNavigationProtectionChange?.({pending:isSaving,uncertain:false});return()=>onNavigationProtectionChange?.(null);},[isSaving,onNavigationProtectionChange]);
  useEffect(() => {
    let current = true;
    setIsLoading(true);
    setError(null);
    const filters = { ...(search ? { q: search } : {}), page, pageSize: 20, includeArchived };
    const load = async (): Promise<void> => {
      try {
        if (tab === "PRODUCT") {
          const response = await listProducts(filters);
          if (current) { setProducts(response.items); setTotal(response.total); }
        } else {
          const response = await listCatalogueEntries({ ...filters, kind: tab });
          if (current) { setEntries(response.items); setTotal(response.total); }
        }
      } catch (failure) {
        if (current) { setProducts([]); setEntries([]); setTotal(0); setError(readError(failure)); }
      } finally { if (current) setIsLoading(false); }
    };
    void load();
    return () => { current = false; };
  }, [includeArchived, page, revision, search, tab]);

  /** Je repars d'un formulaire vide pour ne jamais recopier le produit d'une autre entreprise. */
  function resetForm(): void {
    setEditing(null); setProductForm(emptyProduct); setEntryForm(emptyEntry); setReason("");
  }

  /** Je demande l'abandon seulement lorsque des valeurs diffèrent de celles chargées dans ce formulaire. */
  function canDiscardDraft(): boolean {
    return !hasUnsavedChanges || window.confirm("Des modifications du catalogue ne sont pas enregistrées. Les abandonner pour continuer ?");
  }

  function chooseTab(next: typeof tab): boolean {
    if (isSaving) return false;
    if (next === tab) return true;
    if (!canDiscardDraft()) return false;
    setPage(1); setTab(next); resetForm(); setMessage(null); setError(null);
    return true;
  }

  /** Ce bouton peut effacer une saisie ; les remises à zéro après succès utilisent directement resetForm. */
  function startNewValue(): boolean {
    if (isSaving || !canDiscardDraft()) return false;
    resetForm(); setMessage(null); setError(null);
    return true;
  }

  /** Les flèches et Début/Fin sélectionnent une rubrique et déplacent le focus comme un onglet natif. */
  function handleTabKey(event: KeyboardEvent<HTMLDivElement>): void {
    if (isSaving) return;
    const tabs = ["PRODUCT", ...kinds.map(item=>item.kind)] as const;
    const current = tabs.indexOf(tab);
    const next = event.key === "ArrowRight" ? (current + 1) % tabs.length : event.key === "ArrowLeft" ? (current + tabs.length - 1) % tabs.length : event.key === "Home" ? 0 : event.key === "End" ? tabs.length - 1 : null;
    if (next === null) return;
    event.preventDefault();
    if (chooseTab(tabs[next]!)) event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="tab"]')[next]?.focus();
  }

  function editItem(item: CatalogueEntryDto | ProductDto): void {
    if (isSaving || editing?.id === item.id || !canDiscardDraft()) return;
    setEditing(item); setReason(""); setError(null); setMessage(null);
    if ("reference" in item) setProductForm({ reference: item.reference, name: item.name, unitId: item.unitId, familyId: item.familyId ?? "", formatId: item.formatId ?? "" });
    else setEntryForm({ label: item.label, widthMm: item.widthMm?.toString() ?? "", depthMm: item.depthMm?.toString() ?? "", heightMm: item.heightMm?.toString() ?? "" });
  }

  /** Je laisse le serveur arbitrer les droits, les doublons et les versions concurrentes. */
  async function save(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    if (!canManage || isSaving) return;
    setError(null); setMessage(null);
    if (tab === "PRODUCT" && (!productForm.reference.trim() || !productForm.name.trim() || !productForm.unitId)) {
      setError("La reference, le nom et l'unite principale du produit sont obligatoires."); return;
    }
    if (tab !== "PRODUCT" && !entryForm.label.trim()) { setError("Le libelle est obligatoire."); return; }
    if (tab === "SUPPORT" && (![entryForm.widthMm, entryForm.depthMm].every(isPositiveInteger) || (entryForm.heightMm !== "" && !isPositiveInteger(entryForm.heightMm)))) {
      setError("La largeur et la profondeur du support doivent etre des millimetres entiers positifs. La hauteur reste facultative."); return;
    }
    setIsSaving(true);
    try {
      if (tab === "PRODUCT") {
        const body = { reference: productForm.reference.trim(), name: productForm.name.trim(), unitId: productForm.unitId, familyId: productForm.familyId || null, formatId: productForm.formatId || null };
        if (editing) await updateProduct(editing.id, { ...body, expectedVersion: editing.version });
        else await createProduct(body);
      } else {
        const body = { label: entryForm.label.trim(), ...(tab === "SUPPORT" ? { widthMm: Number(entryForm.widthMm), depthMm: Number(entryForm.depthMm), heightMm: entryForm.heightMm ? Number(entryForm.heightMm) : null } : {}) };
        if (editing) await updateCatalogueEntry(editing.id, { ...body, expectedVersion: editing.version });
        else await createCatalogueEntry({ ...body, kind: tab });
      }
      setMessage("Catalogue enregistre."); resetForm(); reload();
    } catch (failure) { setError(readError(failure)); }
    finally { setIsSaving(false); }
  }

  /** Je demande un motif explicite et conserve les lignes historiques au lieu de les supprimer. */
  async function changeArchiveState(): Promise<void> {
    if (!editing || !canManage || isSaving) return;
    if (!reason.trim()) { setError("Le motif d'archivage ou de restauration est obligatoire."); return; }
    const restoring = editing.archivedAt !== null;
    const label = "reference" in editing ? editing.name : editing.label;
    if (!window.confirm(`${restoring ? "Restaurer" : "Archiver"} « ${label} » ?`)) return;
    setIsSaving(true); setError(null); setMessage(null);
    try {
      const body = { reason: reason.trim(), expectedVersion: editing.version };
      if (tab === "PRODUCT") {
        if (restoring) await restoreProduct(editing.id, body);
        else await archiveProduct(editing.id, body);
      } else if (restoring) await restoreCatalogueEntry(editing.id, body);
      else await archiveCatalogueEntry(editing.id, body);
      resetForm(); reload(); setMessage(restoring ? "Valeur restauree." : "Valeur archivee. Son historique est conserve.");
    } catch (failure) { setError(readError(failure)); }
    finally { setIsSaving(false); }
  }

  const selectedProduct = editing && "reference" in editing ? editing : null;
  return <section className="workspace catalogue-workspace" aria-labelledby="catalogue-title">
    <header className="workspace-header ui-page-header">
      <h2 id="catalogue-title">Produits et référentiels</h2>
      <span className="ui-badge">{canManage ? "Gestion du catalogue" : "Consultation"}</span>
    </header>
    {/* Le guide n'impose aucune rubrique. Chaque choix passe par la protection de la saisie en cours. */}
    {canManage && <section className="ui-panel catalogue-guide" aria-label="Première configuration du catalogue">
      <BookOpenCheck aria-hidden="true" size={23} />
      <div>
        <h3>Unités → Supports palettes → Produits</h3>
        <p>Commencez par les unités de quantité, puis indiquez les dimensions des supports. Associez chaque produit à une unité.</p>
        <p>Familles, formats et catégories de stockage sont facultatifs.</p>
      </div>
      <button className="secondary-button" type="button" disabled={isSaving}
        onClick={() => { if (chooseTab("UNIT")) editorRef.current?.querySelector<HTMLInputElement>("input")?.focus(); }}>
        Commencer par les unités<ChevronRight size={16} aria-hidden="true" />
      </button>
    </section>}
    <div className="catalogue-tabs ui-tabs" role="tablist" aria-label="Rubriques du catalogue" onKeyDown={handleTabKey}>
      <button className="ui-tab" id={`${panelId}-PRODUCT`} role="tab" disabled={isSaving} tabIndex={tab === "PRODUCT"?0:-1} aria-controls={panelId} aria-selected={tab === "PRODUCT"} type="button" onClick={() => chooseTab("PRODUCT")}>Produits</button>
      {kinds.map(({ kind, label }) => <button className="ui-tab" id={`${panelId}-${kind}`} role="tab" disabled={isSaving} tabIndex={tab === kind?0:-1} aria-controls={panelId} aria-selected={tab === kind} key={kind} type="button" onClick={() => chooseTab(kind)}>{label}</button>)}
    </div>
    {!canManage && <p>Consultation seule. Les responsables stock et administrateurs gèrent le catalogue.</p>}
    {error && <p className="form-message error" role="alert">{error}</p>}
    {message && <p className="form-message success" role="status">{message}</p>}
    {hasUnsavedChanges && <p className="ui-message warning" role="status">Modifications non enregistrées. Enregistrez-les ou choisissez de les abandonner avant de changer de tâche.</p>}
    <div className="content-grid" role="tabpanel" id={panelId} aria-labelledby={`${panelId}-${tab}`}>
      <section className="form-panel ui-panel" aria-label="Valeurs du catalogue" aria-busy={isLoading}>
        <div className="section-title-row"><h3>{tab === "PRODUCT"?"Produits":kinds.find(item=>item.kind===tab)?.label}</h3><span className="ui-badge">{total} {total > 1 ? "valeurs" : "valeur"}</span></div>
        <label className="field"><span>Rechercher</span><input aria-label="Rechercher dans le catalogue" value={q} disabled={isSaving} onChange={(event) => {setPage(1);setQuery(event.target.value);}} /></label>
        <label className="checkbox-field"><input type="checkbox" checked={includeArchived} disabled={isSaving} onChange={(event) => {setPage(1);setIncludeArchived(event.target.checked);}} />Afficher les valeurs archivées</label>
        {isLoading ? <p role="status">Chargement du catalogue...</p> : <>
          {total === 0 && <div className="ui-empty-state"><h3>{q.trim()?"Aucune valeur pour cette recherche":"Aucune valeur"}</h3><p>{q.trim()?"Essayez un autre libellé ou effacez la recherche.":"Le catalogue est prêt à recevoir vos propres références."}</p>{canManage&&!q.trim()&&<button className="secondary-button" type="button" onClick={()=>{if(startNewValue())editorRef.current?.querySelector<HTMLInputElement>("input")?.focus();}}>Ajouter une première valeur</button>}</div>}
          <ul className="stock-item-list ui-list">{(tab === "PRODUCT" ? products : entries).map((item) => <li className="ui-list-item" key={item.id}>
            <strong>{"reference" in item ? `${item.reference} — ${item.name}` : item.label}</strong>
            <span>{"reference" in item ? `Unité de quantité · ${item.unitLabel}` : item.kind === "SUPPORT" ? `${item.widthMm} × ${item.depthMm}${item.heightMm ? ` × ${item.heightMm}` : ""} mm` : ""}</span>
            <span className={`ui-badge ${item.archivedAt?"warning":"success"}`}>{item.archivedAt ? "Archivée" : "Active"}</span>
            {canManage && <button type="button" className="secondary-button" disabled={isSaving} onClick={() => editItem(item)}>Modifier {"reference" in item ? item.reference : item.label}</button>}
          </li>)}</ul>
        </>}
        <nav className="pagination ui-pagination" aria-label="Pagination catalogue"><button className="secondary-button" type="button" disabled={page <= 1 || isLoading || isSaving || q.trim() !== search} onClick={() => setPage(page - 1)}>Page précédente</button><span aria-live="polite">Page {page} — {total} {total > 1 ? "résultats" : "résultat"}</span><button className="secondary-button" type="button" disabled={page * 20 >= total || isLoading || isSaving || q.trim() !== search} onClick={() => setPage(page + 1)}>Page suivante</button></nav>
      </section>
      {canManage && <form ref={editorRef} className="form-panel ui-panel catalogue-editor" aria-label={editing?"Modification catalogue":"Ajout catalogue"} onSubmit={(event) => void save(event)} noValidate>
        <h3>{editing ? "Modifier une valeur" : "Ajouter une valeur"}</h3>
        <fieldset disabled={isSaving || editing?.archivedAt != null} className="form-section">
          {tab === "PRODUCT" ? <>
            <label className="field"><span>Référence produit</span><input aria-label="Reference produit" disabled={selectedProduct?.unitLockedAt != null} maxLength={80} value={productForm.reference} onChange={(event) => setProductForm({ ...productForm, reference: event.target.value })} /></label>
            <label className="field"><span>Nom produit</span><input aria-label="Nom produit" maxLength={160} value={productForm.name} onChange={(event) => setProductForm({ ...productForm, name: event.target.value })} /></label>
            <CatalogueEntrySelector kind="UNIT" label="Unité principale" value={productForm.unitId} selectedLabel={selectedProduct?.unitLabel} disabled={selectedProduct?.unitLockedAt != null} onChange={(unitId) => setProductForm({ ...productForm, unitId })} />
            <small>La référence et l’unité restent fixes après la première utilisation du produit. Les quantités ne sont jamais converties automatiquement.</small>
            <CatalogueEntrySelector kind="FAMILY" label="Famille" value={productForm.familyId} selectedLabel={selectedProduct?.familyLabel ?? undefined} onChange={(familyId) => setProductForm({ ...productForm, familyId })} optional />
            <CatalogueEntrySelector kind="FORMAT" label="Format" value={productForm.formatId} selectedLabel={selectedProduct?.formatLabel ?? undefined} onChange={(formatId) => setProductForm({ ...productForm, formatId })} optional />
          </> : <>
            <label className="field"><span>Libellé</span><input aria-label="Libelle" maxLength={160} value={entryForm.label} onChange={(event) => setEntryForm({ ...entryForm, label: event.target.value })} /></label>
            {tab === "SUPPORT" && <div className="field-grid">{(["widthMm", "depthMm", "heightMm"] as const).map((field) => <label className="field" key={field}><span>{field === "widthMm" ? "Largeur (mm)" : field === "depthMm" ? "Profondeur (mm)" : "Hauteur (mm, facultative)"}</span><input type="number" min="1" step="1" value={entryForm[field]} onChange={(event) => setEntryForm({ ...entryForm, [field]: event.target.value })} /></label>)}</div>}
          </>}
          <button className="primary-button" type="submit">{isSaving ? "Enregistrement..." : "Enregistrer"}</button>
        </fieldset>
        {editing && <><label className="field"><span>Motif d'archivage ou restauration</span><input aria-label="Motif catalogue" value={reason} disabled={isSaving} onChange={(event) => setReason(event.target.value)} maxLength={1000} /></label><button className="secondary-button" type="button" disabled={isSaving} onClick={() => void changeArchiveState()}>{editing.archivedAt ? "Restaurer" : "Archiver"}</button></>}
        <button className="secondary-button" type="button" disabled={isSaving} onClick={startNewValue}>Nouveau / Annuler</button>
      </form>}
    </div>
  </section>;
}

/** Je compare chaque valeur au produit ou à la rubrique lus : une simple sélection n'est pas une modification. */
function catalogueFormIsDirty(
  tab: "PRODUCT" | CatalogueEntryKind,
  editing: CatalogueEntryDto | ProductDto | null,
  product: typeof emptyProduct,
  entry: typeof emptyEntry,
  reason: string,
): boolean {
  if (reason !== "") return true;
  if (tab === "PRODUCT") {
    const baseline = editing && "reference" in editing
      ? { reference: editing.reference, name: editing.name, unitId: editing.unitId, familyId: editing.familyId ?? "", formatId: editing.formatId ?? "" }
      : emptyProduct;
    return (Object.keys(emptyProduct) as Array<keyof typeof emptyProduct>).some(key => product[key] !== baseline[key]);
  }
  const baseline = editing && "label" in editing
    ? { label: editing.label, widthMm: editing.widthMm?.toString() ?? "", depthMm: editing.depthMm?.toString() ?? "", heightMm: editing.heightMm?.toString() ?? "" }
    : emptyEntry;
  return (Object.keys(emptyEntry) as Array<keyof typeof emptyEntry>).some(key => entry[key] !== baseline[key]);
}

function isPositiveInteger(value: string): boolean { return /^\d+$/u.test(value) && Number.isSafeInteger(Number(value)) && Number(value) > 0; }
function readError(error: unknown): string { return error instanceof Error ? error.message : "Impossible : le catalogue n'a pas pu etre enregistre."; }
