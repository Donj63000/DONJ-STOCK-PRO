/**
 * Je garde une observation par position. La douchette fait avancer la saisie
 * sans écrire. Seul le bouton de confirmation envoie le relevé au serveur.
 */
import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import type { InventoryObservationDto, InventoryPositionDto, InventorySessionDto } from "@rack-stock-pro/contracts";
import { apiRequest } from "./apiClient";
import type { useInventoryAction } from "./useInventoryAction";

type Result = { code: string; row?: InventoryPositionDto; error?: string };
type Props = {
  session: InventorySessionDto;
  positions: InventoryPositionDto[];
  selected: InventoryPositionDto | null;
  frozen: boolean;
  action: ReturnType<typeof useInventoryAction>;
  onRecorded: (result: InventoryObservationDto) => void;
  onEdit: () => void;
};

/** Au-delà de la page courante je demande uniquement l'adresse exacte au serveur.
 * Ni une ancienne réponse ni une autre ligne de la liste ne vaut preuve du contenu. */
function useCountedPosition(sessionId: string, code: string, positions: InventoryPositionDto[], retry: number) {
  const local = positions.find(position => position.locationCode === code);
  const [lookup, setLookup] = useState<Result | null>(null);
  useEffect(() => {
    setLookup(null);
    if (!code || local) return;
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      const url = `/inventory/sessions/${sessionId}/positions?locationCode=${encodeURIComponent(code)}` as const;
      void apiRequest<InventoryPositionDto[]>(url, { signal: controller.signal, cache: "no-store" }).then(rows => {
        if (controller.signal.aborted) return;
        const row = rows.find(item => item.locationCode === code);
        setLookup(row ? { code, row } : { code, error: "Position hors de cet inventaire. Vérifiez le code ou la session." });
      }).catch(() => {
        if (!controller.signal.aborted) setLookup({ code, error: "Position non vérifiée. Vérifiez la connexion puis réessayez." });
      });
    }, 220);
    return () => { window.clearTimeout(timer); controller.abort(); };
  }, [code, local, sessionId, retry]);
  if (local) return { code, row: local };
  return lookup?.code === code ? lookup : null;
}

/** Le parent change la clé du compteur à chaque session, sélection ou confirmation
 * certaine. Une coupure laisse la preuve locale et le formulaire intacts. */
export function InventoryCounter({ session, positions, selected, frozen, action, onRecorded, onEdit }: Props) {
  const [locationCode, setLocationCode] = useState(selected?.locationCode ?? "");
  const [palletCode, setPalletCode] = useState("");
  const [empty, setEmpty] = useState(false);
  const [notes, setNotes] = useState("");
  const [count, setCount] = useState(false);
  const [quantities, setQuantities] = useState<Record<string, string>>({});
  const [changeNotice, setChangeNotice] = useState("");
  const [retry, setRetry] = useState(0);
  const location = useRef<HTMLInputElement>(null);
  const pallet = useRef<HTMLInputElement>(null);
  const focused = useRef(false);
  const code = locationCode.trim().toUpperCase();
  const scanned = palletCode.trim().toUpperCase();
  const lookup = useCountedPosition(session.id, code, positions, retry);
  const position = lookup?.row;
  const matches = Boolean(position && scanned && position.expectedPalletCode === scanned);
  const canCountLines = !empty && matches && !!position?.expectedItems.length;
  const complete = !count || (canCountLines && position?.expectedItems.every(item =>
    /^\d{1,9}(?:[.,]\d{1,3})?$/u.test(quantities[item.id] ?? "")));
  const canSend = !!position && (empty || !!scanned) && complete;

  // Je donne la main à la douchette à l'ouverture, sans voler le curseur après une erreur.
  useEffect(() => {
    if (frozen || focused.current) return;
    focused.current = true;
    const field = selected ? pallet.current : location.current;
    field?.focus({ preventScroll: true });
    field?.scrollIntoView?.({ block: "nearest" });
  }, [selected, frozen]);

  /** Un code différent ne peut pas réutiliser les quantités ni la note du précédent. */
  function clearContents() {
    setCount(false);
    setQuantities({});
    setNotes("");
    onEdit();
  }
  function changeLocation(value: string) {
    if (value.trim().toUpperCase() !== code) {
      if (palletCode || empty || count || notes) setChangeNotice("Position modifiée. Relevez de nouveau la palette, les quantités et la note.");
      clearContents();
      setEmpty(false);
      setPalletCode("");
    }
    setLocationCode(value);
  }
  /** Entrée clôt la lecture du code. Même un second retour du lecteur ne valide rien. */
  function finishCode(event: KeyboardEvent<HTMLInputElement>, address: boolean) {
    if (event.key !== "Enter") return;
    event.preventDefault();
    if (address && code) {
      if (!empty) { pallet.current?.focus(); pallet.current?.select(); }
    } else if (!address && scanned) {
      event.currentTarget.select();
    }
  }
  async function observe() {
    if (frozen || !canSend || !position) return;
    const result = await action.run<InventoryObservationDto>(`/inventory/sessions/${session.id}/observations`, {
      expectedSessionVersion: session.version, locationCode: code, palletCode: empty ? null : scanned,
      ...(count ? { quantities: position.expectedItems.map(item => ({ sourceLineId: item.id, quantity: quantities[item.id]?.replace(",", ".") })) } : {}),
      ...(notes.trim() ? { notes: notes.trim() } : {}),
    });
    if (result) onRecorded(result);
  }

  return <section className="inventory-counter" aria-label="Relevé de la position">
    <fieldset disabled={frozen}>
      <legend>Observation physique à confirmer</legend>
      <div className="inventory-codes">
        <label className="field">Position scannée
          <input ref={location} autoComplete="off" maxLength={96} required enterKeyHint="next" value={locationCode}
            onChange={event => changeLocation(event.currentTarget.value)} onKeyDown={event => finishCode(event, true)} />
        </label>
        {!empty && <label className="field">Palette scannée
          <input ref={pallet} autoComplete="off" maxLength={120} required value={palletCode} disabled={!code}
            onChange={event => {
              const value = event.currentTarget.value;
              if (value.trim().toUpperCase() !== scanned) {
                if (notes || count) setChangeNotice("Palette modifiée. Vérifiez à nouveau les quantités et la note.");
                clearContents();
              }
              setPalletCode(value);
            }} onKeyDown={event => finishCode(event, false)} />
        </label>}
      </div>
      {code && !lookup && <p role="status">Vérification de la position…</p>}
      {lookup?.error && <div role="alert">{lookup.error} <button type="button" onClick={() => setRetry(value => value + 1)}>Revérifier la position</button></div>}
      {changeNotice && <p role="status">{changeNotice}</p>}
      <label className="inventory-check"><input type="checkbox" checked={empty} disabled={!code} onChange={event => {
        clearContents(); setEmpty(event.currentTarget.checked); setPalletCode(""); setChangeNotice("");
      }} />Position constatée vide</label>
      {position && !empty && scanned && !matches && <p role="status">Cette palette diffère du relevé initial. Vérifiez les deux codes avant de signaler l’écart.</p>}
      {canCountLines && <label className="inventory-check"><input type="checkbox" checked={count} onChange={event => {
        // Une nouvelle saisie reprend bien le relevé courant. Je retire le rappel du précédent.
        setChangeNotice(""); setCount(event.currentTarget.checked); setQuantities({});
      }} />Compter aussi toutes les lignes de contenu</label>}
      {count && canCountLines && position?.expectedItems.map(item => <label key={item.id} className="field">
        Quantité observée {item.productName} ({item.productReference}), {item.lotNumber ? `lot ${item.lotNumber}` : "sans lot"}, en {item.unit}
        <input required inputMode="decimal" maxLength={13} value={quantities[item.id] ?? ""} onChange={event => {
          const value = event.currentTarget.value;
          setQuantities(previous => ({ ...previous, [item.id]: value }));
        }} />
      </label>)}
      {count && !complete && <p>Indiquez chaque quantité, avec trois décimales au maximum. Saisissez 0 si le produit est absent.</p>}
      <label className="field">Note terrain<textarea rows={2} value={notes} maxLength={500} onChange={event => {
        setChangeNotice(""); setNotes(event.currentTarget.value);
      }} /></label>
      <button type="button" className="inventory-confirm" disabled={!canSend} onClick={() => void observe()}>Confirmer l'observation</button>
    </fieldset>
  </section>;
}
