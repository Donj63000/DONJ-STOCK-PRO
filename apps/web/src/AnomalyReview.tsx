/**
 * Je présente le relevé et son unité avant de proposer une décision.
 * Je rapproche chaque quantité avec la ligne figée lors de l'ouverture de
 * l'inventaire. Le serveur vérifie encore le stock et ses versions à l'envoi.
 */
import { useState } from "react";
import type { DecideAnomalyRequest, InventoryAnomalyDto, InventoryObservationDto, InventoryPositionDto } from "@rack-stock-pro/contracts";
import type { useInventoryAction } from "./useInventoryAction";

export type Details = {
  anomaly: InventoryAnomalyDto;
  observations: InventoryObservationDto[];
  actions: Array<{ id: string; action: string; reason: string; movementId: string | null; createdAt: string }>;
};
type Review = {
  details: Details;
  position: InventoryPositionDto | undefined;
  people: Array<{ id: string; displayName: string }>;
  frozen: boolean;
  canDecide: boolean;
  action: ReturnType<typeof useInventoryAction>;
  onSaved: (message: string) => void;
  onRecount: (id: string) => void;
};

type Decision = DecideAnomalyRequest["decision"];
const results = { CONFIRMED: "Conforme", MISMATCH: "Écart", EMPTY_UNEXPECTED: "Absence confirmée", PALLET_UNKNOWN: "Palette inconnue" };
const actions: Record<string, string> = {
  OBSERVED: "Comptage", REPORTED: "Signalement", ASSIGNED: "Attribution", CANCEL: "Annulation", ACKNOWLEDGE: "Clôture",
  APPLY_QUANTITY: "Correction de quantité", ARCHIVE_EMPTY: "Retrait du support vide", MARK_MISSING: "Palette déclarée manquante",
};
export const severityLabels = { LOW: "Faible", MEDIUM: "Moyenne", HIGH: "Élevée", CRITICAL: "Critique" };
export const statusLabels = { OPEN: "Ouvert", IN_PROGRESS: "Attribué", RESOLVED: "Résolu", CANCELLED: "Annulé" };

import { formatMeasure as quantity } from "./formatMeasure";

/** Le dernier relevé reste visible, même lorsque le dossier en comporte trente. */
function Proof({ item, position }: { item: InventoryObservationDto; position: InventoryPositionDto | undefined }) {
  return <section className="anomaly-proof">
    <strong>{item.needsRecount ? "À recompter" : results[item.result]} · {item.scannedPalletCode ?? "Position constatée vide"}</strong>
    <p>{new Date(item.createdAt).toLocaleString("fr-FR")} · {item.locationCode}</p>
    {item.observedQuantities?.map(line => {
      const expected = position?.expectedItems.find(row => row.id === line.sourceLineId);
      return <div key={line.sourceLineId}>
        {expected ? <>
          <strong>{expected.productName} · {expected.productReference}{expected.lotNumber && ` · Lot ${expected.lotNumber}`}</strong>
          <p>À l’ouverture {quantity(expected.quantity)} {expected.unit} · Relevé <strong>{quantity(line.quantity)} {expected.unit}</strong></p>
        </> : <p role="alert">Ligne du relevé non identifiée. Rechargez la position avant de décider.</p>}
      </div>;
    })}
  </section>;
}

/** Un dossier sans relevé de quantité ne peut pas suggérer une correction.
 * Je réserve le retrait à deux comptages validés par le serveur. */
function applicable(anomaly: InventoryAnomalyDto, latest: InventoryObservationDto | undefined, position: InventoryPositionDto | undefined): Decision | undefined {
  if (!anomaly.latestScanId) return "ACKNOWLEDGE";
  if (!latest || latest.needsRecount || !position || position.lastScan?.id !== latest.id) return;
  if (latest.result === "CONFIRMED") return "ACKNOWLEDGE";
  if (latest.result === "EMPTY_UNEXPECTED" && position.expectedPalletCode) return "MARK_MISSING";
  const lines = latest.observedQuantities;
  if (latest.result !== "MISMATCH" || !lines?.length || lines.length !== position.expectedItems.length ||
      latest.scannedPalletCode !== position.expectedPalletCode ||
      !position.expectedItems.every(row => lines.some(line => line.sourceLineId === row.id))) return;
  return lines.every(line => /^0(?:\.0+)?$/u.test(line.quantity)) ? "ARCHIVE_EMPTY" : "APPLY_QUANTITY";
}

/** Chaque changement de dossier ou de version recrée ce composant.
 * Une relecture ou une modification du motif annule le consentement précédent. */
export function AnomalyReview({ details, position, people, frozen, canDecide, action, onSaved, onRecount }: Review) {
  const { anomaly, observations } = details;
  const latest = observations.find(item => item.id === anomaly.latestScanId);
  const old = observations.filter(item => item.id !== latest?.id);
  const option = applicable(anomaly, latest, position);
  const [reason, setReason] = useState("");
  const [assignedTo, setAssignedTo] = useState("");
  const [confirmed, setConfirmed] = useState(false);
  const [choice, setChoice] = useState<Decision | "">("");
  const [removed, setRemoved] = useState(false);
  const [code, setCode] = useState("");
  const [address, setAddress] = useState("");
  const open = ["OPEN", "IN_PROGRESS"].includes(anomaly.status);
  const complete = reason.trim().length >= 3;
  const locationMatches = Boolean(anomaly.locationCode && anomaly.locationCode === address.trim().toUpperCase());
  const codeMatches = Boolean(anomaly.palletCode && anomaly.palletCode === code.trim().toUpperCase());
  const verified = choice !== "ARCHIVE_EMPTY" || (removed && locationMatches && codeMatches);
  const valid = confirmed && complete && verified && (choice === "CANCEL" || choice === option);
  const assignee = people.find(person => person.id === anomaly.assignedTo);

  async function assign() {
    if (!complete || !assignedTo || frozen) return;
    const value = await action.run(`/anomalies/${anomaly.id}/assign`, { expectedVersion: anomaly.version, assignedTo, reason: reason.trim() });
    if (value) onSaved("Signalement attribué. Vous le retrouverez dans les dossiers attribués.");
  }
  async function decide() {
    if (!valid || frozen) return;
    const value = await action.run(`/anomalies/${anomaly.id}/decide`, {
      expectedVersion: anomaly.version, reason: reason.trim(), decision: choice,
      ...(latest?.palletVersion ? { expectedPalletVersion: latest.palletVersion } : {}),
      ...(choice === "ARCHIVE_EMPTY" ? { removalVerification: { palletCode: code.trim().toUpperCase(), locationCode: address.trim().toUpperCase(), emptyRemoved: true } } : {}),
    });
    if (value) onSaved(choice === "CANCEL" || choice === "ACKNOWLEDGE"
      ? "Dossier fermé et motif conservé. Le stock reste inchangé."
      : "Correction de stock enregistrée. Le mouvement est lié au relevé et à votre décision.");
  }
  return <article aria-label="Détail du signalement" className="anomaly-review">
    <h3>{anomaly.code} · {anomaly.title}</h3>
    <p>{statusLabels[anomaly.status]}{assignee && ` · ${assignee.displayName}`} · Gravité {severityLabels[anomaly.severity].toLowerCase()}</p>
    {anomaly.description && <p>{anomaly.description}</p>}
    <p>{[anomaly.palletCode, anomaly.locationCode, anomaly.missionCode].filter(Boolean).join(" · ") || "Aucun code associé"}</p>
    {latest && <Proof item={latest} position={position} />}
    {open && anomaly.sessionId && !option && <>
      <p className="inventory-result">Ce relevé ne permet aucune correction. Contrôlez les deux codes et recomptez dans la session d’origine.</p>
      <button type="button" disabled={frozen} onClick={() => anomaly.sessionId && onRecount(anomaly.sessionId)}>Revenir au comptage</button>
    </>}
    {canDecide && open && <fieldset disabled={frozen} className="inventory-counter">
      <legend>Décision du responsable</legend>
      <label className="field">Motif de décision<textarea minLength={3} maxLength={500} value={reason} onChange={event => {
        setReason(event.target.value); setConfirmed(false);
      }} /></label>
      <details>
        <summary>Attribuer à un responsable</summary>
        <label className="field">Attribuer à<select value={assignedTo} onChange={event => { setAssignedTo(event.target.value); setConfirmed(false); }}>
          <option value="">Choisir un responsable</option>
          {people.map(person => <option key={person.id} value={person.id}>{person.displayName}</option>)}
        </select></label>
        <button type="button" disabled={!assignedTo || !complete} onClick={() => void assign()}>Confirmer l'attribution</button>
      </details>
      <label className="field">Décision<select aria-label="Décision" value={choice} onChange={event => {
        setChoice(event.target.value as Decision | ""); setConfirmed(false); setRemoved(false); setCode(""); setAddress("");
      }}>
        <option value="">Choisir une décision</option>
        {option === "ACKNOWLEDGE" && <option value={option}>Clore après vérification</option>}
        {option === "APPLY_QUANTITY" && <option value={option}>Corriger les quantités</option>}
        {option === "MARK_MISSING" && <option value={option}>Déclarer la palette manquante</option>}
        {option === "ARCHIVE_EMPTY" && <option value={option}>Archiver la palette vide</option>}
        <option value="CANCEL">Annuler le signalement</option>
      </select></label>
      {choice === "APPLY_QUANTITY" && <p>Les quantités relevées remplaceront les quantités de stock. La masse mesurée restera inchangée.</p>}
      {choice === "MARK_MISSING" && <p>Après deux constats d’absence, la palette sera retirée du disponible et sa position libérée. Son historique restera consultable.</p>}
      {choice === "ARCHIVE_EMPTY" && <>
        <p>Après les deux comptages à zéro, retirez la palette vide de sa position et relisez les deux codes.</p>
        <label className="field">Code relu de la palette vide<input value={code} onChange={event => { setCode(event.target.value); setConfirmed(false); setRemoved(false); }} /></label>
        <label className="field">Position libérée scannée<input value={address} onChange={event => { setAddress(event.target.value); setConfirmed(false); setRemoved(false); }} /></label>
        {((code && !codeMatches) || (address && !locationMatches)) && <p role="alert">Un code diffère du relevé. Relisez la palette et son adresse.</p>}
        <label className="inventory-check"><input type="checkbox" checked={removed} disabled={!locationMatches || !codeMatches}
          onChange={event => { setRemoved(event.target.checked); setConfirmed(false); }} />J’ai retiré la palette vide de cette position.</label>
      </>}
      <label className="inventory-check"><input type="checkbox" checked={confirmed} disabled={!choice || !complete || !verified}
        onChange={event => setConfirmed(event.target.checked)} />Je confirme le contrôle physique et la décision motivée</label>
      <button type="button" className="inventory-confirm" disabled={!valid} onClick={() => void decide()}>Appliquer la décision motivée</button>
    </fieldset>}
    {old.length > 0 && <details><summary>Comptages précédents ({old.length})</summary>
      {old.map(item => <Proof key={item.id} item={item} position={position} />)}
    </details>}
    {details.actions.length > 0 && <details><summary>Historique du dossier</summary>
      <ul className="inventory-list">{details.actions.map(item => <li key={item.id}>
        {new Date(item.createdAt).toLocaleString("fr-FR")} · {actions[item.action] ?? "Suivi"} · {item.reason}{item.movementId && " · Mouvement lié"}
      </li>)}</ul>
    </details>}
  </article>;
}
