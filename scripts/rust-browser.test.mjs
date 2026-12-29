/**
 * Je mets la protection du lanceur à l'épreuve sans ouvrir de connexion.
 * La sonde simulée remplace uniquement le SELECT de contrôle de ces tests.
 */
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import test from "node:test";
import { checkCluster } from "./rust-browser.mjs";
import { checkReplay, verdict } from "./rust-browser-race.mjs";

/** Ces identités sans serveur ne peuvent pas provenir de la configuration du poste. */
function example() {
  const hex = size => randomBytes(size).toString("hex");
  const database = "donj_test_" + hex(12);
  const url = type => "postgresql://donj_" + type + "_" + hex(12) + ":" + hex(32) + "@127.0.0.1:41230/" + database;
  const env = {
    DONJ_TEST_DATABASE_URL: url("test"),
    DONJ_TEST_APP_DATABASE_URL: url("app"),
    DONJ_TEST_CLUSTER_MARKER: hex(24),
  };
  const owner = new URL(env.DONJ_TEST_DATABASE_URL).username;
  const proof = db => [
    env.DONJ_TEST_CLUSTER_MARKER, database, db.username, "127.0.0.1", "41230", "127.0.0.1", 18, "t", owner,
  ].join("|");
  return { env, proof };
}

test("les comptes propriétaire et application doivent chacun prouver le même cluster", () => {
  const { env, proof } = example();
  const calls = [];
  const confirmed = checkCluster(env, (db, query) => {
    calls.push(db.username);
    assert.match(query, /^SELECT /u);
    assert.ok(!query.includes(env.DONJ_TEST_CLUSTER_MARKER));
    return proof(db);
  });
  assert.deepEqual(calls, [confirmed.owner.username, confirmed.app.username]);
});

test("une adresse étrangère ou ambiguë est refusée avant la première connexion", () => {
  const { env } = example();
  const url = env.DONJ_TEST_APP_DATABASE_URL;
  let probes = 0;
  for (const invalid of [
    undefined, env.DONJ_TEST_DATABASE_URL, url.replace("127.0.0.1", "localhost"),
    url.replace("127.0.0.1", "192.0.2.1"), url.replace(":41230/", ":5432/"),
    url + "?host=127.0.0.1", url + "#fragment", url.replace(/\/donj_test_.+$/u, "/postgres"),
    example().env.DONJ_TEST_APP_DATABASE_URL,
  ]) {
    assert.throws(() => checkCluster({ ...env, DONJ_TEST_APP_DATABASE_URL: invalid }, () => { probes++; }));
  }
  assert.throws(() => checkCluster({ ...env, DONJ_TEST_CLUSTER_MARKER: undefined }, () => { probes++; }));
  assert.equal(probes, 0);
});

test("un marqueur étranger, une écoute large, une base occupée ou un autre propriétaire bloquent l'écriture", () => {
  const { env, proof } = example();
  for (const column of [0, 1, 2, 3, 4, 5, 6, 7, 8]) {
    assert.throws(() => checkCluster(env, db => {
      const row = proof(db).split("|");
      if (db.username.startsWith("donj_app_")) row[column] = "incorrect";
      return row.join("|");
    }), /ne correspond pas/u);
  }
});

/** Une réponse perdue ne peut devenir un second mouvement, y compris si
 * l'adresse finale est identique. Ce test contrôle les critères de la recette.
 */
test("un seul gagnant quelle que soit la session, un refus métier et un rejeu identique", () => {
  const winner = {
    user: "a", status: 201, pallet: "un", source: "P03", intent: { idempotencyKey: "a" },
    body: { movementId: "premier", palletCode: "un", fromLocationCode: "P03", toLocationCode: "DEPOT-RESERVE-A1-01-N1-P04" },
  };
  const loser = {
    user: "b", status: 409, intent: { idempotencyKey: "b" },
    body: { code: "LOCATION_ALREADY_OCCUPIED", message: "Occupé" },
  };
  assert.deepEqual(verdict([winner, loser]), verdict([loser, winner]));
  assert.throws(() => verdict([winner, winner]));
  assert.throws(() => verdict([loser, loser]));
  assert.throws(() => verdict([winner, { ...loser, user: winner.user }]));
  assert.throws(() => verdict([winner, { ...loser, body: { code: "AUTRE" } }]));
  assert.throws(() => verdict([winner, { ...loser, status: 503 }]));
  checkReplay(winner, { ...winner.intent }, { ...winner.body });
  assert.throws(() => checkReplay(winner, loser.intent, winner.body));
  assert.throws(() => checkReplay(winner, winner.intent, { ...winner.body, movementId: "second" }));
});
