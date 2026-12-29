/**
 * Je reproduis dix réceptions directes en rack, sur les seules données
 * générées par la recette isolée. L'impression reste simulée dans l'onglet.
 */
import assert from "node:assert/strict";
import {prepare,submit} from "./rust-browser-inventory.mjs";

/** Une erreur de lecture sur la cinquième étiquette doit laisser la demande
 * ouverte et empêcher l'enchaînement. Aucune impression système n'est lancée. */
async function verifyLabel(seat,code,number,capture) {
  const {page,click}=seat;
  const job=await submit(seat,"Préparer ma première étiquette","/first-print-job");
  assert.equal(job.job.targetCode,code);
  assert.equal(job.job.status,"REQUESTED");
  await click("Ouvrir l'impression de cette étiquette");
  const input=page.locator(".reception-label-actions form input");
  const button="Confirmer mon étiquette contrôlée";
  if(number===5) {
    await input.fill("PAL-2026-000001");
    await page.getByText(/Mauvaise palette/).waitFor();
    assert.ok(await page.getByRole("button",{name:button}).isDisabled());
    assert.ok(await page.getByRole("button",{name:"Palette suivante"}).isDisabled());
    await capture("lecture-incorrecte",input);
  }
  await input.fill(code);
  const proof=await submit(seat,button,"/first-print-job/confirm",200);
  assert.equal(proof.job.id,job.job.id);
  assert.equal(proof.job.status,"PRINTED");
}

/** Quantité, mesures, lot et position restent propres à chaque livraison.
 * En fin de série je vérifie le code du cinquième support par saisie clavier. */
export async function inspectReceipts(seat,csrf,step,capture){
  const {page,origin,click}=seat;
  step("Préparation de la série fictive");
  await prepare(seat,csrf);
  await page.goto(origin+"/?view=add-pallet");
  await page.evaluate(()=>{
    const state=globalThis.document.body.dataset;
    globalThis.print=()=>{state.printCount=String(Number(state.printCount??0)+1);};
  });
  const label=name=>page.getByLabel(name,{exact:true});
  const support=label("Support palette"), product=label("Produit ligne 1");
  const gross=label("Poids brut palette"), height=label("Hauteur totale chargee");
  const quantity=label("Quantite ligne 1"), lot=label("Numero de lot ligne 1");
  const rack=label("Rack");
  await label("Site de travail").selectOption({index:1});
  await label("Zone de travail").selectOption({index:1});
  await support.selectOption({index:1});
  await product.selectOption({index:1});
  const productId=await product.inputValue(), supportId=await support.inputValue();
  assert.ok(productId && supportId);
  let submissions=0;
  page.on("request",request=>{
    if(request.method()==="POST"&&new URL(request.url()).pathname==="/api/pallets") submissions++;
  });
  const codes=[];
  for(let n=1;n<=10;n++){
    step("Composition du support "+n);
    if(n>1) await click("Reprendre le support et les produits");
    await gross.waitFor();
    assert.equal(await support.inputValue(),supportId);
    assert.equal(await product.inputValue(),productId);
    for(const field of [gross,height,quantity,lot,rack]) assert.equal(await field.inputValue(),"");
    await gross.fill(String(100+n));
    await height.fill("1000");
    await quantity.fill(String(5+n));
    if(!await lot.isVisible()) await page.locator(".composition-optional-summary").click();
    await rack.selectOption("DEPOT-RESERVE-Z9-01");
    await label("Profondeur").selectOption(String(n));
    const action="Ajouter la palette";
    if(n===6) {
      await lot.fill("!LOT");
      await click(action);
      await page.getByText(/numero de lot .*invalide/i).first().waitFor();
      assert.equal(submissions,5);
      assert.equal(await quantity.inputValue(),"11");
      await capture("lot-invalide",lot);
    }
    await lot.fill("LOT-TERRAIN-"+n);
    const {pallet}=await submit(seat,action,"/pallets");
    assert.equal(pallet.items[0].batchLotNumber,"LOT-TERRAIN-"+n);
    assert.equal(pallet.currentLocationCode,"DEPOT-RESERVE-Z9-01-N1-P"+String(n).padStart(2,"0"));
    codes.push(pallet.code);
    step("Contrôle de l’étiquette simulée "+n);
    await verifyLabel(seat,pallet.code,n,capture);
  }
  assert.equal(submissions,10);
  assert.equal(new Set(codes).size,10);
  assert.equal(await page.evaluate(()=>globalThis.document.body.dataset.printCount),"10");
  step("Recherche par lecture du cinquième code");
  await page.goto(origin+"/?view=scan");
  await label("Code scan manuel").fill(codes[4]);
  await label("Code scan manuel").press("Enter");
  const title=page.locator(".scan-main").getByRole("heading",{name:codes[4],exact:true});
  await title.waitFor();
  await page.getByText("DEPOT-RESERVE-Z9-01-N1-P05",{exact:true}).first().waitFor();
  await capture("lecture-palette-5",title);
  return {codes,submissions,simulatedPrinting:true};
}
