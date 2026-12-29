/**
 * Je conserve l'identité et les secrets du serveur dans le profil Windows
 * choisi. Le dossier est privé dès sa création. Les secrets sont chiffrés
 * par DPAPI et ne se retrouvent ni dans les arguments ni dans les journaux.
 */
/* global __dirname, process, Buffer */
"use strict";
const { spawn } = require("node:child_process");
const { randomBytes, randomUUID } = require("node:crypto");
const { existsSync, lstatSync, renameSync, writeFileSync } = require("node:fs");
const { join } = require("node:path");
const { StockError, check, regular } = require("./config.cjs");

/** Les exécutables enfants reçoivent uniquement les paramètres nécessaires.
 * Une connexion, une clé ou une extension du poste ne peut pas se substituer
 * à la base locale que je viens de contrôler. */
function environment() {
  const clean = {};
  for (const name of ["SystemRoot","SystemDrive","WINDIR","TEMP","TMP","USERPROFILE","APPDATA","LOCALAPPDATA","COMSPEC"]) {
    if (process.env[name]) clean[name] = process.env[name];
  }
  clean.PATH = join(clean.SystemRoot, "System32");
  return clean;
}

/** Chaque outil est désigné par son chemin, sans interpréteur de commandes.
 * pg_ctl ne transmet aucun tuyau de retour au serveur durable qu'il lance. */
function run(file, args, message, { env=environment(), input, output=false, timeout=90000 } = {}) {
  return new Promise((resolve,reject) => {
    const child = spawn(file, args, {
      windowsHide:true, cwd:__dirname, env, timeout,
      stdio:[input === undefined ? "ignore" : "pipe",output ? "pipe" : "ignore","ignore"],
    });
    let text = "";
    child.stdout?.setEncoding("utf8").on("data", chunk => {
      if (text.length > 65536) child.kill();
      else text += chunk;
    });
    child.on("error", () => reject(new StockError(message)));
    child.on("close", code => {
      if (code === 0 && text.length <= 65536) resolve(text.trim());
      else reject(new StockError(message));
    });
    // Un rejet anticipé peut fermer l'entrée du fils avant la fin de l'écriture.
    child.stdin?.on("error", () => {}).end(input);
  });
}

/** Je ne donne à PowerShell que du code fixe. Les données passent par l'entrée
 * standard en base64, sans dépendre de la page de codes de Windows. */
function windows(script, input, reason) {
  const exe = join(process.env.SystemRoot,"System32","WindowsPowerShell","v1.0","powershell.exe");
  return run(exe, ["-NoLogo","-NoProfile","-NonInteractive","-Command",
    "$ErrorActionPreference='Stop';" + script], reason, { input, output:true, timeout:30000 });
}

/** J'autorise seulement l'utilisateur qui lance l'installation. Si le dossier
 * a été redirigé ou si ses droits ont changé, je refuse toute écriture. */
async function protectDirectory(directory) {
  const current = lstatSync(directory,{throwIfNoEntry:false});
  check(!current || current.isDirectory(), "Le dossier des données est redirigé.");
  await windows([
    "$path=[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String([Console]::In.ReadToEnd()))",
    "$me=[Security.Principal.WindowsIdentity]::GetCurrent().User",
    "if (![IO.Directory]::Exists($path)) {",
    "$acl=New-Object Security.AccessControl.DirectorySecurity",
    "$acl.SetAccessRuleProtection($true,$false)",
    "$acl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new($me,'FullControl','ContainerInherit,ObjectInherit','None','Allow'))",
    "[void][IO.Directory]::CreateDirectory($path,$acl)",
    "}",
    "$acl=[IO.Directory]::GetAccessControl($path)",
    "$rules=$acl.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier])",
    "if (!$acl.AreAccessRulesProtected -or $rules.Count -ne 1 -or $rules[0].IdentityReference.Value -ne $me.Value -or $rules[0].AccessControlType -ne 'Allow') { exit 1 }",
  ].join("\n"),Buffer.from(directory).toString("base64"),"Droits insuffisants ou dossier server-data non privé.");
  check(lstatSync(directory).isDirectory(), "Dossier privé du stock invalide.");
}

/** Les mots de passe ne quittent le coffre que pendant l'exploitation du poste. */
async function seal(data, encrypt) {
  const method = encrypt ? "Protect" : "Unprotect";
  const result = await windows([
    "Add-Type -AssemblyName System.Security",
    "$data=[Convert]::FromBase64String([Console]::In.ReadToEnd())",
    "$result=[Security.Cryptography.ProtectedData]::" + method + "($data,$null,'CurrentUser')",
    "[Console]::Write([Convert]::ToBase64String($result))",
  ].join("\n"),data.toString("base64"),"Coffre Windows inaccessible. Utilisez le compte propriétaire du stock.");
  return Buffer.from(result,"base64");
}

/** Le fichier de contrôle est entièrement produit avant le remplacement.
 * Une interruption ne détruit ni l'ancienne identité ni le stock. */
async function save(directory, state) {
  const pending = join(directory,"pending-" + randomUUID() + ".bin");
  const encrypted = await seal(Buffer.from(JSON.stringify(state)),true);
  check(encrypted.length > 0, "Protection des accès impossible.");
  if (state.phase === "new") {
    // Une deuxième instance démarrée dans la même seconde ne doit jamais
    // pouvoir remplacer l'identité de la première.
    writeFileSync(join(directory,"identity.dpapi"),encrypted,{flag:"wx",flush:true,mode:0o600});
    return;
  }
  writeFileSync(pending, encrypted, { flag:"wx", flush:true, mode:0o600 });
  renameSync(pending,join(directory,"identity.dpapi"));
}

/** Une base manquante, une mauvaise édition ou une initialisation incomplète
 * ne doit jamais provoquer une réinstallation automatique. */
async function identity(directory, config, password) {
  const existed = existsSync(directory);
  check(existed || password, "Stock existant introuvable. Vérifiez le dossier server-data.");
  await protectDirectory(directory);
  if (!existed) {
    const secret = () => randomBytes(32).toString("base64url");
    const state = { version:1, id:randomUUID(), edition:config.edition, planHash:config.planHash,
      phase:"new", owner:secret(), app:secret(), mfa:randomBytes(32).toString("base64") };
    await save(directory,state);
    return state;
  }
  const bytes = regular(join(directory,"identity.dpapi"),16384);
  const state = JSON.parse((await seal(bytes,false)).toString("utf8"));
  check(state.version === 1 && state.edition === config.edition && ["new","setup","ready"].includes(state.phase) &&
    /^[a-f0-9-]{36}$/u.test(state.id) && /^[A-Za-z0-9_-]{43}$/u.test(state.owner) &&
    /^[A-Za-z0-9_-]{43}$/u.test(state.app) && state.app !== state.owner && /^[A-Za-z0-9+/]{43}=$/u.test(state.mfa),
    "Identité du serveur ou édition incompatible.");
  check(state.phase === "ready" || (state.planHash === config.planHash && password),
    "Configuration initiale modifiée ou mot de passe manquant. Reprenez la première installation.");
  return state;
}
module.exports = { environment, run, identity, save };
