/**
 * Ce fichier execute les outils PostgreSQL sans passer par un shell.
 * Ce choix evite l'interpretation de caracteres speciaux et permet de garder les mots de passe
 * uniquement dans l'environnement du processus enfant ou dans son entree standard.
 */
import { spawn } from "node:child_process";
import { nativeEnvironment } from "./runtime-config";

export interface CommandOptions {
  cwd?: string;
  env?: NodeJS.ProcessEnv;
  stdin?: string;
  timeoutMs?: number;
  captureOutput?: boolean;
  acceptExitCodes?: readonly number[];
  signal?: AbortSignal;
  onOutput?: (stream: "stdout" | "stderr", text: string) => void;
}

export interface CommandResult {
  exitCode: number;
  stdout: string;
  stderr: string;
}

export async function runCommand(
  executable: string,
  args: readonly string[],
  options: CommandOptions = {},
): Promise<CommandResult> {
  options.signal?.throwIfAborted();
  return await new Promise<CommandResult>((resolvePromise, rejectPromise) => {
    // Je garde la capture par defaut pour les requetes SQL. Un lanceur de serveur peut
    // la desactiver : son descendant conserve sinon les flux ouverts apres sa sortie.
    const outputMode = options.captureOutput === false ? "ignore" : "pipe";
    const child = spawn(executable, [...args], {
      cwd: options.cwd,
      env: options.env ?? nativeEnvironment(),
      windowsHide: true,
      shell: false,
      stdio: [options.stdin === undefined ? "ignore" : "pipe", outputMode, outputMode],
    });
    let stdout = "";
    let stderr = "";
    let settled = false;
    let terminationError: Error | null = null;
    let terminationTimeout: ReturnType<typeof setTimeout> | undefined;
    const timeoutMs = options.timeoutMs ?? 60_000;
    const timeout = setTimeout(() => {
      requestTermination(new Error(`Le processus ${executable} a depasse ${timeoutMs} ms.`));
    }, timeoutMs);

    child.stdout?.on("data", (chunk: Buffer) => {
      const text = chunk.toString("utf8");
      stdout += text;
      options.onOutput?.("stdout", text);
    });
    child.stderr?.on("data", (chunk: Buffer) => {
      const text = chunk.toString("utf8");
      stderr += text;
      options.onOutput?.("stderr", text);
    });
    child.once("error", finishWithError);
    child.once("close", (code) => {
      if (settled) {
        return;
      }

      settled = true;
      releaseListeners();
      if (terminationError) {
        rejectPromise(terminationError);
        return;
      }
      const exitCode = code ?? -1;
      const accepted = options.acceptExitCodes ?? [0];

      if (!accepted.includes(exitCode)) {
        rejectPromise(new Error(`Le processus ${executable} a echoue (code ${exitCode}).`));
        return;
      }

      resolvePromise({ exitCode, stdout, stderr });
    });
    const abort = (): void => requestTermination(new Error("La commande locale a été annulée pendant l'arrêt."));
    options.signal?.addEventListener("abort", abort, { once: true });
    if (options.signal?.aborted) abort();

    if (options.stdin !== undefined && child.stdin) {
      // Un refus précoce du binaire peut fermer son entrée avant la fin de la transmission.
      child.stdin.on("error", () => requestTermination(new Error("Le programme local a refusé son entrée.")));
      child.stdin.end(options.stdin, "utf8");
    }

    function finishWithError(error: Error): void {
      if (settled) {
        return;
      }

      settled = true;
      releaseListeners();
      rejectPromise(error);
    }

    /** J'attends la fermeture effective après kill ; les fichiers ne sont plus manipulés pendant une écriture. */
    function requestTermination(error: Error): void {
      if (settled || terminationError) return;
      terminationError = error;
      child.kill();
      terminationTimeout = setTimeout(() => finishWithError(new Error(`${error.message} Arrêt du processus non confirmé.`)), 5_000);
    }

    function releaseListeners(): void {
      clearTimeout(timeout);
      clearTimeout(terminationTimeout);
      options.signal?.removeEventListener("abort", abort);
    }
  });
}
