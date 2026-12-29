/**
 * Je sépare les confirmations déjà envoyées des brouillons encore modifiables. Les premières
 * conservent leur corps immuable jusqu'au retrait du même UUID ; les seconds utilisent une révision.
 * Charger ou migrer ces fichiers ne déclenche aucune action réseau ni aucun mouvement de stock.
 */
import { validateReceptionKey, validateReceptionScope } from "./reception-intent-store";
import { RecoveryJsonFile, canonicalRecovery } from "./recovery-json-file";
import { validateMutationIntent, validateMutationKind, validateNativeDraft, validateNativeDraftData, validateRecoveryScope, type NativeMutationIntent, type NativePalletDraft } from "./recovery-validation";

export class StockMutationIntentStore {
  private readonly file: RecoveryJsonFile<NativeMutationIntent>;
  constructor(file: string) { this.file = new RecoveryJsonFile(file, validateMutationIntent, entry => `${entry.scope}:${entry.kind}`); }
  async load(scope: unknown, kind: unknown): Promise<NativeMutationIntent | null> {
    validateRecoveryScope(scope); validateMutationKind(kind);
    return this.file.transaction(entries => entries.find(entry => entry.scope === scope && entry.kind === kind) ?? null);
  }
  /** Je refuse même un UUID identique avec un corps différent : le premier envoi reste l'unique référence. */
  async save(value: unknown): Promise<void> {
    validateMutationIntent(value); const snapshot = structuredClone(value);
    await this.file.transaction(async (entries, commit) => {
      const previous = entries.find(entry => entry.scope === snapshot.scope && entry.kind === snapshot.kind);
      if (previous && canonicalRecovery(previous) !== canonicalRecovery(snapshot)) throw new Error("Impossible : une autre confirmation attend sa résolution pour cet opérateur.");
      if (!previous) entries.push(snapshot); await commit();
    });
  }
  async remove(scope: unknown, kind: unknown, key: unknown): Promise<void> {
    validateRecoveryScope(scope); validateMutationKind(kind); validateReceptionKey(key);
    await this.file.transaction(async (entries, commit) => { const index = entries.findIndex(entry => entry.scope === scope && entry.kind === kind && entry.request.idempotencyKey === key); if (index >= 0) { entries.splice(index, 1); await commit(); } });
  }
}
export class PalletDraftStore {
  private readonly file: RecoveryJsonFile<NativePalletDraft>;
  constructor(file: string) { this.file = new RecoveryJsonFile(file, validateNativeDraft, entry => entry.scope); }
  async load(scope: unknown): Promise<NativePalletDraft | null> { validateReceptionScope(scope); return this.file.transaction(entries => entries.find(entry => entry.scope === scope) ?? null); }
  /** La migration garde la révision et la date d'origine ; elle n'écrase jamais une saisie native divergente. */
  async importLegacy(value: unknown): Promise<void> {
    validateNativeDraft(value); const snapshot = structuredClone(value);
    await this.file.transaction(async (entries, commit) => {
      const previous = entries.find(entry => entry.scope === snapshot.scope);
      if (previous && canonicalRecovery(previous) !== canonicalRecovery(snapshot)) throw new Error("Impossible : deux brouillons différents doivent être rapprochés sans effacer leur saisie.");
      if (!previous) entries.push(snapshot); await commit();
    });
  }
  async save(scope: unknown, revision: unknown, data: unknown): Promise<number> {
    validateReceptionScope(scope); validateNativeDraftData(data);
    return this.mutate(scope, revision, structuredClone(data));
  }
  async remove(scope: unknown, revision: unknown): Promise<void> { validateReceptionScope(scope); await this.mutate(scope, revision, null); }
  /** La comparaison et l'écriture sont atomiques : une ancienne fenêtre ne remplace pas le brouillon récent. */
  private async mutate(scope: string, revision: unknown, data: Record<string, unknown> | null): Promise<number> {
    if (!Number.isSafeInteger(revision) || Number(revision) < 0 || Number(revision) >= Number.MAX_SAFE_INTEGER) throw new Error("Impossible : la révision du brouillon est invalide.");
    return this.file.transaction(async (entries, commit) => {
      const index = entries.findIndex(entry => entry.scope === scope); const previous = entries[index];
      if ((previous?.revision ?? 0) !== revision) throw new Error("Impossible : une autre fenêtre a modifié ce brouillon. Rechargez-le avant de remplacer sa saisie.");
      if (data === null) { if (index >= 0) entries.splice(index, 1); }
      else { const next = { scope, revision: Number(revision) + 1, updatedAt: new Date().toISOString(), data }; if (index < 0) entries.push(next); else entries[index] = next; }
      await commit(); return data === null ? 0 : Number(revision) + 1;
    });
  }
}
