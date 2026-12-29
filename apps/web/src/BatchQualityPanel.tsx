/** Je présente une décision de lot et ses impacts sur tous les sites, sans déplacer ni blanchir les palettes. */
import { formatMeasure } from "./formatMeasure";
import { useEffect, useRef, useState, type FormEvent, type ReactElement } from "react";
import type { BatchQualityImpacts, BatchQualityMovementImpact, BatchQualityPalletImpact, DecideBatchQualityResponse, ListBatchQualityResponse, PalletItemQualityStatusDto } from "@rack-stock-pro/contracts";
import { ProductSelector } from "./ProductSelector";
import { decideBatchQuality, getBatchMovementImpacts, getBatchPalletImpacts, getBatchQualityResult, listBatchQuality } from "./batchQualityApi";
import { isDefiniteStockMutationRefusal } from "./PalletReclassificationPanel";
import { loadStockMutationIntent, removeStockMutationIntent, saveStockMutationIntent, type StoredStockMutationIntent } from "./stockMutationIntent";

import { movementTypeLabels, palletStatusLabels, qualityLabels } from "./productLabels";
import { UiButton, UiMessage, UiPanel } from "./ui";
import { useNavigationProtectionReporter } from "./uiCapabilities";

interface Props {
    standalone?: boolean;
    initialProductId?: string | undefined;
    initialLot?: string | undefined;
    contextScope?: string | undefined;
    onChanged: () => void;
}

/** Depuis la fiche je privilégie le lot de la ligne affichée. Dans le menu
 * je laisse le responsable rechercher un lot même s'il ignore son produit. */
export function BatchQualityPanel({ standalone = false, initialProductId, initialLot, contextScope, onChanged }: Props): ReactElement {
    const [open, setOpen] = useState(standalone);
    const [search, setSearch] = useState(initialLot ?? "");
    const [lot, setLot] = useState(initialLot ?? "");
    const [lastTarget, setLastTarget] = useState("");
    const [proof, setProof] = useState("");
    const gate = useRef(false);
    const feedback = useRef<HTMLDivElement>(null);
    const report = useNavigationProtectionReporter();
    const [productId, setProductId] = useState(initialProductId ?? ""), [page, setPage] = useState(1);
    const [batches, setBatches] = useState<ListBatchQualityResponse | null>(null), [batchId, setBatchId] = useState("");
    const [palletPage, setPalletPage] = useState(1), [movementPage, setMovementPage] = useState(1), [reload, setReload] = useState(0);
    const [pallets, setPallets] = useState<BatchQualityImpacts<BatchQualityPalletImpact> | null>(null), [movements, setMovements] = useState<BatchQualityImpacts<BatchQualityMovementImpact> | null>(null);
    const [quality, setQuality] = useState<"" | PalletItemQualityStatusDto>(""), [reason, setReason] = useState("");
    const [pending, setPending] = useState<StoredStockMutationIntent<"BATCH_QUALITY"> | null>(null);
    const [ready, setReady] = useState(false), [busy, setBusy] = useState(false), [error, setError] = useState<string | null>(null), [message, setMessage] = useState<string | null>(null);
    const batch = batches?.items.find(value => value.id === batchId);
    useEffect(() => {
        if (!open || (!busy && !pending)) return;
        report({ pending: busy, uncertain: pending !== null && !busy });
        return () => report(null);
    }, [busy, open, pending, report]);
    useEffect(() => {
        if (error || message || pending) feedback.current?.scrollIntoView?.({ block: "start" });
    }, [error, message, pending]);

    /** Toute nouvelle sélection retire aussi le motif et la qualité préparés
     * pour le lot précédent. Un changement de page ne vaut jamais décision. */
    function resetSelection() {
        setBatchId(""); setReason(""); setQuality(""); setProof(""); setMessage(null); setError(null);
    }
    useEffect(() => {
        let current = true; setReady(false); setPending(null); setError(null);
        if (!contextScope) { setError("L'identité de l'installation doit être chargée avant une décision de lot."); return; }
        void loadStockMutationIntent(contextScope, "BATCH_QUALITY").then(value => { if (current) { setPending(value); setReady(true); } })
            .catch((failure: unknown) => { if (current) setError(failure instanceof Error ? failure.message : "La confirmation locale ne peut pas être relue."); });
        return () => { current = false; };
    }, [contextScope]);
    useEffect(() => {
        let current = true; setBatches(null); setBatchId(""); setPallets(null); setMovements(null);
        if (!open || pending) return;
        setQuality(""); setReason("");
        void listBatchQuality(productId, page, lot).then(value => {
            if (!value || !Array.isArray(value.items) || value.items.some(item => typeof item.id !== "string" || typeof item.lotNumber !== "string" || !(item.qualityStatus in qualityLabels))) throw new Error("La liste des lots reçue est invalide. Rechargez avant de décider.");
            // Je ne décide pas pour le premier de plusieurs lots. Deux produits
            // peuvent porter le même numéro et nécessiter deux contrôles distincts.
            if (current) { setBatches(value); setBatchId(value.total === 1 ? value.items[0]?.id ?? "" : ""); setPalletPage(1); setMovementPage(1); }
        })
            .catch((failure: unknown) => { if (current) setError(failure instanceof Error ? failure.message : "Les lots sont indisponibles."); });
        return () => { current = false; };
    }, [productId, lot, page, reload, open, pending]);
    useEffect(() => {
        let current = true; setPallets(null); setMovements(null);
        if (!batchId || !open || pending) return;
        void Promise.all([getBatchPalletImpacts(batchId, palletPage), getBatchMovementImpacts(batchId, movementPage)]).then(([currentPallets, currentMovements]) => {
            if (!currentPallets || !Array.isArray(currentPallets.items) || !currentMovements || !Array.isArray(currentMovements.items)) throw new Error("Les impacts reçus sont invalides. Rechargez avant de décider.");
            if (current) { setPallets(currentPallets); setMovements(currentMovements); }
        }).catch((failure: unknown) => { if (current) setError(failure instanceof Error ? failure.message : "Les impacts sont indisponibles."); });
        return () => { current = false; };
    }, [batchId, palletPage, movementPage, reload, open, pending]);

    async function applySuccess(intent: StoredStockMutationIntent<"BATCH_QUALITY">, result: DecideBatchQualityResponse): Promise<void> {
        await removeStockMutationIntent(intent.scope, intent.kind, intent.request.idempotencyKey);
        setPending(null); setReload(value => value + 1); setQuality(""); setReason("");
        setMessage(`Lot ${result.batch.lotNumber} · ${qualityLabels[result.batch.qualityStatus]}. ${result.affectedPalletCountAtDecision} ${result.affectedPalletCountAtDecision === 1 ? "palette concernée" : "palettes concernées"} au moment de la décision.`);
        setProof(result.auditLogId); onChanged();
    }
    async function send(intent: StoredStockMutationIntent<"BATCH_QUALITY">): Promise<void> {
        if (gate.current) return;
        gate.current = true; setBusy(true); setMessage(null); setProof(""); setError(null);
        try { await applySuccess(intent, await decideBatchQuality(intent.entityCode, intent.request)); }
        catch (failure) {
            if (isDefiniteStockMutationRefusal(failure)) {
                try { await removeStockMutationIntent(intent.scope, intent.kind, intent.request.idempotencyKey); setPending(null); }
                catch (storageFailure) { setError(storageFailure instanceof Error ? storageFailure.message : "Le refus est certain mais la preuve locale doit encore être rapprochée."); return; }
            }
            setError(failure instanceof Error ? failure.message : "Résultat incertain : vérifiez la même décision.");
        } finally { gate.current = false; setBusy(false); }
    }
    async function confirm(event: FormEvent<HTMLFormElement>): Promise<void> {
        event.preventDefault();
        if (!contextScope || !batch || !pallets || !movements || !quality || quality === batch.qualityStatus ||
            reason.trim().length < 3 || batch.archivedAt || pending || !ready || busy || gate.current || search.trim() !== lot) return;
        const intent: StoredStockMutationIntent<"BATCH_QUALITY"> = { scope: contextScope, kind: "BATCH_QUALITY", entityCode: batch.id,
            request: { idempotencyKey: crypto.randomUUID(), expectedVersion: batch.version, qualityStatus: quality, reason } };
        // Le verrou précède le premier accès asynchrone. Deux clics dans
        // le même rendu ne doivent jamais réserver deux intentions.
        gate.current = true; setBusy(true); setError(null); setMessage(null); setProof("");
        try { await saveStockMutationIntent(intent); setLastTarget(`${batch.productReference} · lot ${batch.lotNumber}`); setPending(intent); }
        catch (failure) { setBusy(false); setError(failure instanceof Error ? failure.message : "La décision ne peut pas être conservée."); return; }
        finally { gate.current = false; }
        await send(intent);
    }
    async function resolve(): Promise<void> {
        if (!pending || busy || gate.current) return;
        gate.current = true; setBusy(true); setError(null); setMessage(null);
        try { const result = await getBatchQualityResult(pending.entityCode, pending.request.idempotencyKey);
            if (result) await applySuccess(pending, result); else setError("Aucune décision enregistrée pour cette demande. Rejouez uniquement la même décision."); }
        catch (failure) { setError(failure instanceof Error ? failure.message : "Le résultat ne peut pas être vérifié."); }
        finally { gate.current = false; setBusy(false); }
    }

    const selected = !!batch && !!quality && quality !== batch.qualityStatus && reason.trim().length >= 3;
    const visible = !!pallets && !!movements && !!batch;
    const content = <div className="lot-work">
      <p className="ui-help">Votre décision concerne le lot dans tous les sites de cette entreprise. Une ligne abîmée, un produit inactif ou une palette bloquée restent sous contrôle après la libération du lot.</p>
      <div className="lot-result" ref={feedback}>
        {error && <UiMessage tone="error">{error}</UiMessage>}
        {message && <UiMessage tone="success">{message}</UiMessage>}
        {proof && <details><summary>Preuve de décision</summary><code>{proof}</code></details>}
      </div>
      {pending ? <section aria-label="Décision lot à résoudre" className="lot-pending">
        <h3>Décision en attente de vérification</h3>
        {lastTarget && <strong>{lastTarget}</strong>}
        <p>{qualityLabels[pending.request.qualityStatus]} · {pending.request.reason}</p>
        <p>Vérifiez la décision enregistrée avant de donner une consigne à l’équipe.</p>
        <div className="inventory-actions">
          <UiButton variant="primary" disabled={busy} onClick={() => void resolve()}>Vérifier la décision de lot</UiButton>
          <UiButton disabled={busy} onClick={() => void send(pending)}>Rejouer la même décision de lot</UiButton>
        </div>
        <details><summary>Références de suivi</summary><p>Lot <code>{pending.entityCode}</code></p><p>Demande <code>{pending.request.idempotencyKey}</code></p></details>
      </section> : <>
        <div className="lot-search">
          <ProductSelector label="Produit des lots" optional value={productId} disabled={busy}
            onChange={value => { setProductId(value); resetSelection(); setPage(1); }} />
          <form onSubmit={event => {
            event.preventDefault();
            if (busy) return;
            resetSelection(); setLot(search.trim()); setPage(1); setReload(v => v + 1);
          }}>
            <label className="field"><span>Numéro de lot exact</span>
              <input value={search} disabled={busy} maxLength={64} onChange={event => setSearch(event.target.value)} />
            </label>
            <div className="inventory-actions">
              <UiButton type="submit" disabled={busy}>Rechercher le lot</UiButton>
              {(search || lot || productId) && <UiButton disabled={busy} onClick={() => {
                setProductId(""); resetSelection(); setSearch(""); setLot(""); setPage(1);
              }}>Tous les lots</UiButton>}
            </div>
          </form>
        </div>
        {search.trim() !== lot && <p role="status">Lancez la recherche pour examiner le nouveau numéro.</p>}
        {search.trim() === lot && <>
          {!batches && !error && <p role="status">Recherche des lots…</p>}
          {error && <UiButton disabled={busy} onClick={() => { resetSelection(); setReload(value => value + 1); }}>Actualiser les lots</UiButton>}
          {batches && batches.total === 0 && <p role="status">Aucun lot ne correspond à ces critères.</p>}
          {!!batches?.total && <>
            <label className="field"><span>Lot à examiner</span>
              <select aria-label="Lot qualité" value={batchId} disabled={busy} onChange={event => {
                resetSelection(); setBatchId(event.target.value); setPalletPage(1); setMovementPage(1);
              }}>
                <option value="">Choisir parmi {batches.total} lots</option>
                {batches.items.map(value => <option key={value.id} value={value.id}>
                  {value.productReference} · {value.lotNumber} · {qualityLabels[value.qualityStatus]}{value.archivedAt ? " · archivé" : ""}
                </option>)}
              </select>
            </label>
            <Pages label="Lots" page={page} disabled={busy} results={batches} change={next => { resetSelection(); setPage(next); }} />
          </>}
          {batch && !visible && !error && <p role="status">Vérification des palettes et des mouvements concernés…</p>}
          {batch && pallets && movements && <section aria-label="Portée de la décision" className="lot-impact">
            <h3>{batch.productReference} · {batch.productName}</h3>
            <p>Lot <strong>{batch.lotNumber}</strong> · {qualityLabels[batch.qualityStatus]}{batch.dlc && ` · DLC ${batch.dlc.split("-").reverse().join("/")}`}</p>
            <section aria-label="Palettes concernées par le lot">
              <h4>{pallets.total} {pallets.total === 1 ? "palette concernée" : "palettes concernées"} · tous les sites</h4>
              <ul>{pallets.items.map(value => <li key={value.palletCode}>
                <strong>{value.palletCode}</strong> · {palletStatusLabels[value.status]} · {formatMeasure(value.quantity)} {batch.unitLabel}
                <p>{value.currentLocationCode ?? "Sans emplacement courant"}{value.hasNonConformingLine ? " · contenu encore non conforme" : ""}</p>
              </li>)}</ul>
              <Pages label="Palettes" page={palletPage} disabled={busy} results={pallets} change={setPalletPage} />
            </section>
            <details aria-label="Mouvements prouvant ce lot">
              <summary>{movements.total} {movements.total === 1 ? "mouvement identifié" : "mouvements identifiés"}</summary>
              <ul>{movements.items.map(value => <li key={value.movementId}>{value.palletCode} · {movementTypeLabels[value.type] ?? "Changement d’état"} · {new Date(value.occurredAt).toLocaleString("fr-FR")}{value.reason && ` · ${value.reason}`}</li>)}</ul>
              <p className="ui-help">Seuls les mouvements avec une preuve du lot sont présentés.</p>
              <Pages label="Mouvements" page={movementPage} disabled={busy} results={movements} change={setMovementPage} />
            </details>
            {batch.archivedAt ? <p>Ce lot est archivé.</p> : <form onSubmit={event => void confirm(event)}>
              <fieldset disabled={!ready || busy}>
                <legend>Décision sur {batch.lotNumber}</legend>
                <label className="field"><span>Nouvelle qualité du lot</span>
                  <select aria-label="Nouvelle qualité du lot" required value={quality} onChange={event => setQuality(event.target.value as typeof quality)}>
                    <option value="">Choisir un nouvel état</option>
                    {Object.entries(qualityLabels).filter(([value]) => value !== batch.qualityStatus).map(([value,label]) =>
                      <option key={value} value={value}>{label}</option>)}
                  </select>
                </label>
                <label className="field"><span>Motif qualité du lot</span>
                  <input aria-label="Motif qualité du lot" required minLength={3} maxLength={240} value={reason} onChange={event => setReason(event.target.value)} />
                </label>
                {quality && <p><strong>{batch.productReference} · {batch.lotNumber}</strong> · {qualityLabels[batch.qualityStatus]} → {qualityLabels[quality]}</p>}
                <UiButton type="submit" variant="primary" disabled={!selected}>Confirmer la décision sur tous les sites</UiButton>
              </fieldset>
            </form>}
          </section>}
        </>}
      </>}
    </div>;
    return standalone ? <section className="workspace"><UiPanel><h2>Examiner un lot</h2>{content}</UiPanel></section>
      : <details className="composition-optional" open={open} onToggle={event => setOpen(event.currentTarget.open)}>
          <summary>Qualité des lots et impacts</summary>{open && content}
        </details>;
}

/** Les boutons inutiles disparaissent sur les listes courtes. Chaque jeu
 * de résultats garde sa propre page pour éviter de perdre le lot en cours. */
function Pages({ label, results, page, disabled, change }: {
    label: string; results: { total: number; pageSize: number }; page: number; disabled: boolean; change: (page: number) => void;
}): ReactElement | null {
    if (page === 1 && results.total <= results.pageSize) return null;
    return <div className="inventory-actions">
        <UiButton disabled={disabled || page <= 1} onClick={() => change(page - 1)}>{label} · page précédente</UiButton>
        <span>Page {page} sur {Math.ceil(results.total / results.pageSize)}</span>
        <UiButton disabled={disabled || page * results.pageSize >= results.total} onClick={() => change(page + 1)}>{label} · page suivante</UiButton>
    </div>;
}
