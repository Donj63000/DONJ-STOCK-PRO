/** Je simule plusieurs jours d'ouverture et une fermeture pendant dump, sans toucher à une sauvegarde d'entreprise. */
import { afterEach, describe, expect, it, vi } from "vitest";
import { DailyBackupCoordinator } from "./daily-backup-coordinator";
afterEach(() => vi.useRealTimers());

describe("surveillance quotidienne des sauvegardes", () => {
  it("continue au changement de journée UTC et retente un échec après cinq minutes", async () => {
    vi.useFakeTimers(); vi.setSystemTime(new Date("2026-10-08T23:58:00Z"));
    const days: string[] = [];
    const failure = vi.fn();
    const create = vi.fn(() => {
      days.push(new Date().toISOString().slice(0, 10));
      return days.length === 2 ? Promise.reject(new Error("Disque indisponible")) : Promise.resolve();
    });
    const coordinator = new DailyBackupCoordinator(create, failure);
    coordinator.start(); coordinator.start();
    await coordinator.check();
    await vi.advanceTimersByTimeAsync(2 * 5 * 60 * 1000);
    expect(days).toEqual(["2026-10-08", "2026-10-09", "2026-10-09"]);
    expect(failure).toHaveBeenCalledTimes(1);
    await coordinator.stop();
    await vi.advanceTimersByTimeAsync(24 * 60 * 60 * 1000);
    expect(create).toHaveBeenCalledTimes(3);
  });

  it("sérialise les appels et attend l'annulation du dump avant la fermeture", async () => {
    let finish!: () => void, signal: AbortSignal | undefined;
    const create = vi.fn(async (current: AbortSignal) => {
      signal = current;
      await new Promise<void>(resolve => { finish = resolve; });
      current.throwIfAborted();
    });
    const failure = vi.fn();
    const coordinator = new DailyBackupCoordinator(create, failure);
    const attempt = coordinator.check();
    expect(coordinator.check()).toBe(attempt);
    await Promise.resolve();
    const stopped = coordinator.stop();
    expect(coordinator.stop()).toBe(stopped);
    expect(signal?.aborted).toBe(true);
    let settled = false; void stopped.then(() => { settled = true; });
    await Promise.resolve(); expect(settled).toBe(false);
    finish(); await stopped;
    expect(create).toHaveBeenCalledTimes(1);
    expect(failure).not.toHaveBeenCalled();
  });
});
