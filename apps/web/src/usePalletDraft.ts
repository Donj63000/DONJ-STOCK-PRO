/** Je sérialise les sauvegardes locales du formulaire et propose une reprise explicite, sans aucun appel métier. */
import { useEffect, useRef, useState } from "react";
import { loadPalletDraft, removePalletDraft, savePalletDraft, type PalletDraft, type PalletDraftData } from "./palletDraft";

interface DraftSession { scope: string; revision: number; queue: Promise<void>; blocked: boolean; }

/** L'état local est séparé de l'UUID déjà envoyé : restaurer un brouillon ne rejoue jamais une réception. */
export function usePalletDraft(scope: string | undefined, data: PalletDraftData, enabled: boolean, onRestore: (data: PalletDraftData) => void) {
  const [saved, setSaved] = useState<PalletDraft | null>(null);
  const [ready, setReady] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const session = useRef<DraftSession | null>(null);
  const restore = useRef(onRestore); restore.current = onRestore;
  useEffect(() => {
    let current = true;
    setSaved(null); setReady(false); setNotice(null);
    if (!scope) return;
    const state: DraftSession = { scope, revision: 0, queue: Promise.resolve(), blocked: false };
    session.current = state;
    void loadPalletDraft(scope).then(draft => {
      if (!current) return;
      state.revision = draft?.revision ?? 0; setSaved(draft); setReady(draft === null);
    }).catch(error => { if (current) { state.blocked = true; setNotice(message(error)); } });
    return () => { current = false; if (session.current === state) session.current = null; };
  }, [scope]);

  useEffect(() => {
    const state = session.current;
    if (!ready || !enabled || !state || state.scope !== scope || state.blocked || !hasDraftContent(data)) return;
    const snapshot = structuredClone(data);
    state.queue = state.queue.then(async () => {
      if (state.blocked) return;
      try {
        state.revision = await savePalletDraft(state.scope, state.revision, snapshot);
        if (session.current === state) setNotice("Brouillon conservé sur ce navigateur pour cet opérateur.");
      } catch (error) {
        state.blocked = true;
        if (session.current === state) setNotice(message(error));
      }
    });
  }, [data, enabled, ready, scope]);

  /** Je laisse à l'opérateur le choix de reprendre sa saisie ; les objets seront revalidés au prochain envoi. */
  function resume(): void {
    if (!saved) return;
    restore.current(structuredClone(saved.data)); setSaved(null); setReady(true); setNotice("Brouillon repris. Vérifiez les données et l'emplacement avant confirmation.");
  }
  async function discard(): Promise<void> {
    const state = session.current;
    if (!state || !saved) return;
    try { await removePalletDraft(state.scope, state.revision); state.revision = 0; setSaved(null); setReady(true); setNotice("Brouillon retiré sur votre demande."); }
    catch (error) { state.blocked = true; setNotice(message(error)); }
  }
  /** Après succès serveur, j'attends les écritures engagées avant le retrait, pour ne pas ressusciter l'ancienne saisie. */
  async function clearAfterSuccess(): Promise<void> {
    const state = session.current;
    if (!state || state.scope !== scope) return;
    await state.queue;
    const current = await loadPalletDraft(state.scope);
    if (current && current.revision !== state.revision) throw new Error("Réception enregistrée : un autre onglet conserve un brouillon différent. Vérifiez-le avant une nouvelle réception.");
    if (current) await removePalletDraft(state.scope, current.revision);
    state.revision = 0; setSaved(null); setReady(true); setNotice(null);
  }
  return { saved, notice, resume, discard, clearAfterSuccess };
}

/** Un formulaire vierge ne remplace pas un brouillon d'un autre onglet. */
function hasDraftContent(data: PalletDraftData): boolean {
  return Boolean(data.form.palletSupportId || data.form.grossWeightKg || data.form.heightMm || data.rackCode
    || data.form.items.some(item => item.productId || item.quantity || item.lotNumber || item.dlc));
}
function message(error: unknown): string { return error instanceof Error ? error.message : "Le brouillon n'a pas pu être conservé."; }
