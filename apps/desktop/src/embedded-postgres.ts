/**
 * Ce fichier pilote le serveur PostgreSQL prive livre avec DONJ STOCK PRO.
 * PostgreSQL reste un processus separe, lie uniquement a 127.0.0.1, afin de conserver
 * les transactions, verrous et contraintes qui protegent le stock industriel.
 */
import { randomUUID } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { devNull } from "node:os";
import { join, resolve } from "node:path";
import { nativeEnvironment, type RuntimeConfig } from "./runtime-config";
import type { RuntimePaths } from "./runtime-paths";
import { runCommand } from "./process-runner";

import { OWNER_ROLE, DATABASE_NAME, prepareDatabase } from "./desktop-setup";
const BACKUP_RETENTION_COUNT = 14;

export class EmbeddedPostgres {
  private processId: number | null = null;
  private activePort: number | null = null;
  private readonly startupController = new AbortController();
  private startup: Promise<{ databaseWasCreated: boolean }> | null = null;
  private shutdown: Promise<void> | null = null;
  private backup: Promise<void> | null = null;
  private stopping = false;

  constructor(
    private readonly paths: RuntimePaths,
    private readonly config: RuntimeConfig,
    private readonly log: (message: string) => void,
  ) {}

  /** Je partage le démarrage ; l'arrêt attend sa fin et interdit chaque nouvelle étape. */
  start(port: number, signal?: AbortSignal): Promise<{ databaseWasCreated: boolean }> {
    if (this.stopping) return Promise.reject(new Error("PostgreSQL est en cours d'arrêt."));
    const startupSignal = signal ? AbortSignal.any([signal, this.startupController.signal]) : this.startupController.signal;
    this.startup ??= this.startOnce(port, startupSignal);
    return this.startup;
  }

  private async startOnce(port: number, signal: AbortSignal): Promise<{ databaseWasCreated: boolean }> {
    signal.throwIfAborted();
    this.assertRuntimePresent();
    if (this.paths.edition !== this.config.edition) throw new Error("Édition incompatible avec l'installation.");
    signal.throwIfAborted();
    // initdb termine sans annulation utilisateur : un cluster ne doit pas rester coupé au milieu de sa création.
    await this.initializeClusterIfNeeded();
    signal.throwIfAborted();
    await this.runPgCtl([
      "start",
      "-D",
      this.paths.postgresDataDirectory,
      "-l",
      join(this.paths.logsDirectory, "postgresql.log"),
      "-w",
      "-t",
      "45",
      "-o",
      `-p ${port} -h 127.0.0.1 -c max_connections=30 -c shared_buffers=128MB -c log_min_error_statement=panic -c password_encryption=scram-sha-256`,
    ]);
    this.processId = this.readPid(port);
    this.activePort = port;
    signal.throwIfAborted();
    const databaseWasCreated = await prepareDatabase(this.paths, this.config, port, signal);
    signal.throwIfAborted();
    return { databaseWasCreated };
  }

  /** Une seule génération quotidienne est publiée après validation, même si deux contrôles se croisent. */
  createDailyBackup(port: number, signal?: AbortSignal): Promise<void> {
    if (this.stopping) return Promise.reject(new Error("PostgreSQL est en cours d'arrêt."));
    if (this.backup) return this.backup;
    const backup = this.createDailyBackupOnce(port, signal).finally(() => { if (this.backup === backup) this.backup = null; });
    this.backup = backup;
    return backup;
  }

  private async createDailyBackupOnce(port: number, signal?: AbortSignal): Promise<void> {
    signal?.throwIfAborted();
    if (this.activePort !== port) throw new Error("Impossible : le port PostgreSQL n'appartient pas à cette instance.");
    mkdirSync(this.paths.backupsDirectory, { recursive: true });
    const day = new Date().toISOString().slice(0, 10);
    const finalPath = join(this.paths.backupsDirectory, `donjdev-rack-pro-${day}.backup`);

    if (existsSync(finalPath)) {
      await this.checkPublishedBackup(finalPath, signal);
      await this.pruneBackups(finalPath, signal);
      return;
    }

    const temporaryPath = `${finalPath}.tmp`;
    rmSync(temporaryPath, { force: true });
    this.log("Creation de la sauvegarde quotidienne PostgreSQL.");
    try {
      await this.dump(temporaryPath, port, signal);
      renameSync(temporaryPath, finalPath);
      await this.pruneBackups(finalPath, signal);
      this.log(`Sauvegarde quotidienne validée : ${day}.`);
    } finally {
      rmSync(temporaryPath, { force: true });
    }
  }

  /** Le support externe reçoit une image fraîche. La copie du matin n'est pas réutilisée.
   * Le consommateur chiffre puis relit la nouvelle génération avant de donner son accord. */
  async withFreshBackup(port: number, signal: AbortSignal, publish: (file: string) => Promise<void>): Promise<void> {
    if (this.stopping || this.activePort !== port || this.backup) throw new Error("Serveur local indisponible pour la sauvegarde.");
    const temporaryPath = join(this.paths.backupsDirectory, `external-${randomUUID()}.tmp`);
    const backup = this.dump(temporaryPath, port, signal).then(() => publish(temporaryPath))
      .finally(() => {
        if (this.backup === backup) this.backup = null;
        rmSync(temporaryPath, { force: true });
      });
    this.backup = backup;
    return backup;
  }

  /** Je vérifie le sommaire puis toutes les données du dump, y compris les historiques et les droits. */
  private async dump(temporaryPath: string, port: number, signal?: AbortSignal): Promise<void> {
    await runCommand(
      this.tool("pg_dump.exe"),
      [
        "--host=127.0.0.1",
        `--port=${port}`,
        `--username=${OWNER_ROLE}`,
        `--dbname=${DATABASE_NAME}`,
        "--format=custom",
        "--compress=6",
        "--no-password",
        `--file=${temporaryPath}`,
      ],
      { env: this.ownerEnvironment(), timeoutMs: 120_000, ...(signal ? { signal } : {}) },
    );
    signal?.throwIfAborted();
    if (!existsSync(temporaryPath) || statSync(temporaryPath).size <= 0) throw new Error("La sauvegarde PostgreSQL produite est vide.");
    // La lecture du catalogue vérifie le format avant la publication ; la recette de restauration reste distincte.
    await runCommand(this.tool("pg_restore.exe"), ["--list", temporaryPath], { timeoutMs: 30_000, ...(signal ? { signal } : {}) });
    await this.readBackupContents(temporaryPath, signal);
    signal?.throwIfAborted();
  }

  /** Je ne ferme le moteur qu'après son démarrage et les écritures de sauvegarde déjà engagées. */
  stop(): Promise<void> {
    if (this.shutdown) return this.shutdown;
    this.stopping = true;
    this.startupController.abort(new Error("Arrêt de PostgreSQL demandé."));
    this.shutdown = (async () => {
      await this.startup?.catch(() => undefined);
      await this.backup?.catch(() => undefined);
      await this.stopOnce();
    })();
    return this.shutdown;
  }

  private async stopOnce(): Promise<void> {
    if (!this.activePort || !this.processId) return;

    const status = await this.runPgCtl(
      ["status", "-D", this.paths.postgresDataDirectory],
      [0, 3],
    );

    if (status.exitCode === 0) {
      if (this.processId !== this.readPid(this.activePort)) throw new Error("Serveur PostgreSQL différent. Arrêt refusé.");
      this.log("Arrêt propre de PostgreSQL.");
      await this.runPgCtl([
        "stop",
        "-D",
        this.paths.postgresDataDirectory,
        "-m",
        "fast",
        "-w",
        "-t",
        "30",
      ]);
    }
    const stopped = await this.runPgCtl(["status", "-D", this.paths.postgresDataDirectory], [0, 3]);
    if (stopped.exitCode === 0) throw new Error("L'arrêt de PostgreSQL n'a pas été confirmé ; ne pas copier le dossier de données.");
    this.processId = null;
    this.activePort = null;
  }

  getPort(): number | null {
    return this.activePort;
  }

  private assertRuntimePresent(): void {
    for (const name of ["stock-api.exe", "stock-admin.exe"]) {
      if (!existsSync(join(this.paths.apiDirectory, name))) throw new Error(`Composant Rust absent du paquet : ${name}.`);
    }
    for (const toolName of ["postgres.exe", "pg_ctl.exe", "initdb.exe", "psql.exe", "createdb.exe", "pg_dump.exe", "pg_restore.exe"]) {
      if (!existsSync(this.tool(toolName))) {
        throw new Error(`Le composant PostgreSQL ${toolName} est absent du dossier transportable.`);
      }
    }
  }

  /** Le fichier postmaster.pid désigne le processus, son répertoire et son port.
   * Je refuse tout arrêt quand un autre serveur a pris la place du nôtre. */
  private readPid(port: number): number {
    const [pid, directory, , serverPort] = readFileSync(join(this.paths.postgresDataDirectory, "postmaster.pid"), "utf8").split(/\r?\n/u);
    if (!pid || !/^[1-9]\d*$/u.test(pid) || !directory || Number(serverPort) !== port
      || resolve(directory).toLowerCase() !== resolve(this.paths.postgresDataDirectory).toLowerCase()) {
      throw new Error("Impossible de confirmer le propriétaire du serveur PostgreSQL.");
    }
    return Number(pid);
  }

  /** Un répertoire déjà utilisé ne peut être repris que si sa version, son édition et son identité concordent. */
  private async initializeClusterIfNeeded(): Promise<void> {
    const dir = this.paths.postgresDataDirectory;
    const ownerFile = join(dir, "donj-owner");
    const versionFile = join(dir, "PG_VERSION");
    const identity = `v2:${this.config.edition}:${this.config.installationId}`;
    if (existsSync(dir) && !lstatSync(dir).isDirectory()) throw new Error("Dossier PostgreSQL non conforme.");
    if (existsSync(versionFile)) {
      if (!existsSync(ownerFile) || readFileSync(versionFile, "utf8").trim() !== "18" || readFileSync(ownerFile, "utf8") !== identity) {
        throw new Error("Dossier PostgreSQL incompatible. L’installation existante a été conservée.");
      }
      const status = await this.runPgCtl(["status", "-D", dir], [0, 3]);
      if (status.exitCode !== 3) throw new Error("Une autre instance PostgreSQL est active. Aucun arrêt automatique.");
      return;
    }
    const provision = join(this.paths.dataDirectory, "cluster.pending");
    if (!existsSync(provision) || readFileSync(provision, "utf8") !== this.config.installationId) {
      throw new Error("Dossier PostgreSQL manquant. Restaurez le dossier complet de l'installation.");
    }
    if (existsSync(dir)) throw new Error("Initialisation PostgreSQL incomplète. Conservez les fichiers pour contrôle.");
    this.log("Initialisation de la base PostgreSQL locale avec checksums.");
    mkdirSync(this.paths.postgresDataDirectory, { recursive: true });
    const passwordFile = join(this.paths.dataDirectory, `initdb-password-${process.pid}.tmp`);
    writeFileSync(passwordFile, `${this.config.postgresOwnerPassword}\n`, { encoding: "utf8", flag: "wx", mode: 0o600 });

    try {
      await runCommand(
        this.tool("initdb.exe"),
        [
          `--pgdata=${this.paths.postgresDataDirectory}`,
          `--username=${OWNER_ROLE}`,
          `--pwfile=${passwordFile}`,
          "--encoding=UTF8",
          "--auth-host=scram-sha-256",
          "--auth-local=scram-sha-256",
          "--data-checksums",
          "--no-instructions",
        ],
        { timeoutMs: 120_000 },
      );
      writeFileSync(join(dir, "setup.pending"), this.config.installationId, { flag: "wx" });
      writeFileSync(ownerFile, identity, { flag: "wx" });
      unlinkSync(provision);
    } catch (error) {
      // Je conserve le dossier incomplet pour diagnostic : aucun échec ne justifie d'effacer des données existantes.
      this.log("Initialisation PostgreSQL incomplète ; dossier conservé pour diagnostic.");
      throw error;
    } finally {
      rmSync(passwordFile, { force: true });
    }
  }

  /** Je décompresse le contenu sans ouvrir de base ni écrire de SQL sur disque. Un catalogue intact peut cacher des données tronquées. */
  private async readBackupContents(file: string, signal?: AbortSignal): Promise<void> {
    await runCommand(this.tool("pg_restore.exe"), ["--exit-on-error", `--file=${devNull}`, file], {
      timeoutMs: 120_000, captureOutput: false, ...(signal ? { signal } : {}),
    });
  }

  /** Je garde les octets à examiner. La vérification suivante peut recréer la génération du jour sans écraser ce témoin. */
  private async checkPublishedBackup(file: string, signal?: AbortSignal): Promise<void> {
    signal?.throwIfAborted();
    const info = lstatSync(file);
    if (!info.isFile()) throw new Error("Un fichier de sauvegarde a été remplacé par un lien ou un dossier.");
    try {
      if (info.size === 0) throw new Error("Sauvegarde vide.");
      await this.readBackupContents(file, signal);
    } catch (error) {
      signal?.throwIfAborted();
      // Une panne de l'outil ne prouve pas une corruption. Je conserve le fichier hors de la rotation et signale l'incident.
      renameSync(file, `${file}.a-verifier-${randomUUID()}`);
      throw new Error("Une sauvegarde non vérifiable a été conservée à part. Aucune ancienne copie n'a été supprimée.", { cause: error });
    }
  }

  /** Aucune suppression avant d'avoir relu les générations. Un échec ou une fermeture interrompt toute la rotation. */
  private async pruneBackups(checkedPath: string, signal?: AbortSignal): Promise<void> {
    const backups = readdirSync(this.paths.backupsDirectory)
      .filter((fileName) => /^donjdev-rack-pro-\d{4}-\d{2}-\d{2}\.backup$/u.test(fileName))
      .sort()
      .reverse();

    if (backups.length <= BACKUP_RETENTION_COUNT) return;
    for (const name of backups) {
      const file = join(this.paths.backupsDirectory, name);
      if (file !== checkedPath) await this.checkPublishedBackup(file, signal);
    }
    signal?.throwIfAborted();
    for (const obsoleteFile of backups.slice(BACKUP_RETENTION_COUNT)) {
      unlinkSync(join(this.paths.backupsDirectory, obsoleteFile));
    }
  }

  private tool(name: string): string {
    return join(this.paths.postgresBinDirectory, name);
  }

  private ownerEnvironment(): NodeJS.ProcessEnv {
    return {
      ...nativeEnvironment(),
      PGPASSWORD: this.config.postgresOwnerPassword,
      PGCONNECT_TIMEOUT: "10",
    };
  }

  private async runPgCtl(args: readonly string[], acceptExitCodes: readonly number[] = [0]) {
    // Je laisse PostgreSQL ecrire dans son journal apres le demarrage. Capturer les
    // flux de pg_ctl start attendrait aussi les handles herites par ce serveur durable.
    return await runCommand(this.tool("pg_ctl.exe"), args, {
      acceptExitCodes,
      timeoutMs: 60_000,
      captureOutput: args[0] !== "start",
    });
  }
}
