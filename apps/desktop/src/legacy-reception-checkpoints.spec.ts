/**
 * Je vérifie qu'une erreur durable de lecture du profil reste un refus explicite.
 * Attendre la fin d'une écriture Chromium ne doit jamais transformer un refus d'accès en origine vide.
 */
import { mkdtemp, mkdir, open, rm, writeFile } from "node:fs/promises";
import type * as Filesystem from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve, sep } from "node:path";
import { expect, it, onTestFinished, vi } from "vitest";
import { waitForStableLegacyOrigin } from "./legacy-reception-checkpoints";

vi.mock("node:fs/promises", async importOriginal => {
  const filesystem = await importOriginal<typeof Filesystem>();
  return { ...filesystem, open: vi.fn(filesystem.open) };
});

/** Je garde le vrai stockage de test et simule seulement le refus de lecture du fichier de données. */
it("refuse immédiatement EACCES sans masquer le problème par une nouvelle tentative", async () => {
  const directory = await mkdtemp(join(tmpdir(), "rackpro-checkpoint-"));
  onTestFinished(async () => {
    if (!resolve(directory).startsWith(resolve(tmpdir()) + sep)) throw new Error("Dossier de recette inattendu.");
    await rm(directory, { recursive: true, force: true });
  });
  const origin = join(directory, "IndexedDB", "http_127.0.0.1_4444.indexeddb.leveldb");
  await mkdir(origin, { recursive: true }); await writeFile(join(origin, "000001.log"), "données de recette");
  const failure = Object.assign(new Error("Lecture refusée."), { code: "EACCES" });
  vi.mocked(open).mockRejectedValueOnce(failure);
  await expect(waitForStableLegacyOrigin(directory, 4444)).rejects.toBe(failure);
  expect(open).toHaveBeenCalledTimes(1);
});
