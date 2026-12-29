/** Je vérifie que le poste Windows ne conserve pour un mouvement que la référence nécessaire au rapprochement. */
import { mkdtemp, rmdir, unlink } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { describe, expect, it } from "vitest";
import { mutationFromLegacy, validateMutationIntent } from "./recovery-validation";
import { StockMutationIntentStore } from "./stock-recovery-store";

const scope = "11111111-1111-4111-8111-111111111111:cariste";
const request = { idempotencyKey: "22222222-2222-4222-8222-222222222222" };
const marker = { scope, kind: "MOVE", entityCode: "PAL-2026-000001", request };

describe("rapprochement Windows des déplacements", () => {
  /** Je rouvre le vrai fichier après une interruption et vérifie que seul le bon compte et la bonne clé le libèrent. */
  it("retrouve le mouvement sur disque et refuse d'écraser sa clé", async () => {
    const directory = await mkdtemp(join(tmpdir(), "donj-move-"));
    const path = join(directory, "move.json");
    try {
      await new StockMutationIntentStore(path).save(marker);
      const restarted = new StockMutationIntentStore(path);
      expect(await restarted.load(scope + "2", "MOVE")).toBeNull();
      expect(await restarted.load(scope, "MOVE")).toEqual(marker);
      const other = "33333333-3333-4333-8333-333333333333";
      await expect(restarted.save({ ...marker, request: { idempotencyKey: other } })).rejects.toThrow();
      await restarted.remove(scope, "MOVE", other);
      expect(await restarted.load(scope, "MOVE")).toEqual(marker);
      await restarted.remove(scope, "MOVE", request.idempotencyKey);
      expect(await restarted.load(scope, "MOVE")).toBeNull();
    } finally {
      // Ce fichier jetable est le seul emplacement à nettoyer, aucun parcours des données du logiciel.
      await unlink(path);
      await rmdir(directory);
    }
  });
  /** Un marqueur du navigateur conserve son identité lors du passage au stockage natif. */
  it("accepte le marqueur minimal et vérifie l'installation de la copie", () => {
    expect(() => validateMutationIntent(marker)).not.toThrow();
    expect(mutationFromLegacy({ ...marker, storageKey: `${scope}:MOVE` })).toEqual(marker);
    expect(() => mutationFromLegacy({ ...marker, storageKey: `${scope}2:MOVE` })).toThrow();
  });

  /** Un motif, une destination ou une autre portée n'ont pas leur place dans cette preuve de consultation. */
  it.each([
    { ...marker, scope: `${scope}:inventory` },
    { ...marker, request: { ...request, reason: "Texte libre" } },
    { ...marker, request: { ...request, toLocationCode: "SITE-RESERVE-A-01-N1-P02" } },
    { ...marker, request: { idempotencyKey: "invalide" } },
  ])("rejette toute preuve incohérente", value => {
    expect(() => validateMutationIntent(value)).toThrow();
  });
});
