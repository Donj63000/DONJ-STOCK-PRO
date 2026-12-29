/**
 * Je contrôle les refus avant initialisation, les interruptions du superviseur,
 * le filtrage des interfaces et la vérification d'un PFX en mémoire. Seul
 * le serveur éphémère 127.0.0.1 est contacté par le contrôle de certificat.
 */
/* global process */
"use strict";
const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const { randomUUID } = require("node:crypto");
const { PassThrough } = require("node:stream");
const test = require("node:test");
const { configuration, credentials } = require("../config.cjs");
const { control } = require("../server.cjs");
const { addresses, validateTls } = require("../gateway.cjs");
const { setup } = require("../first-run.cjs");
const { environment } = require("../private.cjs");

const local = {version:1,edition:"company",origin:"http://127.0.0.1:4173",username:"test.admin",pfxPath:""};
const lan = {...local,origin:"https://stock.example.test:8443",pfxPath:"server.pfx"};

test("HTTP reste local, le réseau exige HTTPS, un DNS et un PFX",()=>{
  assert.equal(configuration(local).secure,false);
  assert.equal(configuration(lan).secure,true);
  for (const change of [{origin:"http://0.0.0.0:4173"},{origin:"http://stock.example.test:8443"},
    {origin:"https://127.0.0.1:8443"},{origin:"https://stock.test:8443/"},
    {origin:"https://stock.test:00443"},{origin:"https://stock.test:65536"},
    {origin:"https://*.test:8443"},{origin:"https://a@stock.test:8443"},
    {pfxPath:"../archive.pfx"},{pfxPath:""},{version:2},{username:"Aucun"},{port:3000}]) {
    assert.throws(()=>configuration({...lan,...change}));
  }
  const interfaces = {Carte:[{family:"IPv4",address:"192.168.10.2"},{family:"IPv4",address:"203.0.113.1"}]};
  const records = ["192.168.10.3","203.0.113.1","127.0.0.1"].map(address=>({address}));
  assert.throws(()=>addresses(records,interfaces));
  assert.deepEqual(addresses([...records,{address:"192.168.10.2"}],interfaces),["192.168.10.2"]);
});

test("les contraintes du compte initial et des libellés concordent avec Rust",()=>{
  assert.equal(configuration({...local,siteCode:"s1",siteName:"Dépôt"}).siteCode,"S1");
  for (const change of [{siteCode:"A1"},{zoneCode:"A",zoneName:"Zone"},{unit:"\n"},{edition:"trial",unit:"pièce"},
    {username:"ab"},{companyName:"a".repeat(161)},{unit:"😀".repeat(33)}]) {
    assert.throws(()=>configuration({...local,...change}));
  }
  for (const password of ["a".repeat(13),"é".repeat(129),"x".repeat(14)+"\n"," "+"x".repeat(15)]) {
    assert.throws(()=>credentials({password,pfxPassword:""},false));
  }
  const valid = {password:"😀".repeat(14),pfxPassword:"certificat"};
  assert.equal(credentials(valid,true),valid);
  assert.throws(()=>credentials({password:valid.password,pfxPassword:""},true));
});

test("l'assistant peut fermer son entrée, scinder la première ligne ou transmettre STOP",async()=>{
  for (const how of ["STOP\n","", "ERREUR\n"]) {
    const input = new PassThrough();
    const supervisor = control(input);
    input.write('{"pass');
    input.write('word":"essai"}\r\n');
    assert.equal((await supervisor.initial).password,"essai");
    input.end(how);
    await supervisor.stopped;
    assert.equal(Boolean(supervisor.fault),how.startsWith("ERREUR"));
  }
});

test("les informations déjà confirmées sont reprises sans doublon et le stock existant reste protégé",async()=>{
  const config = configuration({...local,siteCode:"D",siteName:"Dépôt",zoneCode:"Z",zoneName:"Libellé",unit:"kg"});
  const state = {id:randomUUID()};
  const site = {id:randomUUID(),code:"D",name:"Dépôt",zones:[{code:"Z",name:"Libellé"}]};
  const data = {instanceId:state.id,version:0,sites:[site]};
  const stock = {total:0,items:[]};
  const get = async (path,method) => {
    assert.equal(method,undefined);
    if (path === "/installation") return data;
    if (path.startsWith("/pallets?")) return stock;
    return {total:1,items:[{label:"kg"}]};
  };
  await setup(get,state,config);
  stock.total=1;
  await assert.rejects(setup(get,state,config),/stock est déjà/u);
  stock.total=0;
  site.name="Autre";
  await assert.rejects(setup(get,state,config),/différemment/u);
});

/** Le certificat de test n'est jamais installé parmi les autorités du PC.
 * La liste de confiance éphémère ne concerne que cette négociation. */
test("le PFX doit être lisible, reconnu et valide pour le DNS prévu",async()=>{
  const tool = process.platform === "win32" ? "C:/Program Files/Git/usr/bin/openssl.exe" : "openssl";
  const run = (args,input) => execFileSync(tool,args,{env:environment(),windowsHide:true,
    stdio:["pipe","pipe","ignore"],input});
  const pem = run(["req","-newkey","rsa:2048","-nodes","-x509","-days","1","-subj","/CN=stock.example.test",
    "-addext","subjectAltName=DNS:stock.example.test","-keyout","-","-out","-"]);
  const cert = pem.toString().match(/-----BEGIN CERTIFICATE-----[\s\S]+?-----END CERTIFICATE-----/u)[0];
  const pfx = run(["pkcs12","-export","-passout","pass:recette"],pem);
  const options = {pfx,passphrase:"recette",minVersion:"TLSv1.2"};
  await validateTls(options,"stock.example.test",[cert]);
  await assert.rejects(validateTls(options,"autre.example.test",[cert]),/PFX refusé/u);
  await assert.rejects(validateTls(options,"stock.example.test",[]),/PFX refusé/u);
  await assert.rejects(validateTls({...options,passphrase:"incorrect"},"stock.example.test",[cert]),/PFX refusé/u);
});
