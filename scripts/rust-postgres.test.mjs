/**
 * Je vérifie les protections du lanceur avant de lui confier le stock ou le registre.
 * La dernière épreuve démarre PostgreSQL 18 sur un dossier neuf et vérifie aussi
 * que l'échec simulé d'un test ne laisse pas le serveur actif.
 */
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { main, serverIdentity, testEnvironment, withRustPostgres } from "./rust-postgres.mjs";

// Je garde la chaîne de compilation, en ignorant toute configuration de base provenant du poste.
test("les URL et secrets externes sont écartés avant la recette", () => {
  const env = testEnvironment({ Path: "outils", CARGO_TARGET_DIR: "build", DATABASE_URL: "externe",
    PGPORT: "5432", PGHOST: "ailleurs", PGPASSWORD: "exemple", DONJ_TEST_DATABASE_URL: "ancien",
    DONJ_TEST_CONTROL_DATABASE_URL: "ancien", DONJ_CONTROL_APP_DATABASE_URL: "externe", CARGO_REGISTRY_TOKEN: "privé" });
  assert.deepEqual(env, { Path: "outils", CARGO_TARGET_DIR: "build" });
});

// Le lanceur est limité aux tests. Un argument de démarrage de serveur ne doit rien déclencher.
test("les commandes hors recette et scripts arbitraires sont refusés", async () => {
  await assert.rejects(main(["--", "cargo", "run"]), /Commande attendue/);
  await assert.rejects(main(["--", "node", "autre.mjs"]), /Commande attendue/);
  await assert.rejects(main(["--", "node", "scripts/rust-recovery.mjs", "autre"]), /Commande attendue/);
  await assert.rejects(main(["--","node","scripts/rust-recovery.mjs","--release","autre"]), /Commande attendue/);
  await assert.rejects(main(["--", "node", "scripts/rust-browser.mjs", "autre"]), /Commande attendue/);
  await assert.rejects(main(["--", "node", "scripts/rust-browser.mjs", "--release", "autre"]), /Commande attendue/);
});

// Je simule un serveur remplacé dans mon propre répertoire, sans signaler de véritable processus.
test("un marqueur étranger, un autre port ou un PID différent empêchent l'arrêt", () => {
  const parent = realpathSync(tmpdir());
  const root = mkdtempSync(join(parent, "donj-rust-pg-proof-"));
  const data = join(root, "data");
  const cluster = { parent, root, data, port: 23456, marker: "preuve" };
  try {
    mkdirSync(data);
    writeFileSync(join(root, "owner"), cluster.marker);
    writeFileSync(join(data, "postmaster.pid"), `123\n${data}\n1500\n23456\n`);
    cluster.identity = serverIdentity(cluster);
    assert.throws(() => serverIdentity({ ...cluster, marker: "étranger" }), /Propriété/);
    assert.throws(() => serverIdentity({ ...cluster, port: 7777 }), /Identité/);
    writeFileSync(join(data, "postmaster.pid"), `456\n${data}\n1500\n23456\n`);
    assert.throws(() => serverIdentity(cluster), /a changé/);
  } finally {
    assert.equal(dirname(realpathSync(root)), parent);
    assert.equal(realpathSync(root), root);
    rmSync(root, { recursive: true });
  }
});

test("la cadence de recette ne transmet ni base ni chemin externe", () => {
  assert.deepEqual(testEnvironment({ DONJ_TEST_MIXED: "smoke", DONJ_TEST_EXIT_DATABASE_URL: "externe" }),
    { DONJ_TEST_MIXED: "smoke" });
});

// Chaque connexion effectue un SELECT 1 dans le lanceur. Je contrôle ensuite les douze
// identités, puis je récupère le port pour prouver que ce cluster a réellement été fermé.
test("PostgreSQL 18 sépare huit bases de recette et s'arrête même après un échec", async () => {
  let port;
  await assert.rejects(withRustPostgres((urls, marker) => {
    assert.match(marker, /^[0-9a-f]{48}$/u);
    const connections = Object.values(urls).map(value => new URL(value));
    assert.equal(connections.length, 16);
    port = Number(connections[0].port);
    assert.ok(port > 0);
    assert.ok(connections.every(url => url.hostname === "127.0.0.1" && Number(url.port) === port));
    assert.equal(new Set(connections.map(url => url.username)).size, 12);
    assert.equal(new Set(connections.map(url => url.password)).size, 12);
    assert.equal(new Set(connections.map(url => url.pathname)).size, 8);
    const fresh = new URL(urls.DONJ_TEST_UPGRADE_FRESH_DATABASE_URL);
    assert.equal(fresh.pathname,new URL(urls.DONJ_TEST_UPGRADE_FRESH_APP_DATABASE_URL).pathname);
    assert.notEqual(fresh.username,new URL(urls.DONJ_TEST_UPGRADE_DATABASE_URL).username);
    assert.equal(new URL(urls.DONJ_TEST_EXIT_DATABASE_URL).pathname,
      new URL(urls.DONJ_TEST_EXIT_APP_DATABASE_URL).pathname);
    // Chacune des deux copies garde les droits de sa seule installation.
    for (const service of ["UPGRADE", "CONTROL"]) {
      for (const role of ["", "APP_"]) {
        const source = new URL(urls[`DONJ_TEST_${service}_${role}DATABASE_URL`]);
        const copy = new URL(urls[`DONJ_TEST_${service}_COPY_${role}DATABASE_URL`]);
        assert.equal(source.username, copy.username);
        assert.notEqual(source.pathname, copy.pathname);
      }
      assert.equal(new URL(urls[`DONJ_TEST_${service}_COPY_DATABASE_URL`]).pathname,
        new URL(urls[`DONJ_TEST_${service}_COPY_APP_DATABASE_URL`]).pathname);
    }
    assert.equal(new URL(urls.DONJ_TEST_COMPANY_DATABASE_URL).pathname,
      new URL(urls.DONJ_TEST_COMPANY_APP_DATABASE_URL).pathname);
    const stock = new URL(urls.DONJ_TEST_DATABASE_URL);
    const control = new URL(urls.DONJ_TEST_CONTROL_DATABASE_URL);
    assert.notEqual(stock.pathname, control.pathname);
    assert.equal(stock.pathname, new URL(urls.DONJ_TEST_APP_DATABASE_URL).pathname);
    assert.equal(control.pathname, new URL(urls.DONJ_TEST_CONTROL_APP_DATABASE_URL).pathname);
    throw new Error("Échec simulé");
  }), /Échec simulé/);
  const probe = createServer();
  await new Promise((done, reject) => {
    probe.once("error", reject);
    probe.listen(port, "127.0.0.1", () => probe.close(error => error ? reject(error) : done()));
  });
});
