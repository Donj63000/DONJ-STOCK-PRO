/** Je ferme pendant une étape lente pour prouver que ni l'API ni la fenêtre métier ne peuvent démarrer après l'arrêt. */
import { describe, expect, it, vi } from "vitest";
import { DesktopLifecycle } from "./desktop-lifecycle";

describe("propriétaire du cycle de vie Windows", () => {
  it("partage les promesses et attend l'étape non interruptible avant le nettoyage", async () => {
    let finishInitialization!: () => void;
    const initialization = new Promise<void>(resolve => { finishInitialization = resolve; });
    const nextStep = vi.fn(), stopServices = vi.fn().mockResolvedValue(undefined);
    const lifecycle = new DesktopLifecycle(async signal => {
      await initialization;
      signal.throwIfAborted();
      nextStep();
    }, stopServices);
    const started = lifecycle.start();
    void started.catch(() => undefined);
    expect(lifecycle.start()).toBe(started);
    const stopped = lifecycle.stop();
    expect(lifecycle.stop()).toBe(stopped);
    expect(stopServices).not.toHaveBeenCalled();
    finishInitialization();
    await stopped;
    expect(nextStep).not.toHaveBeenCalled();
    expect(stopServices).toHaveBeenCalledTimes(1);
    await expect(lifecycle.start()).rejects.toThrow("en cours d'arrêt");
  });
});
