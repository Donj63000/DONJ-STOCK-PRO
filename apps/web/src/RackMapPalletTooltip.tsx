/**
 * Commentaire pedagogique :
 * Ce fichier concerne l interface utilisateur React utilisee sur PC et mobile.
 * Le composant React affiche ou prepare une action, mais ne devient jamais source de verite du stock.
 * Je commente ce code car la carte 2D/3D doit rester une projection visuelle, jamais la verite metier.
 * Les commentaires expliquent l intention metier sans changer le comportement du code.
 */
import { formatMeasure, formatWeights as describeWeights } from "./formatMeasure";
import type { ReactElement } from "react";
import type { RackMapLocation, RackMapPalletSummary } from "@rack-stock-pro/contracts";
import { formatLocationAccessibility } from "./rackLocationAccess";
import {
  formatPalletCharacteristics,
  palletStatusLabels,
} from "./productLabels";

export type RackMapPalletTooltipVariant = "full" | "compact";

interface RackMapPalletTooltipProps {
  readonly location: RackMapLocation | null;
  readonly variant?: RackMapPalletTooltipVariant;
  readonly expandable?: boolean;
}

interface TooltipField {
  readonly key: string;
  readonly label: string;
  readonly value: string;
}

/** Dans la carte principale, je garde l'identifiant visible sous le dessin et rends la fiche dépliable au clavier. */
export function RackMapPalletTooltip({
  location,
  variant = "full",
  expandable = false,
}: RackMapPalletTooltipProps): ReactElement | null {
  const pallet = location?.pallet;

  if (!location || !pallet) {
    return null;
  }

  const fields = variant === "compact" ? buildCompactTooltipFields(location, pallet) : buildFullTooltipFields(location, pallet);
  const information = (
    <dl>
      {fields.map((field) => (
        <div key={field.key}>
          <dt>{field.label}</dt>
          <dd>{field.value}</dd>
        </div>
      ))}
    </dl>
  );

  return (
    <aside
      className={`rack-map-pallet-tooltip ${variant === "compact" ? "is-compact" : "is-full"}`}
      aria-label={`Infos palette ${pallet.code}`}
      role="status"
    >
      <div className="rack-map-pallet-tooltip-heading">
        <div>
          <p>{expandable ? "Palette sélectionnée" : "Palette selectionnee"}</p>
          <h3>{pallet.code}</h3>
        </div>
        <span>{palletStatusLabels[pallet.status]}</span>
      </div>

      {expandable ? (
        <details key={pallet.code}>
          <summary>Détails de la palette</summary>
          {information}
        </details>
      ) : information}
    </aside>
  );
}

function buildFullTooltipFields(location: RackMapLocation, pallet: RackMapPalletSummary): TooltipField[] {
  return [
    {
      key: "product",
      label: "Produit",
      value: formatTooltipProduct(pallet),
    },
    { key: "quantity", label: "Quantités", value: pallet.items.map((item) => `${formatMeasure(item.quantity)} ${item.unitLabel} — ${item.productName}`).join(" / ") || "-" },
    {
      key: "lot",
      label: "Lot",
      value: formatTooltipLots(pallet),
    },
    {
      key: "support",
      label: "Support",
      value: (pallet.palletSupportLabel ?? "-"),
    },
    {
      key: "characteristic",
      label: "Caractéristique",
      value: formatPalletCharacteristics(pallet.palletCharacteristics),
    },
    {
      key: "weight",
      label: "Poids",
      value: formatTooltipWeights(pallet),
    },
    {
      key: "height",
      label: "Hauteur",
      value: pallet.heightMm ? `${pallet.heightMm} mm` : "-",
    },
    {
      key: "position",
      label: "Position",
      value: formatTooltipPosition(location),
    },
    {
      key: "access",
      label: "Accès",
      value: formatLocationAccessibility(location),
    },
  ];
}

function buildCompactTooltipFields(location: RackMapLocation, pallet: RackMapPalletSummary): TooltipField[] {
  return [
    {
      key: "product",
      label: "Produit",
      value: formatTooltipProduct(pallet),
    },
    { key: "quantity", label: "Quantites", value: pallet.items.map((item) => `${formatMeasure(item.quantity)} ${item.unitLabel} — ${item.productName}`).join(" / ") || "-" },
    {
      key: "lot",
      label: "Lot",
      value: formatTooltipLots(pallet),
    },
    {
      key: "weight",
      label: "Poids",
      value: formatTooltipWeights(pallet),
    },
    {
      key: "position",
      label: "Position",
      value: formatTooltipPosition(location),
    },
    {
      key: "access",
      label: "Acces",
      value: formatLocationAccessibility(location),
    },
  ];
}

function formatTooltipProduct(pallet: RackMapPalletSummary): string {
  if (pallet.isMixed) {
    return pallet.items.length > 0 ? `Palette mixte (${pallet.items.length} lignes)` : "Palette mixte";
  }

  const product = pallet.productName ?? pallet.productReference ?? "-";
  const format = pallet.formatId ? (pallet.formatLabel ?? "-") : "-";
  const storageCategoryId = (pallet.storageCategoryLabel ?? "-");

  return `${product} - ${format} (${storageCategoryId})`;
}

function formatTooltipLots(pallet: RackMapPalletSummary): string {
  if (pallet.items.length > 1) {
    return pallet.items.map((item) => item.batchLotNumber ?? "-").join(" / ");
  }

  return pallet.batchLotNumber ?? pallet.items[0]?.batchLotNumber ?? "-";
}

function formatTooltipWeights(pallet: RackMapPalletSummary): string {
  return describeWeights(pallet.grossWeightKg, pallet.netWeightKg);
}

function formatTooltipPosition(location: RackMapLocation): string {
  return `${location.aisle}${location.bay.toString().padStart(2, "0")} N${location.level} P${location.depth
    .toString()
    .padStart(2, "0")}`;
}
