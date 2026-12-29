/** Je conserve l'espace de stockage de chaque parcours et ses confirmations déjà en attente. */
import { useWorkflowAction } from "./useWorkflowAction";

export function useTransferAction<T>(contextScope: string | undefined, onResolved: (result: T) => Promise<void>) {
  return useWorkflowAction("transfers", contextScope, onResolved);
}
