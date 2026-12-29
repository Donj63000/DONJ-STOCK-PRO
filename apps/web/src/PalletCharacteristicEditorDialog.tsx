/**
 * Commentaire pedagogique :
 * Ce fichier concerne l interface utilisateur React utilisee sur PC et mobile.
 * Le composant React affiche ou prepare une action, mais ne devient jamais source de verite du stock.
 * Je commente ce code pour rendre l intention lisible et eviter les modifications futures dangereuses.
 * Les commentaires expliquent l intention metier sans changer le comportement du code.
 */
import type { KeyboardEvent, ReactElement } from "react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Archive, Check, Plus, RotateCcw, Search, X } from "lucide-react";
import type { PalletCharacteristicSummaryDto } from "@rack-stock-pro/contracts";
import {
  archivePalletCharacteristic,
  createPalletCharacteristic,
  listPalletCharacteristics,
  restorePalletCharacteristic,
  updatePalletCharacteristic,
} from "./apiClient";
import type { NavigationProtection } from "./uiCapabilities";

interface PalletCharacteristicEditorDialogProps {
  open: boolean;
  onClose: () => void;
  onCreated?: (characteristic: PalletCharacteristicSummaryDto) => void;
  onChanged?: () => void;
  canManage?: boolean;
  onNavigationProtectionChange?: (protection: NavigationProtection | null) => void;
}

export function PalletCharacteristicEditorDialog({
  open,
  onClose,
  onCreated,
  onChanged,
  canManage = false,
  onNavigationProtectionChange,
}: PalletCharacteristicEditorDialogProps): ReactElement | null {
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const previousFocusRef = useRef<Element | null>(null);
  const [items, setItems] = useState<PalletCharacteristicSummaryDto[]>([]);
  const [q, setQ] = useState("");
  const [includeArchived, setIncludeArchived] = useState(false);
  const [newLabel, setNewLabel] = useState("");
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editingLabel, setEditingLabel] = useState("");
  const [isLoading, setIsLoading] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const visibleItems = useMemo(() => items, [items]);
  useEffect(() => {
    if (open) onNavigationProtectionChange?.({ pending: isSaving, uncertain: false });
    return () => onNavigationProtectionChange?.(null);
  }, [isSaving, onNavigationProtectionChange, open]);

  /** Je garde la confirmation et le brouillon visibles tant que l'enregistrement n'a pas répondu. */
  function requestClose(): void {
    if (!isSaving) onClose();
  }

  const reload = useCallback(async (): Promise<void> => {
    setIsLoading(true);
    setError(null);

    try {
      const trimmedQuery = q.trim();
      const response = await listPalletCharacteristics({
        ...(trimmedQuery ? { q: trimmedQuery } : {}),
        includeArchived,
      });

      setItems(response.items);
    } catch (loadError) {
      setItems([]);
      setError(loadError instanceof Error ? loadError.message : "Impossible : chargement des caracteristiques indisponible.");
    } finally {
      setIsLoading(false);
    }
  }, [includeArchived, q]);

  useEffect(() => {
    if (!open) {
      return;
    }

    void reload();
  }, [open, reload]);

  useEffect(() => {
    if (!open) {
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
  }, [open]);

  if (!open) {
    return null;
  }

  async function handleCreate(): Promise<void> {
    if (!canManage || isSaving) return;
    const label = newLabel.trim();

    if (!label) {
      setError("Impossible : le libelle est obligatoire.");
      return;
    }

    setIsSaving(true);
    setError(null);

    try {
      const response = await createPalletCharacteristic({ label });
      setNewLabel("");
      onCreated?.(response.characteristic);
      onChanged?.();
      await reload();
      setMessage("Caractéristique créée.");
    } catch (createError) {
      setError(createError instanceof Error ? createError.message : "Impossible : creation de la caracteristique echouee.");
    } finally {
      setIsSaving(false);
    }
  }

  async function handleUpdate(characteristic: PalletCharacteristicSummaryDto): Promise<void> {
    if (!canManage || isSaving) return;
    const label = editingLabel.trim();

    if (!label) {
      setError("Impossible : le libelle est obligatoire.");
      return;
    }

    setIsSaving(true);
    setError(null);

    try {
      await updatePalletCharacteristic(characteristic.id, {
        expectedVersion: characteristic.version,
        label,
      });
      setEditingId(null);
      setEditingLabel("");
      onChanged?.();
      await reload();
      setMessage("Caractéristique enregistrée.");
    } catch (updateError) {
      setError(updateError instanceof Error ? updateError.message : "Impossible : modification de la caracteristique echouee.");
    } finally {
      setIsSaving(false);
    }
  }

  async function handleArchive(characteristic: PalletCharacteristicSummaryDto): Promise<void> {
    if (!canManage || isSaving) return;
    const confirmed = window.confirm(`Archiver la caracteristique "${characteristic.label}" ?`);

    if (!confirmed) {
      return;
    }

    setIsSaving(true);
    setError(null);

    try {
      await archivePalletCharacteristic(characteristic.id, {
        expectedVersion: characteristic.version,
        reason: "Archive depuis l'editeur de caracteristiques",
      });
      onChanged?.();
      await reload();
      setMessage("Caractéristique archivée.");
    } catch (archiveError) {
      setError(archiveError instanceof Error ? archiveError.message : "Impossible : archivage de la caracteristique echoue.");
    } finally {
      setIsSaving(false);
    }
  }

  async function handleRestore(characteristic: PalletCharacteristicSummaryDto): Promise<void> {
    if (!canManage || isSaving) return;
    setIsSaving(true);
    setError(null);

    try {
      await restorePalletCharacteristic(characteristic.id, {
        reason: "Restauration depuis l'editeur de caracteristiques",
      });
      onChanged?.();
      await reload();
      setMessage("Caractéristique restaurée.");
    } catch (restoreError) {
      setError(restoreError instanceof Error ? restoreError.message : "Impossible : restauration de la caracteristique echouee.");
    } finally {
      setIsSaving(false);
    }
  }

  return createPortal(
    <div className="characteristic-editor-backdrop" onMouseDown={(event) => event.currentTarget === event.target && requestClose()}>
      <div
        ref={dialogRef}
        aria-labelledby="characteristic-editor-title"
        aria-modal="true"
        className="characteristic-editor-dialog"
        role="dialog"
        tabIndex={-1}
        onKeyDown={(event) => handleDialogKeyDown(event, dialogRef.current, requestClose)}
      >
        <header className="characteristic-editor-header">
          <div>
            <p className="summary-kicker">Referentiel stock</p>
            <h2 id="characteristic-editor-title">Editeur de caracteristiques</h2>
          </div>
          <button className="icon-button" type="button" disabled={isSaving} aria-label="Fermer l'editeur de caracteristiques" onClick={requestClose}>
            <X size={20} aria-hidden="true" />
          </button>
        </header>
        {!canManage && <p className="ui-message info">La gestion du catalogue est réservée aux responsables de stock.</p>}
        {message && <p className="ui-message success" role="status">{message}</p>}

        <div className="characteristic-editor-toolbar">
          <label className="field characteristic-editor-search">
            <span>Rechercher</span>
            <span className="input-with-icon">
              <Search size={16} aria-hidden="true" />
              <input
                autoComplete="off"
                disabled={isSaving}
                type="search"
                value={q}
                onChange={(event) => setQ(event.target.value)}
                onBlur={() => {
                  void reload();
                }}
              />
            </span>
          </label>
          <label className="checkbox-field">
            <input
              checked={includeArchived}
              disabled={isSaving}
              type="checkbox"
              onChange={(event) => setIncludeArchived(event.target.checked)}
            />
            <span>Afficher les archivees</span>
          </label>
        </div>

        <fieldset className="ui-form-fieldset" disabled={isSaving || !canManage} aria-label="Gestion des caractéristiques">
        <form
          className="characteristic-editor-create"
          onSubmit={(event) => {
            event.preventDefault();
            void handleCreate();
          }}
        >
          <label className="field">
            <span>Nouvelle caracteristique</span>
            <input
              autoComplete="off"
              maxLength={80}
              placeholder="Ex. Fragile"
              value={newLabel}
              onChange={(event) => setNewLabel(event.target.value)}
            />
          </label>
          <button className="secondary-button" type="submit" disabled={isSaving || !newLabel.trim()}>
            <Plus size={16} aria-hidden="true" />
            Ajouter
          </button>
        </form>

        {error && (
          <p className="form-message error" role="alert">
            {error}
          </p>
        )}

        <div className="characteristic-editor-list" aria-live="polite">
          {isLoading ? (
            <p className="stock-state">Chargement des caracteristiques...</p>
          ) : visibleItems.length === 0 ? (
            <p className="stock-state">Aucune caracteristique trouvee.</p>
          ) : (
            visibleItems.map((characteristic) => {
              const isEditing = editingId === characteristic.id;

              return (
                <article
                  key={characteristic.id}
                  className={characteristic.archivedAt ? "characteristic-editor-row archived" : "characteristic-editor-row"}
                >
                  <div className="characteristic-editor-row-main">
                    {isEditing ? (
                      <input
                        autoComplete="off"
                        maxLength={80}
                        value={editingLabel}
                        onChange={(event) => setEditingLabel(event.target.value)}
                      />
                    ) : (
                      <strong>{characteristic.label}</strong>
                    )}
                    <span>
                      {characteristic.palletCount} palette{characteristic.palletCount > 1 ? "s" : ""}
                      {characteristic.archivedAt ? " - archivee" : ""}
                    </span>
                  </div>
                  <div className="characteristic-editor-row-actions">
                    {isEditing ? (
                      <>
                        <button
                          className="secondary-button"
                          type="button"
                          disabled={isSaving}
                          onClick={() => {
                            void handleUpdate(characteristic);
                          }}
                        >
                          <Check size={16} aria-hidden="true" />
                          Valider
                        </button>
                        <button
                          className="secondary-button"
                          type="button"
                          disabled={isSaving}
                          onClick={() => {
                            setEditingId(null);
                            setEditingLabel("");
                          }}
                        >
                          Annuler
                        </button>
                      </>
                    ) : (
                      <>
                        <button
                          className="secondary-button"
                          type="button"
                          disabled={isSaving || characteristic.archivedAt !== null}
                          onClick={() => {
                            setEditingId(characteristic.id);
                            setEditingLabel(characteristic.label);
                          }}
                        >
                          Modifier
                        </button>
                        {characteristic.archivedAt ? (
                          <button
                            className="secondary-button"
                            type="button"
                            disabled={isSaving}
                            onClick={() => {
                              void handleRestore(characteristic);
                            }}
                          >
                            <RotateCcw size={16} aria-hidden="true" />
                            Restaurer
                          </button>
                        ) : (
                          <button
                            className="secondary-button danger"
                            type="button"
                            disabled={isSaving}
                            onClick={() => {
                              void handleArchive(characteristic);
                            }}
                          >
                            <Archive size={16} aria-hidden="true" />
                            Archiver
                          </button>
                        )}
                      </>
                    )}
                  </div>
                </article>
              );
            })
          )}
        </div>

        </fieldset>
        <footer className="characteristic-editor-footer">
          <button className="secondary-button" type="button" disabled={isSaving} onClick={requestClose}>
            Fermer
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
