/**
 * Je contrôle les pannes de support sur de petits fichiers indépendants.
 * Une copie tronquée, d'une autre société ou non relue ne peut ni être restaurée ni lever un blocage.
 */
import { randomBytes, randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { EmbeddedPostgres } from "./embedded-postgres";
import { decryptForRecovery, publishEncrypted } from "./external-backup";
import { Protection, readPolicy } from "./protection";
import { resolveRuntimePaths } from "./runtime-paths";

/** Le faux support, la clé et le logiciel se trouvent dans trois dossiers de test distincts. */
function fixture() {
  const parent = mkdtempSync(join(tmpdir(), "donj-protection-"));
  const app = join(parent, "poste");
  const paths = resolveRuntimePaths({ isPackaged: true, executablePath: join(app, "essai.exe"),
    resourcesPath: app, desktopProjectDirectory: app });
  const policyFile = join(paths.dataDirectory, "protection.json");
  const directory = join(parent, "support");
  mkdirSync(paths.logsDirectory, { recursive: true });
  mkdirSync(directory);
  const keyFile = join(parent, "coffre.key");
  writeFileSync(keyFile, randomBytes(32));
  const source = join(app, "stock.backup");
  writeFileSync(source, randomBytes(82_000));
  const createDailyBackup = vi.fn(() => Promise.resolve());
  const pg = { createDailyBackup, withFreshBackup: async (_port: number, _signal: AbortSignal, publish: (file: string) => Promise<void>) => {
    await publish(source);
  } } as unknown as EmbeddedPostgres;
  return { paths, source, directory, keyFile, policyFile, pg, createDailyBackup, id: randomUUID() };
}
afterEach(() => vi.restoreAllMocks());

describe("protection externe Windows", () => {
  it("authentifie toutes les données et ne remplace jamais une restauration existante", async () => {
    const { source, directory, keyFile, id } = fixture();
    const taken = Date.now();
    const file = await publishEncrypted(source, directory, keyFile, id, taken, new AbortController().signal);
    const recovered = source + ".restore";
    expect(await decryptForRecovery(file, keyFile, id, recovered)).toBe(taken);
    expect(readFileSync(recovered)).toEqual(readFileSync(source));
    await expect(decryptForRecovery(file, keyFile, id, recovered)).rejects.toThrow();
    await expect(decryptForRecovery(file, keyFile, randomUUID(), recovered + "-wrong")).rejects.toThrow();
    const content = readFileSync(file);
    writeFileSync(file, content.subarray(0, -4));
    await expect(decryptForRecovery(file, keyFile, id, recovered + "-cut")).rejects.toThrow();
    writeFileSync(file, content);
    writeFileSync(keyFile, randomBytes(32));
    await expect(decryptForRecovery(file, keyFile, id, recovered + "-key")).rejects.toThrow();
    expect(readdirSync(join(source,"..")).filter(name => name.includes(".restore"))).toEqual(["stock.backup.restore"]);
  });

  it("conserve le délai de la dernière réussite quand la clé disparaît et maintient le secours local", async () => {
    const { paths, policyFile, directory, keyFile, pg, id, createDailyBackup } = fixture();
    const clock = vi.spyOn(Date, "now").mockReturnValue(1_000_000);
    writeFileSync(policyFile, JSON.stringify({ directory, keyFile, restrictAfterMinutes: 25, escalateAfterMinutes: 20 }));
    const protection = new Protection(readPolicy(paths), paths, id);
    expect(protection.deadline).toBe(0);
    const notify = vi.fn();
    const signal = new AbortController().signal;
    await protection.check(pg, 52000, signal, notify);
    expect(protection.status().level).toBe("ok");
    expect(protection.status(Date.now() + 15 * 60_000).level).toBe("warning");
    expect(protection.status(Date.now() + 20 * 60_000).level).toBe("critical");
    expect(protection.status(Date.now() + 25 * 60_000).level).toBe("restricted");
    expect(notify).toHaveBeenCalledWith(Date.now() + 25 * 60_000);
    unlinkSync(keyFile);
    clock.mockReturnValue(1_600_000);
    await expect(protection.check(pg, 52000, signal, notify)).rejects.toThrow("Copie externe");
    expect(protection.status().level).toBe("warning");
    expect(protection.deadline).toBe(2_500_000);
    expect(notify).toHaveBeenCalledTimes(1);
    expect(createDailyBackup).toHaveBeenCalledTimes(2);
  });

  it("journalise la politique sans clé et refuse sa disparition ou un support situé dans le poste", async () => {
    const { paths, policyFile, keyFile, pg, id } = fixture();
    expect(readPolicy(paths)).toBeNull();
    const options = { directory: paths.dataDirectory, keyFile };
    writeFileSync(policyFile, JSON.stringify({ ...options, restrictAfterMinutes: 10 }));
    expect(() => readPolicy(paths)).toThrow("Délais");
    writeFileSync(policyFile, JSON.stringify(options));
    const protection = new Protection(readPolicy(paths), paths, id);
    expect(protection.deadline).toBeNull();
    await expect(protection.check(pg, 52000, new AbortController().signal, vi.fn())).rejects.toThrow("Copie externe");
    expect(protection.status().level).toBe("warning");
    expect(protection.status(Date.now() + 16 * 60_000).level).toBe("critical");
    expect(readPolicy(paths)?.maxAgeMinutes).toBe(15);
    const journal = readFileSync(join(paths.logsDirectory, "protection-policy.jsonl"), "utf8");
    expect(journal.trim().split("\n")).toHaveLength(1);
    expect(journal).not.toContain("coffre");
    unlinkSync(policyFile);
    expect(() => readPolicy(paths)).toThrow("Rétablissez");
  });
});
