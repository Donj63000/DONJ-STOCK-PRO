/**
 * Je refuse les configurations incomplètes avant de toucher au stock.
 * Les noms et les limites sont ceux de l'API Rust. Une adresse locale de test
 * ne peut pas se transformer en accès HTTP depuis le réseau de l'entreprise.
 */
/* global Buffer, TextDecoder */
"use strict";
const { createHash } = require("node:crypto");
const { lstatSync, readFileSync } = require("node:fs");
const { join } = require("node:path");

/** Seuls les messages préparés par l'hôte sont communiqués au superviseur.
 * Les détails des erreurs natives peuvent contenir des chemins ou des secrets. */
class StockError extends Error {}
function check(ok, message) {
  if (!ok) throw new StockError(message);
}

/** Je ne lis ni lien, ni jonction, ni gros fichier inattendu. */
function regular(path, max) {
  const stat = lstatSync(path, { throwIfNoEntry: false });
  check(stat?.isFile() && stat.nlink === 1 && stat.size <= max, "Fichier du serveur absent, redirigé ou invalide.");
  return readFileSync(path);
}

/** Une faute de frappe dans le nom d'un champ ne doit jamais changer le mode. */
function fields(input, allowed) {
  check(input && typeof input === "object" && !Array.isArray(input) &&
    Object.keys(input).every(key => allowed.includes(key)), "Structure de configuration du serveur invalide.");
}
function valid(value) {
  return typeof value === "string" && value.isWellFormed() && !/\p{Cc}/u.test(value);
}

/** Un code de travée ou de zone fait partie des adresses physiques.
 * J'applique les bornes du serveur sans corriger silencieusement une faute. */
function label(raw, maximum) {
  const value = raw === undefined ? "" : raw;
  check(valid(value) && value.length <= maximum && value.trim() === value, "Libellé initial invalide.");
  return value;
}
function code(raw) {
  const value = label(raw,20);
  check(/^[A-Za-z0-9]*$/u.test(value), "Code de site ou de zone invalide.");
  return value.toUpperCase();
}

/** Une URL implicite, un chemin ou un port par défaut ambigu est refusé.
 * Le profil intranet exige un nom DNS, puis un certificat pour ce nom. */
function configuration(input) {
  fields(input, ["version","edition","origin","username","pfxPath","companyName","siteCode","siteName","zoneCode","zoneName","unit"]);
  check(input.version === 1 && ["trial","company"].includes(input.edition), "Édition ou version du serveur inconnue.");
  check(valid(input.username) && /^[a-z0-9._-]{3,64}$/u.test(input.username), "Identifiant administrateur invalide.");
  const match = valid(input.origin) && /^(http|https):\/\/([a-z0-9.-]+):([1-9]\d{3,4})$/u.exec(input.origin);
  check(match && Number(match[3]) >= 1024 && Number(match[3]) <= 65535, "Origine web ou port invalide.");
  const host = match[2], port = Number(match[3]), secure = match[1] === "https";
  if (secure) {
    check(host.length <= 253 && host.includes(".") && /[a-z]/u.test(host.split(".").at(-1)) &&
      host.split(".").every(part => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/u.test(part)) &&
      input.pfxPath === "server.pfx", "Le réseau exige un nom DNS valide et le certificat server.pfx.");
  } else {
    check(host === "127.0.0.1" && input.pfxPath === "", "HTTP est réservé au test sur 127.0.0.1.");
  }
  const plan = {
    username: input.username, edition: input.edition, companyName: label(input.companyName,160),
    siteCode: code(input.siteCode), siteName: label(input.siteName,160),
    zoneCode: code(input.zoneCode), zoneName: label(input.zoneName,160), unit: label(input.unit,64),
  };
  check(!!plan.siteCode === !!plan.siteName && !!plan.zoneCode === !!plan.zoneName &&
    (!plan.zoneCode || plan.siteCode), "Site ou zone incomplet.");
  check(input.edition === "company" || !(plan.siteCode || plan.zoneCode || plan.unit),
    "L’essai ne reçoit que le nom de l’entreprise.");
  return { ...plan, host, port, secure, origin:input.origin, authority:host + ":" + port,
    planHash:createHash("sha256").update(JSON.stringify(plan)).digest("hex") };
}

/** Aucune donnée fournie par le superviseur ne sera placée dans les arguments.
 * Le mot de passe vide ne sera accepté que pour une installation déjà prête. */
function credentials(input, secure) {
  fields(input,["password","pfxPassword"]);
  check(valid(input.password) && (input.password === "" ||
    (input.password.trim() === input.password && [...input.password].length >= 14 &&
      Buffer.byteLength(input.password,"utf8") <= 256)), "Le mot de passe initial doit comporter au moins 14 caractères et au plus 256 octets.");
  check(valid(input.pfxPassword) && (secure ? input.pfxPassword.length > 0 : input.pfxPassword === ""),
    "Mot de passe du certificat absent ou inattendu.");
  return input;
}

/** Je lis le fichier local de l'assistant, jamais un fichier de profil hérité. */
function load(root) {
  try {
    return configuration(JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(regular(join(root,"server.json"),16*1024))));
  } catch (error) {
    if (error instanceof StockError) throw error;
    throw new StockError("Le fichier server.json ne peut pas être lu.");
  }
}
module.exports = { StockError, check, regular, configuration, credentials, load };
