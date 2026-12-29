/**
 * Commentaire pedagogique :
 * Ce fichier concerne l interface utilisateur React utilisee sur PC et mobile.
 * Le composant React affiche ou prepare une action, mais ne devient jamais source de verite du stock.
 * Je commente ce code pour rendre l intention lisible et eviter les modifications futures dangereuses.
 * Les commentaires expliquent l intention metier sans changer le comportement du code.
 */
import type { KeyboardEvent, ReactElement } from "react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ChevronDown, Tags } from "lucide-react";
import type { PalletCharacteristicReferenceDto, PalletCharacteristicSummaryDto } from "@rack-stock-pro/contracts";
import { listPalletCharacteristics } from "./apiClient";
import { PalletCharacteristicEditorDialog } from "./PalletCharacteristicEditorDialog";
import { formatPalletCharacteristic, formatPalletCharacteristics } from "./productLabels";
import { useUiCapabilities, useNavigationProtectionReporter } from "./uiCapabilities";

const maxSelectedCharacteristics = 10;
const emptySelectedCharacteristics: readonly PalletCharacteristicReferenceDto[] = [];

interface PalletCharacteristicSelectorProps {
  id: string;
  label: string;
  selectedIds: readonly string[];
  selectedCharacteristics?: readonly PalletCharacteristicReferenceDto[];
  disabled?: boolean;
  canManage?: boolean;
  onChange: (selectedIds: string[]) => void;
  onSelectedCharacteristicsChange?: (selectedCharacteristics: PalletCharacteristicReferenceDto[]) => void;
}

export function PalletCharacteristicSelector({
  id,
  label,
  selectedIds,
  selectedCharacteristics = emptySelectedCharacteristics,
  disabled = false,
  canManage,
  onChange,
  onSelectedCharacteristicsChange,
}: PalletCharacteristicSelectorProps): ReactElement {
  // Je conserve le choix des tags pour tous les lecteurs, mais leur administration suit les droits du catalogue.
  const capabilities = useUiCapabilities();
  const reportProtection = useNavigationProtectionReporter();
  const mayManage = canManage ?? capabilities.canManageCatalogue;
  const selectorRef = useRef<HTMLDivElement | null>(null);
  const [options, setOptions] = useState<PalletCharacteristicSummaryDto[]>([]);
  const [isPickerOpen, setIsPickerOpen] = useState(false);
  const [isEditorOpen, setIsEditorOpen] = useState(false);
  const [isLoading, setIsLoading] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const menuId = `${id}-menu`;
  const mergedOptions = useMemo(
    () => mergeCharacteristicOptions(options, selectedCharacteristics),
    [options, selectedCharacteristics],
  );
  const selectedSet = useMemo(() => new Set(selectedIds), [selectedIds]);
  const selectedReferences = useMemo(() => {
    return selectedIds
      .map((selectedId) => mergedOptions.find((option) => option.id === selectedId) ?? selectedCharacteristics.find((option) => option.id === selectedId))
      .filter((option): option is PalletCharacteristicReferenceDto => option !== undefined);
  }, [mergedOptions, selectedCharacteristics, selectedIds]);
  const selectedLabels = useMemo(() => {
    return formatPalletCharacteristics(selectedReferences);
  }, [selectedReferences]);
  const selectionSummary = useMemo(() => formatSelectionSummary(selectedReferences), [selectedReferences]);

  useEffect(() => {
    onSelectedCharacteristicsChange?.(selectedReferences);
  }, [onSelectedCharacteristicsChange, selectedReferences]);

  const reload = useCallback(async (): Promise<void> => {
    setIsLoading(true);
    setLoadError(null);

    try {
      const response = await listPalletCharacteristics();

      setOptions(Array.isArray(response.items) ? response.items : []);
    } catch (error) {
      setOptions([]);
      setLoadError(error instanceof Error ? error.message : "Impossible : chargement des caracteristiques indisponible.");
    } finally {
      setIsLoading(false);
    }
  }, []);

  useEffect(() => {
    void reload();
  }, [reload]);

  useEffect(() => {
    if (disabled) {
      setIsPickerOpen(false);
    }
  }, [disabled]);

  useEffect(() => {
    if (!isPickerOpen) {
      return;
    }

    function closeOnOutsideMouseDown(event: MouseEvent): void {
      if (selectorRef.current && !selectorRef.current.contains(event.target as Node)) {
        setIsPickerOpen(false);
      }
    }

    document.addEventListener("mousedown", closeOnOutsideMouseDown);

    return () => document.removeEventListener("mousedown", closeOnOutsideMouseDown);
  }, [isPickerOpen]);

  function toggleCharacteristic(characteristicId: string): void {
    if (selectedSet.has(characteristicId)) {
      onChange(selectedIds.filter((selectedId) => selectedId !== characteristicId));
      return;
    }

    if (selectedIds.length >= maxSelectedCharacteristics) {
      return;
    }

    onChange([...selectedIds, characteristicId]);
  }

  function handleSelectorKeyDown(event: KeyboardEvent<HTMLDivElement>): void {
    if (event.key !== "Escape" || !isPickerOpen) {
      return;
    }

    event.preventDefault();
    setIsPickerOpen(false);
  }

  function handleCreated(characteristic: PalletCharacteristicSummaryDto): void {
    setOptions((currentOptions) => mergeCharacteristicOptions([characteristic, ...currentOptions], []));

    if (!selectedSet.has(characteristic.id) && selectedIds.length < maxSelectedCharacteristics) {
      onChange([...selectedIds, characteristic.id]);
    }
  }

  return (
    <div
      ref={selectorRef}
      className={isPickerOpen ? "pallet-characteristic-selector is-open" : "pallet-characteristic-selector"}
      onKeyDown={handleSelectorKeyDown}
    >
      <div className="field-label-row">
        <label id={`${id}-label`}>{label}</label>
        {mayManage && <button
          className="secondary-button compact-button"
          type="button"
          disabled={disabled}
          onClick={() => setIsEditorOpen(true)}
        >
          <Tags size={16} aria-hidden="true" />
          Editeur de caracteristiques
        </button>}
      </div>

      <div className="pallet-characteristic-dropdown">
        <button
          aria-controls={menuId}
          aria-expanded={isPickerOpen}
          aria-label={`${label} : ${selectionSummary}`}
          className="pallet-characteristic-trigger"
          type="button"
          disabled={disabled}
          onClick={() => setIsPickerOpen((currentValue) => !currentValue)}
        >
          <span>{selectionSummary}</span>
          <ChevronDown
            className={isPickerOpen ? "pallet-characteristic-trigger-icon open" : "pallet-characteristic-trigger-icon"}
            size={18}
            aria-hidden="true"
          />
        </button>

        {isPickerOpen && (
          <div
            id={menuId}
            aria-labelledby={`${id}-label`}
            className="pallet-characteristic-picker"
            role="group"
          >
            {isLoading ? (
              <p className="pallet-characteristic-empty">Chargement des caracteristiques...</p>
            ) : mergedOptions.length === 0 ? (
              <p className="pallet-characteristic-empty">Aucune caracteristique active.</p>
            ) : (
              mergedOptions.map((characteristic) => {
                const checked = selectedSet.has(characteristic.id);
                const canSelectMore = checked || selectedIds.length < maxSelectedCharacteristics;

                return (
                  <label key={characteristic.id} className="checkbox-field pallet-characteristic-option">
                    <input
                      aria-label={characteristic.label}
                      checked={checked}
                      disabled={disabled || !canSelectMore || (characteristic.archivedAt !== null && !checked)}
                      type="checkbox"
                      value={characteristic.id}
                      onChange={() => toggleCharacteristic(characteristic.id)}
                    />
                    <span>{formatPalletCharacteristic(characteristic)}</span>
                  </label>
                );
              })
            )}
          </div>
        )}
      </div>

      <input id={id} type="hidden" value={selectedIds.join(",")} aria-label={selectedLabels} readOnly />

      {loadError && (
        <p className="form-message error" role="alert">
          {loadError}
        </p>
      )}

      <PalletCharacteristicEditorDialog
        open={isEditorOpen && mayManage}
        canManage={mayManage}
        onNavigationProtectionChange={reportProtection}
        onClose={() => setIsEditorOpen(false)}
        onCreated={handleCreated}
        onChanged={() => {
          void reload();
        }}
      />
    </div>
  );
}

function formatSelectionSummary(selectedReferences: readonly PalletCharacteristicReferenceDto[]): string {
  if (selectedReferences.length === 0) {
    return "Aucune caracteristique";
  }

  const firstReference = selectedReferences[0];

  if (selectedReferences.length === 1 && firstReference) {
    return `1 caracteristique : ${formatPalletCharacteristic(firstReference)}`;
  }

  return `${selectedReferences.length} caracteristiques selectionnees`;
}

function mergeCharacteristicOptions(
  activeOptions: readonly PalletCharacteristicSummaryDto[],
  selectedReferences: readonly PalletCharacteristicReferenceDto[],
): PalletCharacteristicSummaryDto[] {
  const byId = new Map<string, PalletCharacteristicSummaryDto>();

  for (const option of activeOptions) {
    byId.set(option.id, option);
  }

  for (const reference of selectedReferences) {
    if (!byId.has(reference.id)) {
      byId.set(reference.id, {
        ...reference,
        version: 1,
        palletCount: 0,
        createdAt: "",
        updatedAt: "",
      });
    }
  }

  return [...byId.values()].sort((left, right) => {
    if (left.archivedAt && !right.archivedAt) {
      return 1;
    }

    if (!left.archivedAt && right.archivedAt) {
      return -1;
    }

    return left.label.localeCompare(right.label);
  });
}
