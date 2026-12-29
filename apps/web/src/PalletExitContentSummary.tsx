/**
 * Je présente toutes les lignes de la proposition serveur avant une sortie entière.
 * Deux lots d'un même produit restent distincts ; les accompagnants ne sont jamais ajoutés à la quantité demandée.
 * Aucune lecture plus récente ne remplace en silence la preuve que l'opérateur est en train de confirmer.
 */
import type { ReactElement } from "react";
import type { PalletExitPlan, StockPalletItemSummary } from "@rack-stock-pro/contracts";

/** Je rends une quantité dans son unité, avec lot et date explicites même lorsqu'ils sont absents. */
function contentLine(palletCode: string, item: StockPalletItemSummary): ReactElement {
  return <><strong>{palletCode}</strong> · {item.productName} · {item.quantity} {item.unitLabel} · lot {item.batchLotNumber ?? "non renseigné"} · date {item.dlc ?? "non renseignée"}</>;
}

export function PalletExitContentSummary({ plan }: { readonly plan: PalletExitPlan }): ReactElement {
  const hasCompletePartition = plan.selectedPallets.every(pallet => pallet.contentPartitionVersion === 1 && Array.isArray(pallet.accompanyingItems));
  const matching = plan.selectedPallets.flatMap(pallet => pallet.matchingItems.map((item,index) => ({ palletCode: pallet.code,item,key: `${pallet.id}-matching-${"id" in item ? String(item.id) : index}` })));
  const accompanying = plan.selectedPallets.flatMap(pallet => (pallet.accompanyingItems ?? []).map(item => ({ palletCode: pallet.code,item,key: `${pallet.id}-${item.id}` })));
  return <section className="ui-confirmation exit-commercial-summary" aria-label="Contenu accompagnant et sortie entière">
    <h3>Les palettes sortent entières</h3>
    {plan.expiresAt && <p>Proposition à confirmer avant {new Date(plan.expiresAt).toLocaleTimeString("fr-FR", { hour: "2-digit", minute: "2-digit" })} ; un changement de stock impose un nouveau calcul.</p>}
    <p>La quantité sélectionnée compte uniquement les lignes correspondant au produit, au lot et aux dates demandés. Toutes les autres lignes accompagnent la sortie.</p>
    <ul aria-label="Lignes correspondantes">{matching.map(({ palletCode,item,key }) => <li key={key}>{contentLine(palletCode,item)}</li>)}</ul>
    {hasCompletePartition ? accompanying.length > 0
      ? <ul aria-label="Produits accompagnants">{accompanying.map(({ palletCode,item,key }) => <li key={key}>{contentLine(palletCode,item)}</li>)}</ul>
      : <p>Aucune ligne accompagnante dans cette sélection.</p>
      : <p className="ui-message warning" role="alert">Ce plan historique ne contient pas de récapitulatif exhaustif du contenu confirmé. Consultez les fiches stock et contrôlez les palettes sur le terrain.</p>}
  </section>;
}
