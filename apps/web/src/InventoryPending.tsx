/** Je montre clairement une réponse non résolue ; la reconnexion ne renvoie jamais une opération toute seule. */
import type { useInventoryAction } from "./useInventoryAction";
export function InventoryPending({ action, onResolved }: { action: ReturnType<typeof useInventoryAction>; onResolved: () => void }) {
  return <>{action.error && <p role="alert">{action.error}</p>}{action.intent && <aside className="ui-panel" aria-label="Confirmation à vérifier"><p>Une confirmation attend son résultat. Les nouvelles actions restent bloquées jusqu'à sa vérification.</p>
    <button type="button" disabled={action.busy} onClick={() => void action.resume().then(result => { if (result) onResolved(); })}>Vérifier ou réessayer la même action</button>
    {action.rejected && <button type="button" disabled={action.busy} onClick={() => void action.abandonRejected().then(resolved => { if (resolved) onResolved(); })}>Vérifier puis annuler la demande refusée</button>}
  </aside>}</>;
}
