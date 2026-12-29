/**
 * Je termine une réception déjà résolue : l'étiquette reprend son job initial après une panne et garde le QR stable.
 * Ouvrir le dialogue d'impression ne prouve pas que le papier est sorti ; l'opérateur relit le code avant confirmation.
 * Aucune action de ce composant ne crée de palette ou ne modifie sa position.
 */
import { useEffect, useRef, useState, type ReactElement } from "react";
import type { LabelPrintJobResponse } from "@rack-stock-pro/contracts";
import { ApiClientError } from "./apiClient";
import { confirmFirstPalletLabel, prepareFirstPalletLabel } from "./firstPalletLabelApi";
import { PrintableLabels } from "./PrintableLabels";
import { useNavigationProtectionReporter } from "./uiCapabilities";
import type { NavigationProtection } from "./uiCapabilities";
import { UiButton, UiField, UiMessage, UiPanel } from "./ui";

export interface ReceptionLabelActionsProps {
  palletCode: string;
  onNext?: () => void;
  placement?: "RACK" | "WAITING_CHECK" | "READY_FOR_PUTAWAY";
  onCheck?: () => void;
  onRepeat?: () => void;
  onMove?: (code: string) => void;
  onProtectionChange?: (protection: NavigationProtection | null) => void;
}
export function ReceptionLabelActions({
  palletCode, placement, onNext, onRepeat, onMove, onCheck, onProtectionChange,
}: ReceptionLabelActionsProps): ReactElement {
  const [job, setJob] = useState<LabelPrintJobResponse | null>(null);
  const [verifiedCode, setVerifiedCode] = useState("");
  const [failureReason, setFailureReason] = useState("");
  const [printOpened, setPrintOpened] = useState(false);
  const [pending, setPending] = useState(false);
  const [uncertain, setUncertain] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const currentCode = useRef(palletCode);
  const submitting = useRef(false);
  const mounted = useRef(true);
  const report = useNavigationProtectionReporter();
  useEffect(() => { currentCode.current = palletCode; setJob(null); setPrintOpened(false); setVerifiedCode(""); setFailureReason(""); setError(null); }, [palletCode]);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  useEffect(() => { const notify = onProtectionChange ?? report; notify({ pending, uncertain }); return () => notify(null); }, [pending, uncertain, report, onProtectionChange]);

  /** Une réponse perdue se vérifie sur cette même palette ; elle ne réinitialise jamais le formulaire de réception. */
  async function run(action: () => Promise<LabelPrintJobResponse>): Promise<void> {
    if (submitting.current) return;
    submitting.current = true;
    const code = palletCode;
    setPending(true); setError(null);
    try {
      const result = await action();
      if (!mounted.current || currentCode.current !== code) return;
      setJob(result); setUncertain(false);
      if (result.job.status !== "REQUESTED") {
        setVerifiedCode(""); setPrintOpened(false); setFailureReason("");
      }
    } catch (failure) {
      if (!mounted.current || currentCode.current !== code) return;
      const unresolved = !(failure instanceof ApiClientError) || [0, 408].includes(failure.status) || failure.status >= 500;
      setUncertain(unresolved);
      setError(failure instanceof Error ? failure.message : "Impossible : l'impression n'a pas pu être vérifiée.");
    } finally {
      submitting.current = false;
      if (mounted.current && currentCode.current === code) setPending(false);
    }
  }

  const completed = job?.job.status === "PRINTED";
  const requested = job?.job.status === "REQUESTED";
  const wrongCode = verifiedCode.trim().length > 0 && verifiedCode.trim().toUpperCase() !== palletCode;
  const ready = completed && !pending && !uncertain;
  return <UiPanel className="reception-label-actions"><div className="no-print"><h3>Étiquette de {palletCode}</h3>
    {!completed && <p>{placement === "RACK" ? "La palette est déjà en rack." : "La réception est enregistrée."} Vérifiez le code sur le papier avant de poursuivre.</p>}
    {(!job || uncertain || job.job.status === "FAILED" || (requested && !printOpened && !!failureReason)) && <UiButton disabled={pending} onClick={() => {
      setPrintOpened(false); setVerifiedCode(""); setFailureReason("");
      void run(() => prepareFirstPalletLabel(palletCode));
    }}>{uncertain ? "Vérifier la première impression" : job ? "Retrouver ou reprendre la première étiquette" : "Préparer ma première étiquette"}</UiButton>}
    {job && <p role="status">{/^\d{1,12}$/u.test(job.job.id) && `Demande ${job.job.id} · `}
      {completed ? "Étiquette contrôlée" : job.job.status === "FAILED" ? "Impression échouée, reprise possible" : job.job.status === "CANCELLED" ? "Demande annulée. Contactez le responsable." : "Prête à imprimer"}</p>}
    {requested && <>
      <UiButton disabled={pending || uncertain} onClick={() => { setVerifiedCode(""); window.print(); setPrintOpened(true); }}>Ouvrir l'impression de cette étiquette</UiButton>
      <form onSubmit={event => {
        event.preventDefault();
        // L'ouverture du dialogue peut aussi se terminer par Annuler. Le serveur
        // ne recevra la confirmation qu'après la relecture du code imprimé.
        if (pending || uncertain || !printOpened || wrongCode || !verifiedCode.trim()) return;
        void run(() => confirmFirstPalletLabel(palletCode, { status: "PRINTED", verifiedCode: verifiedCode.trim().toUpperCase() }));
      }}>
        <UiField label="Code relu sur l'étiquette imprimée" help="Douchette ou saisie manuelle. Le serveur vérifie le code.">
          <input value={verifiedCode} disabled={pending || !printOpened || uncertain} aria-invalid={wrongCode}
            onChange={event => { setVerifiedCode(event.currentTarget.value); setError(null); }} autoComplete="off" />
        </UiField>
        {wrongCode && <UiMessage tone="error">Mauvaise palette. Relisez l’étiquette de {palletCode}.</UiMessage>}
        <UiButton type="submit" variant="primary" disabled={pending || !printOpened || !verifiedCode.trim() || wrongCode || uncertain}>Confirmer mon étiquette contrôlée</UiButton>
      </form>
      <UiField label="Motif de panne d'impression"><input value={failureReason} disabled={pending} onChange={event => setFailureReason(event.currentTarget.value)} maxLength={240} /></UiField>
      <UiButton disabled={pending || !failureReason.trim() || uncertain} onClick={() => { setPrintOpened(false); void run(() => confirmFirstPalletLabel(palletCode, { status: "FAILED", reason: failureReason })); }}>Signaler la panne et conserver cette palette</UiButton>
      {failureReason && <p>Une panne signalée garde la demande en attente. Corrigez l'imprimante puis relancez cette même étiquette.</p>}
    </>}
    {completed && <UiMessage tone="success">Étiquette vérifiée. Pour une réimpression, contactez un responsable.</UiMessage>}
    {placement === "WAITING_CHECK" && <p>La palette attend au quai. Contrôlez son poids et sa hauteur avant de la ranger.</p>}
    {placement === "WAITING_CHECK" && onCheck &&
      <UiButton variant="primary" disabled={!ready} onClick={onCheck}>Contrôler les mesures</UiButton>}
    {onMove && placement !== "WAITING_CHECK" &&
      <UiButton disabled={!ready} onClick={() => onMove(palletCode)}>{placement === "RACK" ? "Déplacer cette palette" : "Ranger cette palette"}</UiButton>}
    {onNext && <UiButton variant="primary" disabled={!ready} onClick={onNext}>Palette suivante</UiButton>}
    {onRepeat && ready && <>
      <UiButton onClick={onRepeat}>Reprendre le support et les produits</UiButton>
      <small>Les quantités, lots, dates, mesures et l’emplacement seront à saisir.</small>
    </>}
    {uncertain && <UiMessage tone="warning">Le résultat n'est pas confirmé. Vérifiez la demande avant de quitter. Aucune nouvelle palette ne sera créée.</UiMessage>}
    {error && <UiMessage tone="error">{error}</UiMessage>}
  </div>{job && <PrintableLabels labelJobs={[job]} />}</UiPanel>;
}

/** L'opérateur dispose seulement de la première étiquette de sa réception, sans les fonctions de réimpression. */
export function FirstPalletLabelsView(): ReactElement {
  const [code, setCode] = useState("");
  const [selectedCode, setSelectedCode] = useState("");
  const [protection, setProtection] = useState<NavigationProtection | null>(null);
  const report = useNavigationProtectionReporter();
  const locked = protection?.pending || protection?.uncertain;
  useEffect(() => { report(protection); return () => report(null); }, [protection, report]);
  return <section className="workspace"><UiPanel><h2>Première étiquette de réception</h2><p>Scannez le code stable de la palette que vous avez reçue. Pour une réimpression ou la réception d'un collègue, contactez un responsable.</p>
    <form onSubmit={event => { event.preventDefault(); if (!locked) setSelectedCode(code.trim()); }}><UiField label="Code de votre palette"><input value={code} onChange={event => setCode(event.currentTarget.value)} required autoComplete="off" disabled={Boolean(locked)} /></UiField><UiButton type="submit" disabled={Boolean(locked)}>Ouvrir cette réception</UiButton></form>
  </UiPanel>{selectedCode && <ReceptionLabelActions key={selectedCode} palletCode={selectedCode} onProtectionChange={setProtection} onNext={() => { setCode(""); setSelectedCode(""); }} />}</section>;
}
