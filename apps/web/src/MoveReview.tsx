/**
 * Je rassemble les contrôles de préparation utilisés au scanner et dans la fiche de mouvement.
 * Ces lectures servent au guidage. Seule la confirmation explicite demande au serveur
 * de revérifier la situation sous verrou et d'enregistrer un déplacement.
 */
import type { ScanResolveResponse, StockPalletDetails } from "@rack-stock-pro/contracts";
import { useEffect, useLayoutEffect, useRef, useState, type ReactElement, type ReactNode } from "react";
import type { PendingMoveIntent } from "./moveIntent";
import { resolveScannedCode } from "./apiClient";
import { destinationIssue } from "./rackLocationAccess";
import { readOperatorErrorMessage } from "./operatorActionHelpers";
import { palletStatusLabels, qualityLabels } from "./productLabels";

export type SourceAccess = Extract<ScanResolveResponse, { kind: "PALLET" }>["sourceAccess"];

/** Le statut commercial et la possibilité physique de prendre la palette répondent à deux questions différentes. */
export function sourceProblem(pallet: StockPalletDetails, access: SourceAccess): string | null {
  if (access?.status === "CHANGED") return "La palette a changé de position. Scannez-la de nouveau.";
  if (access?.status === "OBSTRUCTED") {
    const obstacles = access.blockingPallets.map(item =>
      item.locationCode ? `${item.palletCode} en ${item.locationCode}` : item.palletCode);
    return `Sortie bloquée par ${obstacles.join(", ")}. Vérifiez le passage sur la carte.`;
  }
  if (access?.status === "RESTRICTED") return "Départ inaccessible. Vérifiez le rack et l’emplacement avec le responsable.";
  const defect = pallet.items.find(line => line.qualityStatus && line.qualityStatus !== "OK");
  if (defect) {
    const lot = defect.batchLotNumber ? ` · lot ${defect.batchLotNumber}` : "";
    return `${defect.productReference}${lot} · ${qualityLabels[defect.qualityStatus]}. Contactez le responsable qualité avant de déplacer cette palette.`;
  }
  if (pallet.missionReserved) return "Une mission réserve cette palette ou sa travée. Consultez les sorties en cours.";
  if (pallet.status === "IN_TRANSIT") return "Palette en transit. Confirmez son arrivée sur le bon de transfert.";
  if (pallet.status === "RESERVED") return pallet.transferId
    ? "Cette palette attend son départ en transfert. Vérifiez le bon et les scans."
    : "Palette réservée. Reprenez la préparation depuis la demande de sortie.";
  if (pallet.status === "LOADED" || pallet.status === "PICKING") return "Préparation en cours. Vérifiez la mission et le quai avant tout autre geste.";
  if (pallet.receiptState === "WAITING_CHECK") return "Contrôle au quai requis. Renseignez la masse et la hauteur dans Réceptions avant le rangement.";
  if (pallet.status === "IN_STOCK" && pallet.locationKind === "TRANSFER_DOCK" && (pallet.grossWeightKg === null || pallet.heightMm === null)) {
    return "Renseignez la masse brute et la hauteur sur le bon de transfert avant le rangement.";
  }
  if (["SHIPPED", "ARCHIVED", "MISSING", "BLOCKED", "DAMAGED", "QUARANTINE"].includes(pallet.status)) {
    return `Déplacement indisponible pour cette palette. État actuel, ${palletStatusLabels[pallet.status]}.`;
  }
  return null;
}

/** Je relis aussi les destinations saisies à la main. Un changement de palette,
 * d’adresse ou de motif annule la lecture précédente, même si sa réponse est tardive. */
export function useDestinationCheck() {
  const generation = useRef(0);
  const active = useRef(false);
  const [checking, setChecking] = useState(false);

  useEffect(() => () => { generation.current += 1; }, []);

  function cancel(): void {
    generation.current += 1;
    active.current = false;
    setChecking(false);
  }

  async function check(pallet: StockPalletDetails, address: string, onReady: () => void, onRefused: (reason: string) => void): Promise<void> {
    if (active.current) return;
    if (pallet.currentLocationCode === address) {
      onRefused("Cette palette est déjà à l’emplacement choisi.");
      return;
    }
    const current = ++generation.current;
    active.current = true;
    setChecking(true);
    try {
      const result = await resolveScannedCode({ code: address });
      if (current !== generation.current) return;
      if (result.kind !== "LOCATION" || result.location.code !== address) {
        onRefused("L’adresse n’a pas été reconnue. Lisez l’étiquette de l’emplacement.");
        return;
      }
      const issue = destinationIssue(result.location, pallet.code);
      if (issue) {
        const occupant = result.location.pallet?.code;
        onRefused(`${issue} en ${address}${occupant ? " par " + occupant : ""}. Choisissez une autre destination.`);
        return;
      }
      onReady();
    } catch (error) {
      if (current === generation.current) onRefused(readOperatorErrorMessage(error, "Impossible de vérifier la destination. Réessayez."));
    } finally {
      if (current === generation.current) {
        active.current = false;
        setChecking(false);
      }
    }
  }
  return { check, cancel, checking };
}

/** Je rapproche le retour du geste sur les petits écrans sans détourner le focus de la douchette.
 * Le calcul réserve la barre de navigation du bas et évite un défilement si le texte est déjà visible. */
export function revealFieldResult(element: HTMLElement | null): void {
  if (!element) return;
  const rect = element.getBoundingClientRect();
  const viewport = window.visualViewport;
  const top = viewport?.offsetTop ?? 0;
  const height = viewport?.height ?? window.innerHeight;
  const bottom = top + height - (window.innerWidth <= 1024 ? 88 : 20);
  if (rect.top < top + 65 || rect.bottom > bottom) {
    element.scrollIntoView?.({ block: rect.height > height - 160 ? "start" : "center", behavior: "instant" });
  }
}

/** L’erreur, le succès et la reprise réseau ont une seule zone de lecture, y compris au clavier. */
export function FieldResult({ children, error = false, className = "" }: {
  children: ReactNode; error?: boolean; className?: string;
}): ReactElement {
  const ref = useRef<HTMLDivElement>(null);
  const previous = useRef("");
  useLayoutEffect(() => {
    const text = ref.current?.textContent ?? "";
    if (text && text !== previous.current) revealFieldResult(ref.current);
    previous.current = text;
  });
  return <div ref={ref} className={`field-result ${className}`} role={error ? "alert" : "status"}>{children}</div>;
}

/** Après un doute réseau, l’action principale consulte la preuve. Un second envoi
 * n’est possible que sur demande et avec le même identifiant de mouvement. */
export function UncertainMove({ notice, canRetry, retry, intent }: {
  intent: PendingMoveIntent | null;
  notice: ReactNode; canRetry: boolean; retry: () => void;
}): ReactElement {
  return <FieldResult error className="pending-move">
    <strong>Résultat serveur non confirmé</strong>
    {intent && <p>Départ attendu <strong>{intent.sourceLocationCode ?? "sans emplacement"}</strong>
      <br/>Destination demandée <strong>{intent.toLocationCode}</strong></p>}
    <p>Ne déplacez pas la charge une seconde fois. Vérifiez d’abord ce qui a été enregistré.</p>
    {notice}
    <details>
      <summary>Si aucune preuve n’est disponible</summary>
      <p>Gardez la palette et sa destination. Réessayez uniquement la demande initiale après vérification.</p>
      <button type="button" className="secondary-button" disabled={!canRetry} onClick={retry}>Réessayer la même demande</button>
    </details>
  </FieldResult>;
}
