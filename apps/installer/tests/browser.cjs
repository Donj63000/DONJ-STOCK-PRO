/**
 * Je pilote un navigateur neuf depuis la sonde de l'installateur. Seule
 * l'adresse locale de la base de test est autorisée. Un rendu prévu pour
 * Electron échouerait ici avant même que l'opérateur puisse se connecter.
 */
/* global __dirname, process, URL */
"use strict";
const { createRequire } = require("node:module");
const { existsSync, readFileSync } = require("node:fs");
const { join, resolve } = require("node:path");
const assert = require("node:assert/strict");
const web = createRequire(resolve(__dirname, "../../web/package.json"));
const { chromium } = web("@playwright/test");

async function verify() {
  const { origin, username, password, companyName, output } = JSON.parse(readFileSync(0,"utf8"));
  assert.match(origin, /^http:\/\/127\.0\.0\.1:[1-9]\d{3,4}$/u);
  const edge = join(process.env["ProgramFiles(x86)"],"Microsoft/Edge/Application/msedge.exe");
  const browser = await chromium.launch({headless:true,executablePath:existsSync(edge) ? edge : undefined});
  let stage = "accueil";
  const faults = [];
  try {
    const page = await browser.newPage({ viewport:{width:1440,height:940}, locale:"fr-FR" });
    page.setDefaultTimeout(15000);
    page.on("pageerror",()=>faults.push("erreur JavaScript"));
    page.on("response",response=>{
      if (response.status()>=400 && response.status()!==401)
        faults.push(response.status()+" "+new URL(response.url()).pathname);
    });
    await page.route("**/*",route=>new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
    await page.goto(origin);
    const login = page.getByRole("button",{name:"Se connecter",exact:true});
    await login.waitFor();
    await page.screenshot({path:join(output,"connexion.png")});
    stage = "authentification";
    await page.getByLabel("Utilisateur",{exact:true}).fill(username);
    await page.getByLabel("Mot de passe",{exact:true}).fill(password);
    await login.click();
    stage = "entreprise";
    await page.getByText(companyName,{exact:true}).first().waitFor();
    await page.screenshot({path:join(output,"entreprise.png")});
    stage = "déconnexion";
    await page.getByRole("button",{name:"Déconnexion",exact:true}).first().click();
    await login.waitFor();
    await page.reload();
    await login.waitFor();
    assert.equal(faults.length,0);
    process.stdout.write("Navigateur validé avec connexion, entreprise et fermeture de session.\n");
  } catch {
    // Une erreur Playwright complète pourrait contenir la valeur d'un champ.
    process.stderr.write("Échec du navigateur au stade "+stage+". "+faults.join(", ")+"\n");
    process.exitCode = 1;
  } finally { await browser.close(); }
}
verify().catch(()=>{process.stderr.write("Impossible de préparer le navigateur de recette.\n");process.exitCode=1;});
