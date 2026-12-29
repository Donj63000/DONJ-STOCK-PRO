/**
 * Je chronomètre sept gestes avec le client React, le serveur Rust et
 * PostgreSQL isolé. Le temps commence sur l'événement du navigateur et
 * finit après affichage de la bonne donnée. Aucun compte réel n'est utilisé.
 */
import assert from "node:assert/strict";
import {lstatSync,mkdirSync,mkdtempSync,writeFileSync} from "node:fs";
import {join} from "node:path";
import {withTrial} from "./rust-browser.mjs";
import {openBrowser,station} from "./rust-browser-flow.mjs";
import {testEnvironment,withRustPostgres} from "./rust-postgres.mjs";

const limits={
  scan:[300,1000], search:[500,1000], move:[1000,2000], suggestion:[1500,3000],
  summary:[1000,2000], map:[1500,3000], proposal:[2000,5000],
};
const profile=process.argv.includes("--release")?"release":"debug";
const count=process.argv.includes("--smoke")?2:20;
const times=Object.fromEntries(Object.keys(limits).map(key=>[key,{measurements:[],errors:0}]));
const codes=["PAL-2026-000001","PAL-2026-000002"];
const positions=["DEPOT-RESERVE-A1-01-N1-P01","DEPOT-RESERVE-A1-01-N1-P03"];
let stage="préparation";
function step(name) { stage=name; }

/** J'enregistre la médiane et le p95 par rang supérieur, en gardant les
 * échantillons bruts et les plafonds manqués. Une tâche non jouée reste visible. */
function report(directory,complete){
  const summary={};
  for(const [task,{measurements,errors}] of Object.entries(times)){
    const sorted=measurements.toSorted((a,b)=>a-b);
    const n=sorted.length;
    const median=n?(sorted[Math.floor((n-1)/2)]+sorted[Math.floor(n/2)])/2:null;
    const p95=n?sorted[Math.ceil(.95*n)-1]:null;
    const [target,limit]=limits[task];
    const verdict=n!==count||errors?"incomplet":p95<=target?"cible atteinte":p95<=limit?"sous le plafond":"plafond dépassé";
    summary[task]={n,errors,median,p95,max:sorted.at(-1)??null,target,limit,verdict};
  }
  console.table(summary);
  writeFileSync(join(directory,"rapport.json"),JSON.stringify({
    profile,client:"Vite",unit:"ms",count,complete,stage,summary,times,
    stock:{pallets:6,locations:16,racks:2,users:1},
  },null,2));
}

/** Je fixe le départ sur le clic réel, le dernier caractère de recherche ou
 * l'entrée de la douchette simulée. La durée inclut le contrôle d'affichage
 * et deux images de rendu. Une erreur de stock interrompt le cycle sans rejeu. */
async function measure(page,task,control,event,action){
  step(task+" "+(times[task].measurements.length+1));
  try{
    await control.evaluate((element,event)=>{
      performance.clearMarks("donj-start");
      element.addEventListener(event,()=>performance.mark("donj-start"),{capture:true,once:true});
    },event);
    await action();
    const elapsed=await page.evaluate(async()=>{
      await new Promise(resolve=>globalThis.requestAnimationFrame(()=>globalThis.requestAnimationFrame(resolve)));
      return Math.round(performance.now()-performance.getEntriesByName("donj-start")[0].startTime);
    });
    times[task].measurements.push(elapsed);
  }catch(error){times[task].errors++;throw error;}
}

/** Le client doit obtenir une nouvelle réponse et afficher la donnée attendue.
 * Je n'utilise ni réponse simulée ni cache injecté pour ces lectures. */
async function exercises(seat){
  const {page,click}=seat;
  const nav=page.getByRole("navigation",{name:"Navigation principale"});
  const link=name=>nav.getByRole("button",{name:new RegExp("^"+name)});
  const label=name=>page.getByLabel(name,{exact:true});
  const button=name=>page.getByRole("button",{name,exact:true});
  const read=async(path,trigger,status=200)=>{
    const [response]=await Promise.all([
      page.waitForResponse(item=>new URL(item.url()).pathname==="/api/"+path),
      trigger()
    ]);
    assert.equal(response.status(),status);
    return response.json();
  };
  step("scan");
  await link("Scanner").click();
  const entry=label("Code scan manuel");
  for(let i=0;i<count;i++){
    const code=codes[i%2];
    await entry.fill(code);
    await measure(page,"scan",entry,"keydown",async()=>{
      await read("scan/resolve",()=>entry.press("Enter"));
      await label("Detail palette scannee").getByRole("heading",{name:code,exact:true}).waitFor();
    });
  }
  step("recherche");
  await link("Consulter le stock").click();
  const filter=label("Recherche stock");
  await label("Nombre de palettes").filter({hasText:/^6$/}).waitFor();
  for(let i=0;i<count;i++){
    const code=codes[i%2];
    await measure(page,"search",filter,"input",async()=>{
      const result=await read("pallets",()=>filter.fill(code));
      assert.equal(result.total,1);
      await button("Selectionner "+code).waitFor();
      assert.equal(await label("Nombre de palettes").innerText(),"1");
    });
  }
  step("mouvements");
  await link("Mouvement de palette").click();
  const code=codes[0];
  for(let i=0;i<count;i++){
    const from=positions[i%2],to=positions[1-i%2];
    await click("Nouvelle palette");
    await label("Code palette a deplacer").fill(code);
    await click("Charger palette");
    const detail=label("Palette chargee");
    await detail.getByText(from,{exact:true}).waitFor();
    const suggest=button("Suggerer un emplacement");
    await measure(page,"suggestion",suggest,"click",async()=>{
      const data=await read("pallets/"+code+"/move-suggestions",()=>suggest.click(),201);
      assert.ok(data.recommendations.length>0);
      const choice=label("Suggestions de mouvement").locator("button").first();
      await choice.waitFor();
      assert.ok(await choice.isEnabled());
      await choice.getByText(data.recommendations[0].locationCode,{exact:true}).waitFor();
    });
    await label("Emplacement destination mouvement").fill(to);
    await click("Préparer le mouvement");
    await label("Confirmation mouvement").getByText(to,{exact:true}).waitFor();
    const accept=button("Confirmer le mouvement");
    await measure(page,"move",accept,"click",async()=>{
      const state=await read("pallets/"+code,()=>read("pallets/"+code+"/move",()=>accept.click(),201));
      assert.equal(state.currentLocationCode,to);
      assert.equal(state.version,i+2);
      await detail.getByText(to,{exact:true}).waitFor();
    });
  }
  for(let i=0;i<count;i++){
    const dashboard=link("Synthèse et alertes");
    await measure(page,"summary",dashboard,"click",async()=>{
      const data=await read("stock-summary",()=>dashboard.click());
      assert.ok(data.items.length>0);
      await page.locator(".quantity-meta").getByText(data.total+" groupe(s)",{exact:true}).waitFor();
      await label("Synthèse du stock").getByRole("heading",{name:/^CARTON-40/}).waitFor();
    });
    const map=link("Carte racks");
    await measure(page,"map",map,"click",async()=>{
      const data=await read("storage-locations/rack-map",()=>map.click());
      assert.equal(data.locations.length,16);
      const scene=label("Scene 3D des racks");
      await scene.locator("canvas").first().waitFor();
      await scene.getByRole("button",{name:"Zoom avant",exact:true}).click({trial:true});
    });
  }
  step("propositions");
  await link("Calcul sortie palette").click();
  await label("Produit a sortir").selectOption({index:1});
  for(let i=0;i<count;i++){
    await label("Quantite cible").fill(String(1+i));
    const find=button("Trouver les palettes");
    await measure(page,"proposal",find,"click",async()=>{
      const data=await read("pallets/exit-proposals",()=>find.click(),201);
      assert.ok(data.recommendation?.proposalId);
      await label("Résumé opérateur du plan de sortie").waitFor();
      await label("Résultat calcul sortie palette").getByText(/PAL-2026-/).first().waitFor();
    });
  }
  await seat.logout();
}

/** Chaque démarrage utilise une nouvelle base et un compte à usage unique. */
async function run({port,user,password},directory){
  const browser=await openBrowser();
  try{
    const seat=await station(browser,"http://127.0.0.1:"+port,step);
    const {page}=seat;
    page.setDefaultTimeout(9000);
    await seat.login(user,password,true);
    await page.getByLabel("Contexte opérationnel",{exact:true}).waitFor();
    try{await exercises(seat);}
    catch(error){
      if(await page.getByLabel("Contexte opérationnel",{exact:true}).isVisible())
        await page.screenshot({path:join(directory,"diagnostic.png")});
      throw error;
    }
  }finally{await browser.close();}
}

const root=join(import.meta.dirname,"../.temp");
mkdirSync(root,{recursive:true});
assert.ok(!lstatSync(root).isSymbolicLink());
const directory=mkdtempSync(join(root,"temps-navigateur-"));
console.log("Mesures dans "+directory);
try{
  await withRustPostgres((urls,marker)=>withTrial({
    ...testEnvironment(process.env),
    DONJ_TEST_DATABASE_URL:urls.DONJ_TEST_DATABASE_URL,
    DONJ_TEST_APP_DATABASE_URL:urls.DONJ_TEST_APP_DATABASE_URL,
    DONJ_TEST_CLUSTER_MARKER:marker,
  },{profile,user:"temps.navigateur",step},data=>run(data,directory)));
  report(directory,true);
}catch(error){
  console.error("Échec pendant",stage,error.name);
  report(directory,false);
  process.exitCode=1;
}
