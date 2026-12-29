/** Je vérifie l'arrêt immédiat de l'API et l'annulation de l'attente HTTP sans lancer Electron ni une base réelle. */
import { EventEmitter } from "node:events";
import { afterEach, describe, expect, it, vi } from "vitest";
import { spawn } from "node:child_process";
import { ApiProcess } from "./api-process";
import { resolveRuntimePaths } from "./runtime-paths";
vi.mock("node:child_process", () => ({ spawn: vi.fn() }));
const paths = resolveRuntimePaths({ isPackaged: true, executablePath: "C:/Fixture/DonJDevRackPro.exe", resourcesPath: "C:/Fixture/resources", desktopProjectDirectory: "C:/Source" });
const options = { apiPort: 55001, databaseUrl: "postgresql://fixture", desktopToken: "fixture", username: "fixture", desktopPassword: "test-unique-password", deviceCode: "fixture", restrictAt: null, launchProof: "proof", installationId: "uuid" };
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); vi.resetAllMocks(); });

/** Le tube d'entrée déclenche l'arrêt propre sans appeler kill. */
function fakeChild() {
  const events = new EventEmitter();
  const stdin = Object.assign(new EventEmitter(), { writable: true, write: vi.fn(), end: vi.fn(() => events.emit("exit", 0)) });
  const child = Object.assign(events, { stdin, kill: vi.fn(() => { events.emit("exit", 0); return true; }) });
  vi.mocked(spawn).mockReturnValue(child as unknown as ReturnType<typeof spawn>);
  return child;
}

describe("processus API Windows", () => {
  // Le serveur peut rester vivant avec une base indisponible. Le message indique comment reprendre le travail.
  it("refuse l'ouverture quand la vie répond 200 et la préparation SQL 503", async () => {
    fakeChild();
    const api = new ApiProcess(paths, vi.fn());
    api.start(options);
    const request = vi.fn((url: string) => Promise.resolve(url.endsWith("/health")
      ? Response.json({ service: "rack-stock-pro-api", status: "ok" })
      : Response.json({ code: "SERVICE_NOT_READY" }, { status: 503 })));
    vi.stubGlobal("fetch", request);
    await expect(api.waitUntilReady(options.apiPort, 100)).rejects.toThrow(/PostgreSQL.*relancez/u);
    expect(request).toHaveBeenCalledWith("http://127.0.0.1:55001/health/ready", expect.objectContaining({ redirect: "error" }));
    await api.stop();
  });

  // Le port peut répondre avant la fin des migrations. Seul le service de stock attendu valide le démarrage.
  it("attend une preuve du bon serveur et de la bonne installation", async () => {
    const headers = { "x-donj-instance": "uuid", "x-donj-edition": "company", "x-donj-launch": "proof" };
    const ok = { service: "donj-stock-api", status: "ok" };
    fakeChild();
    const api = new ApiProcess(paths, vi.fn());
    api.start(options);
    const request = vi.fn()
      .mockResolvedValueOnce(Response.json({}, { status: 503 }))
      .mockResolvedValueOnce(Response.json({ service: "registre", status: "ok" }))
      .mockResolvedValueOnce(Response.json(ok, { headers: { ...headers, "x-donj-launch": "other" } }))
      .mockResolvedValueOnce(Response.json(ok, { headers: { ...headers, "x-donj-edition": "trial" } }))
      .mockResolvedValueOnce(Response.json(ok, { headers: { ...headers, "x-donj-instance": "another" } }))
      .mockResolvedValueOnce(Response.json(ok, { headers }));
    vi.stubGlobal("fetch", request);
    await api.waitUntilReady(options.apiPort, 4_000);
    expect(request).toHaveBeenCalledTimes(6);
    await api.stop();
  });

  it("laisse Rust finir les confirmations et partage une seule demande d'arrêt", async () => {
    const child = fakeChild(), api = new ApiProcess(paths, vi.fn());
    api.start(options);
    const stopped = api.stop();
    expect(api.stop()).toBe(stopped);
    await stopped;
    expect(child.kill).not.toHaveBeenCalled();
    expect(child.stdin.end).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(vi.mocked(spawn).mock.calls)).not.toContain(options.desktopPassword);
    expect(child.stdin.write).toHaveBeenCalledWith(expect.stringContaining(options.desktopPassword));
    expect(() => api.start(options)).toThrow("en cours d'arrêt");
  });

  it("annule immédiatement une attente readiness en cours", async () => {
    fakeChild(); const api = new ApiProcess(paths, vi.fn()); api.start(options);
    vi.stubGlobal("fetch", vi.fn((_url, init: RequestInit) => new Promise((_resolve, reject) => {
      init.signal?.addEventListener("abort", () => reject(new Error("annulé")), { once: true });
    })));
    const controller = new AbortController();
    const ready = api.waitUntilReady(options.apiPort, 90_000, controller.signal);
    controller.abort(new Error("fermeture volontaire"));
    await expect(ready).rejects.toThrow("fermeture volontaire");
    await api.stop();
  });

  it("signale un arrêt non confirmé au lieu d'oublier un enfant encore actif", async () => {
    vi.useFakeTimers(); const child = fakeChild(); child.kill.mockImplementation(() => true); child.stdin.end.mockImplementation(() => false);
    const api = new ApiProcess(paths, vi.fn()); api.start(options);
    const stopped = api.stop();
    const expectation = expect(stopped).rejects.toThrow("n'a pas été confirmé");
    await vi.advanceTimersByTimeAsync(35_000); await expectation;
  });
});
