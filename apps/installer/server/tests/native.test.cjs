/**
 * Je fabrique des serveurs strictement jetables dans des dossiers neufs.
 * Aucun accès aux données d'une installation, ni au réseau de l'entreprise.
 * L'exercice passe par le protocole du lanceur et les vrais exécutables.
 */
/* global __dirname, process, fetch */
"use strict";
const assert = require("node:assert/strict");
const { spawn } = require("node:child_process");
const { randomUUID } = require("node:crypto");
const { once } = require("node:events");
const { existsSync, cpSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } = require("node:fs");
const { createServer } = require("node:net");
const { tmpdir } = require("node:os");
const { join, resolve } = require("node:path");
const test = require("node:test");
const { environment } = require("../private.cjs");
const workspace = resolve(__dirname,"../../../..");

/** Je ne copie que les binaires locaux du cache de fabrication, les ressources
 * web compilées et les outils PostgreSQL, sans aucun stock déjà constitué. */
function fixture(t) {
  const root = mkdtempSync(join(tmpdir(),"stock-serveur-"));
  const data = join(root,"server-data");
  t.after(()=>{
    // Je ne supprime jamais un dossier dont la base serait encore active.
    if (!existsSync(join(data,"postgres-18","postmaster.pid"))) rmSync(root,{recursive:true,force:true,maxRetries:4});
  });
  const dir = join(root,"resources");
  const bin = join(workspace,"apps/desktop/.temp/stock-native-v2/release");
  mkdirSync(join(dir,"api"),{recursive:true});
  for (const name of ["stock-api.exe","stock-admin.exe"]) cpSync(join(bin,name),join(dir,"api",name));
  for (const file of ["config","server","private","gateway","database","first-run"]) {
    cpSync(join(__dirname,"..",file+".cjs"),join(root,file+".cjs"));
  }
  cpSync(join(workspace,"apps/web/dist"),join(dir,"web"),{recursive:true});
  assert.ok(existsSync(join(dir,"web/assets")), "Compiler le client web avant la recette.");
  for (const name of ["bin","share","lib"]) {
    cpSync(join(workspace,"apps/desktop/.runtime/postgresql",name),join(dir,"postgresql",name),{recursive:true});
  }
  return root;
}

/** Le premier retour doit être READY. Tous les secrets et la commande
 * d'arrêt transitent exclusivement par les tuyaux du processus. */
async function launch(root,password) {
  const child = spawn(process.execPath,["server.cjs"],{
    cwd:root,env:environment(),windowsHide:true,stdio:["pipe","pipe","pipe"],
  });
  let message = "", output = "";
  child.stderr.setEncoding("utf8").on("data",chunk=>{message+=chunk;});
  child.stdout.setEncoding("utf8").on("data",chunk=>{output+=chunk;});
  const exit = once(child,"close");
  child.stdin.write(JSON.stringify({password,pfxPassword:""})+"\n");
  const ready = await Promise.race([once(child.stdout,"data").then(()=>true),exit.then(()=>false)]);
  if (!ready) throw new Error("Démarrage refusé. " + message.trim());
  assert.equal(output,"READY\n");
  return async closeInput=>{
    if (closeInput) child.stdin.end(); else child.stdin.write("STOP\n");
    const [code] = await exit;
    assert.equal(code,0,message);
    assert.equal(message,"");
    assert.equal(output,"READY\n");
  };
}

/** Je passe par le relais, notamment pour l'identité, les deux cookies
 * d'authentification, les restrictions d'hôte et le contrôle CSRF. */
async function verify(config,password,alter) {
  const origin = config.origin;
  const page = await fetch(origin);
  assert.equal(page.status,200);
  assert.ok(page.headers.get("content-security-policy").includes("frame-ancestors 'none'"));
  const script = /src="(\/assets\/.+?\.js)"/u.exec(await page.text())[1];
  assert.equal((await fetch(origin+script)).status,200);
  for (const path of ["/server.json","/server-data/identity.dpapi","/server.pfx","/resources/api/stock-api.exe"]) {
    assert.equal((await fetch(origin+path)).status,404);
  }
  assert.equal((await fetch(origin+"/api/health",{headers:{origin:"https://site.test"}})).status,403);
  assert.equal((await fetch(origin+"/api/installation")).status,401);
  const response = await fetch(origin+"/auth/login",{
    method:"POST",headers:{origin,"content-type":"application/json","x-rackpro-login":"1"},
    body:JSON.stringify({username:config.username,password}),
  });
  assert.equal(response.status,200);
  const session = await response.json();
  const cookie = response.headers.getSetCookie().map(value=>value.split(";")[0]).join("; ");
  const headers = {origin,cookie,"x-csrf-token":session.csrfToken,"content-type":"application/json"};
  const snapshot = await (await fetch(origin+"/api/installation",{headers})).json();
  assert.equal(snapshot.companyName,alter ? config.companyName : "Nom modifié au poste");
  const stock = await (await fetch(origin+"/api/pallets?scopeMode=ALL_SITES&page=1&pageSize=10",{headers})).json();
  assert.equal(stock.total,config.edition === "trial" ? 7 : 0);
  if (config.edition === "company") {
    assert.equal(snapshot.sites.length,1);
    assert.equal(snapshot.sites[0].code,"S1");
    assert.equal(snapshot.sites[0].zones[0].name,"Réception");
    const units = await (await fetch(origin+"/api/catalogue/entries?kind=UNIT",{headers})).json();
    assert.equal(units.total,1);
    assert.equal(units.items[0].label,"pièce");
  }
  if (alter) assert.equal((await fetch(origin+"/api/installation",{method:"PUT",headers,
    body:JSON.stringify({expectedVersion:snapshot.version,companyName:"Nom modifié au poste"})})).status,200);
  assert.equal((await fetch(origin+"/api/auth/logout",{method:"POST",headers})).status,204);
  return snapshot.instanceId;
}

for (const edition of ["company","trial"]) {
  test("serveur Windows "+edition+" avec relance et conservation du stock",{skip:process.platform!=="win32"},async t=>{
    const root = fixture(t);
    const probe = createServer().listen(0,"127.0.0.1");
    await once(probe,"listening");
    const origin = "http://127.0.0.1:"+probe.address().port;
    await new Promise(resolve=>probe.close(resolve));
    const config = {version:1,edition,companyName:"Équipe de test",origin,username:"responsable.test",pfxPath:"",
      ...(edition==="company" ? {siteCode:"s1",siteName:"Dépôt",zoneCode:"r1",zoneName:"Réception",unit:"pièce"} : {})};
    writeFileSync(join(root,"server.json"),JSON.stringify(config));
    const password = "é"+randomUUID();
    let id;
    for (const first of [true,false]) {
      const stop = await launch(root,first ? password : "");
      try {
        const current = await verify(config,password,first);
        if (!first) assert.equal(current,id);
        id=current;
      } finally { await stop(!first); }
      assert.equal(existsSync(join(root,"server-data/postgres-18/postmaster.pid")),false);
      const sealed = readFileSync(join(root,"server-data/identity.dpapi"));
      assert.equal(sealed.includes(password),false);
      assert.equal(sealed.includes(id),false);
    }
    writeFileSync(join(root,"server.json"),JSON.stringify({...config,edition:edition==="trial"?"company":"trial",siteCode:"",siteName:"",zoneCode:"",zoneName:"",unit:""}));
    await assert.rejects(launch(root,password),/incompatible/u);
  });
}
