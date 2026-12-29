/**
 * Point d'entrée de l'édition serveur Windows. L'assistant .NET garde
 * les mots de passe dans son coffre et ouvre ce canal privé une fois.
 * READY n'est émis qu'après vérification du serveur et des données.
 */
/* global process, __dirname */
"use strict";
const { join } = require("node:path");
const { StockError, check, load, credentials } = require("./config.cjs");
const { identity, save } = require("./private.cjs");
const database = require("./database.cjs");
const gateway = require("./gateway.cjs");
const { verify } = require("./first-run.cjs");

/** Le superviseur peut demander STOP ou fermer le tuyau. Même pendant une
 * préparation longue, aucune autre commande ni secret n'est accepté. */
function control(input) {
  let first = true, buffer = "", done = false, fault;
  let provide,finish;
  const initial = new Promise(resolve=>{provide=resolve;});
  const stopped = new Promise(resolve=>{finish=resolve;});
  function stop(error) {
    if (done) return;
    done = true;
    fault = error;
    buffer = "";
    provide(undefined);
    finish();
    // Sous Windows une simple pause conserve le tuyau ouvert, ce qui
    // laisserait Node en vie même après la fermeture complète de la base.
    input.destroy();
  }
  input.setEncoding("utf8").on("data",chunk=>{
    if (done) return;
    buffer += chunk;
    while (buffer.includes("\n") && !done) {
      const index = buffer.indexOf("\n");
      const line = buffer.slice(0,index).replace(/\r$/u,"");
      buffer = buffer.slice(index+1);
      if (first && line.length <= 16384) {
        first = false;
        try { provide(JSON.parse(line)); }
        catch { stop(new StockError("Le premier message du lanceur est invalide.")); }
      } else if (line === "STOP") stop();
      else stop(new StockError("Commande inattendue du lanceur."));
    }
    if (buffer.length > 16384) stop(new StockError("Message du lanceur trop long."));
  });
  input.on("end",()=>stop());
  input.on("close",()=>stop());
  input.on("error",()=>stop(new StockError("Canal du lanceur interrompu.")));
  return { initial,stopped,stop,get done(){return done;},get fault(){return fault;} };
}

/** L'identité durable, les rôles et le schéma doivent être cohérents dès
 * l'ouverture. Une reprise ne réécrit jamais les choix de l'entreprise. */
async function main() {
  const supervisor = control(process.stdin);
  process.once("SIGINT",()=>supervisor.stop());
  process.once("SIGTERM",()=>supervisor.stop());
  process.stdout.on("error",()=>supervisor.stop());
  const lifecycle = {};
  let web;
  try {
    const data = await supervisor.initial;
    if (supervisor.done) {
      if (supervisor.fault) throw supervisor.fault;
      return;
    }
    check(process.platform === "win32" && Number(process.versions.node.split(".")[0]) === 22,
      "Le serveur nécessite le moteur Node.js 22 Windows du paquet.");
    const config = load(__dirname);
    const secrets = credentials(data,config.secure);
    web = await gateway.start(__dirname,config,secrets.pfxPassword,supervisor.stop);
    secrets.pfxPassword = "";
    if (!supervisor.done) {
      const directory = join(__dirname,"server-data");
      const state = await identity(directory,config,secrets.password);
      const port = await database.open(__dirname,directory,config,state,secrets.password,supervisor.stop,lifecycle);
      await verify(port,state,config,secrets.password);
      secrets.password = "";
      if (state.phase !== "ready") {
        state.phase = "ready";
        await save(directory,state);
      }
      if (!supervisor.done) {
        web.publish(port);
        process.stdout.write("READY\n");
        await supervisor.stopped;
      }
    }
    if (supervisor.fault) throw supervisor.fault;
  } finally {
    supervisor.stop();
    // Je laisse d'abord les requêtes atteindre leur réponse. L'arrêt de la
    // base vient en dernier, même si le serveur web a déjà disparu.
    try { await web?.close(); }
    finally { await lifecycle.close?.(); }
  }
}

if (require.main === module) {
  main().catch(error=>{
    process.stderr.write((error instanceof StockError ? error.message : "Le serveur n’a pas pu démarrer ou s’arrêter correctement.")+"\n");
    process.exitCode = 1;
  });
}
module.exports = {control};
