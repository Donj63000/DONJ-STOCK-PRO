/**
 * Je sépare le site des deux services privés. Le navigateur n'atteint
 * que les ressources web et les routes du stock. Les ports Rust et
 * PostgreSQL ne sont jamais ouverts sur une interface réseau distante.
 */
/* global setTimeout, clearTimeout */
"use strict";
const http = require("node:http");
const https = require("node:https");
const tls = require("node:tls");
const dns = require("node:dns/promises");
const { networkInterfaces } = require("node:os");
const { lstatSync, readdirSync } = require("node:fs");
const { join } = require("node:path");
const { StockError, check, regular } = require("./config.cjs");

const api = /^\/(?:api|anomalies|auth|batch-quality|catalogue|exports|external-codes|health|imports|installation|integrations|inventory|labels|outbound-orders|pallet-characteristics|pallet-exit-missions|pallets|racks|receipts|receiving-positions|scan|shipping-positions|stock-summary|storage-locations|transfer-positions|transfers|users)(?:\/|$)/u;
const mime = { js:"text/javascript; charset=utf-8",css:"text/css; charset=utf-8",png:"image/png",
  svg:"image/svg+xml",woff2:"font/woff2",webp:"image/webp",html:"text/html; charset=utf-8" };
const policy = {
  "content-security-policy":"default-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'; img-src 'self' data: blob:; style-src 'self' 'unsafe-inline'; worker-src 'self' blob:; object-src 'none'",
  "x-content-type-options":"nosniff","referrer-policy":"no-referrer","x-frame-options":"DENY",
  "permissions-policy":"camera=(self), geolocation=(), microphone=()",
};

/** Le chemin reçu ne devient jamais un nom de fichier du poste. Je ne
 * publie ni les cartes de code, ni les fichiers JSON, ni un répertoire. */
function assets(root) {
  const web = join(root,"resources","web");
  const directory = join(web,"assets");
  for (const [dir,name] of [[join(root,"resources"),"resources"], [web,"web"], [directory,"assets"]]) {
    check(lstatSync(dir,{throwIfNoEntry:false})?.isDirectory(),"Dossier "+name+" du client web manquant ou redirigé.");
  }
  const index = regular(join(web,"index.html"),1024*1024);
  const files = new Map([["/",index],["/index.html",index]]);
  let used = index.length;
  for (const entry of readdirSync(directory,{withFileTypes:true})) {
    if (!/^[\w.-]+-[\w-]{8,}\.(?:js|css|png|woff2|svg|webp)$/u.test(entry.name)) continue;
    check(entry.isFile(),"Ressource web redirigée.");
    const body = regular(join(directory,entry.name),16*1024*1024);
    used += body.length;
    check(used <= 64*1024*1024,"Le client web dépasse le volume attendu.");
    files.set("/assets/"+entry.name,body);
  }
  const app = /src="(\/assets\/[\w.-]+\.js)"/u.exec(index.toString())?.[1];
  check(app && files.has(app),"Le client web n’est pas entièrement compilé.");
  return files;
}

/** Je ne lie le réseau qu'aux adresses privées de ce poste qui correspondent
 * au DNS du certificat. Un nom inconnu ne provoque aucun repli sur 0.0.0.0. */
function addresses(records,interfaces) {
  const local = new Set(Object.values(interfaces).flat().filter(item=>item && !item.internal &&
    item.family === "IPv4" && /^(?:10\.|192\.168\.|172\.(?:1[6-9]|2\d|3[01])\.)/u.test(item.address))
    .map(item=>item.address));
  const result = [...new Set(records.map(item=>item.address).filter(address=>local.has(address)))];
  check(result.length,"Le DNS du site doit désigner une IPv4 privée de ce poste.");
  return result;
}

/** L'écoute exclusive échoue si un autre site occupe déjà ce port. */
function listen(server,address,port) {
  return new Promise((resolve,reject)=>{
    const error = () => reject(new StockError("Port web occupé ou adresse réseau indisponible."));
    server.once("error",error);
    server.listen({host:address,port,exclusive:true},()=>{
      server.off("error",error);
      resolve(server.address().port);
    });
  });
}

/** Une vraie négociation locale vérifie le PFX, sa clé, la chaîne de
 * confiance, sa durée et son nom avant le moindre accès depuis le réseau.
 * La liste de confiance explicite est réservée aux tests de certificat. */
async function validateTls(options,host,trust) {
  let probe;
  try {
    const ca = trust ?? [...tls.rootCertificates,...tls.getCACertificates("system")];
    probe = tls.createServer(options,socket=>socket.end());
    const port = await listen(probe,"127.0.0.1",0);
    await new Promise((resolve,reject)=>{
      const socket = tls.connect({host:"127.0.0.1",port,servername:host,ca,
        rejectUnauthorized:true,minVersion:"TLSv1.2"});
      socket.once("error",reject);
      socket.setTimeout(8000,()=>socket.destroy(new Error()));
      socket.once("secureConnect",()=>{
        const valid = socket.authorized && socket.getPeerX509Certificate()?.checkHost(host,{subject:"never"});
        socket.end();
        if (valid) resolve(); else reject(new Error());
      });
    });
  } catch {
    throw new StockError("PFX refusé. Vérifiez le mot de passe, le nom DNS, les dates et la chaîne de confiance Windows.");
  } finally { probe?.close(); }
}

/** Les en-têtes de confiance viennent du relais seul. Les données, cookies
 * et réponses sont transmis en flux, sans journaliser les corps ni les URL. */
function forward(req,res,config,port) {
  const headers = { host:config.authority, "x-forwarded-proto":config.secure ? "https" : "http" };
  for (const key of ["accept","authorization","content-length","content-type","cookie","origin","user-agent",
    "x-api-key","x-csrf-token","x-rackpro-login","if-none-match"]) {
    if (req.headers[key] !== undefined) headers[key] = req.headers[key];
  }
  const target = http.request({ hostname:"127.0.0.1",port,method:req.method,
    path:req.url,headers,agent:false },response=>{
    res.statusCode = response.statusCode;
    for (const [key,value] of Object.entries(response.headers)) {
      if (!["connection","transfer-encoding","keep-alive","upgrade","server"].includes(key)) res.setHeader(key,value);
    }
    res.setHeader("cache-control","no-store");
    response.on("error",()=>res.destroy());
    response.pipe(res);
  });
  target.on("error",()=>{
    if (res.headersSent) res.destroy();
    else { res.writeHead(502); res.end(); }
  });
  target.setTimeout(60000,()=>target.destroy());
  req.once("error",()=>target.destroy());
  res.once("close",()=>{ if (!res.writableEnded) target.destroy(); });
  req.pipe(target);
}

/** Je refuse une origine ou un hôte ambigus avant toute transmission, y
 * compris en local pour empêcher une page étrangère de réutiliser le poste. */
function handle(req,res,config,files,port) {
  const deny = status => { res.writeHead(status,{"cache-control":"no-store"}); res.end(); };
  for (const [name,value] of Object.entries(policy)) res.setHeader(name,value);
  if (config.secure) res.setHeader("strict-transport-security","max-age=31536000");
  if (req.headers.host !== config.authority || req.headersDistinct.host?.length !== 1) return deny(421);
  for (const key of ["origin","cookie","authorization","x-rackpro-login","x-csrf-token","x-api-key"]) {
    if (req.headersDistinct[key]?.length>1) return deny(400);
  }
  if (req.headers.origin !== undefined && req.headers.origin !== config.origin) return deny(403);
  const path = req.url.split("?")[0];
  if (!path.startsWith("/") || path.startsWith("//") || path.includes("\\") ||
      /(?:\/\.{1,2}(?:\/|$)|%2e|%2f|%5c)/iu.test(path)) return deny(400);
  if (!port) return deny(503);
  if (api.test(path)) return forward(req,res,config,port);
  if (!["HEAD","GET"].includes(req.method)) return deny(405);
  const data = files.get(path);
  if (!data) return deny(404);
  res.writeHead(200,{"content-type":mime[path === "/" ? "html" : path.split(".").at(-1)],
    "content-length":data.length,"cache-control":"no-cache"});
  res.end(req.method === "HEAD" ? undefined : data);
}

/** J'attends les requêtes en cours avant de laisser le superviseur arrêter
 * le serveur applicatif. Une connexion inactive ne peut pas bloquer la sortie. */
function closeServer(server) {
  return new Promise(resolve=>{
    if (!server.listening) return resolve();
    const timeout = setTimeout(()=>server.closeAllConnections(),20000);
    server.close(()=>{clearTimeout(timeout);resolve();});
    server.closeIdleConnections();
  });
}

async function start(root,config,password,failure) {
  const files = assets(root);
  let bind = ["127.0.0.1"], options;
  if (config.secure) {
    options = { pfx:regular(join(root,"server.pfx"),8*1024*1024),passphrase:password,
      minVersion:"TLSv1.2",handshakeTimeout:10000 };
    await validateTls(options,config.host);
    try { bind = addresses(await dns.lookup(config.host,{family:4,all:true}),networkInterfaces()); }
    catch { throw new StockError("Le nom DNS doit pointer sur une IPv4 privée de ce poste."); }
  }
  const servers = [];
  let port;
  const close = async () => { port = undefined; await Promise.all(servers.map(closeServer)); };
  try {
    for (const address of bind) {
      const relay = (req,res) => handle(req,res,config,files,port);
      const server = config.secure ? https.createServer(options,relay) : http.createServer(relay);
      server.requestTimeout = 60000;
      server.headersTimeout = 15000;
      server.keepAliveTimeout = 5000;
      await listen(server,address,config.port);
      servers.push(server);
      server.on("error",()=>failure(new StockError("Écoute web interrompue.")));
    }
    return { publish(internalPort) { port = internalPort; }, close };
  } catch (error) {
    await close();
    throw error;
  }
}
module.exports = { start, validateTls, addresses };
