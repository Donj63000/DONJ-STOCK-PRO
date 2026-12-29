/**
 * Je lance de vrais processus pour verifier l'attente des outils Windows.
 * Le lanceur PostgreSQL doit pouvoir rendre la main alors que son serveur reste actif,
 * sans perdre les resultats SQL ni ignorer les erreurs des commandes ordinaires.
 */
import { mkdtempSync, readFileSync, rmdirSync, unlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, onTestFinished } from "vitest";
import { runCommand } from "./process-runner";

describe("execution des outils externes", () => {
  it("recupere stdout et stderr par defaut pour conserver les resultats SQL", async () => {
    const result = await runCommand(process.execPath, [
      "-e",
      "process.stdout.write('resultat'); process.stderr.write('diagnostic');",
    ]);
    expect(result).toEqual({ exitCode: 0, stdout: "resultat", stderr: "diagnostic" });
  });

  it("rend la main avant la fin du serveur descendant lorsque la capture est desactivee", async () => {
    const directory = mkdtempSync(join(tmpdir(), "donjdev-process-"));
    const pidFile = join(directory, "descendant.pid");
    // Je reproduis pg_ctl : le lanceur termine, mais son enfant garde les sorties
    // heritees. La presence de cet enfant apres la commande prouve l'absence d'attente.
    const launcher = `
      const { spawn } = require('node:child_process');
      const { writeFileSync } = require('node:fs');
      const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], {
        stdio: ['ignore', 'inherit', 'inherit'], windowsHide: true, detached: true,
      });
      writeFileSync(process.argv[1], String(child.pid));
      child.unref();
    `;
    onTestFinished(() => {
      // Je ne termine que le processus cree par ce test, meme si une assertion echoue.
      try {
        const descendantPid = Number(readFileSync(pidFile, "utf8"));
        if (Number.isSafeInteger(descendantPid) && descendantPid > 0) {
          process.kill(descendantPid);
        }
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code;
        if (code !== "ESRCH" && code !== "ENOENT") throw error;
      }
      try {
        unlinkSync(pidFile);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      }
      rmdirSync(directory);
    });
    const result = await runCommand(process.execPath, ["-e", launcher, pidFile], {
      captureOutput: false,
      timeoutMs: 5_000,
    });
    const descendantPid = Number(readFileSync(pidFile, "utf8"));
    expect(result).toEqual({ exitCode: 0, stdout: "", stderr: "" });
    expect(process.kill(descendantPid, 0)).toBe(true);
  }, 10_000);

  it("refuse toujours un code de sortie en erreur sans capture", async () => {
    await expect(runCommand(process.execPath, ["-e", "process.exit(7)"], {
      captureOutput: false,
    })).rejects.toThrow("a echoue (code 7)");
  });

  it("annule un outil et attend sa fermeture effective avant de rendre la main", async () => {
    const controller = new AbortController();
    let pid: number | undefined;
    const running = runCommand(process.execPath, ["-e", "process.stdout.write(String(process.pid)); setInterval(() => {}, 1000)"], {
      signal: controller.signal,
      onOutput: (_stream, output) => { pid = Number(output); controller.abort(); },
    });
    await expect(running).rejects.toThrow("annulée");
    expect(pid).toBeGreaterThan(0);
    expect(() => process.kill(pid!, 0)).toThrow();
  });
});
