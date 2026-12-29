/**
 * Je photographie la carte sur les cinq dimensions de la recette terrain.
 * Chaque capture vient du client React relié au serveur Rust et à sa base
 * d'essai éphémère. Le journal ne contient ni cookie ni mot de passe.
 */
import assert from "node:assert/strict";
import { lstat, mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { withRustPostgres, testEnvironment } from "./rust-postgres.mjs";
import { withTrial } from "./rust-browser.mjs";
import { inspectReceipts } from "./rust-browser-receipts.mjs";
import { inspectInventory } from "./rust-browser-inventory.mjs";
import { openBrowser, station } from "./rust-browser-flow.mjs";

const sizes = [[1366, 768], [360, 800], [390, 844], [800, 360], [768, 1024]];
const front = "DEPOT-RESERVE-B1-01-N1-P03";
const back = "DEPOT-RESERVE-B1-01-N1-P04";
const free = "DEPOT-RESERVE-A1-01-N1-P01";
let stage;
function step(value) { stage = value; console.log(value); }

/** L'absence de débordement horizontal du document est distincte du
 * défilement volontaire d'une table ou d'un schéma dans son cadre. */
async function capture(page, directory, name, target) {
  step("Capture " + name);
  if (target) await target.evaluate(element => element.scrollIntoView({ block: "center" }));
  await page.evaluate(async () => {
    await globalThis.document.fonts.ready;
    await new Promise(done => globalThis.requestAnimationFrame(() => globalThis.requestAnimationFrame(done)));
  });
  const overflow = await page.evaluate(() => globalThis.document.documentElement.scrollWidth - globalThis.innerWidth);
  await page.screenshot({path:join(directory, name + ".png"), animations:"disabled"});
  assert.ok(overflow <= 1, "Débordement sur " + name + " de " + overflow + " px");
}

/** Le changement de sélection doit supprimer les informations de l'ancienne
 * palette. La fenêtre 2D reste accessible au clavier sans dépendre de WebGL. */
async function inspect({ page, click }, data, directory) {
  const selector = page.getByLabel("Emplacement à consulter", {exact:true});
  const detail = page.getByLabel("Detail emplacement carte", {exact:true});
  const slot = code => data.locations.find(location => location.code === code);
  const a = slot(free), b = slot(back);
  assert.equal(a.rackAccessMode,"FREE");
  assert.equal(a.isGroundLevel,false);
  assert.equal(b.rackAccessMode,"SINGLE_SIDE_LIFO");
  assert.equal(b.isAccessible,false);
  assert.deepEqual(b.blockedByPalletCodes,[slot(front).pallet.code]);
  assert.equal(slot(front).isAccessible,true);
  assert.equal(b.isGroundLevel,true);
  assert.equal(b.zMm,b.heightMm/2);
  assert.equal(slot(back.replace("-N1-","-N2-")).isGroundLevel,false);
  const dialog = page.getByRole("dialog");
  const shell=page.locator(".rack-map-canvas-shell");
  step("Sélection A1 et accès libre latéral");
  await selector.selectOption(a.id);
  await detail.getByRole("heading",{name:free}).waitFor();
  await shell.locator("canvas").first().waitFor();
  await capture(page,directory,"A1-libre-3D",shell);
  await click("Ouvrir le schéma 2D");
  await dialog.getByText("Mode libre",{exact:true}).waitFor();
  assert.equal(await dialog.locator(".rack-access-2d-entry").count(),0);
  await capture(page,directory,"A1-libre-2D");
  await page.keyboard.press("Escape");
  await dialog.waitFor({state:"hidden"});
  step("Sélection B1 et affichage WebGL");
  await selector.selectOption(b.id);
  await detail.getByRole("heading",{name:back}).waitFor();
  assert.equal(await detail.getByText(a.pallet.code,{exact:true}).count(),0);
  await shell.locator("canvas").first().waitFor();
  for (const [width,height] of sizes) {
    const key=width+"x"+height;
    await page.setViewportSize({width,height});
    await capture(page,directory,"B1-3D-"+key,shell);
    await click("Ouvrir le schéma 2D");
    await dialog.locator(".rack-access-2d-entry").waitFor();
    const sequence=dialog.getByLabel("Ordre indicatif des palettes à déplacer");
    await sequence.getByText(slot(front).pallet.code,{exact:true}).waitFor();
    assert.equal(await sequence.locator("li").count(),1);
    const summary=dialog.getByLabel("Résumé accessibilité 2D");
    assert.ok((await summary.innerText()).includes(slot(front).pallet.code));
    assert.equal(await dialog.locator(".rack-access-2d-position").filter({hasText:"Sol"}).count(),4);
    await capture(page,directory,"B1-2D-"+key);
    const cell=dialog.locator(".rack-access-2d-cell.is-target");
    const bounds=await cell.boundingBox();
    assert.ok(bounds && bounds.x>0 && bounds.x+bounds.width < width,"Cible hors écran");
    if(height>=800 || width>=1366) assert.ok(bounds.y+bounds.height <= height,"Schéma sous le premier écran");
    await page.keyboard.press("Escape");
    await dialog.waitFor({state:"hidden"});
    assert.equal(await selector.inputValue(),b.id);
  }
  await page.setViewportSize({width:390,height:844});
  step("Repli sans WebGL");
  await page.addInitScript(() => {
    const native=globalThis.HTMLCanvasElement.prototype.getContext;
    globalThis.HTMLCanvasElement.prototype.getContext=function(kind,...args){
      return kind.startsWith("webgl")?null:native.call(this,kind,...args);
    };
  });
  await page.reload();
  await page.getByText("WebGL indisponible",{exact:true}).waitFor();
  await selector.selectOption(b.id);
  assert.equal(await shell.getByLabel("Outils carte 3D").isVisible(),false);
  assert.equal(await page.getByText(/^Glissez pour tourner/).isVisible(),false);
  await capture(page,directory,"B1-sans-WebGL",shell);
  await click("Ouvrir le schéma 2D");
  await dialog.getByLabel("Ordre indicatif des palettes à déplacer").getByText(slot(front).pallet.code,{exact:true}).waitFor();
  await capture(page,directory,"B1-sans-WebGL-2D");
}

async function run({port,user,password}) {
  step("Ouverture du navigateur de recette");
  const browser=await openBrowser();
  try{
    const origin="http://127.0.0.1:"+port;
    const seat=await station(browser,origin,step);
    const {page}=seat;
    await page.setViewportSize({width:1366,height:768});
    const session=await seat.login(user,password,true);
    await page.getByLabel("Contexte opérationnel",{exact:true}).waitFor();
    const base=resolve(import.meta.dirname,"../.temp");
    await mkdir(base,{recursive:true});
    assert.ok(!(await lstat(base)).isSymbolicLink());
    const directory=await mkdtemp(join(base,"recette-racks-"));
    console.log("Dossier des preuves",directory);
    const failures=[];
    page.on("pageerror",()=>failures.push("Erreur de rendu"));
    if(process.argv.includes("--inventory") || process.argv.includes("--receipts")) {
      const flow=process.argv.includes("--inventory")?inspectInventory:inspectReceipts;
      page.setDefaultTimeout(9000);
      const report=await flow(seat,session.csrfToken,step,(name,target)=>capture(page,directory,name,target))
        .catch(async error=>{
          if(await page.getByLabel("Contexte opérationnel",{exact:true}).isVisible())
            await page.screenshot({path:join(directory,"diagnostic.png")});
          throw error;
        });
      assert.deepEqual(failures,[]);
      await writeFile(join(directory,"rapport.json"),JSON.stringify(report,null,2));
      return;
    }
    step("Lecture de la carte A1 et B1");
    const opened=page.waitForResponse(response=>new URL(response.url()).pathname==="/api/storage-locations/rack-map" &&
       response.url().includes("zoneCode=RESERVE"));
    await page.goto(origin+"/?view=rack-map");
    const data=await (await opened).json();
    step("Validation de la géométrie");
    await inspect(seat,data,directory);
    assert.deepEqual(failures,[]);
    await writeFile(join(directory,"rapport.json"),JSON.stringify({sizes,free,back,front,webglFallback:true,failures},null,2));
    step("Carte 3D et 2D vérifiée sur les cinq formats");
  }finally{await browser.close();}
}

try{
  const profile=process.argv.includes("--release")?"release":"debug";
  assert.ok(!(process.argv.includes("--inventory") && process.argv.includes("--receipts")),
    "Une recette par base jetable, lancez les deux commandes séparément.");
  await withRustPostgres((urls,marker)=>withTrial({
    ...testEnvironment(process.env),
    DONJ_TEST_DATABASE_URL:urls.DONJ_TEST_DATABASE_URL,
    DONJ_TEST_APP_DATABASE_URL:urls.DONJ_TEST_APP_DATABASE_URL,
    DONJ_TEST_CLUSTER_MARKER:marker,
  },{profile,user:"recette.racks",step},run));
}catch(error){
  console.error("Échec pendant",stage,error instanceof assert.AssertionError?error.message:error.name);
  process.exitCode=1;
}
