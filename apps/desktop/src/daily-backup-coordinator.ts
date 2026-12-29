/**
 * Je vérifie à intervalles réguliers la sauvegarde de la journée UTC, même si le logiciel reste ouvert.
 * Un seul dump peut travailler à la fois ; une panne est signalée et retentée au contrôle suivant.
 * La fermeture annule ce dump et attend sa fin avant l'arrêt de PostgreSQL.
 */
export class DailyBackupCoordinator {
  private readonly controller = new AbortController();
  private timer: ReturnType<typeof setInterval> | null = null;
  private active: Promise<void> | null = null;
  private shutdown: Promise<void> | null = null;
  private started = false;

  constructor(
    private readonly createBackup: (signal: AbortSignal) => Promise<void>,
    private readonly onFailure: (error: unknown) => void,
    private readonly intervalMs = 5 * 60 * 1000,
  ) {}

  /** Le premier contrôle suit le démarrage, puis les contrôles restent réguliers sans doublon. */
  start(): void {
    if (this.started || this.controller.signal.aborted) return;
    this.started = true;
    void this.check();
    this.timer = setInterval(() => { void this.check(); }, this.intervalMs);
    this.timer.unref();
  }

  /** Les contrôles concurrents attendent le même dump au lieu d'écrire le même fichier temporaire. */
  check(): Promise<void> {
    if (this.controller.signal.aborted) return Promise.resolve();
    if (this.active) return this.active;
    const attempt = Promise.resolve().then(() => this.createBackup(this.controller.signal)).catch(error => {
      if (!this.controller.signal.aborted) this.onFailure(error);
    }).finally(() => { if (this.active === attempt) this.active = null; });
    this.active = attempt;
    return attempt;
  }

  /** Je retire d'abord le timer : une nouvelle sauvegarde ne doit pas commencer pendant la fermeture. */
  stop(): Promise<void> {
    if (this.shutdown) return this.shutdown;
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    this.controller.abort(new Error("Arrêt de la sauvegarde demandé."));
    this.shutdown = this.active?.then(() => undefined) ?? Promise.resolve();
    return this.shutdown;
  }
}
