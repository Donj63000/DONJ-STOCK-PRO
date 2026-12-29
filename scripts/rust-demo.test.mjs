/**
 * Je vérifie les protections du lanceur sans créer de serveur et sans ouvrir
 * de fenêtre. La commande --check exerce séparément les exécutables optimisés.
 */
import assert from "node:assert/strict";
import { PassThrough } from "node:stream";
import test from "node:test";
import { stockBinaries } from "./rust-browser.mjs";
import { checkStock, consoleCommands, demoMode, trialEnvironment } from "./rust-demo.mjs";

test("aucun argument ne peut désigner une installation ou un autre exécutable", () => {
  assert.equal(demoMode([]), "interactive");
  assert.equal(demoMode(["--check"]), "http");
  assert.equal(demoMode(["--check-browser"]), "browser");
  for (const invalid of [["--company"], ["--port", "80"], ["--check", "--debug"],
    ["--database-url"], ["--host=0.0.0.0"], ["--check-browser", "--check"]]) {
    assert.throws(() => demoMode(invalid));
  }
  assert.throws(() => stockBinaries("../release"), /Profil inconnu/u);
});

test("seuls les deux comptes d'essai produits par le lanceur atteignent la préparation", () => {
  const inherited = {
    PATH: "système", DONJ_STOCK_MODE: "company", DONJ_STOCK_PORT: "3000",
    DONJ_STOCK_DATABASE_URL: "entreprise", DONJ_STOCK_ADMIN_DATABASE_URL: "installation",
    DONJ_TEST_DATABASE_URL: "ancien", DONJ_TEST_CLUSTER_MARKER: "ancien", DONJ_TEST_PG_BIN_DIR: "autre",
    PGUSER: "autre", DEBUG: "pw:api", VITE_API_BASE_URL: "externe", VITE_DESKTOP_MODE: "1",
  };
  const generated = {
    DONJ_TEST_DATABASE_URL: "essai", DONJ_TEST_APP_DATABASE_URL: "application",
    DONJ_TEST_CONTROL_DATABASE_URL: "registre", DONJ_TEST_COMPANY_DATABASE_URL: "entreprise",
  };
  assert.deepEqual(trialEnvironment(inherited, generated, "nouveau"), {
    PATH: "système", DONJ_TEST_DATABASE_URL: "essai", DONJ_TEST_APP_DATABASE_URL: "application",
    DONJ_TEST_CLUSTER_MARKER: "nouveau",
  });
  assert.equal(inherited.DONJ_TEST_DATABASE_URL, "ancien");
});

test("six codes distincts aux six positions attendues sont exigés, dans tout ordre de lecture", () => {
  const items = ["A1-01-N1-P01", "A1-01-N1-P02", "A1-01-N2-P02",
    "B1-01-N1-P04", "B1-01-N2-P04", "B1-01-N1-P03"].map((position, i) => ({
    code: "PAL-2026-00000" + (i + 1), currentLocationCode: "DEPOT-RESERVE-" + position,
  }));
  checkStock({ items: items.toReversed(), total: 6 });
  assert.throws(() => checkStock({ items, total: 7 }));
  assert.throws(() => checkStock({ items: items.slice(1), total: 6 }));
  assert.throws(() => checkStock({ items: items.with(0, items[1]), total: 6 }));
  assert.throws(() => checkStock({ items: items.with(0, { ...items[0], currentLocationCode: null }), total: 6 }));
});

test("Entrée demande une reconnexion, Q arrête la démonstration sans accepter d'autre action", async () => {
  const input = new PassThrough();
  const output = new PassThrough();
  let count = 0;
  const pending = consoleCommands(new AbortController(), () => { count++; }, input, output);
  input.end("autre\n\nQ\n\n");
  await pending;
  assert.equal(count, 1);
  assert.match(output.read().toString(), /Q puis Entrée/u);
});

test("fermer le navigateur libère immédiatement la console sans attendre une touche", { timeout: 2000 }, async () => {
  const controller = new AbortController();
  const input = new PassThrough();
  const pending = consoleCommands(controller, () => assert.fail(), input, new PassThrough());
  controller.abort("window");
  await pending;
  assert.equal(input.isPaused(), true);
});
