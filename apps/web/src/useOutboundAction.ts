/** Je conserve l'espace de stockage de chaque parcours et ses confirmations déjà en attente. */
import { useWorkflowAction } from "./useWorkflowAction";

export function useOutboundAction<T>(contextScope: string | undefined, onResolved: (result: T) => Promise<void>) {
  return useWorkflowAction("outbounds", contextScope, onResolved);
}
