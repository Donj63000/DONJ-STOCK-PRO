/**
 * Commentaire pedagogique :
 * Ce fichier concerne l interface utilisateur React utilisee sur PC et mobile.
 * Le composant React affiche ou prepare une action, mais ne devient jamais source de verite du stock.
 * Je commente ce code car la carte 2D/3D doit rester une projection visuelle, jamais la verite metier.
 * Les commentaires expliquent l intention metier sans changer le comportement du code.
 */
import {
  Component,
  lazy,
  Suspense,
  type ErrorInfo,
  type KeyboardEvent,
  type ReactElement,
  type ReactNode,
  useEffect,
  useMemo,
  useRef,
} from "react";
import { createPortal } from "react-dom";
import { X } from "lucide-react";
import type { RackMapTarget } from "./RackMapView";

const LazyRackMapView = lazy(async () => {
  const module = await import("./RackMapView");

  return { default: module.RackMapView };
});

interface RackMapPreviewDialogProps {
  target: RackMapTarget | null;
  draftSummary: string;
  onClose: () => void;
}

interface RackMapPreviewErrorBoundaryProps {
  resetKey: string;
  children: ReactNode;
}

interface RackMapPreviewErrorBoundaryState {
  error: string | null;
}

class RackMapPreviewErrorBoundary extends Component<
  RackMapPreviewErrorBoundaryProps,
  RackMapPreviewErrorBoundaryState
> {
  override state: RackMapPreviewErrorBoundaryState = { error: null };

  static getDerivedStateFromError(error: unknown): RackMapPreviewErrorBoundaryState {
    return {
      error: error instanceof Error ? error.message : "Erreur d'affichage de l'apercu 3D.",
    };
  }

  override componentDidCatch(error: unknown, errorInfo: ErrorInfo): void {
    console.error("Erreur apercu 3D ajout palette", error, errorInfo);
  }

  override componentDidUpdate(previousProps: RackMapPreviewErrorBoundaryProps): void {
    if (previousProps.resetKey !== this.props.resetKey && this.state.error !== null) {
      this.setState({ error: null });
    }
  }

  override render(): ReactNode {
    if (this.state.error) {
      return (
        <div className="rack-preview-error" role="alert">
          <strong>Impossible d'afficher l'apercu 3D.</strong>
          <p>{this.state.error}</p>
          <p>Le formulaire reste disponible : aucune creation ni reservation n'a ete faite.</p>
        </div>
      );
    }

    return this.props.children;
  }
}

export function RackMapPreviewDialog({ target, draftSummary, onClose }: RackMapPreviewDialogProps): ReactElement | null {
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const previousFocusRef = useRef<Element | null>(null);
  const resetKey = useMemo(() => buildRackPreviewResetKey(target), [target]);

  useEffect(() => {
    if (!target) {
      return;
    }

    const rootElement = document.getElementById("root");
    const rootWasAlreadyInert = rootElement?.hasAttribute("inert") ?? false;
    const previousOverflow = document.body.style.overflow;

    previousFocusRef.current = document.activeElement;
    rootElement?.setAttribute("inert", "");
    document.body.style.overflow = "hidden";

    const focusTimer = window.setTimeout(() => {
      focusFirstDialogElement(dialogRef.current);
    }, 0);

    return () => {
      window.clearTimeout(focusTimer);
      if (rootElement && !rootWasAlreadyInert) {
        rootElement.removeAttribute("inert");
      }

      document.body.style.overflow = previousOverflow;

      if (previousFocusRef.current instanceof HTMLElement) {
        previousFocusRef.current.focus();
      }
    };
  }, [target]);

  if (!target) {
    return null;
  }

  return createPortal(
    <div className="rack-preview-backdrop" onMouseDown={(event) => event.currentTarget === event.target && onClose()}>
      <div
        ref={dialogRef}
        aria-labelledby="rack-preview-title"
        aria-modal="true"
        className="rack-preview-dialog"
        role="dialog"
        tabIndex={-1}
        onKeyDown={(event) => handleDialogKeyDown(event, dialogRef.current, onClose)}
      >
        <header className="rack-preview-header">
          <div>
            <p className="summary-kicker">Visualisation rack</p>
            <h2 id="rack-preview-title">Apercu 3D en lecture seule</h2>
          </div>
          <button className="icon-button rack-preview-close-button" type="button" aria-label="Fermer l'apercu 3D" onClick={onClose}>
            <X size={20} aria-hidden="true" />
          </button>
        </header>

        <div className="rack-preview-notice" role="note">
          <strong>Aucune validation et aucune reservation.</strong>
          <span>Palette en preparation : {draftSummary}</span>
        </div>

        <div className="rack-preview-content">
          <RackMapPreviewErrorBoundary resetKey={resetKey}>
            <Suspense fallback={<p className="stock-state">Chargement de l'apercu 3D...</p>}>
              <LazyRackMapView target={target} displayMode="embedded" />
            </Suspense>
          </RackMapPreviewErrorBoundary>
        </div>

        <footer className="rack-preview-footer">
          <p>La creation reste declenchee uniquement par le bouton "Ajouter la palette" du formulaire.</p>
          <button className="secondary-button" type="button" onClick={onClose}>
            Fermer l'apercu
          </button>
        </footer>
      </div>
    </div>,
    document.body,
  );
}

function handleDialogKeyDown(event: KeyboardEvent<HTMLDivElement>, dialogElement: HTMLDivElement | null, onClose: () => void): void {
  if (event.key === "Escape") {
    event.preventDefault();
    onClose();
    return;
  }

  if (event.key !== "Tab" || !dialogElement) {
    return;
  }

  const focusableElements = readFocusableDialogElements(dialogElement);

  if (focusableElements.length === 0) {
    event.preventDefault();
    dialogElement.focus();
    return;
  }

  const firstElement = focusableElements[0];
  const lastElement = focusableElements.at(-1);

  if (!firstElement || !lastElement) {
    event.preventDefault();
    dialogElement.focus();
    return;
  }

  if (event.shiftKey && document.activeElement === firstElement) {
    event.preventDefault();
    lastElement.focus();
    return;
  }

  if (!event.shiftKey && document.activeElement === lastElement) {
    event.preventDefault();
    firstElement.focus();
  }
}

function focusFirstDialogElement(dialogElement: HTMLDivElement | null): void {
  if (!dialogElement) {
    return;
  }

  const firstElement = readFocusableDialogElements(dialogElement)[0];

  if (firstElement) {
    firstElement.focus();
    return;
  }

  dialogElement.focus();
}

function readFocusableDialogElements(dialogElement: HTMLDivElement): HTMLElement[] {
  return [
    ...dialogElement.querySelectorAll<HTMLElement>(
      'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
    ),
  ].filter((element) => !element.hasAttribute("disabled") && element.getAttribute("aria-hidden") !== "true");
}

function buildRackPreviewResetKey(target: RackMapTarget | null): string {
  if (!target) {
    return "closed";
  }

  return [
    target.locationCode ?? "",
    target.rackCode ?? "",
    target.siteCode ?? "",
    target.zoneCode ?? "",
    target.aisle ?? "",
    target.bay?.toString() ?? "",
    target.level?.toString() ?? "",
    target.depth?.toString() ?? "",
  ].join("|");
}
