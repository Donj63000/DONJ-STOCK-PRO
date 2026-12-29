/**
 * Je partage les champs de création et de correction des palettes de l'entreprise.
 * Chaque ligne conserve son unité. Le lot, la date et la masse restent facultatifs.
 */
import { useEffect, useRef, useState, type FormEvent, type ReactElement } from "react";
import { CatalogueEntrySelector } from "./CatalogueEntrySelector";
import { DecimalInput } from "./DecimalInput";
import { ProductSelector } from "./ProductSelector";
import { emptyCompositionLine, knownNetWeight, type PalletComposition, type PalletCompositionLine } from "./palletComposition";

interface Props {
  value: PalletComposition;
  onChange: (value: PalletComposition) => void;
  disabled?: boolean;
  editing?: boolean;
  supportLabel?: string | undefined;
  onSupportLabelChange?: ((label: string) => void) | undefined;
  storageCategoryLabel?: string | undefined;
  validationMessage?: string | null;
}

/** Je sépare les mesures physiques et les quantités commerciales, sans convertir les unités du produit en kilogrammes. */
export function PalletCompositionFields({ value, onChange, disabled = false, editing = false, supportLabel, onSupportLabelChange, storageCategoryLabel, validationMessage }: Props): ReactElement {
  const knownWeight = knownNetWeight(value.items);
  return <fieldset className="form-section composition-fields" disabled={disabled}>
    <legend>Composition de la palette</legend>
    <section className="composition-physical" aria-label="Mesures physiques de la palette">
    <h3>Support et mesures physiques</h3>
    <p className="ui-help">Incluez le support dans le poids brut et la hauteur totale de la palette chargée.</p>
    <div className="field-grid ui-field-grid">
      <CatalogueEntrySelector kind="SUPPORT" label="Support palette" value={value.palletSupportId} selectedLabel={supportLabel} onLabelChange={onSupportLabelChange} disabled={disabled} onChange={(palletSupportId) => onChange({ ...value, palletSupportId })} />
      <CatalogueEntrySelector kind="STORAGE_CATEGORY" label="Catégorie de stockage" value={value.storageCategoryId} selectedLabel={storageCategoryLabel} disabled={disabled} optional onChange={(storageCategoryId) => onChange({ ...value, storageCategoryId })} />
      <label className="field"><span>Poids brut palette (kg)</span><DecimalInput label="Poids brut palette" value={value.grossWeightKg} onValue={grossWeightKg => onChange({ ...value, grossWeightKg })} /></label>
      <label className="field"><span>Hauteur totale chargée (mm)</span><input aria-label="Hauteur totale chargee" type="number" min="1" max="10000" step="1" value={value.heightMm} onChange={(event) => onChange({ ...value, heightMm: event.target.value })} /></label>
    </div>
    </section>
    <section className="composition-products" aria-label="Produits et quantités commerciales">
    <div className="section-title-row"><h3>Produits et quantités</h3><span className="ui-badge">{value.items.length} / 20 lignes</span></div>
    <p className="ui-help">Ajoutez une ligne par produit ou par lot. Saisissez la quantité dans l’unité du produit.</p>
    {value.items.map((line, index) => <CompositionLineFields key={index} line={line} index={index} disabled={disabled} editing={editing}
      canRemove={value.items.length > 1} validationMessage={validationMessage ?? null}
      onChange={(patch) => onChange({ ...value, items: value.items.map((item, itemIndex) => itemIndex === index ? { ...item, ...patch } : item) })}
      onRemove={() => onChange({ ...value, items: value.items.filter((_, itemIndex) => itemIndex !== index) })} />)}
    <button type="button" className="secondary-button" disabled={value.items.length >= 20 || disabled} onClick={() => onChange({ ...value, items: [...value.items, emptyCompositionLine()] })}>Ajouter une ligne produit</button>
    </section>
    <output className="weight-total-output" aria-label="Masse nette connue">Masse nette connue : {knownWeight === null ? "Non renseignée" : `${knownWeight.toLocaleString("fr-FR", { maximumFractionDigits: 3 })} kg`}{value.items.some((line) => line.netWeightKg === "") && knownWeight !== null ? " (partielle)" : ""}</output>
  </fieldset>;
}

interface LineProps {
  line: PalletCompositionLine; index: number; disabled: boolean; editing: boolean; canRemove: boolean;
  validationMessage: string | null; onChange: (patch: Partial<PalletCompositionLine>) => void; onRemove: () => void;
}

/** Je garde les détails montés quand ils sont repliés : fermer un panneau ne perd jamais une saisie. */
function CompositionLineFields({ line, index, disabled, editing, canRemove, validationMessage, onChange, onRemove }: LineProps): ReactElement {
  const detailsRef = useRef<HTMLDetailsElement>(null);
  const [detailsOpen, setDetailsOpen] = useState(Boolean(line.lotNumber || line.dlc || line.netWeightKg));
  const number = index + 1;
  useEffect(() => {
    if (!validationMessage || !/(?:lot|date|masse|masses)/iu.test(validationMessage)) return;
    const indicatedLine = /ligne (\d+)/iu.exec(validationMessage);
    if (indicatedLine ? Number(indicatedLine[1]) !== number : index !== 0) return;
    setDetailsOpen(true);
    const details = detailsRef.current;
    if (details) {
      details.open = true;
      const label = /lot/iu.test(validationMessage) ? `Numero de lot ligne ${number}` : /date/iu.test(validationMessage) ? `DLC ligne ${number}` : `Poids net ligne ${number}`;
      details.querySelector<HTMLInputElement>(`[aria-label="${label}"]`)?.focus();
    }
  }, [index, number, validationMessage]);

  /** Je découvre immédiatement le champ refusé par le navigateur avant sa tentative de focus. */
  function revealInvalidField(event: FormEvent<HTMLDetailsElement>): void {
    event.currentTarget.open = true;
    setDetailsOpen(true);
    if (event.target instanceof HTMLElement) event.target.focus();
  }
  return <section className="composition-line" aria-label={`Ligne produit ${number}`}>
    <div className="composition-line-header"><h3>Ligne {number}</h3>{line.unitLabel && <span className="ui-badge">{line.unitLabel}</span>}</div>
    <div className="field-grid ui-field-grid composition-line-required">
      <ProductSelector label={`Produit ligne ${number}`} value={line.productId} selectedLabel={line.productLabel} disabled={disabled} onChange={(productId, product) => onChange({ productId, quantity: productId === line.productId ? line.quantity : "", productLabel: product ? `${product.reference} — ${product.name}` : "", unitLabel: product?.unitLabel ?? "" })} />
      <label className="field"><span>Quantité{line.unitLabel ? ` (${line.unitLabel})` : ""}</span><DecimalInput label={`Quantite ligne ${number}`} value={line.quantity} onValue={quantity => onChange({ quantity })} /></label>
      {editing && <label className="field"><span>État qualité</span><select aria-label={`Qualite ligne ${number}`} value={line.qualityStatus} onChange={(event) => onChange({ qualityStatus: event.target.value as PalletCompositionLine["qualityStatus"] })}><option value="OK">Conforme</option><option value="BLOCKED">Bloqué</option><option value="QUARANTINE">Quarantaine</option><option value="DAMAGED">Abîmé</option></select></label>}
    </div>
    <details ref={detailsRef} className="composition-optional" open={detailsOpen} onToggle={(event) => setDetailsOpen(event.currentTarget.open)} onInvalidCapture={revealInvalidField}>
      <summary className="composition-optional-summary">Lot, date et masse nette <span>Facultatifs{line.lotNumber || line.dlc || line.netWeightKg ? " · renseignés" : ""}</span></summary>
      <div className="field-grid ui-field-grid">
        <label className="field"><span>Numéro de lot (facultatif)</span><input aria-label={`Numero de lot ligne ${number}`} maxLength={64} value={line.lotNumber} onChange={(event) => onChange({ lotNumber: event.target.value })} /></label>
        <label className="field"><span>Date limite (facultative)</span><input aria-label={`DLC ligne ${number}`} type="date" value={line.dlc} onChange={(event) => onChange({ dlc: event.target.value })} /></label>
        <label className="field"><span>Masse nette (kg, facultative)</span><DecimalInput label={`Poids net ligne ${number}`} value={line.netWeightKg} onValue={netWeightKg => onChange({ netWeightKg })} /></label>
      </div>
    </details>
    <div className="ui-actions"><button type="button" className="secondary-button danger" disabled={!canRemove || disabled} onClick={onRemove}>Retirer la ligne {number}</button></div>
  </section>;
}
