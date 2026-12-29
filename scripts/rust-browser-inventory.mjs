/**
 * Je reproduis les gestes d'un agent de comptage et d'un responsable sur
 * l'essai jetable du script de recette. Une observation ne corrige jamais le stock.
 */
import assert from "node:assert/strict";

/** J'ajoute uniquement une travée fictive à la base isolée pour franchir
 * la limite de 50 lignes. Les décisions restent saisies dans l'interface. */
export async function prepare({page,origin}, csrf) {
  const response = await page.request.post(origin + "/api/racks", {
    headers: {origin, "x-csrf-token":csrf},
    data: {
      siteCode:"DEPOT", zoneCode:"RESERVE", aisle:"Z9", bay:1, levels:5, depths:10,
      firstLevelOnGround:false, accessMode:"FREE", status:"AVAILABLE", maxWeightKg:"30000",
      locationMaxWeightKg:"800", locationWidthMm:1300, locationDepthMm:1000, locationHeightMm:1800,
      xOriginMm:50000, yOriginMm:500, zOriginMm:1000, xStepMm:0, yStepMm:1100, zStepMm:2000,
      measurementAttestation:{source:"Mesures fictives pour la pagination"},
      reason:"Test des positions 49 à 51",
    }
  });
  assert.equal(response.status(),201);
}

/** Je ne conserve que la preuve métier de l'opération pour le rapprochement. */
export async function submit({page,click}, name, suffix, status=201) {
  const received = page.waitForResponse(response => response.request().method()==="POST"
    && new URL(response.url()).pathname.endsWith(suffix));
  await click(name);
  const response = await received;
  assert.equal(response.status(),status);
  return response.json();
}

/** Je vérifie la séparation des lignes, la double observation d'absence et
 * l'effacement des champs qui dépendaient d'une autre position ou palette. */
export async function inspectInventory(seat, csrf, step, capture) {
  const {page,origin,click} = seat;
  const label = name => page.getByLabel(name,{exact:true});
  const first = "PAL-2026-000001", second = "PAL-2026-000002";
  const address = "DEPOT-RESERVE-A1-01-N1-P01", other = "DEPOT-RESERVE-A1-01-N1-P02";
  const line = label("Position scannée"), pallet = label("Palette scannée");
  const count = label("Compter aussi toutes les lignes de contenu");
  const note = label("Note terrain");
  const quantity = page.getByLabel(/^Quantité observée/);
  const button = page.getByRole("button",{name:"Confirmer l'observation",exact:true});
  const read = async code => {
    const response = await page.request.get(origin + "/api/pallets/" + code);
    assert.equal(response.status(),200);
    return response.json();
  };
  step("Préparation des 66 positions");
  await prepare(seat,csrf);
  const before = await read(first);
  assert.equal(Number(before.items[0].quantity),800);
  await page.goto(origin+"/?view=inventory");
  await label("Site de travail").selectOption({index:1});
  await label("Zone de travail").selectOption({index:1});
  await label("Motif de démarrage").fill("Inventaire de contrôle simulé");
  const session = await submit(seat,"Démarrer un inventaire du périmètre","/inventory/sessions");
  assert.equal(session.locationCount,66);
  step("Positions 49, 50, 51 et changement de page");
  await page.locator(".inventory-positions summary").click();
  const rows = page.locator(".inventory-positions li button");
  const addresses = [];
  for(const index of [48,49,0]){
    if(index===0){
      await click("Positions suivantes");
      await page.getByRole("button",{name:/^DEPOT-RESERVE-Z9-01-N4-P05/}).waitFor();
      assert.equal(await rows.count(),16);
    }
    const row = rows.nth(index);
    await row.waitFor();
    const code = (await row.innerText()).split(" ")[0];
    await row.click();
    assert.equal(await line.inputValue(),code);
    assert.equal(await pallet.inputValue(),"");
    assert.equal(await note.inputValue(),"");
    assert.equal(await label("Position constatée vide").isChecked(),false);
    await label("Position constatée vide").check();
    await note.fill("Repère "+index);
    addresses.push(code);
  }
  assert.deepEqual(addresses,[3,4,5].map(depth=>"DEPOT-RESERVE-Z9-01-N4-P0"+depth));
  await page.locator(".inventory-positions summary").click();
  step("Adresse hors page et effacement des saisies dépendantes");
  await line.fill(address);
  assert.equal(await note.inputValue(),"");
  await pallet.fill(first);
  await count.check();
  await quantity.fill("8");
  await note.fill("À oublier");
  await pallet.fill(second);
  await page.getByText(/^Palette modifiée/).waitFor();
  assert.equal(await note.inputValue(),"");
  await pallet.fill(first);
  assert.equal(await count.isChecked(),false);
  await count.check();
  assert.equal(await quantity.inputValue(),"");
  await quantity.fill("9");
  await note.fill("Nouvelle saisie");
  await line.fill(other);
  await page.getByText(/^Position modifiée/).waitFor();
  assert.equal(await pallet.inputValue(),"");
  assert.equal(await note.inputValue(),"");
  await line.fill(address);
  await pallet.fill(first);
  await count.check();
  assert.equal(await quantity.inputValue(),"");
  await quantity.fill("740,1250");
  assert.ok(await button.isDisabled());
  await quantity.fill("740,125");
  await note.fill("Écart vérifié sur place");
  assert.equal(await page.getByText(/^(Position|Palette) modifiée/).count(),0);
  await capture("quantite",page.locator(".inventory-counter"));
  const observe = () => submit(seat,"Confirmer l'observation","/observations");
  const mismatch = await observe();
  assert.equal(mismatch.result,"MISMATCH");
  assert.equal(mismatch.observedQuantities[0].quantity,"740.125");
  assert.equal(mismatch.needsRecount,false);
  assert.equal((await read(first)).version,before.version);
  step("Double constat stable d'une palette absente");
  for (const needsRecount of [true,false]) {
    await page.getByText(/Écart conservé|À recompter\. Vérifiez/).first().waitFor();
    await line.fill(other);
    await label("Position constatée vide").check();
    const result = await observe();
    assert.equal(result.needsRecount,needsRecount);
    // Le premier constat reste un écart provisoire jusqu’à vérification indépendante.
    assert.equal(result.result,needsRecount ? "MISMATCH" : "EMPTY_UNEXPECTED");
    assert.equal((await read(second)).currentLocationCode,other);
  }
  await page.getByText(/Écart conservé/).first().waitFor();
  await click("Voir les écarts et signalements");
  for(const [code,choice] of [[first,"APPLY_QUANTITY"],[second,"MARK_MISSING"]]){
    step("Contrôle du motif et du consentement pour "+choice);
    await page.locator(".inventory-list button").filter({hasText:code}).click();
    step("Choix de la décision "+choice);
    await label("Décision").selectOption(choice);
    const consent = label("Je confirme le contrôle physique et la décision motivée");
    const apply = page.getByRole("button",{name:"Appliquer la décision motivée"});
    assert.ok(await consent.isDisabled());
    assert.ok(await apply.isDisabled());
    step("Confirmation motivée "+choice);
    const motive=page.getByRole("textbox",{name:/^Motif de décision/});
    await motive.fill("Contrôle physique");
    await consent.check();
    const reason = "Contrôle physique confirmé pour "+code;
    await motive.fill(reason);
    assert.ok(await apply.isDisabled());
    assert.equal(await consent.isChecked(),false);
    await consent.check();
    await capture(choice,page.locator(".anomaly-review"));
    const result = await submit(seat,"Appliquer la décision motivée","/decide");
    assert.equal(result.status,"RESOLVED");
    await page.getByText("Historique du dossier",{exact:true}).click();
    await page.locator(".anomaly-review li").filter({hasText:reason}).filter({hasText:"Mouvement lié"}).waitFor();
    await click("Retour aux signalements");
  }
  const corrected = await read(first), missing = await read(second);
  assert.equal(Number(corrected.items[0].quantity),740.125);
  assert.equal(corrected.grossWeightKg,before.grossWeightKg);
  assert.equal(corrected.netWeightKg,before.netWeightKg);
  assert.equal(missing.status,"MISSING");
  assert.equal(missing.currentLocationCode,null);
  step("Inventaire rapproché, masses inchangées et absence confirmée");
  return {addresses, quantity:corrected.items[0].quantity, missing:missing.status};
}
