/**
 * Je configure le premier site par les routes publiques du stock. Les règles
 * d'autorisation, la validation Rust et les traces sont celles d'une saisie
 * manuelle. Le relais externe reste fermé jusqu'à la fin des contrôles.
 */
"use strict";
const http = require("node:http");
const { StockError, check } = require("./config.cjs");

/** Je ne transmets les témoins d'authentification qu'au serveur privé que
 * je viens de démarrer. Aucune redirection HTTP n'est jamais suivie. */
function client(port,config) {
  let cookie,csrf;
  return function call(path,method="GET",value,expected=200) {
    return new Promise((resolve,reject) => {
      const bad = new StockError("Le serveur a refusé la configuration initiale du stock.");
      const headers = { host:config.authority,origin:config.origin,
        "x-forwarded-proto":config.secure ? "https" : "http" };
      if (value) headers["content-type"] = "application/json";
      if (cookie) {
        headers.cookie = cookie;
        headers["x-csrf-token"] = csrf;
      } else if (path === "/auth/login") headers["x-rackpro-login"] = "1";
      const req = http.request({ hostname:"127.0.0.1",port,path:"/api"+path,method,headers,agent:false },res=>{
        let response = "";
        res.on("error",()=>reject(bad));
        res.setEncoding("utf8").on("data",chunk=>{
          response += chunk;
          if (response.length>1024*1024) req.destroy(bad);
        });
        res.on("end",()=>{
          if (res.statusCode !== expected) return reject(bad);
          try {
            const result = response ? JSON.parse(response) : null;
            if (path === "/auth/login") {
              const cookies = res.headers["set-cookie"];
              if (cookies?.length !== 2 || !result.csrfToken || !result.user.roles.includes("ADMIN")) return reject(bad);
              cookie = cookies.map(item=>item.split(";")[0]).join("; ");
              csrf = result.csrfToken;
            }
            resolve(result);
          } catch { reject(bad); }
        });
      });
      req.on("error",()=>reject(bad));
      req.setTimeout(15000,()=>req.destroy(bad));
      req.end(value ? JSON.stringify(value) : undefined);
    });
  };
}

/** Je n'ajoute jamais un second site ou une seconde zone après une coupure.
 * Seul un élément strictement identique à la demande peut être repris. */
function matching(items,code,name) {
  check(Array.isArray(items) && items.length <= (code ? 1 : 0) &&
    items.every(item => item.code === code && item.name === name),
    "Site ou zone déjà renseigné différemment. Aucune donnée remplacée.");
  return items[0];
}

/** L'entreprise démarre sans stock. Un essai ne reçoit qu'un éventuel
 * changement de nom et conserve exclusivement le catalogue de sa simulation. */
async function setup(call,state,config) {
  const installation = await call("/installation");
  check(installation.instanceId === state.id,"L’identité de l’installation ne correspond pas au serveur.");
  const baseline = config.edition === "trial" ? 1 : 0;
  check(installation.version === baseline ||
    (installation.version === baseline+1 && config.companyName && installation.companyName === config.companyName),
    "L’installation a déjà été personnalisée. Vérifiez le dossier de données.");
  let site,zone,units;
  if (config.edition === "company") {
    const stock = await call("/pallets?scopeMode=ALL_SITES&page=1&pageSize=1");
    check(stock.total === 0 && stock.items.length === 0,"Du stock est déjà présent. Configuration initiale refusée.");
    site = matching(installation.sites,config.siteCode,config.siteName);
    if (site) zone = matching(site.zones,config.zoneCode,config.zoneName);
    units = await call("/catalogue/entries?kind=UNIT");
    check(units.total === units.items.length && units.items.length <= (config.unit ? 1 : 0) &&
      units.items.every(item=>item.label===config.unit),"Une autre unité existe déjà. Configuration initiale refusée.");
  }
  if (config.companyName && installation.companyName !== config.companyName) {
    const changed = await call("/installation","PUT",{companyName:config.companyName,expectedVersion:baseline});
    check(changed.companyName === config.companyName,"Nom d’entreprise non confirmé.");
  }
  if (config.siteCode && !site) {
    const response = await call("/installation/sites","POST",{code:config.siteCode,name:config.siteName},201);
    site = matching(response.sites,config.siteCode,config.siteName);
    check(site?.id,"Création du site non confirmée.");
  }
  if (config.zoneCode && !zone) {
    const response = await call("/installation/sites/"+site.id+"/zones","POST",{code:config.zoneCode,name:config.zoneName},201);
    check(matching(response.sites[0].zones,config.zoneCode,config.zoneName),"Création de la zone non confirmée.");
  }
  if (config.unit && !units.items.length) {
    const response = await call("/catalogue/entries","POST",{kind:"UNIT",label:config.unit},201);
    check(response.entry?.label === config.unit,"Création de l’unité non confirmée.");
  }
}

/** La session de démarrage est fermée même en cas d'erreur. Le navigateur
 * doit toujours fournir ses propres identifiants pour accéder au site. */
async function verify(port,state,config,password) {
  const call = client(port,config);
  const health = await call("/health/ready");
  check(health.service === "donj-stock-api" && health.status === "ok","Identité du serveur Rust non confirmée.");
  if (state.phase !== "setup") return;
  await call("/auth/login","POST",{username:config.username,password});
  try { await setup(call,state,config); }
  finally { await call("/auth/logout","POST",undefined,204); }
}
module.exports = { verify, setup };
