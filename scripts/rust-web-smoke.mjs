/**
 * Je teste les deux dossiers réellement fabriqués sur les bases vierges du lanceur.
 * Le frontal HTTPS de test ne sort jamais de la machine. Il ne valide pas
 * l'installation Caddy, les certificats ou le réseau d'un futur site.
 */
import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { createHash, randomBytes, randomUUID, X509Certificate } from "node:crypto";
import { once } from "node:events";
import { readFileSync, realpathSync, mkdtempSync } from "node:fs";
import { request } from "node:http";
import { createServer } from "node:https";
import { createServer as socket } from "node:net";
import { join, resolve, basename, dirname } from "node:path";
import { checkCluster } from "./rust-browser.mjs";
import { openBrowser, station } from "./rust-browser-flow.mjs";
import { manifest } from "./rust-web.mjs";
import { testEnvironment, withRustPostgres } from "./rust-postgres.mjs";

const loopback = "127.0.0.1";
const root = resolve(import.meta.dirname,"..",".temp");
const clean = testEnvironment(process.env);
const step = name => console.log(name);

/** Le certificat éphémère ne quitte pas la mémoire du processus de recette. */
function certificate() {
  const bundle = execFileSync("C:/Program Files/Git/usr/bin/openssl.exe",[
    "req","-newkey","rsa:2048","-nodes","-x509","-days","1","-subj","/CN=stock.example.test",
    "-addext","subjectAltName=DNS:stock.example.test","-keyout","-","-out","-",
  ],{env:clean,windowsHide:true,encoding:"utf8",stdio:["ignore","pipe","ignore"]});
  const cert = bundle.match(/-----BEGIN CERTIFICATE-----[\s\S]+?-----END CERTIFICATE-----/u)[0];
  const key = bundle.match(/-----BEGIN (?:RSA )?PRIVATE KEY-----[\s\S]+?-----END (?:RSA )?PRIVATE KEY-----/u)[0];
  const spki = new X509Certificate(cert).publicKey.export({format:"der",type:"spki"});
  return {cert,key,fingerprint:createHash("sha256").update(spki).digest("base64")};
}

/** Les seuls fichiers servis figurent dans le manifeste vérifié du paquet. */
function relay(directory, files, tls, port) {
  const csp = readFileSync(join(directory,"Caddyfile"),"utf8").match(/Content-Security-Policy "([^"]+)"/u)[1];
  return createServer({cert:tls.cert,key:tls.key},(req,res)=>{
    const path = new URL(req.url,"https://stock.example.test").pathname;
    res.setHeader("Content-Security-Policy",csp);
    if (/^\/(?:api|health|installation|auth)(?:\/|$)/u.test(path)) {
      const connection = request({hostname:loopback,port,path:req.url,method:req.method,
        headers:{...req.headers,"x-forwarded-proto":"https"}},upstream=>{
          res.writeHead(upstream.statusCode,upstream.headers);
          upstream.pipe(res);
        });
      connection.on("error",()=>{res.writeHead(502);res.end();});
      req.pipe(connection);
      return;
    }
    const file = path === "/" ? "web/index.html" : "web"+path;
    if (!files.has(file)) {res.writeHead(404);res.end();return;}
    res.setHeader("Content-Type",file.endsWith(".js") ? "text/javascript" : file.endsWith(".css") ? "text/css" : "text/html");
    res.end(readFileSync(join(directory,file)));
  });
}

/** Je demande les 800 pièces d’une seule palette. Le calcul doit encore
 * retrouver cette palette après son déplacement, puis réserver le vrai quai.
 */
async function orderReview(seat,work) {
  const {page}=seat;
  page.setDefaultTimeout(12000);
  step("création d’une commande à l’écran");
  await page.getByRole("button",{name:"Demandes de sortie",exact:true}).first().click();
  await page.getByText("Nouvelle demande de sortie",{exact:true}).click();
  await page.getByLabel("Destination client ou atelier").fill("Atelier témoin");
  const product=page.getByLabel("Produit demandé ligne 1",{exact:true});
  await product.locator("option").filter({hasText:"CARTON-40"}).waitFor({state:"attached"});
  await product.selectOption({label:"CARTON-40 — Carton de conditionnement (pièce)"});
  await page.getByLabel(/Quantité demandée ligne 1/u).fill("800");
  await page.getByLabel("Motif de demande").fill("Essai de réservation au quai");
  await seat.click("Confirmer la demande de sortie");
  step("calcul du départ et lecture de la palette");
  await seat.click("Calculer les palettes pour CARTON-40");
  await page.getByRole("radio",{name:/PAL-2026-000001/u}).first().check();
  const dock=page.getByLabel("Quai réservé pour PAL-2026-000001");
  await dock.selectOption({index:1});
  await page.getByLabel("Motif d'allocation").fill("Réservation contrôlée");
  step("calcul des écarts et réservation");
  const accept=page.getByRole("button",{name:"Confirmer les palettes entières allouées"});
  await accept.scrollIntoViewIfNeeded();
  await page.screenshot({path:join(work,"allocation.png")});
  const [reservation]=await Promise.all([
    page.waitForResponse(item=>item.url().endsWith("/allocate") && item.request().method()==="POST"),
    accept.click()
  ]);
  assert.equal(reservation.status(),201);
  await page.getByRole("button",{name:/Préparer PAL-2026-000001/u}).waitFor();
  step("réservation visible, aucun départ demandé");
  page.setDefaultTimeout(30000);
  return reservation.json();
}

/** La réservation provient du premier démarrage. Après réouverture,
 * je poursuis par les routes publiques du paquet avec la nouvelle session.
 * Chaque relecture contrôle un changement physique distinct de la palette.
 */
async function conclude(seat,session,order,pallet,read) {
  async function send(path,body) {
    step("Contrôle HTTP "+path);
    const [status,data]=await seat.page.evaluate(async ({path,body,csrf})=>{
      const response=await fetch("/api"+path,{method:"POST",
        headers:{"X-CSRF-Token":csrf,"Content-Type":"application/json"},
        body:JSON.stringify(body)});
      return [response.status,await response.json()];
    },{path,body:{idempotencyKey:randomUUID(),...body},csrf:session.csrfToken});
    assert.equal(status,201);
    return data;
  }
  const allocation=order.allocations[0];
  const base="/outbound-orders/"+order.id;
  const target=base+"/allocations/"+allocation.id;
  const prepared=await send(target+"/prepare",{expectedVersion:order.version});
  const mission="/pallet-exit-missions/"+prepared.missionCode;
  const scan=locationCode=>({mode:"SCAN",palletCode:pallet.code,locationCode});
  await send(mission+"/start",{expectedMissionVersion:1});
  await send(mission+"/ship-target",{expectedMissionVersion:2,palletCode:pallet.code,
    verification:scan(pallet.currentLocationCode),destinationVerification:scan(allocation.positionCode)});
  const [status,checked]=await read("/api"+base);
  assert.equal(status,200);
  assert.equal(checked.allocations[0].state,"PREPARED");
  const loaded=await send(target+"/load",{expectedVersion:checked.version,verification:scan(allocation.positionCode)});
  assert.equal(loaded.shippedCount,0);
  const proof={expectedVersion:loaded.version,idempotencyKey:randomUUID(),
    reason:"Départ de contrôle",verifications:[scan(allocation.positionCode)]};
  const departure=await send(base+"/depart",proof);
  assert.equal(departure.shippedCount,1);
  assert.equal(departure.lines[0].shippedQuantity,"800");
  assert.deepEqual(await send(base+"/depart",proof),departure);
  step("Départ de 800 pièces et rejeu identique");
  const receipt=await send("/receipts",{siteId:pallet.siteId,externalReference:"ESSAI-WEB",
    sourceSystem:"MANUAL",reason:"Contrôle de réception"});
  const dock="POS-DEPOT-RESERVE-R01";
  const created=await send("/pallets",{siteId:pallet.siteId,receiptId:receipt.id,expectedReceiptVersion:1,
    locationCode:dock,palletSupportId:pallet.palletSupportId,palletCharacteristicIds:[],
    grossWeightKg:"43",heightMm:580,items:[{productId:pallet.items[0].productId,
      quantity:"100",netWeightKg:"25",lotNumber:"ENTREE-WEB"}]});
  const [found,results]=await read("/api/pallets?siteId="+pallet.siteId+"&q="+dock);
  assert.equal(found,200);
  assert.equal(results.total,1);
  assert.equal(results.items[0].code,created.pallet.code);
  assert.equal(results.items[0].receiptId,receipt.id);
  assert.equal(results.items[0].currentLocationCode,dock);
  step("Entrée de 100 pièces et recherche au quai confirmées.");
}

/** Je ne lance que des fichiers locaux fabriqués dans un dossier de recette.
 * Le propriétaire de la base n'est fourni qu'aux outils d'initialisation.
 */
async function exercise(work, mode, browser, tls, databases) {
  const trial = mode==="trial";
  const name = "DONJ-STOCK-PRO-web-"+mode;
  let directory = join(work,name);
  let reservation;
  if (basename(work).startsWith("web-release-")) {
    const archive=directory+".zip";
    const expected=readFileSync(archive+".sha256","utf8").split(" ")[0];
    assert.equal(createHash("sha256").update(readFileSync(archive)).digest("hex"),expected);
    const copy=mkdtempSync(join(work,"review-"));
    execFileSync("tar.exe",["-xf",archive,"-C",copy],{windowsHide:true});
    directory=join(copy,name);
  }
  assert.equal(realpathSync(directory),directory);
  const sums = manifest(directory);
  assert.equal(sums,readFileSync(join(directory,"SHA256SUMS"),"utf8"));
  assert.equal(readFileSync(join(directory,"edition.txt"),"utf8").trim(),mode);
  const files = new Set(sums.trim().split("\n").map(line=>line.slice(66)));
  const { owner,app } = checkCluster(trial ? databases : {...databases,
    DONJ_TEST_DATABASE_URL:databases.DONJ_TEST_COMPANY_DATABASE_URL,
    DONJ_TEST_APP_DATABASE_URL:databases.DONJ_TEST_COMPANY_APP_DATABASE_URL
  });
  const env = {...clean,DONJ_STOCK_MODE:mode,DONJ_STOCK_INSTALLATION_ID:randomUUID()};
  const user="recette.navigateur";
  const password=randomBytes(32).toString("base64url");
  for (const command of ["init","bootstrap","populate-persistent-trial"]) {
    step(mode+" / "+command);
    const run=spawnSync(join(directory,"stock-admin.exe"),[command],{
      env:{...env,DONJ_STOCK_ADMIN_USERNAME:user,DONJ_STOCK_ADMIN_DATABASE_URL:owner.url,DONJ_STOCK_RUNTIME_ROLE:app.username},
      windowsHide:true,timeout:30_000,input:command==="bootstrap"?password+"\n":""
    });
    assert.equal(run.status,(!trial && command==="populate-persistent-trial")?1:0);
  }
  const probe = socket();
  probe.listen(0,loopback);
  await once(probe,"listening");
  const port = probe.address().port;
  const web = relay(directory,files,tls,port);
  web.listen(0,loopback);
  await once(web,"listening");
  const origin = "https://stock.example.test:"+web.address().port;
  await new Promise(resolve=>probe.close(resolve));
  const runtime = {...env,DONJ_STOCK_DATABASE_URL:app.url,DONJ_STOCK_PORT:String(port),
    DONJ_STOCK_WEB_PROFILE:"intranet",DONJ_STOCK_WEB_ORIGIN:origin};
  const api=join(directory,"stock-api.exe");
  try {
    assert.equal(spawnSync("pwsh.exe",["-NoProfile","-NonInteractive","-File",join(directory,"start.ps1"),"-Action","Verify"],
      {env:runtime,windowsHide:true,timeout:30000}).status,0);
    // Un profil Internet sans second facteur doit échouer avant de servir un client.
    assert.equal(spawnSync(api,[],{env:{...runtime,DONJ_STOCK_WEB_PROFILE:"hosted"},windowsHide:true,timeout:5000}).status,1);
    for (let turn=1;turn<=3;turn++) {
      const hosted=turn===3;
      const server=spawn(api,[],{windowsHide:true,stdio:["ignore","pipe","ignore"],
        env:hosted ? {...runtime,DONJ_STOCK_WEB_PROFILE:"hosted",DONJ_STOCK_MFA_POLICY:"all",
          DONJ_STOCK_MFA_KEY:randomBytes(32).toString("base64")} : runtime});
      let seat;
      try {
        step(mode+" / démarrage "+turn);
        const [ready] = await Promise.race([once(server.stdout,"data",{signal:AbortSignal.timeout(20000)}),once(server,"exit")]);
        assert.ok(String(ready).includes("disponible sur "+loopback+":"+port));
        seat=await station(browser,origin,step);
        const privateReads=[];
        seat.page.on("request",request=>{
          const path=new URL(request.url()).pathname;
          if (hosted && ["/api/installation","/api/health/db"].includes(path)) privateReads.push(path);
        });
        seat.page.on("response",response=>{
          const path=new URL(response.url()).pathname;
          if (response.status()>=400 && path!=="/api/auth/session") step("Diagnostic "+response.status()+" "+path);
        });
        seat.page.on("pageerror",error=>step("Erreur d'affichage "+error.name));
        const session=await seat.login(user,password,!trial || turn!==1);
        const cookies=await seat.context.cookies(origin);
        assert.equal(cookies.filter(c=>c.secure && c.httpOnly && c.sameSite==="Strict").length,2);
        // Les lectures passent dans le navigateur, sans contourner le certificat ni le frontal.
        const read = path=>seat.page.evaluate(async path=>{
          const response=await fetch(path);
          return [response.status,await response.json()];
        },path);
        if (hosted) {
          assert.equal(session.user.mfaRequired,true);
          await seat.page.getByText("Activez votre second facteur",{exact:false}).waitFor();
          // La page d'enrôlement n'interroge jamais les fonctions protégées.
          // Un appel manuel indépendant reste refusé par le serveur.
          assert.deepEqual(privateReads,[]);
          assert.equal((await read("/api/installation"))[0],403);
          step("Accès Internet limité à la mise en place du second facteur.");
          continue;
        }
        for(const endpoint of ["/health/ready","/api/health/ready"]) assert.equal((await read(endpoint))[0],200);
        const [status,installation]=await read("/installation");
        assert.equal(status,200);
        assert.equal(installation.instanceId,env.DONJ_STOCK_INSTALLATION_ID);
        const [stockStatus,stock]=await read("/api/pallets?scopeMode=ALL_SITES");
        assert.equal(stockStatus,200);
        assert.equal(stock.total,trial?7:0);
        if(trial) {
          const code="PAL-2026-000001";
          const destination="DEPOT-RESERVE-A1-01-N1-P03";
          if(turn===1) {
            await seat.prepare(code,"DEPOT-RESERVE-A1-01-N1-P01",destination);
            await seat.confirm(code,destination,2);
            reservation=await orderReview(seat,work);
          }
          assert.equal((await read("/api/pallets/"+code))[1].currentLocationCode,destination);
          if(turn===2) await conclude(seat,session,reservation,stock.items.find(row=>row.code===code),read);
        } else {
          assert.deepEqual(installation.sites,[]);
          assert.equal(installation.companyName,turn===1?null:"Entrepôt de contrôle");
          if(turn===1) {
            const status=await seat.page.evaluate(async csrf=>(await fetch("/api/installation",{
              method:"PUT",headers:{"Content-Type":"application/json","X-CSRF-Token":csrf},
              body:JSON.stringify({companyName:"Entrepôt de contrôle",expectedVersion:0})
            })).status,session.csrfToken);
            assert.equal(status,200);
          }
        }
        if(turn===2) await seat.page.screenshot({path:join(work,mode+".png")});
        await seat.logout();
      } finally {
        await seat?.context.close();
        if(server.pid && server.exitCode===null && server.signalCode===null) {
          const closed=once(server,"exit",{signal:AbortSignal.timeout(8000)});
          server.kill();
          await closed;
        }
      }
    }
  } finally {web.closeAllConnections(); await new Promise(resolve=>web.close(resolve));}
  assert.equal(manifest(directory),sums);
}

try {
  const work=realpathSync(resolve(process.argv[2]));
  assert.equal(dirname(work),realpathSync(root));
  assert.match(basename(work),/^web-(?:debug|release)-[A-Za-z0-9_-]{6}$/u);
  const tls=certificate();
  const browser=await openBrowser({testCertificate:tls.fingerprint});
  try {
    await withRustPostgres(async (urls,marker)=>{
      for(const edition of ["trial","company"]) await exercise(work,edition,browser,tls,{...urls,DONJ_TEST_CLUSTER_MARKER:marker});
    });
  }
  finally {await browser.close();}
  step("Deux éditions vérifiées, reprise, HTTPS et second facteur contrôlés sur le poste.");
} catch(error) {
  // Les chaînes saisies dans les formulaires n'apparaissent jamais dans le journal.
  console.error("Échec du contrôle web",error.name,error.code??"",error.stack?.split("\n").find(line=>line.includes("rust-web-smoke.mjs:")));
  process.exitCode=1;
}
