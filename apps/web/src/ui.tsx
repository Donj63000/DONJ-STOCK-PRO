/**
 * Je rassemble les éléments visuels communs des écrans de stock.
 * Ils gardent les boutons et champs natifs, leurs noms accessibles et leur état désactivé.
 * Ils ne décident jamais qu'un mouvement est autorisé : cette garantie reste au serveur.
 */
import { useEffect, useId, useRef, type ButtonHTMLAttributes, type HTMLAttributes, type ReactElement, type ReactNode } from "react";

export type UiTone = "info" | "success" | "warning" | "error";

/** Je donne un type explicite au bouton pour éviter une soumission involontaire de formulaire. */
export function UiButton({ variant = "secondary", className = "", type = "button", ...props }: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: "primary" | "secondary" | "danger" | "ghost" }): ReactElement {
  return <button {...props} type={type} className={`ui-button ui-button-${variant} ${className}`} />;
}

/** Je sépare visuellement une tâche sans ajouter de comportement métier au panneau. */
export function UiPanel({ className = "", ...props }: HTMLAttributes<HTMLElement>): ReactElement {
  return <section {...props} className={`ui-panel ${className}`} />;
}

/** Je distingue une erreur urgente d'une information de progression pour les lecteurs d'écran. */
export function UiMessage({ tone = "info", className = "", ...props }: HTMLAttributes<HTMLDivElement> & { tone?: UiTone }): ReactElement {
  return <div role={tone === "error" ? "alert" : "status"} {...props} className={`ui-message ${tone} ${className}`} />;
}

/** Je conserve le statut écrit : la couleur seule ne suffit pas à un opérateur. */
export function UiBadge({ tone = "info", className = "", ...props }: HTMLAttributes<HTMLSpanElement> & { tone?: UiTone }): ReactElement {
  return <span {...props} className={`ui-badge ${tone} ${className}`} />;
}

/** Je décris pourquoi une liste est vide et je laisse son écran choisir une action autorisée. */
export function UiEmptyState({ title, children, action }: { title: string; children?: ReactNode; action?: ReactNode }): ReactElement {
  return <div className="ui-empty-state"><h3>{title}</h3>{children && <div>{children}</div>}{action && <div className="ui-actions">{action}</div>}</div>;
}

/** Je garde l'association native entre un libellé et le champ qu'il contient. */
export function UiField({ label, help, children, className = "" }: { label: string; help?: string; children: ReactNode; className?: string }): ReactElement {
  return <label className={`field ui-field ${className}`}><span>{label}</span>{children}{help && <small>{help}</small>}</label>;
}

/** Je calcule les boutons depuis le total serveur, sans inventer le nombre de résultats. */
export function UiPagination({ page, pageSize, total, pending = false, onPrevious, onNext, label = "Pagination" }: { page: number; pageSize: number; total: number; pending?: boolean; onPrevious: () => void; onNext: () => void; label?: string }): ReactElement {
  return <nav className="ui-pagination" aria-label={label}><UiButton disabled={pending || page <= 1} onClick={onPrevious}>Page précédente</UiButton><span aria-live="polite">Page {page} · {total.toLocaleString("fr-FR")} résultat(s)</span><UiButton disabled={pending || page * pageSize >= total} onClick={onNext}>Page suivante</UiButton></nav>;
}

/**
 * Je laisse le navigateur enfermer le focus dans le dialogue et je le rends au bouton d'origine.
 * Une opération en cours peut interdire la fermeture, pour ne pas perdre son intention capturée.
 */
export function UiDialog({ open, title, children, onClose, closeDisabled = false, className = "" }: { open: boolean; title: string; children: ReactNode; onClose: () => void; closeDisabled?: boolean; className?: string }): ReactElement {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog || !open) return;
    const previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    if (typeof dialog.showModal === "function") dialog.showModal();
    else dialog.setAttribute("open", "");
    // À chaque ouverture native, le navigateur choisit sinon la commande Fermer
    // avant le champ de recherche. Je garde ce comportement par défaut pour les autres dialogues.
    dialog.querySelector<HTMLElement>("[data-dialog-focus]")?.focus();
    return () => {
      if (typeof dialog.close === "function" && dialog.open) dialog.close();
      else dialog.removeAttribute("open");
      if (previousFocus?.isConnected) previousFocus.focus();
    };
  }, [open]);
  return <dialog ref={dialogRef} className={`ui-dialog ${className}`} aria-labelledby={titleId}
    onKeyDown={event => {
      // Je boucle aussi le tabulateur : certains navigateurs donnent sinon le focus à leur barre d'adresse.
      if (event.key !== "Tab") return;
      const controls = [...event.currentTarget.querySelectorAll<HTMLElement>('button, a[href], input, select, textarea, summary, [tabindex]:not([tabindex="-1"])')]
        .filter(control => !control.matches(":disabled") && control.getClientRects().length > 0);
      const first = controls[0], last = controls.at(-1);
      if (!first || !last) { event.preventDefault(); event.currentTarget.focus(); return; }
      if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); }
      else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
    }}
    onCancel={event => { event.preventDefault(); if (!closeDisabled) onClose(); }}>
    <header className="ui-dialog-header"><h2 id={titleId}>{title}</h2><UiButton variant="ghost" aria-label="Fermer le dialogue" disabled={closeDisabled} onClick={onClose}>Fermer</UiButton></header>
    <div className="ui-dialog-content">{children}</div>
  </dialog>;
}
