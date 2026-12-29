/** Je simule les outils PostgreSQL pour vérifier l'arrêt pendant initdb, le dump et la confirmation d'arrêt ciblée. */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { EmbeddedPostgres } from "./embedded-postgres";
import { resolveRuntimePaths } from "./runtime-paths";
import { runCommand } from "./process-runner";
import { readFileSync, existsSync, lstatSync, readdirSync, renameSync, rmSync, statSync, unlinkSync } from "node:fs";
vi.mock("./process-runner", () => ({ runCommand: vi.fn() }));
vi.mock("node:fs", () => ({ readFileSync: vi.fn(), existsSync: vi.fn(), lstatSync: vi.fn(), mkdirSync: vi.fn(), readdirSync: vi.fn(), renameSync: vi.fn(), rmSync: vi.fn(), statSync: vi.fn(), unlinkSync: vi.fn(), writeFileSync: vi.fn() }));
const paths = resolveRuntimePaths({ isPackaged: true, executablePath: "C:/Fixture/DonJDevRackPro.exe", resourcesPath: "C:/Fixture/resources", desktopProjectDirectory: "C:/Source" });
const config = { version: 2 as const, edition: "company" as const, installationId: "test-id", desktopPassword: "fixture", postgresOwnerPassword: "test-only", applicationPassword: "x".repeat(43), createdAt: "2026-01-01T00:00:00Z" };
const ok = { exitCode: 0, stdout: "", stderr: "" };
beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(existsSync).mockImplementation(path => !String(path).endsWith(".backup") && !String(path).endsWith("setup.pending"));
  vi.mocked(readFileSync).mockImplementation(path => {
    if (String(path).endsWith("postmaster.pid")) return `1234\n${paths.postgresDataDirectory}\n1\n55001\n`;
    if (String(path).endsWith("donj-owner")) return "v2:company:test-id";
    if (String(path).endsWith("cluster.pending")) return config.installationId;
    return "18";
  });
  vi.mocked(statSync).mockReturnValue({ size: 1 } as ReturnType<typeof statSync>);
  vi.mocked(lstatSync).mockReturnValue({ size: 1, isDirectory: () => true, isFile: () => true } as ReturnType<typeof lstatSync>);
  vi.mocked(readdirSync).mockReturnValue([]);
  vi.mocked(runCommand).mockImplementation((_tool, args) => Promise.resolve({ ...ok, exitCode: args[0] === "status" ? 3 : 0 }));
});

describe("arrêt et sauvegarde du moteur embarqué", () => {
  it("attend initdb sans le tuer et ne lance pas PostgreSQL après une fermeture", async () => {
    vi.mocked(existsSync).mockImplementation(path => !String(path).endsWith("PG_VERSION") && path !== paths.postgresDataDirectory);
    let finish!: () => void;
    vi.mocked(runCommand).mockImplementation((tool, _args, options) => {
      if (tool.endsWith("initdb.exe")) {
        expect(options?.signal).toBeUndefined();
        return new Promise(resolve => { finish = () => resolve(ok); });
      }
      return Promise.resolve(ok);
    });
    const postgres = new EmbeddedPostgres(paths, config, vi.fn());
    const started = postgres.start(55001); void started.catch(() => undefined);
    await vi.waitFor(() => expect(finish).toBeTypeOf("function"));
    expect(postgres.start(55001)).toBe(started);
    const stopped = postgres.stop(); expect(postgres.stop()).toBe(stopped);
    finish(); await stopped;
    expect(vi.mocked(runCommand).mock.calls.some(call => call[1][0] === "start")).toBe(false);
    expect(vi.mocked(rmSync).mock.calls.some(call => String(call[0]) === paths.postgresDataDirectory)).toBe(false);
  });

  it("n'engage pas le provisioning SQL après un stop pendant pg_ctl start", async () => {
    let finish!: () => void;
    vi.mocked(runCommand).mockImplementation((_tool, args) => args[0] === "start" ? new Promise(resolve => { finish = () => resolve(ok); }) : Promise.resolve({ ...ok, exitCode: 3 }));
    const postgres = new EmbeddedPostgres(paths, config, vi.fn());
    const started = postgres.start(55001); void started.catch(() => undefined);
    await vi.waitFor(() => expect(finish).toBeTypeOf("function"));
    const stopped = postgres.stop(); finish(); await stopped;
    expect(vi.mocked(runCommand).mock.calls.some(call => call[0].endsWith("psql.exe"))).toBe(false);
    expect(postgres.getPort()).toBeNull();
  });

  it("refuse de déclarer le moteur arrêté si son statut reste actif", async () => {
    let checks = 0;
    vi.mocked(runCommand).mockImplementation((_tool, args) => Promise.resolve({ ...ok, exitCode: args[0] === "status" && ++checks === 1 ? 3 : 0 }));
    const postgres = new EmbeddedPostgres(paths, config, vi.fn());
    await postgres.start(55001);
    await expect(postgres.stop()).rejects.toThrow("n'a pas été confirmé");
    expect(postgres.getPort()).toBe(55001);
    expect(vi.mocked(runCommand).mock.calls.filter(call => call[1][0] === "stop")).toHaveLength(1);
  });

  it("sérialise et valide le dump avant publication puis garde 14 générations", async () => {
    const postgres = new EmbeddedPostgres(paths, config, vi.fn()); await postgres.start(55001);
    let finish!: () => void;
    vi.mocked(runCommand).mockImplementation((tool, args) => tool.endsWith("pg_dump.exe") ? new Promise(resolve => { finish = () => resolve(ok); }) : Promise.resolve({ ...ok, exitCode: args[0] === "status" ? 3 : 0 }));
    vi.mocked(readdirSync).mockReturnValue(Array.from({ length: 15 }, (_, index) => `donjdev-rack-pro-2026-10-${String(index + 1).padStart(2, "0")}.backup`) as unknown as ReturnType<typeof readdirSync>);
    const backup = postgres.createDailyBackup(55001); expect(postgres.createDailyBackup(55001)).toBe(backup);
    const stopped = postgres.stop();
    expect(vi.mocked(runCommand).mock.calls.filter(call => call[1][0] === "status")).toHaveLength(1);
    finish(); await backup; await stopped;
    const calls = vi.mocked(runCommand).mock.calls;
    expect(calls.filter(call => call[0].endsWith("pg_dump.exe"))).toHaveLength(1);
    expect(calls.some(call => call[0].endsWith("pg_restore.exe") && call[1][0] === "--list")).toBe(true);
    expect(renameSync).toHaveBeenCalledTimes(1);
    expect(unlinkSync).toHaveBeenCalledTimes(1);
    expect(String(vi.mocked(unlinkSync).mock.calls[0]?.[0])).toMatch(/2026-10-01\.backup$/u);
  });

  it("conserve les sauvegardes précédentes lorsqu'un dump échoue", async () => {
    const postgres = new EmbeddedPostgres(paths, config, vi.fn()); await postgres.start(55001);
    vi.mocked(runCommand).mockRejectedValue(new Error("Disque plein"));
    await expect(postgres.createDailyBackup(55001)).rejects.toThrow("Disque plein");
    expect(renameSync).not.toHaveBeenCalled(); expect(unlinkSync).not.toHaveBeenCalled();
    expect(vi.mocked(rmSync).mock.calls.every(call => String(call[0]).endsWith(".tmp"))).toBe(true);
  });

  // Le catalogue seul reste lisible. Le contenu tronqué ne doit faire perdre aucune des 14 générations valables.
  it("signale le fichier du jour endommagé avant purge puis autorise la nouvelle tentative", async () => {
    const postgres = new EmbeddedPostgres(paths, config, vi.fn());
    await postgres.start(55001);
    const history = Array.from({ length: 14 }, (_, i) => `donjdev-rack-pro-2025-01-${String(i + 1).padStart(2, "0")}.backup`);
    const today = `donjdev-rack-pro-${new Date().toISOString().slice(0, 10)}.backup`;
    vi.mocked(existsSync).mockReturnValue(true);
    vi.mocked(readdirSync).mockReturnValue([today, ...history] as unknown as ReturnType<typeof readdirSync>);
    vi.mocked(runCommand).mockImplementation((_tool, args) => args[0] === "--exit-on-error" && args.at(-1)?.endsWith(today)
      ? Promise.reject(new Error("Fin de fichier prématurée")) : Promise.resolve(ok));
    await expect(postgres.createDailyBackup(55001)).rejects.toThrow("conservée à part");
    expect(unlinkSync).not.toHaveBeenCalled();
    expect(renameSync).toHaveBeenCalledWith(expect.stringContaining(today), expect.stringContaining(".a-verifier-"));
    vi.mocked(existsSync).mockImplementation(file => !String(file).endsWith(today));
    await postgres.createDailyBackup(55001);
    expect(vi.mocked(runCommand).mock.calls.filter(([tool]) => tool.endsWith("pg_dump.exe"))).toHaveLength(1);
    expect(unlinkSync).toHaveBeenCalledTimes(1);
    expect(unlinkSync).toHaveBeenCalledWith(expect.stringContaining(history[0]!));
  });

  // Une fermeture en cours de lecture ne prouve aucune corruption et ne doit déplacer aucun fichier.
  it("annule sans mise à l'écart ni purge quand le contrôle est interrompu", async () => {
    const postgres = new EmbeddedPostgres(paths, config, vi.fn());
    await postgres.start(55001);
    const controller = new AbortController();
    vi.mocked(existsSync).mockReturnValue(true);
    vi.mocked(runCommand).mockImplementationOnce(() => {
      controller.abort(new Error("Fermeture"));
      return Promise.reject(new Error("Annulation"));
    });
    await expect(postgres.createDailyBackup(55001, controller.signal)).rejects.toThrow("Fermeture");
    expect(renameSync).not.toHaveBeenCalled();
    expect(unlinkSync).not.toHaveBeenCalled();
  });
});
