/**
 * Je fais confirmer une quantité et une qualité sur une ligne identifiée, sans déplacement physique.
 * Une confirmation envoyée est conservée avant le réseau ; son résultat se résout avec le même UUID.
 */
import { useEffect, useRef, useState, type FormEvent, type ReactElement } from "react";
import type { OperationScopeInput, PalletItemQualityStatusDto, PalletReclassificationDetails, ReclassifyPalletResponse } from "@rack-stock-pro/contracts";
import { ApiClientError } from "./apiClient";
import { DecimalInput } from "./DecimalInput";
import { getReclassificationDetails, getReclassificationResult, reclassifyPallet } from "./palletReclassificationApi";
import { OperationScopeFields, useOperationSites } from "./operationScope";
import { loadStockMutationIntent, removeStockMutationIntent, saveStockMutationIntent, type StoredStockMutationIntent } from "./stockMutationIntent";

const qualityLabels: Record<PalletItemQualityStatusDto, string> = { OK: "Conforme", BLOCKED: "Bloqué", QUARANTINE: "Quarantaine", DAMAGED: "Abîmé" };

/** Je compare des millièmes entiers pour que 0,001 reste une portion exacte. */
function milli(value: string): number {
    if (!/^(?:0|[1-9]\d{0,8})(?:\.\d{1,3})?$/u.test(value)) return 0;
    const [whole, fraction = ""] = value.split(".");
    return Number(whole) * 1000 + Number(fraction.padEnd(3, "0"));
}

/** Le responsable voit son solde et l'éventuelle pesée à effectuer avant
 * de confirmer. Une deuxième touche Entrée ne crée aucune seconde intention. */
export function PalletReclassificationPanel({ palletCode, contextScope, operationScope, onChanged }: {
    palletCode: string; contextScope?: string | undefined; operationScope: OperationScopeInput; onChanged: () => void;
}): ReactElement {
    const sites = useOperationSites();
    const [open, setOpen] = useState(false);
    const saving = useRef(false);
    const [scope, setScope] = useState(operationScope);
    const [detail, setDetail] = useState<PalletReclassificationDetails | null>(null);
    const [sourceId, setSourceId] = useState("");
    const [quantity, setQuantity] = useState("");
    const [quality, setQuality] = useState<PalletItemQualityStatusDto>("DAMAGED");
    const [mass, setMass] = useState("");
    const [reason, setReason] = useState("");
    const [pending, setPending] = useState<StoredStockMutationIntent<"RECLASSIFICATION"> | null>(null);
    const [ready, setReady] = useState(false), [busy, setBusy] = useState(false);
    const [error, setError] = useState<string | null>(null), [message, setMessage] = useState<string | null>(null);
    useEffect(() => {
        let current = true;
        setReady(false); setPending(null); setDetail(null); setError(null); setMessage(null);
        void (async () => {
            if (!contextScope) throw new Error("Impossible : l'identité de l'installation doit être chargée avant une décision de qualité.");
            const stored = await loadStockMutationIntent(contextScope, "RECLASSIFICATION");
            if (!current) return;
            setPending(stored); setReady(true);
        })().catch((failure: unknown) => { if (current) setError(failure instanceof Error ? failure.message : "Le reclassement est indisponible."); });
        return () => { current = false; };
    }, [contextScope, palletCode]);
    // Je ne charge les lignes que lorsque le responsable ouvre cette action.
    useEffect(() => {
        if (!open) return;
        let current = true;
        setDetail(null);
        void getReclassificationDetails(palletCode).then(details => {
            if (!details || !Array.isArray(details.lines) || details.palletCode !== palletCode || !Number.isSafeInteger(details.version)) throw new Error("Le contenu reçu est invalide. Rechargez avant de reclasser.");
            if (current) {
                setDetail(details); setSourceId(details.lines[0]?.id ?? "");
                setQuantity(""); setMass(""); setReason("");
                setQuality(details.lines[0]?.qualityStatus === "DAMAGED" ? "QUARANTINE" : "DAMAGED");
            }
        })
            .catch((failure: unknown) => { if (current) setError(failure instanceof Error ? failure.message : "Les lignes ne peuvent pas être chargées."); });
        return () => { current = false; };
    }, [open, palletCode]);
    const source = detail?.lines.find(line => line.id === sourceId);
    const requested = milli(quantity);
    const available = milli(source?.quantity ?? "");
    const measured = source?.netWeightKg ? milli(source.netWeightKg) : 0;
    const measurePortion = measured > 0 && requested > 0 && requested < available;

    /** Le retrait local attend le succès prouvé ; un incident de stockage ne doit pas rouvrir une nouvelle intention. */
    async function applySuccess(intent: StoredStockMutationIntent<"RECLASSIFICATION">, response: ReclassifyPalletResponse): Promise<void> {
        await removeStockMutationIntent(intent.scope, intent.kind, intent.request.idempotencyKey);
        setPending(null); setMessage(`Reclassement confirmé pour ${response.palletCode}, version ${response.version}. Mouvement ${response.movementId}.`);
        if (response.palletCode === palletCode) { setDetail(response); setSourceId(response.lines[0]?.id ?? ""); }
        setQuantity(""); setMass(""); setReason(""); onChanged();
    }

    /** Un rejeu garde le corps, la version et l'UUID ; il ne remplace jamais une réponse incertaine par une nouvelle demande. */
    async function send(intent: StoredStockMutationIntent<"RECLASSIFICATION">): Promise<void> {
        setBusy(true); setError(null);
        try { await applySuccess(intent, await reclassifyPallet(intent.entityCode, intent.request)); }
        catch (failure) {
            if (isDefiniteStockMutationRefusal(failure)) {
                try { await removeStockMutationIntent(intent.scope, intent.kind, intent.request.idempotencyKey); setPending(null); }
                catch (storageFailure) { setError(storageFailure instanceof Error ? storageFailure.message : "Le refus est certain mais la preuve locale doit encore être rapprochée."); return; }
            }
            setError(failure instanceof Error ? failure.message : "Résultat incertain : vérifiez la même confirmation.");
        } finally { setBusy(false); }
    }

    async function confirm(event: FormEvent<HTMLFormElement>): Promise<void> {
        event.preventDefault();
        if (!contextScope || !ready || busy || saving.current || pending || !detail || !source || detail.palletCode !== palletCode) return;
        if (requested === 0 || requested > available) {
            setError(`Saisissez une quantité positive sans dépasser le solde de ${source.quantity} ${source.unitLabel}.`); return;
        }
        if (quality === source.qualityStatus) { setError("Choisissez une qualité différente de la qualité actuelle."); return; }
        if (measurePortion && (!milli(mass) || milli(mass) >= measured)) {
            setError(`Pesez la partie reclassée et indiquez une masse inférieure à ${source.netWeightKg} kg.`); return;
        }
        if (reason.trim().length < 3) { setError("Précisez le motif en 3 à 240 caractères."); return; }
        saving.current = true;
        const intent: StoredStockMutationIntent<"RECLASSIFICATION"> = { scope: contextScope, kind: "RECLASSIFICATION", entityCode: palletCode,
            request: { ...scope, idempotencyKey: crypto.randomUUID(), expectedVersion: detail.version, sourceLineId: sourceId,
                quantity, targetQualityStatus: quality, reason: reason.trim(), ...(measurePortion ? { targetNetWeightKg: mass } : {}) } };
        setBusy(true); setError(null);
        try { await saveStockMutationIntent(intent); setPending(intent); await send(intent); }
        catch (failure) { setError(failure instanceof Error ? failure.message : "La confirmation ne peut pas être conservée."); }
        finally { saving.current = false; setBusy(false); }
    }

    async function resolve(): Promise<void> {
        if (!pending || busy) return;
        setBusy(true); setError(null);
        try {
            const response = await getReclassificationResult(pending.entityCode, pending.request.idempotencyKey);
            if (response) await applySuccess(pending, response);
            else setMessage("Aucun succès enregistré pour cet UUID. Vous pouvez rejouer exactement cette confirmation ; le serveur revalidera son état.");
        } catch (failure) { setError(failure instanceof Error ? failure.message : "Le résultat ne peut pas être vérifié."); }
        finally { setBusy(false); }
    }

    return <details className="composition-optional" open={open} onToggle={event => setOpen(event.currentTarget.open)}><summary>Reclasser une partie du contenu</summary>
        <p className="ui-help">Le total de la palette reste identique. Une ligne abîmée continue d'interdire l'expédition de la palette entière.</p>
        {error && <p role="alert" className="error-message">{error}</p>}{message && <p role="status">{message}</p>}
        {pending ? <section aria-label="Confirmation de qualité à résoudre">
            <p>Confirmation de {pending.entityCode} conservée. UUID {pending.request.idempotencyKey}. Conservez cette identité jusqu'au résultat.</p>
            <div className="ui-actions"><button type="button" disabled={busy} onClick={() => void resolve()}>Vérifier le résultat</button>
                <button type="button" disabled={busy} onClick={() => void send(pending)}>Rejouer la même confirmation</button></div>
        </section> : <form onSubmit={event => void confirm(event)}>
            <fieldset disabled={!ready || !detail || busy}><legend>Décision de qualité</legend>
                <OperationScopeFields value={scope} onChange={setScope} sites={sites} />
                <label className="field"><span>Ligne source</span><select aria-label="Ligne source à reclasser" value={sourceId} onChange={event => { setSourceId(event.target.value); setMass(""); setQuantity(""); setReason(""); setError(null);
                    const next = detail?.lines.find(line => line.id === event.target.value);
                    setQuality(next?.qualityStatus === "DAMAGED" ? "QUARANTINE" : "DAMAGED"); }}>
                    {detail?.lines.map(line => <option key={line.id} value={line.id}>{line.productReference} — {line.lotNumber ?? "sans lot"} — {line.dlc ?? "date inconnue"} — {qualityLabels[line.qualityStatus]} : {line.quantity} {line.unitLabel}</option>)}
                </select></label>
                {source && <p>Qualité effective : {qualityLabels[source.effectiveQualityStatus]}. Masse nette : {source.netWeightKg ?? "inconnue"}{source.netWeightKg ? " kg" : ""}.</p>}
                <label className="field"><span>Quantité à reclasser ({source?.unitLabel ?? "unité du produit"})</span>
                    <DecimalInput label="Quantité à reclasser" required value={quantity} onValue={setQuantity} />
                </label>
                {source && <button type="button" className="secondary-button" onClick={() => { setQuantity(source.quantity); setMass(""); setError(null); }}>Toute la ligne ({source.quantity} {source.unitLabel})</button>}
                <label className="field"><span>Qualité cible</span><select aria-label="Qualité cible du reclassement" value={quality} onChange={event => setQuality(event.target.value as PalletItemQualityStatusDto)}>
                    {Object.entries(qualityLabels).map(([value, label]) => <option key={value} value={value} disabled={value === source?.qualityStatus}>{label}</option>)}
                </select></label>
                {measurePortion && <label className="field"><span>Masse nette mesurée de la partie reclassée (kg)</span>
                    <DecimalInput label="Masse nette reclassée" required value={mass} onValue={setMass} />
                    <small>Pesez uniquement la partie reclassée. La masse restante sera conservée sur la ligne d’origine.</small>
                </label>}
                {requested > 0 && requested === available && measured > 0 && <p>La totalité des {source?.netWeightKg} kg change de qualité.</p>}
                <label className="field"><span>Motif de la décision</span><input aria-label="Motif du reclassement" required minLength={3} maxLength={240} value={reason} onChange={event => setReason(event.target.value)} /></label>
                <button type="submit" className="primary-button">Confirmer le reclassement</button>
            </fieldset>
        </form>}
    </details>;
}

/** Seul un refus métier reçu du POST après rollback confirmé permet de reprendre la saisie. */
export function isDefiniteStockMutationRefusal(error: unknown): boolean {
    return error instanceof ApiClientError && [400, 404, 409].includes(error.status) && error.code !== "IDEMPOTENCY_KEY_CONFLICT";
}
