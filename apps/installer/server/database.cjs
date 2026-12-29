/**
 * Je démarre le PostgreSQL 18 embarqué uniquement sur la boucle locale.
 * Le rôle propriétaire prépare une base neuve. Le serveur Rust n'obtient
 * que le rôle d'exploitation. Les lancements suivants vérifient l'identité.
 */
/* global __dirname, setTimeout, clearTimeout */
"use strict";
const { spawn } = require("node:child_process");
const { randomUUID } = require("node:crypto");
const { lstatSync, realpathSync, writeFileSync, unlinkSync } = require("node:fs");
const { createServer } = require("node:net");
const { join, relative } = require("node:path");
const { StockError, check, regular } = require("./config.cjs");
const { environment, run, save } = require("./private.cjs");

const owner = "stock_local_owner", user = "stock_local_app", database = "stock_local";
const host = "127.0.0.1";

/** Le système choisit les deux ports internes. Je n'utilise jamais le port
 * public du site, même sur une machine où il serait disponible localement. */
async function freePort(excluded) {
  for (let attempt=0;attempt<5;attempt++) {
    const server = createServer();
    const port = await new Promise((resolve,reject) => {
      server.once("error",reject);
      server.listen(0,host,() => {
        const chosen = server.address().port;
        server.close(() => resolve(chosen));
      });
    });
    if (port !== excluded) return port;
  }
  throw new StockError("Port local du serveur indisponible.");
}

/** Les marqueurs appartiennent à la base installée, jamais à une base de
 * développement découverte par une variable d'environnement ou le PATH. */
async function initialize(paths, state) {
  const { directory, cluster, tool } = paths;
  const marker = join(cluster,"stock.instance");
  if (state.phase === "new") {
    check(!lstatSync(cluster,{throwIfNoEntry:false}), "Création PostgreSQL interrompue. Conservez le dossier pour vérification.");
    const passwordFile = join(directory,randomUUID()+".tmp");
    writeFileSync(passwordFile,state.owner + "\n",{flag:"wx",mode:0o600});
    try {
      await run(tool("initdb"), ["-D",cluster,"--username="+owner,"--pwfile="+passwordFile,
        "--encoding=UTF8","--no-locale","--auth-host=scram-sha-256","--auth-local=scram-sha-256",
        "--data-checksums","--no-instructions"],"Création du cluster PostgreSQL 18 impossible.",{timeout:150000});
    } finally { unlinkSync(passwordFile); }
    writeFileSync(marker,state.id,{flag:"wx",flush:true});
    state.phase = "setup";
    await save(directory,state);
  }
  check(lstatSync(cluster,{throwIfNoEntry:false})?.isDirectory() &&
    regular(marker,80).toString() === state.id && regular(join(cluster,"PG_VERSION"),16).toString().trim() === "18",
    "Le cluster PostgreSQL ne correspond pas à cette installation.");
}

/** Je ne signale jamais l'arrêt d'un serveur préexistant ou d'un autre
 * dossier. Le PID, le chemin du cluster et le port doivent tous coïncider. */
function running(paths) {
  const lines = regular(join(paths.cluster,"postmaster.pid"),4096).toString().split(/\r?\n/u);
  check(/^[1-9]\d*$/u.test(lines[0]) && Number(lines[3]) === paths.pgPort &&
    !relative(realpathSync.native(paths.cluster),realpathSync.native(lines[1])),
    "Identité du processus PostgreSQL incertaine.");
  return lines[0];
}

/** Ces accès sont limités à la préparation d'une base créée ici. L'application
 * réutilise ensuite les migrations et le compte initial gérés par stock-admin. */
async function prepare(paths, state, config, password) {
  const { pgPort, tool, admin } = paths;
  const env = { ...environment(), PGPASSWORD:state.owner, PGCONNECT_TIMEOUT:"8" };
  const args = ["--host="+host,"--port="+pgPort,"--username="+owner,"--no-password"];
  const query = (name,input) => run(tool("psql"), [...args,"-X","--set=ON_ERROR_STOP=1",
    "--tuples-only","--no-align","--dbname="+name,"--file=-"],"Préparation PostgreSQL refusée.",{ env,input,output:true });
  const result = await query("postgres","SELECT 1 FROM pg_database WHERE datname='"+database+"';");
  check(result === "1" || result === "", "La base du serveur est ambiguë.");
  if (!result) {
    // Seule la chaîne base64url générée et validée localement entre dans
    // cette instruction transmise par un tuyau privé, jamais comme argument.
    await query("postgres","DO $$ BEGIN IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname='"+user+"') THEN "+
      "CREATE ROLE "+user+" LOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION PASSWORD '"+state.app+"'; END IF; END $$;");
    await run(tool("createdb"),[...args,"--owner="+owner,"--encoding=UTF8",database],"Création de la base de stock impossible.",{env});
  }
  const maintenance = { ...paths.common, DONJ_STOCK_RUNTIME_ROLE:user,
    DONJ_STOCK_ADMIN_DATABASE_URL:connect(owner,state.owner,pgPort) };
  await run(admin,["init"],"Schéma PostgreSQL incompatible ou initialisation refusée.",{env:maintenance});
  const account = await query(database,"SELECT username FROM public.accounts LIMIT 2;");
  check(!account || account === config.username,"Le compte initial ne correspond pas à cette installation.");
  if (!account) {
    await run(admin,["bootstrap"],"Création de l’administrateur refusée par le serveur Rust.",
      {env:{...maintenance,DONJ_STOCK_ADMIN_USERNAME:config.username},input:password});
  }
  if (config.edition === "trial") {
    await run(admin,["populate-persistent-trial"],"Préparation des palettes de démonstration impossible.",{env:maintenance});
  }
}

function connect(role,secret,port) {
  return "postgresql://" + role + ":" + encodeURIComponent(secret) + "@" + host + ":" + port + "/" + database;
}

/** Le serveur HTTP signale lui-même la réussite de son écoute. Un autre
 * processus qui aurait pris le port ne doit jamais recevoir le mot de passe. */
async function startApi(paths, config, state, failure) {
  const port = await freePort(config.port);
  const web = config.secure
    ? { DONJ_STOCK_WEB_PROFILE:"intranet",DONJ_STOCK_WEB_ORIGIN:config.origin }
    : { DONJ_STOCK_WEB_PORT:String(config.port) };
  const child = spawn(paths.api,[],{
    windowsHide:true, cwd:__dirname, stdio:["ignore","pipe","ignore"],
    env:{ ...paths.runtime,...web,DONJ_STOCK_PORT:String(port),DONJ_STOCK_MFA_KEY:state.mfa },
  });
  const exited = new Promise(resolve => child.once("close",resolve));
  let closing = false;
  paths.stopApi = async () => {
    closing = true;
    if (child.exitCode === null && child.signalCode === null) child.kill();
    await exited;
  };
  await new Promise((resolve,reject) => {
    let line = "", ready = false;
    const problem = new StockError("Le serveur Rust du stock a interrompu son démarrage.");
    const timer = setTimeout(()=>reject(problem),60000);
    child.once("error",()=>{clearTimeout(timer);reject(problem);});
    child.once("close",()=>{
      clearTimeout(timer);
      if (!ready) reject(problem);
      else if (!closing) failure(new StockError("Le serveur Rust du stock s’est arrêté."));
    });
    child.stdout.setEncoding("utf8").on("data",chunk=>{
      if (ready) return;
      line += chunk;
      if (line.length>1024) return reject(problem);
      if (!line.includes("\n")) return;
      clearTimeout(timer);
      if (!line.startsWith("donj-stock-api ") || !line.trim().endsWith(" disponible sur "+host+":"+port)) return reject(problem);
      ready = true;
      resolve();
    });
  });
  return port;
}

/** En cas de refus je referme seulement les processus dont cet appel a
 * prouvé la propriété. Une base existante ne reçoit aucune nouvelle donnée. */
async function open(root, directory, config, state, password, failure, lifecycle) {
  const resources = join(root,"resources");
  const paths = {
    directory, cluster:join(directory,"postgres-18"),
    common:{...environment(),DONJ_STOCK_INSTALLATION_ID:state.id,DONJ_STOCK_MODE:state.edition},
    tool:name=>join(resources,"postgresql","bin",name+".exe"),
    api:join(resources,"api","stock-api.exe"), admin:join(resources,"api","stock-admin.exe"),
  };
  for (const dir of [resources,join(resources,"postgresql"),join(resources,"postgresql","bin"),join(resources,"api")]) {
    check(lstatSync(dir,{throwIfNoEntry:false})?.isDirectory(),"Ressources du serveur manquantes ou redirigées.");
  }
  for (const exe of [paths.api,paths.admin,...["initdb","psql","createdb","pg_ctl","postgres"].map(paths.tool)]) {
    check(lstatSync(exe,{throwIfNoEntry:false})?.isFile(),"Exécutable du serveur manquant ou redirigé.");
  }
  await initialize(paths,state);
  paths.pgPort = await freePort(config.port);
  const pg = paths.tool("pg_ctl");
  // L'option -h limite explicitement toutes les connexions au poste.
  await run(pg,["start","-D",paths.cluster,"-l",join(directory,"postgresql.log"),"-w","-t","60","-o",
    "-p "+paths.pgPort+" -h "+host+" -c log_min_error_statement=panic -c password_encryption=scram-sha-256"],
    "Démarrage PostgreSQL refusé. Vérifiez que le stock est arrêté.");
  const pid = running(paths);
  lifecycle.close = async () => {
    try { await paths.stopApi?.(); } finally {
      check(running(paths)===pid,"Le processus PostgreSQL a changé. Arrêt refusé.");
      await run(pg,["stop","-D",paths.cluster,"-m","fast","-w","-t","60"],"Arrêt PostgreSQL non confirmé.");
    }
  };
  paths.runtime = { ...paths.common,DONJ_STOCK_DATABASE_URL:connect(user,state.app,paths.pgPort) };
  if (state.phase === "setup") await prepare(paths,state,config,password);
  await run(paths.admin,["verify"],"Vérification de la base de stock refusée.",{env:paths.runtime});
  return startApi(paths,config,state,failure);
}

module.exports = { open };
