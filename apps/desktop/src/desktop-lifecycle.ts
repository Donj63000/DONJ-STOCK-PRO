/**
 * Je donne un seul propriétaire au démarrage et à l'arrêt du logiciel Windows.
 * Fermer pendant une initialisation empêche l'étape suivante, puis attend les outils
 * déjà engagés avant de fermer les services qui protègent la base de stock.
 */
export class DesktopLifecycle {
  private readonly controller = new AbortController();
  private startup: Promise<void> | null = null;
  private shutdown: Promise<void> | null = null;
  private stopping = false;

  constructor(
    private readonly startServices: (signal: AbortSignal) => Promise<void>,
    private readonly stopServices: () => Promise<void>,
  ) {}

  /** Les appels répétés partagent le travail et ne lancent jamais deux instances locales. */
  start(): Promise<void> {
    if (this.stopping) return Promise.reject(new Error("Le logiciel est en cours d'arrêt."));
    this.startup ??= this.startServices(this.controller.signal);
    return this.startup;
  }

  /** J'annule les attentes, puis laisse les étapes non interruptibles se terminer avant le nettoyage. */
  stop(): Promise<void> {
    if (this.shutdown) return this.shutdown;
    this.stopping = true;
    this.controller.abort(new Error("Arrêt du logiciel demandé."));
    this.shutdown = (async () => {
      await this.startup?.catch(() => undefined);
      await this.stopServices();
    })();
    return this.shutdown;
  }

  get isStopping(): boolean { return this.stopping; }
}
