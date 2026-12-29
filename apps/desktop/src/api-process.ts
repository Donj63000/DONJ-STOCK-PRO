/**
 * Je lance uniquement l'API Rust du paquet, sur ce poste et pour une installation.
 * Le tube privé transporte les secrets et la limite de protection, jamais les arguments.
 */
import { spawn, type ChildProcess } from "node:child_process";
import { join } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import type { RuntimePaths } from "./runtime-paths";
import { nativeEnvironment } from "./runtime-config";

export interface ApiRuntimeOptions {
  apiPort: number;
  databaseUrl: string;
  desktopToken: string;
  launchProof: string;
  installationId: string;
  username: string;
  desktopPassword: string;
  deviceCode: string;
  restrictAt: number | null;
}

export class ApiProcess {
  private child: ChildProcess | null = null;
  private shutdown: Promise<void> | null = null;
  private stopping = false;
  private expected: { port: number; proof: string; instance: string } | null = null;

  constructor(
    private readonly paths: RuntimePaths,
    private readonly log: (message: string) => void,
    private readonly onCrash?: () => void,
  ) {}

  /** J'attache les observateurs avant l'envoi pour détecter un port occupé ou un fichier absent. */
  start(options: ApiRuntimeOptions): void {
    if (this.stopping) throw new Error("L'API est en cours d'arrêt.");
    if (this.expected) throw new Error("L'API de stock est déjà démarrée.");
    this.expected = { port: options.apiPort, proof: options.launchProof, instance: options.installationId };
    const child = spawn(join(this.paths.apiDirectory, "stock-api.exe"), ["--desktop"], {
      cwd: this.paths.apiDirectory, windowsHide: true, shell: false,
      env: {
        ...nativeEnvironment(), DONJ_STOCK_MODE: this.paths.edition,
        DONJ_STOCK_INSTALLATION_ID: options.installationId, DONJ_STOCK_PORT: String(options.apiPort),
      },
      stdio: ["pipe", "ignore", "ignore"],
    });
    this.child = child;
    const finished = (code: number | null): void => {
      if (this.child !== child) return;
      this.child = null;
      this.log(`Arrêt du processus API Rust (${code ?? "interruption"}).`);
      if (!this.stopping) this.onCrash?.();
    };
    child.once("exit", finished);
    child.once("error", () => { if (!child.pid) finished(null); });
    child.stdin.on("error", () => this.log("Le canal de contrôle local a été interrompu."));
    child.stdin.write(JSON.stringify({
      username: options.username, password: options.desktopPassword, deviceCode: options.deviceCode,
      databaseUrl: options.databaseUrl, ticket: options.desktopToken, proof: options.launchProof,
      webRoot: this.paths.webDirectory, restrictAt: options.restrictAt,
    }) + "\n");
  }

  /** Uniquement après relecture de l'archive externe. Le délai expire aussi si le lanceur reste bloqué. */
  updateProtection(deadline: number): void {
    if (!this.child?.stdin?.writable || this.stopping || !Number.isSafeInteger(deadline) || deadline < 0) {
      throw new Error("Impossible de confirmer la protection au serveur local.");
    }
    this.child.stdin.write(`protect ${deadline}\n`);
  }

  isRunning(): boolean {
    return this.child !== null && !this.stopping;
  }

  /** Le port seul n'identifie rien. Je contrôle le service, la base, l'édition et le témoin de ce lancement. */
  async waitUntilReady(apiPort: number, timeoutMs = 90_000, signal?: AbortSignal): Promise<void> {
    const expected = this.expected;
    if (expected?.port !== apiPort) throw new Error("Port différent de celui de l'API lancée.");
    const deadline = Date.now() + timeoutMs;
    const url = `http://127.0.0.1:${apiPort}/health/ready`;
    while (Date.now() < deadline) {
      signal?.throwIfAborted();
      if (!this.isRunning()) throw new Error("Le processus API s'est arrêté pendant le démarrage.");
      try {
        const timeoutSignal = AbortSignal.timeout(Math.max(1, Math.min(2_000, deadline - Date.now())));
        const response = await fetch(url, {
          signal: signal ? AbortSignal.any([signal, timeoutSignal]) : timeoutSignal,
          redirect: "error", headers: { "Cache-Control": "no-store" },
        });
        if (response.status === 200 && response.headers.get("x-donj-instance") === expected.instance
          && response.headers.get("x-donj-edition") === this.paths.edition
          && response.headers.get("x-donj-launch") === expected.proof) {
          const body: unknown = await response.json();
          signal?.throwIfAborted();
          if (this.isRunning() && Date.now() < deadline && body && typeof body === "object"
            && "status" in body && body.status === "ok" && "service" in body && body.service === "donj-stock-api") return;
        } else {
          await response.body?.cancel();
        }
      } catch {
        signal?.throwIfAborted();
        // L'ouverture du port peut suivre le démarrage du processus de quelques secondes.
      }
      await wait(Math.max(0, Math.min(250, deadline - Date.now())), undefined, signal ? { signal } : undefined);
    }
    throw new Error("Le service de stock n'est pas prêt. Vérifiez le démarrage de PostgreSQL, puis relancez l'application.");
  }

  /** La fin du tube laisse Rust terminer les transactions. En dernier recours je cible son seul processus enfant. */
  stop(): Promise<void> {
    if (this.shutdown) return this.shutdown;
    this.stopping = true;
    const child = this.child;
    if (!child) return this.shutdown = Promise.resolve();
    this.shutdown = new Promise<void>((resolvePromise, rejectPromise) => {
      const exited = (): void => {
        clearTimeout(kill);
        clearTimeout(timeout);
        resolvePromise();
      };
      const kill = setTimeout(() => {
        this.log("API sans réponse après 30 s. Arrêt forcé de l’enfant local, rapprochez les opérations en cours.");
        child.kill();
      }, 30_000);
      const timeout = setTimeout(() => {
        child.removeListener("exit", exited);
        rejectPromise(new Error("L'arrêt de l'API n'a pas été confirmé."));
      }, 35_000);
      child.once("exit", exited);
      child.stdin?.end();
    });
    return this.shutdown;
  }
}
