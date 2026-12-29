/**
 * Je mets deux sessions indépendantes en concurrence pour P04. Je laisse
 * PostgreSQL choisir le gagnant et coupe uniquement son retour réseau, après
 * la réponse réelle du serveur. Le second clic doit reprendre la même demande.
 */
import { randomBytes } from "node:crypto";
import { isDeepStrictEqual } from "node:util";

const target = "DEPOT-RESERVE-A1-01-N1-P04";
const driver = "recette.cariste";

/** Une assertion n'inclut ni mot de passe, ni jeton d'invitation ou de session. */
function check(condition) {
  if (!condition) throw new Error("Résultat de concurrence inattendu.");
}

/** Seules les API d'invitation et d'activation préparent le second compte.
 * La nouvelle connexion utilise son propre formulaire et ses propres cookies.
 */
export async function activateDriver(admin, second, session, password, step) {
  step("invitation du second cariste");
  const origin = admin.origin;
  const invited = await admin.context.request.post(origin + "/api/users/invitations", {
    headers: { origin, "x-csrf-token": session.csrfToken }, maxRedirects: 0,
    data: { username: driver, displayName: "Cariste de recette", roles: ["FORKLIFT_DRIVER"],
      password, reason: "Essai de confirmation simultanée" },
  });
  check(invited.status() === 201);
  const invitation = await invited.json();
  check(invitation.userId !== session.user.id && invitation.purpose === "INVITE");
  step("activation du second compte");
  const newPassword = randomBytes(32).toString("base64url");
  const accepted = await second.context.request.post(origin + "/api/users/accept-access", {
    headers: { origin, "x-rackpro-login": "1" }, maxRedirects: 0,
    data: { token: invitation.token, newPassword },
  });
  check(accepted.status() === 201);
  const login = await second.login(driver, newPassword);
  check(login.user.id === invitation.userId && isDeepStrictEqual(login.user.roles, ["FORKLIFT_DRIVER"]));
  return driver;
}

/** J'attends les deux clics avant de libérer leurs deux requêtes. Le serveur
 * reçoit les en-têtes et le corps du navigateur sans modification ni relance.
 */
async function simultaneous(desks) {
  const gate = Promise.withResolvers();
  const reports = desks.map(() => Promise.withResolvers());
  let arrived = 0;
  await Promise.all(desks.map(async (desk, index) => {
    const url = desk.station.origin + "/api/pallets/" + desk.pallet + "/move";
    await desk.station.page.route(url, async route => {
      try {
        const request = route.request();
        const intent = request.postDataJSON();
        check(request.method() === "POST" && await request.headerValue("origin") === desk.station.origin);
        check(await request.headerValue("x-csrf-token") && intent.idempotencyKey);
        check(intent.expectedSourceLocationCode === desk.source && intent.expectedVersion === desk.version);
        check(intent.toLocationCode === target);
        if (++arrived === 2) gate.resolve(true);
        check(await gate.promise);
        const response = await route.fetch({ timeout: 6000, maxRedirects: 0, maxRetries: 0 });
        const status = response.status();
        const body = await response.json();
        check(response.headers()["x-request-id"]);
        if (status === 201) {
          // La requête est déjà terminée côté serveur. Seul l'écran ignore sa réussite.
          await route.abort("connectionreset");
        } else {
          // Je transmets exactement le refus émis par Rust, sans fabriquer de message.
          await route.fulfill({ response });
        }
        reports[index].resolve({ ...desk, intent, status, body });
      } catch {
        gate.resolve(false);
        await route.abort().catch(() => undefined);
        reports[index].reject(new Error("Confirmation non vérifiable."));
      }
    }, { times: 1 });
  }));
  let timer;
  try {
    const timeout = new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error("Deux confirmations attendues.")), 9000);
    });
    const [results] = await Promise.race([Promise.all([
      Promise.all(reports.map(item => item.promise)),
      Promise.all(desks.map(desk => desk.station.click("Confirmer le mouvement"))),
    ]), timeout]);
    return results;
  } finally {
    gate.resolve(false);
    clearTimeout(timer);
  }
}

/** Deux succès, deux refus ou une erreur technique ne prouvent aucun arbitrage. */
export function verdict(results) {
  const winner = results.find(item => item.status === 201);
  const loser = results.find(item => item.status === 409);
  check(results.length === 2 && winner && loser && winner.user !== loser.user);
  check(winner.intent.idempotencyKey !== loser.intent.idempotencyKey);
  check(winner.body.movementId && winner.body.palletCode === winner.pallet);
  check(winner.body.fromLocationCode === winner.source && winner.body.toLocationCode === target);
  check(loser.body.code === "LOCATION_ALREADY_OCCUPIED" && loser.body.message);
  return { winner, loser };
}

/** Je compare aussi les identifiants du mouvement et de l'intention. Deux
 * réponses concernant la même adresse ne suffisent pas à prouver un rejeu.
 */
export function checkReplay(winner, intent, body) {
  check(isDeepStrictEqual(intent, winner.intent) && isDeepStrictEqual(body, winner.body));
}

/** Je vérifie les deux messages sur les vrais écrans, puis les données durables
 * de chaque palette avant et après le deuxième clic du gagnant.
 */
export async function race(desks, checkRace, step) {
  await Promise.all(desks.map(desk => desk.station.prepare(desk.pallet, desk.source, target)));
  step("deux confirmations simultanées vers P04");
  const reports = await simultaneous(desks);
  step("arbitrage des deux réponses HTTP " + reports.map(item => item.status).join(" et "));
  const { winner, loser } = verdict(reports);
  step("contrôle du mouvement et de la trace avant le rejeu");
  checkRace(winner, loser);
  step("refus métier visible sur le poste perdant");
  await loser.station.page.getByRole("alert").filter({ hasText: loser.body.message }).waitFor();
  check(await loser.station.page.getByRole("button", { name: "Confirmer le mouvement" }).isDisabled());
  step("incertitude visible sur le poste gagnant");
  await winner.station.page.getByRole("alert").filter({ hasText: "Résultat serveur non confirmé" }).waitFor();
  step("rejeu explicite de la même intention après une réponse perdue");
  await winner.station.page.getByText("Si aucune preuve n’est disponible").click();
  const replay = await winner.station.confirm(winner.pallet, target, winner.version + 1, true);
  step("identité du mouvement et de la demande après le rejeu");
  checkReplay(winner, replay.request().postDataJSON(), await replay.json());
  step("unicité du mouvement et de sa trace après le rejeu");
  checkRace(winner, loser);
}
