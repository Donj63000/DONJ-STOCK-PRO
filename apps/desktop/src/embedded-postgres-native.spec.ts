/**
 * Cette recette Windows optionnelle utilise les vrais outils PostgreSQL, dans un dossier temporaire neuf.
 * Je restaure le dump dans une deuxième base de cette instance et conserve les preuves, sans données client.
 * Le chemin des binaires est fourni explicitement : je ne prépare ni remplace aucun runtime installé.
 */
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { mkdtempSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { isAbsolute, join } from "node:path";
import { describe, expect, it } from "vitest";
import { decryptForRecovery, publishEncrypted } from "./external-backup";
import { ApiProcess } from "./api-process";
import { loadOrCreateRuntimeConfig, buildDatabaseUrl, createDesktopIdentity, nativeEnvironment } from "./runtime-config";
import { EmbeddedPostgres } from "./embedded-postgres";
import { runCommand } from "./process-runner";
import { resolveRuntimePaths } from "./runtime-paths";

const enabled = process.env.RUN_DESKTOP_PG_SMOKE === "1";

describe.skipIf(!enabled)("recette native PostgreSQL Windows isolée", () => {
  it.each(["company", "trial"] as const)("démarre, sauvegarde et restaure réellement %s dans un cluster de test", async edition => {
    const binDirectory = process.env.DESKTOP_PG_BIN_DIR;
    if (!binDirectory || !isAbsolute(binDirectory)) throw new Error("DESKTOP_PG_BIN_DIR doit désigner explicitement des binaires de test existants.");
    const apiDirectory = process.env.DESKTOP_RUST_BIN_DIR;
    if (!apiDirectory || !isAbsolute(apiDirectory)) throw new Error("DESKTOP_RUST_BIN_DIR doit désigner explicitement les binaires Rust de test.");
    const directory = mkdtempSync(join(tmpdir(), "rack-audit-desktop-"));
    const paths = { ...resolveRuntimePaths({ isPackaged: true, edition, executablePath: join(directory, "fixture.exe"), resourcesPath: directory, desktopProjectDirectory: directory }), postgresBinDirectory: binDirectory, apiDirectory };
    mkdirSync(paths.logsDirectory, { recursive: true }); mkdirSync(paths.backupsDirectory, { recursive: true });
    const config = loadOrCreateRuntimeConfig(paths.runtimeConfigPath, edition);
    mkdirSync(join(paths.webDirectory, "assets"), { recursive: true });
    writeFileSync(join(paths.webDirectory, "assets", "app.js"), "document.title='DONJ STOCK PRO';");
    writeFileSync(join(paths.webDirectory, "index.html"), '<script src="/assets/app.js"></script>');
    const expectedCount = edition === "company" ? "0" : "7";
    const postgres = new EmbeddedPostgres(paths, config, message => writeFileSync(join(paths.logsDirectory, "recipe.log"), `${message}\n`, { flag: "a" }));
    const port = await freePort();
    const common = ["--host=127.0.0.1", `--port=${port}`, "--no-password"];
    const ownerEnv = { ...nativeEnvironment(), PGPASSWORD: config.postgresOwnerPassword, PGCONNECT_TIMEOUT: "5" };
    const sql = async (database: string, query: string): Promise<string> => (await runCommand(join(binDirectory,"psql.exe"),
      [...common,"-X","--username=donjdev_rack_owner",`--dbname=${database}`,"--tuples-only","--no-align","--set=ON_ERROR_STOP=1",`--command=${query}`],
      { env: ownerEnv })).stdout.trim();
    // Même un appel propriétaire explicite ne doit jamais peupler une base entreprise.
    const populate = () => runCommand(join(apiDirectory, "stock-admin.exe"), ["populate-persistent-trial"], {
      env: { ...nativeEnvironment(), DONJ_STOCK_MODE: edition, DONJ_STOCK_INSTALLATION_ID: config.installationId,
        DONJ_STOCK_RUNTIME_ROLE: "donjdev_rack_app",
        DONJ_STOCK_ADMIN_DATABASE_URL: `postgresql://donjdev_rack_owner:${encodeURIComponent(config.postgresOwnerPassword)}@127.0.0.1:${port}/donjdev_rack_pro` },
    });
    let backupPath: string, checksum: string, restoredCount: string;
    const move = randomUUID();
    let confirmedAt: number, taken: number, verifiedAt: number, restoredAt: number, restartedAt: number;
    try {
      expect(await postgres.start(port)).toEqual({ databaseWasCreated: true });
      expect(await sql("donjdev_rack_pro", "SELECT count(*) FROM pallets")).toBe(expectedCount);
      if (edition === "trial") await populate();
      else await expect(populate()).rejects.toThrow();
      const inventory = await sql("donjdev_rack_pro", `SELECT
        (SELECT count(*) FROM pallets WHERE location_id IS NOT NULL),
        (SELECT count(*) FROM pallets WHERE receiving_position_id IS NOT NULL),
        (SELECT count(*) FROM receiving_positions WHERE kind='RECEIVING_DOCK'),
        (SELECT count(*) FROM receiving_positions WHERE kind='SHIPPING_DOCK'),
        (SELECT count(*) FROM product_batches WHERE quality_status='QUARANTINE'),
        (SELECT count(*) FROM audit_events WHERE operation='TRIAL_PERSISTENT_READY'),
        (SELECT count(*) FROM products),(SELECT count(*) FROM sites)`);
      expect(inventory).toBe(edition === "trial" ? "6|1|2|1|1|1|3|1" : "0|0|0|0|0|0|0|0");
      await testApi(paths, config, port, move, false);
      confirmedAt = Date.now();
      const backup = postgres.createDailyBackup(port); expect(postgres.createDailyBackup(port)).toBe(backup); await backup;
      const files = readdirSync(paths.backupsDirectory).filter(file => file.endsWith(".backup"));
      expect(files).toHaveLength(1); backupPath = join(paths.backupsDirectory, files[0]!);
      checksum = createHash("sha256").update(readFileSync(backupPath)).digest("hex");
      expect(statSync(backupPath).size).toBeGreaterThan(0);
      await postgres.createDailyBackup(port);
      expect(createHash("sha256").update(readFileSync(backupPath)).digest("hex")).toBe(checksum);
      // Je tronque exclusivement la copie synthétique du test. Le catalogue est encore lisible, le contenu ne l'est plus.
      const intact = readFileSync(backupPath);
      const history = Array.from({ length: 14 }, (_, i) => join(paths.backupsDirectory, `donjdev-rack-pro-2020-01-${String(i + 1).padStart(2, "0")}.backup`));
      for (const file of history) writeFileSync(file, intact);
      writeFileSync(backupPath, intact.subarray(0, -20));
      await runCommand(join(binDirectory, "pg_restore.exe"), ["--list", backupPath]);
      await expect(postgres.createDailyBackup(port)).rejects.toThrow("conservée à part");
      for (const file of history) expect(readFileSync(file).equals(intact)).toBe(true);
      expect(readdirSync(paths.backupsDirectory).filter(file => file.includes(".a-verifier-"))).toHaveLength(1);
      // Le contrôle suivant peut maintenant reconstruire la génération du jour avant la moindre purge.
      await postgres.createDailyBackup(port);
      expect(readdirSync(paths.backupsDirectory).filter(file => file.endsWith(".backup"))).toHaveLength(14);
      checksum = createHash("sha256").update(readFileSync(backupPath)).digest("hex");
      // Je restaure la copie externe chiffrée, distincte de la génération quotidienne.
      const support = join(directory, "external");
      const key = join(directory, "vault.key");
      const restored = join(directory, "recovery.backup");
      mkdirSync(support);
      writeFileSync(key, randomBytes(32));
      const signal = new AbortController().signal;
      taken = Date.now();
      await postgres.withFreshBackup(port, signal, async source => {
        const archive = await publishEncrypted(source, support, key, config.installationId, taken, signal);
        verifiedAt = Date.now();
        expect(await decryptForRecovery(archive, key, config.installationId, restored)).toBe(taken);
      });
      backupPath = restored;
      checksum = createHash("sha256").update(readFileSync(restored)).digest("hex");
      await runCommand(join(binDirectory, "createdb.exe"), [...common, "--username=donjdev_rack_owner", "--owner=donjdev_rack_owner", "rack_audit_restore"], { env: ownerEnv });
      await runCommand(join(binDirectory, "pg_restore.exe"), [...common, "--username=donjdev_rack_owner", "--dbname=rack_audit_restore", "--single-transaction", "--exit-on-error", backupPath], { env: ownerEnv });
      restoredCount = await sql("rack_audit_restore", "SELECT count(*) FROM pallets");
      expect(restoredCount).toBe(expectedCount);
      expect(await sql("rack_audit_restore", "SELECT installation_id FROM donj_identity")).toBe(config.installationId);
      expect(await sql("rack_audit_restore", "SELECT count(*) FROM audit_events WHERE operation='LOGIN'")).toBe("1");
      expect(await sql("rack_audit_restore", "SELECT count(*) FROM movements")).toBe(await sql("donjdev_rack_pro","SELECT count(*) FROM movements"));
      // Dans ce seul cluster créé par mkdtemp et initdb, je garde l'original déconnecté et
      // rends la copie disponible sous le nom que vérifie le serveur de bureau.
      expect(await sql("donjdev_rack_pro", "SELECT installation_id FROM donj_identity")).toBe(config.installationId);
      expect(await sql("postgres", "SHOW data_directory").then(dir => dir.replaceAll("/", "\\").toLowerCase()))
        .toBe(paths.postgresDataDirectory.toLowerCase());
      await sql("postgres", "ALTER DATABASE donjdev_rack_pro WITH ALLOW_CONNECTIONS false");
      await sql("postgres", "ALTER DATABASE donjdev_rack_pro RENAME TO frozen_original");
      await sql("postgres", "ALTER DATABASE rack_audit_restore RENAME TO donjdev_rack_pro");
      restoredAt = Date.now();
    } finally {
      // Je ne supprime rien si l'arrêt échoue : les fichiers restent disponibles pour le diagnostic.
      await postgres.stop();
    }
    const status = await runCommand(join(binDirectory, "pg_ctl.exe"), ["status", "-D", paths.postgresDataDirectory], { acceptExitCodes: [3, 4] });
    expect(status.exitCode).toBe(3); expect(postgres.getPort()).toBeNull();
    // Le second lancement rouvre le stock sans réinjecter la démonstration ni son compte initial.
    const reloaded = new EmbeddedPostgres(paths, loadOrCreateRuntimeConfig(paths.runtimeConfigPath, edition), () => undefined);
    try {
      expect(await reloaded.start(port)).toEqual({ databaseWasCreated: false });
      await testApi(paths, config, port, move, true);
      restartedAt = Date.now();
      if (edition === "trial") {
        // La décision de libération et le déplacement survivent au rejeu de la commande d’installation.
        await populate();
        expect(await sql("donjdev_rack_pro", "SELECT quality_status,version FROM product_batches WHERE lot_number='ESSAI-CONTROLE-Q01'")).toBe("OK|3");
        expect(await sql("donjdev_rack_pro", "SELECT count(*) FROM audit_events WHERE operation='BATCH_QUALITY_CHANGED'")).toBe("2");
      }
      const history = await runCommand(join(binDirectory, "psql.exe"), [...common, "-X", "--username=donjdev_rack_owner",
        "--dbname=donjdev_rack_pro", "--tuples-only", "--no-align",
        "--command=SELECT (SELECT count(*) FROM pallets),count(*) FROM audit_events WHERE operation='LOGIN'"], { env: ownerEnv });
      expect(history.stdout.trim()).toBe(`${expectedCount}|2`);
    } finally { await reloaded.stop(); }
    const proof = { edition, confirmedAt, taken, verifiedAt: verifiedAt!, restoredAt, restartedAt,
      restartedAfterMs: restartedAt - verifiedAt!, movementRecovered: edition === "trial", createdAt: new Date().toISOString(), isolatedDirectory: directory, port, backupPath, sha256: checksum, restoredRows: restoredCount, postgresStopped: true };
    writeFileSync(join(directory, "smoke-result.json"), `${JSON.stringify(proof, null, 2)}\n`, "utf8");
    console.info(`Preuve de recette Windows isolée : ${join(directory, "smoke-result.json")}`);
  }, 180_000);
});

/** Le port éphémère appartient uniquement à cette recette ; il ne reprend jamais un service client. */
async function freePort(): Promise<number> {
  return await new Promise((resolve, reject) => {
    const server = createServer(); server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      const port = address && typeof address === "object" ? address.port : null;
      server.close(error => error ? reject(error) : port === null ? reject(new Error("Port de recette absent.")) : resolve(port));
    });
  });
}

/** Le navigateur local consomme un seul ticket, même avec deux requêtes simultanées.
 * Je contrôle la protection en essayant une écriture sans données métier valables. */
async function testApi(paths: ReturnType<typeof resolveRuntimePaths>, config: ReturnType<typeof loadOrCreateRuntimeConfig>, port: number, move: string, afterRestore: boolean): Promise<void> {
  const api = new ApiProcess(paths, () => undefined);
  const apiPort = await freePort();
  const ticket = randomBytes(32).toString("base64url");
  const origin = `http://127.0.0.1:${apiPort}`;
  const login = (value: string, source = origin) => fetch(`${origin}/auth/desktop-session`, {
    method: "POST", headers: { Origin: source, "X-StockPro-Desktop-Token": value },
  });
  api.start({ apiPort, databaseUrl: buildDatabaseUrl(config.applicationPassword,port), desktopToken:ticket,
    desktopPassword:config.desktopPassword, installationId:config.installationId, launchProof: randomBytes(32).toString("base64url"),
    ...createDesktopIdentity(), restrictAt:0 });
  try {
    await api.waitUntilReady(apiPort, 15_000);
    expect((await fetch(origin)).status).toBe(200);
    // Le second lancement rencontre un port occupé. Même une vraie réponse de santé du premier ne lui appartient pas.
    const rejected = new ApiProcess(paths, () => undefined);
    rejected.start({apiPort, databaseUrl:buildDatabaseUrl(config.applicationPassword,port), desktopToken:randomBytes(32).toString("base64url"),
      desktopPassword:config.desktopPassword, installationId:config.installationId, launchProof:randomBytes(32).toString("base64url"),
      ...createDesktopIdentity(), restrictAt:null});
    try { await expect(rejected.waitUntilReady(apiPort, 3_000)).rejects.toThrow(); }
    finally { await rejected.stop(); }
    expect(api.isRunning()).toBe(true);
    expect((await fetch(`${origin}/assets/app.js`)).status).toBe(200);
    expect((await fetch(`${origin}/runtime-config.json`)).status).toBe(404);
    expect((await login(ticket, "http://127.0.0.1:1")).status).toBe(403);
    expect((await login("x".repeat(43))).status).toBe(403);
    const results = await Promise.all([login(ticket),login(ticket)]);
    expect(results.map(x => x.status).sort()).toEqual([200,403]);
    const success = results.find(x => x.ok)!;
    const cookie = success.headers.getSetCookie().map(x => x.split(";")[0]).join("; ");
    const headers = { origin, cookie };
    expect((await fetch(`${origin}/auth/session`,{headers})).status).toBe(200);
    expect((await fetch(`${origin}/auth/logout`,{headers,method:"POST"})).status).toBe(403);
    const write = () => fetch(`${origin}/pallets`,{headers,method:"POST"});
    expect((await write()).status).toBe(409);
    api.updateProtection(Date.now()+60_000);
    await expect.poll(async () => (await write()).status).not.toBe(409);
    if (paths.edition === "trial") {
      const session = await success.json() as { csrfToken: string };
      // Le responsable constate un blocage limité au quai Q01. Après restauration,
      // la libération a un effet réel et reste attribuée au même compte.
      const quality = await fetch(`${origin}/batch-quality?lotNumber=ESSAI-CONTROLE-Q01`, { headers });
      expect(quality.status).toBe(200);
      const page = await quality.json() as { items: { id: string }[] };
      expect(page).toMatchObject({ total: 1, items: [{ qualityStatus: "QUARANTINE", version: 2 }] });
      const base = `${origin}/batch-quality/${page.items[0]!.id}`;
      const impacts = await fetch(`${base}/pallets`, { headers });
      expect(await impacts.json()).toMatchObject({ total: 1,
        items: [{ currentLocationCode: "POS-DEPOT-RESERVE-Q01", hasNonConformingLine: true }] });
      if (afterRestore) {
        const release = await fetch(`${base}/decisions`, {
          method: "POST", headers: { ...headers, "Content-Type": "application/json", "X-CSRF-Token": session.csrfToken },
          body: JSON.stringify({ expectedVersion: 2, qualityStatus: "OK", reason: "Libération simulée après contrôle", idempotencyKey: randomUUID() }),
        });
        expect(release.status).toBe(201);
        expect(await release.json()).toMatchObject({ affectedPalletCountAtDecision: 1, batch: { qualityStatus: "OK" } });
      }
      const p01 = "DEPOT-RESERVE-A1-01-N1-P01", p03 = "DEPOT-RESERVE-A1-01-N1-P03", p04 = "DEPOT-RESERVE-A1-01-N1-P04";
      if (afterRestore) {
        const recovered = await fetch(`${origin}/pallets/move-intents/${move}`, { headers });
        expect(recovered.status).toBe(200);
        expect(await recovered.json()).toMatchObject({ currentLocationCode: p03, currentVersion: 2 });
      }
      const result = await fetch(`${origin}/pallets/PAL-2026-000001/move`, {
        method: "POST", headers: { ...headers, "Content-Type": "application/json", "X-CSRF-Token": session.csrfToken },
        body: JSON.stringify({ expectedVersion: afterRestore ? 2 : 1, expectedSourceLocationCode: afterRestore ? p03 : p01,
          toLocationCode: afterRestore ? p04 : p03, idempotencyKey: afterRestore ? randomUUID() : move }),
      });
      expect(result.status).toBe(201);
      expect(await result.json()).toMatchObject({ toLocationCode: afterRestore ? p04 : p03 });
    }
  } finally { await api.stop(); }
}
