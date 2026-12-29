/**
 * Ce fichier est le point d'entree de DONJ STOCK PRO.
 * Je coordonne PostgreSQL, les migrations, l'API et la fenetre Electron dans cet ordre
 * pour ne jamais montrer une interface qui travaillerait sur une base absente ou incomplete.
 */
import { appendFileSync, existsSync, mkdirSync, renameSync, statSync } from "node:fs";
import { createServer } from "node:net";
import { join, resolve } from "node:path";
import { randomBytes } from "node:crypto";
import { app, BrowserWindow, dialog, ipcMain, session } from "electron";
import { prepareFirstRun, completeFirstRun } from "./first-run";
import { provisionFirstRun } from "./first-run-api";
import { ApiProcess } from "./api-process";
import { EmbeddedPostgres } from "./embedded-postgres";
import { buildDatabaseUrl, createDesktopIdentity, loadOrCreateRuntimeConfig } from "./runtime-config";
import { readEdition, resolveRuntimePaths } from "./runtime-paths";
import { DesktopLifecycle } from "./desktop-lifecycle";
import { DailyBackupCoordinator } from "./daily-backup-coordinator";
import { ReceptionIntentStore } from "./reception-intent-store";
import { registerReceptionIntentIpc } from "./reception-intent-ipc";
import { Protection, readPolicy } from "./protection";
import { StockMutationIntentStore, PalletDraftStore } from "./stock-recovery-store";
import { createRecoveryScopeAuthorizer, registerRecoveryIpc } from "./recovery-ipc";

const desktopProjectDirectory = resolve(__dirname, "..");
const paths = resolveRuntimePaths({
  isPackaged: app.isPackaged,
  edition: app.isPackaged ? readEdition(process.resourcesPath) : "company",
  executablePath: process.execPath,
  resourcesPath: process.resourcesPath,
  desktopProjectDirectory,
});
mkdirSync(paths.dataDirectory, { recursive: true });
mkdirSync(paths.logsDirectory, { recursive: true });
mkdirSync(paths.backupsDirectory, { recursive: true });
app.setPath("userData", join(paths.dataDirectory, "electron-profile"));

const productName = paths.edition === "trial" ? "DONJ STOCK PRO • Essai persistant" : "DONJ STOCK PRO • Entreprise";
const logPath = join(paths.logsDirectory, "donj-stock-pro.log");
let logWarning = false;
// Un disque saturé empêche l'écriture du diagnostic. La procédure d'arrêt ordonnée doit rester disponible.
const log = (message: string): void => {
  try {
    appendFileSync(logPath, `${new Date().toISOString()} ${message}\n`, "utf8");
  } catch {
    if (logWarning) return;
    logWarning = true;
    dialog.showErrorBox(productName, "Journal indisponible. Contrôlez l’espace libre et les permissions du dossier avant de poursuivre.");
  }
};
const gotSingleInstanceLock = app.requestSingleInstanceLock();
let mainWindow: BrowserWindow | null = null;
let apiProcess: ApiProcess | null = null;
let postgres: EmbeddedPostgres | null = null;
let backups: DailyBackupCoordinator | null = null;
let lastBackupWarningDay: string | null = null;
let statusTimer: ReturnType<typeof setInterval> | null = null;
let connected = false;
let quitCompletionScheduled = false;
const lifecycle = new DesktopLifecycle(startApplication, stopApplication);

if (!gotSingleInstanceLock) {
  app.quit();
} else {
  app.on("second-instance", () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) {
        mainWindow.restore();
      }
      mainWindow.focus();
    }
  });

  app.whenReady().then(() => {
    rotateLogIfNeeded(logPath);
    return lifecycle.start();
  }).catch(handleStartupFailure);
}

app.on("before-quit", (event) => {
  event.preventDefault();
  if (quitCompletionScheduled) return;
  quitCompletionScheduled = true;
  void lifecycle.stop().then(() => app.exit(0)).catch(handleShutdownFailure);
});

app.on("window-all-closed", () => {
  app.quit();
});

async function startApplication(signal: AbortSignal): Promise<void> {
  signal.throwIfAborted();
  app.setAppUserModelId("fr.donjdev.stockpro." + paths.edition);
  mainWindow = createMainWindow();
  await showStartupPage(mainWindow);
  signal.throwIfAborted();

  const receptionStore = new ReceptionIntentStore(join(paths.dataDirectory, "reception-intents.json"));
  const mutationStore = new StockMutationIntentStore(join(paths.dataDirectory, "stock-mutation-intents.json"));
  const draftStore = new PalletDraftStore(join(paths.dataDirectory, "pallet-drafts.json"));
  const config = loadOrCreateRuntimeConfig(paths.runtimeConfigPath, paths.edition);
  const firstRun = app.isPackaged ? prepareFirstRun(paths, config) : null;
  const protection = new Protection(readPolicy(paths), paths, config.installationId);
  const identity = createDesktopIdentity();
  const postgresPort = await findFreeLoopbackPort();
  signal.throwIfAborted();
  postgres = new EmbeddedPostgres(paths, config, log);
  log("Démarrage de " + productName + ".");
  await postgres.start(postgresPort, signal);
  signal.throwIfAborted();

  const apiPort = await findFreeLoopbackPort();
  signal.throwIfAborted();
  const desktopToken = randomBytes(32).toString("base64url");
  apiProcess = new ApiProcess(paths, log, () => {
    if (!connected || lifecycle.isStopping) return;
    dialog.showErrorBox(productName, "Le service local s'est interrompu. Relancez le logiciel et rapprochez les opérations en cours.");
    app.quit();
  });
  apiProcess.start({
    apiPort,
    databaseUrl: buildDatabaseUrl(config.applicationPassword, postgresPort),
    desktopToken,
    username: identity.username,
    launchProof: randomBytes(32).toString("base64url"),
    installationId: config.installationId,
    desktopPassword: config.desktopPassword,
    restrictAt: protection.deadline,
    deviceCode: identity.deviceCode,
  });
  await apiProcess.waitUntilReady(apiPort, 90_000, signal);
  signal.throwIfAborted();

  const applicationUrl = `http://127.0.0.1:${apiPort}`;
  // Les cookies Chromium ne sont pas isolés par port. Une relance exige toujours un nouveau ticket.
  await session.defaultSession.clearStorageData({ storages: ["cookies"] });
  signal.throwIfAborted();
  if (firstRun) {
    // Le navigateur reçoit sa session existante avant le chargement de React.
    // Un paquet portable sans fiche garde l’échange habituel au premier affichage.
    await provisionFirstRun(firstRun.plan, config.installationId, apiPort, desktopToken, signal,
      () => apiProcess?.isRunning() === true, cookie => session.defaultSession.cookies.set(cookie));
    signal.throwIfAborted();
    if (!completeFirstRun(paths, firstRun)) log("Configuration enregistrée. Vérifiez le retrait de la fiche de première installation.");
    else log("Configuration initiale vérifiée et enregistrée.");
  }
  configureDesktopSession(applicationUrl, firstRun ? "" : desktopToken, mainWindow.webContents.id);
  hardenBrowserSession(applicationUrl);
  hardenWindow(mainWindow, applicationUrl);
  const authorizeRecoveryScope = createRecoveryScopeAuthorizer(mainWindow.webContents, applicationUrl);
  registerReceptionIntentIpc(ipcMain, mainWindow.webContents, applicationUrl, receptionStore, null, authorizeRecoveryScope);
  registerRecoveryIpc(ipcMain, mainWindow.webContents, applicationUrl, mutationStore, draftStore, null, authorizeRecoveryScope);
  await mainWindow.loadURL(applicationUrl);
  signal.throwIfAborted();
  if (!apiProcess.isRunning()) throw new Error("Serveur de stock interrompu.");
  connected = true;
  const activePostgres = postgres;
  const activeApi = apiProcess;
  let previousStatus = "";
  // L'horloge de l'alerte reste indépendante d'un disque lent ou déconnecté pendant un transfert.
  const refresh = (): void => {
    if (lifecycle.isStopping || !mainWindow || mainWindow.isDestroyed()) return;
    const { level, label } = protection.status();
    mainWindow.setTitle(productName + "   |   " + label);
    if (level !== previousStatus) {
      log("Protection externe : " + label);
      if (level === "critical" || (level === "restricted" && previousStatus)) {
        void dialog.showMessageBox({ type: "warning", title: productName, message: label, buttons: ["J’ai compris"] });
      }
      previousStatus = level;
    }
  };
  refresh();
  statusTimer = setInterval(refresh, 15_000);
  backups = new DailyBackupCoordinator(async current => {
    try { await protection.check(activePostgres, postgresPort, current, limit => activeApi.updateProtection(limit)); }
    finally { refresh(); }
  }, handleBackupFailure, protection.cadence);
  backups.start();
}

function createMainWindow(): BrowserWindow {
  const window = new BrowserWindow({
    width: 1440,
    height: 960,
    minWidth: 980,
    minHeight: 680,
    show: true,
    autoHideMenuBar: true,
    title: productName,
    backgroundColor: "#f4f6f8",
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
      devTools: false,
      webSecurity: true,
      preload: join(__dirname, "preload.js"),
    },
  });

  window.on("page-title-updated", event => event.preventDefault());
  window.removeMenu();
  return window;
}

async function showStartupPage(window: BrowserWindow): Promise<void> {
  const html = `<!doctype html><html lang="fr"><meta charset="utf-8"><title>DONJ STOCK PRO</title>
  <body style="margin:0;background:#f4f6f8;color:#17212b;font:16px Segoe UI,Arial,sans-serif;display:grid;place-items:center;height:100vh">
  <main style="text-align:center;background:white;padding:42px 54px;border-radius:18px;box-shadow:0 14px 36px #17212b22">
  <div style="font-size:42px;font-weight:800;color:#101010">DONJ<span style="color:#e42036">.</span> STOCK PRO</div>
  <h1 style="font-size:22px;margin:22px 0 8px">Démarrage du logiciel</h1>
  <p style="margin:0;color:#586573">Vérification de la base et des données en cours…</p></main></body></html>`;
  await window.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`);
}

/** J'ajoute le ticket au dernier moment, uniquement pour la fenêtre de confiance et sur ce serveur. */
function configureDesktopSession(applicationUrl: string, desktopToken: string, contentsId: number): void {
  const endpoint = `${applicationUrl}/auth/desktop-session`;

  session.defaultSession.webRequest.onBeforeSendHeaders((details, callback) => {
    if (!apiProcess?.isRunning() || !details.url.startsWith(applicationUrl + "/")) {
      callback({ cancel: true });
      return;
    }
    if (desktopToken && details.webContentsId === contentsId && details.url === endpoint && details.method === "POST") {
      details.requestHeaders["X-StockPro-Desktop-Token"] = desktopToken;
      details.requestHeaders.Origin = applicationUrl;
      desktopToken = "";
    }

    callback({ requestHeaders: details.requestHeaders });
  });
}

function hardenBrowserSession(applicationUrl: string): void {
  session.defaultSession.setPermissionCheckHandler((_webContents, permission, requestingOrigin) => {
    return permission === "media" && requestingOrigin === applicationUrl;
  });
  session.defaultSession.setPermissionRequestHandler((_webContents, permission, callback, details) => {
    const requestingUrl = details.requestingUrl ?? "";
    const sameOrigin = requestingUrl === applicationUrl || requestingUrl.startsWith(`${applicationUrl}/`);
    callback(permission === "media" && sameOrigin);
  });
}

function hardenWindow(window: BrowserWindow, applicationUrl: string): void {
  window.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  window.webContents.on("will-navigate", (event, navigationUrl) => {
    if (navigationUrl !== applicationUrl && !navigationUrl.startsWith(`${applicationUrl}/`)) {
      event.preventDefault();
    }
  });
}

async function stopApplication(): Promise<void> {
  log("Arret de DONJ STOCK PRO demande.");
  connected = false;
  if (statusTimer) clearInterval(statusTimer);
  await backups?.stop();
  await apiProcess?.stop();
  await postgres?.stop();
  log("Arrêt des services confirmé.");
}

async function handleStartupFailure(error: unknown): Promise<void> {
  // Une fermeture volontaire n'est pas une panne et partage déjà la procédure d'arrêt.
  if (lifecycle.isStopping) return;
  const message = readErrorMessage(error);
  log(`ECHEC DEMARRAGE : ${message}`);
  await lifecycle.stop().catch(stopError => log(`Arret incomplet : ${readErrorMessage(stopError)}`));
  dialog.showErrorBox(
    "DONJ STOCK PRO - demarrage impossible",
    `Le logiciel n'a pas pu demarrer.\n\nConsultez le journal :\n${logPath}\n\nDetail : ${message}`,
  );
  app.exit(1);
}

/** J'affiche une alerte par jour UTC, sans répéter chaque tentative à l'opérateur. */
function handleBackupFailure(error: unknown): void {
  log(`Échec de création ou de contrôle des sauvegardes : ${readErrorMessage(error)}`);
  const day = new Date().toISOString().slice(0, 10);
  if (lifecycle.isStopping || lastBackupWarningDay === day) return;
  lastBackupWarningDay = day;
  void dialog.showMessageBox({ type: "warning", title: "DONJ STOCK PRO - sauvegarde indisponible",
    message: "La création ou la vérification d'une sauvegarde a échoué.",
    detail: `Nouvelle tentative automatique dans cinq minutes au plus si le logiciel reste ouvert. Conservez les fichiers à vérifier et faites contrôler le disque et le journal :\n${logPath}`,
    buttons: ["J'ai compris"], noLink: true,
  }).catch(dialogError => log(`Affichage de l'alerte impossible : ${readErrorMessage(dialogError)}`));
}

/** Un arrêt non confirmé reste une erreur visible ; le dossier ne doit pas être transporté dans cet état. */
function handleShutdownFailure(error: unknown): void {
  log(`ARRET INCOMPLET : ${readErrorMessage(error)}`);
  dialog.showErrorBox("DONJ STOCK PRO - arrêt incomplet", `L'arrêt des services n'a pas été confirmé. Ne copiez pas le dossier de données.\n\nConsultez le journal :\n${logPath}`);
  app.exit(1);
}

export async function findFreeLoopbackPort(): Promise<number> {
  return await new Promise<number>((resolvePromise, rejectPromise) => {
    const server = createServer();
    server.unref();
    server.once("error", rejectPromise);
    server.listen({ host: "127.0.0.1", port: 0, exclusive: true }, () => {
      const address = server.address();
      const port = typeof address === "object" && address ? address.port : null;

      server.close((error) => {
        if (error) {
          rejectPromise(error);
        } else if (port === null) {
          rejectPromise(new Error("Impossible de reserver un port local."));
        } else {
          resolvePromise(port);
        }
      });
    });
  });
}

function rotateLogIfNeeded(filePath: string): void {
  if (!existsSync(filePath) || statSync(filePath).size < 5 * 1024 * 1024) {
    return;
  }

  const previousPath = `${filePath}.previous`;
  if (existsSync(previousPath)) {
    renameSync(previousPath, `${previousPath}.${Date.now()}`);
  }
  renameSync(filePath, previousPath);
}

function readErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
