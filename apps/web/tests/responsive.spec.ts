/**
 * Commentaire pedagogique :
 * Ce fichier concerne l interface utilisateur React utilisee sur PC et mobile.
 * Ce test explique le scenario verifie, le risque evite et la garantie attendue.
 * Je commente ce code pour qu un non-dev comprenne quel comportement est protege par le test.
 * Les commentaires expliquent l intention metier sans changer le comportement du code.
 */
import { expect, test, type Page } from "@playwright/test";
import { mkdirSync } from "node:fs";
import { resolve } from "node:path";
import type { CatalogueEntryKind, CatalogueEntryDto, ListCatalogueEntriesQuery, ProductDto, RackEditorDetails, StockPalletDetails, MovePalletRequest } from "@rack-stock-pro/contracts";
import type { RestackPalletExitMissionPalletRequest, PalletExitMissionDetails, PalletExitMissionRestackSuggestion, PalletExitMissionPallet } from "@rack-stock-pro/contracts";

const responsiveViewports = [
  { name: "mobile compact", width: 360, height: 740 },
  { name: "mobile atelier", width: 390, height: 844 },
  { name: "tablette", width: 768, height: 1024 },
  { name: "PC compact", width: 1024, height: 768 },
  { name: "PC atelier", width: 1366, height: 900 },
  { name: "PC large", width: 1920, height: 1080 },
];

const rackEditorFilterViewports = [
  { name: "desktop compact", width: 1366, height: 768 },
  { name: "desktop intermediaire", width: 1280, height: 800 },
  { name: "tablette paysage", width: 1024, height: 768 },
  { name: "mobile atelier", width: 390, height: 844 },
];

const EMPTY_SUGGESTED_LOCATION = "USINE1-STOCK-E-30-N1-P05";

test.beforeEach(async ({ page }) => {
  await mockApi(page);
});

/** Le navigateur garde la confirmation de mesure au rechargement ; un second clic reprend la même identité. */
for (const viewport of [{name:"PC",width:1366,height:768},{name:"mobile",width:390,height:844}]) {
  test(`reprend le contrôle d'une réception au quai sur ${viewport.name}`,async({page})=>{
    await page.setViewportSize(viewport);
    await page.route("**/installation",route=>route.fulfill({json:{instanceId:"12345678-1234-4123-8123-123456789012",companyName:"Recette réception",version:1,sites:[{id:"1",code:"DEPOT",name:"Dépôt",zones:[{id:"2",code:"STOCK",name:"Stock"}]}]}}));
    let received={id:"3",code:"RCPT-2026-000001",siteId:"1",siteCode:"DEPOT",externalReference:"BL1",sourceSystem:"MANUAL",status:"OPEN",version:2,palletCount:1,waitingCount:1,createdAt:"2026-10-17",createdByDisplayName:"Responsable",pallets:[{id:"4",code:"PAL-2026-000001",version:1,receiptState:"WAITING_CHECK",currentLocationCode:"POS-DEPOT-STOCK-Q01",locationKind:"RECEIVING_DOCK",grossWeightKg:null as string|null,heightMm:null as number|null,palletSupportId:"5",productSummary:"PIECE : 12 cartons"}]};
    const checks:unknown[]=[];
    await page.route("**/receiving-positions?*",route=>route.fulfill({json:[]}));
    await page.route("**/receipts**",async route=>{
      const path=new URL(route.request().url()).pathname;
      if(path.endsWith('/check')){
        checks.push(route.request().postDataJSON());
        if(checks.length===1){await route.abort('failed');return;}
        received={...received,version:3,pallets:[{...received.pallets[0]!,version:2,receiptState:'READY_FOR_PUTAWAY',grossWeightKg:'101',heightMm:1100}]};
        await route.fulfill({json:received});return;
      }
      await route.fulfill({json:path.endsWith('/receipts')?{receipts:[received],total:1}:received});
    });
    await page.goto('/?view=receipts');
    await expect(page.getByRole('heading',{name:'Réceptions et quais',exact:true,level:2})).toBeVisible();
    await page.getByRole('button',{name:/^RCPT-2026-000001/}).click();
    await expect(page.getByText('À contrôler',{exact:false}).first()).toBeVisible();
    await page.getByRole('button',{name:'Contrôler PAL-2026-000001',exact:true}).click();
    await page.getByLabel('Poids brut mesuré (kg)',{exact:true}).fill('101');
    await page.getByLabel('Hauteur mesurée (mm)',{exact:true}).fill('1100');
    await page.getByLabel('Motif du contrôle',{exact:true}).fill('Mesures vérifiées sur place');
    await page.getByRole('button',{name:'Confirmer les mesures de la palette',exact:true}).click();
    await expect(page.getByRole('button',{name:'Reprendre cette confirmation',exact:true})).toBeVisible();
    await page.reload();
    await expect(page.getByRole('button',{name:'Reprendre cette confirmation',exact:true})).toBeVisible();
    expect(checks).toHaveLength(1);
    await page.getByRole('button',{name:'Reprendre cette confirmation',exact:true}).click();
    await expect(page.getByText('Prête à ranger',{exact:false}).first()).toBeVisible();
    expect(checks).toHaveLength(2);expect(checks[1]).toEqual(checks[0]);
    await expect(page.getByRole('button',{name:'Ranger PAL-2026-000001',exact:true})).toBeEnabled();
    expect(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth)).toBe(true);
  });
}

/** Un départ chargé est confirmé puis repris avec le même corps après une réponse perdue. */
for(const viewport of [{name:"PC",width:1366,height:768},{name:"mobile",width:390,height:844}]){
 test(`reprend le depart commande sur ${viewport.name}`,async({page})=>{
  await page.setViewportSize(viewport);
  await page.route("**/installation",route=>route.fulfill({json:{instanceId:"12345678-1234-4123-8123-123456789012",companyName:"Recette départ",version:1,sites:[{id:"1",code:"DEPOT",name:"Dépôt",zones:[{id:"2",code:"STOCK",name:"Stock"}]}]}}));
  let order={id:"3",code:"OUT-2026-000001",siteId:"1",siteCode:"DEPOT",externalReference:"COM1",sourceSystem:"ERP",destination:"Client de recette",requestedDepartureAt:null,status:"OPEN",version:5,allocationCount:1,preparedCount:1,shippedCount:0,createdAt:"2026-10-17",lines:[{id:"4",productId:"5",productReference:"PIECE",productName:"Pièce",unitId:"6",unitLabel:"cartons",quantity:"10.000",allocatedQuantity:"12.000",shippedQuantity:"0",missingQuantity:"0",surplusQuantity:"2.000"}],allocations:[{id:"7",palletCode:"PAL-2026-000001",state:"LOADED",positionCode:"POS-DEPOT-STOCK-S01",missionId:"8",missionCode:"MISSION-2026-000001",missionStatus:"CLOSED",currentLocationCode:"POS-DEPOT-STOCK-S01" as string|null,version:3,items:[{productId:"5",productReference:"PIECE",unitLabel:"cartons",quantity:"12.000"}]}]};
  const departures:unknown[]=[];
  await page.route("**/shipping-positions?*",route=>route.fulfill({json:[]}));
  await page.route("**/outbound-orders**",async route=>{
   const path=new URL(route.request().url()).pathname;
   if(path.endsWith('/depart')){
    departures.push(route.request().postDataJSON());if(departures.length===1){await route.abort('failed');return;}
    order={...order,status:'CLOSED',version:6,preparedCount:0,shippedCount:1,lines:[{...order.lines[0]!,shippedQuantity:'12.000'}],allocations:[{...order.allocations[0]!,state:'SHIPPED',currentLocationCode:null}]};
    await route.fulfill({json:order});return;
   }
   await route.fulfill({json:path.endsWith('/outbound-orders')?{orders:[order],total:1}:order});
  });
  await page.goto('/?view=outbound-orders');await expect(page.getByRole('heading',{name:'Demandes de sortie',level:2,exact:true})).toBeVisible();
  await page.getByRole('button',{name:/^OUT-2026-000001/}).click();
  await page.getByLabel('Scanner la palette',{exact:true}).fill('PAL-2026-000001');await page.getByLabel("Scanner l'emplacement",{exact:true}).fill('POS-DEPOT-STOCK-S01');
  await page.getByRole('button',{name:'Conserver le scan départ de PAL-2026-000001',exact:true}).click();
  await page.getByLabel('Motif du départ physique',{exact:true}).fill('Départ physique vérifié au quai');
  await page.getByRole('button',{name:'Confirmer le départ de ces palettes',exact:true}).click();
  await expect(page.getByRole('button',{name:'Vérifier cette confirmation de commande',exact:true})).toBeVisible();
  await page.reload();await expect(page.getByRole('button',{name:'Vérifier cette confirmation de commande',exact:true})).toBeVisible();expect(departures).toHaveLength(1);
  await page.getByRole('button',{name:'Vérifier cette confirmation de commande',exact:true}).click();
  await expect(page.getByRole('heading',{name:'OUT-2026-000001 — Clôturée',level:3,exact:true})).toBeVisible();expect(departures).toHaveLength(2);expect(departures[1]).toEqual(departures[0]);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth)).toBe(true);
 });
}

/** Une panne après réception conserve la même intention ; aucun rejeu automatique ne crée de seconde présence. */
for(const viewport of [{name:"PC",width:1366,height:768},{name:"mobile",width:390,height:844}]){
 test(`reprend reception transfert sur ${viewport.name}`,async({page})=>{
  await page.setViewportSize(viewport);
  await page.route("**/installation",route=>route.fulfill({json:{instanceId:"12345678-1234-4123-8123-123456789012",companyName:"Recette transfert",version:1,sites:[{id:"1",code:"NORD",name:"Nord",zones:[{id:"3",code:"STOCK",name:"Stock"}]},{id:"2",code:"SUD",name:"Sud",zones:[{id:"4",code:"STOCK",name:"Stock"}]}]}}));
  let transfer={id:"5",code:"TRF-2026-000001",sourceSiteId:"1",sourceSiteCode:"NORD",destinationSiteId:"2",destinationSiteCode:"SUD",externalReference:null,sourceSystem:"MANUAL",status:"IN_TRANSIT",version:7,palletCount:1,inTransitCount:1,receivedCount:0,exceptionCount:0,createdAt:"2026-10-17",pallets:[{id:"6",palletId:"7",palletCode:"PAL-2026-000001",palletVersion:9,state:"IN_TRANSIT",sourceLocationCode:"NORD-STOCK-A1-01-N1-P01",destinationLocationCode:null as string|null,currentLocationCode:null as string|null,grossWeightKg:"100" as string|null,heightMm:1000 as number|null,status:"IN_TRANSIT",awaitingPutaway:false,items:[{productReference:"PRODUIT",quantity:"12.125",unitLabel:"pièces"}]}]};
  const confirmations:unknown[]=[];
  await page.route("**/transfer-positions?*",route=>route.fulfill({json:[{id:"8",code:"POS-SUD-STOCK-T01",kind:"TRANSFER_DOCK",siteId:"2",siteCode:"SUD",zoneId:"4",zoneCode:"STOCK",label:"Quai transport",version:1,status:"AVAILABLE",isGroundLevel:true,maxWeightKg:null,heightMm:null,palletCode:null}]}));
  await page.route("**/transfers**",async route=>{
   const path=new URL(route.request().url()).pathname;
   if(path.endsWith('/receive')){
    confirmations.push(route.request().postDataJSON());if(confirmations.length===1){await route.abort('failed');return;}
    transfer={...transfer,status:'RECEIVED',version:8,inTransitCount:0,receivedCount:1,pallets:[{...transfer.pallets[0]!,palletVersion:10,state:'RECEIVED',status:'IN_STOCK',destinationLocationCode:'POS-SUD-STOCK-T01',currentLocationCode:'POS-SUD-STOCK-T01',grossWeightKg:null,heightMm:null,awaitingPutaway:true}]};
    await route.fulfill({json:transfer});return;
   }
   await route.fulfill({json:path.endsWith('/transfers')?{transfers:[transfer],total:1}:transfer});
  });
  await page.goto('/?view=transfers');await expect(page.getByRole('heading',{name:'Transferts entre sites',exact:true,level:2})).toBeVisible();
  await page.getByLabel('Site de consultation du transfert',{exact:true}).selectOption('2');await page.getByRole('button',{name:/^TRF-2026-000001/}).click();
  await expect(page.getByText('Aucune position confirmée pendant le transit',{exact:false})).toBeVisible();
  await page.getByLabel('État constaté de PAL-2026-000001',{exact:true}).selectOption('OK');await page.getByLabel('Motif de réception de PAL-2026-000001',{exact:true}).fill('Réception réelle vérifiée');
  await fillMissionScans(page,'PAL-2026-000001','POS-SUD-STOCK-T01');await page.getByRole('button',{name:'Confirmer la réception de PAL-2026-000001',exact:true}).click();
  await expect(page.getByRole('button',{name:'Vérifier cette confirmation de transfert',exact:true})).toBeVisible();
  await page.reload();await expect(page.getByRole('button',{name:'Vérifier cette confirmation de transfert',exact:true})).toBeVisible();expect(confirmations).toHaveLength(1);
  await page.getByRole('button',{name:'Vérifier cette confirmation de transfert',exact:true}).click();await expect(page.getByRole('heading',{name:'TRF-2026-000001 — Réception terminée',exact:true,level:3})).toBeVisible();
  expect(confirmations).toHaveLength(2);expect(confirmations[1]).toEqual(confirmations[0]);expect(confirmations[1]).toMatchObject({grossWeightKg:null,heightMm:null});
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth)).toBe(true);
 });
}

test.describe("correctifs review confirmations et configuration", () => {
  for (const viewport of [{ name: "PC", width: 1366, height: 768 }, { name: "mobile", width: 390, height: 844 }]) {
    test(`garde la confirmation capturée et reprend une réponse perdue sur ${viewport.name}`, async ({ page }) => {
      // Les lectures différées et le POST interrompu reproduisent le réseau du poste ; aucune API réelle n'est appelée.
      await page.setViewportSize(viewport);
      const sourceA = "PAL-2026-000001"; const sourceB = "PAL-2026-000002";
      const destination = "USINE1-STOCK-E-30-N1-P05";
      let releaseSource = (): void => undefined;
      let sourcePending = false;
      let waitingSource = false;
      const mutations: Array<{ code: string; body: MovePalletRequest }> = [];
      let loseResponse = false;
      await page.route("**/scan/resolve", async route => {
        const { code } = route.request().postDataJSON() as { code: string };
        if (code === EMPTY_SUGGESTED_LOCATION) {
          const location = { ...(rackMapLocation("target", code, "E", 30, 5, null) as object), isAccessible: true };
          await route.fulfill({ json: { kind: "LOCATION", code, location } }); return;
        }
        if (code === sourceB && sourcePending) await new Promise<void>(resolve => { releaseSource = resolve; waitingSource = true; });
        await route.fulfill({ json: { kind: "PALLET", code, pallet: { ...palletDetailsResponse() as StockPalletDetails, code } } });
      });
      await page.route("**/pallets/PAL-2026-000002", route => route.fulfill({ json: { ...palletDetailsResponse() as StockPalletDetails, code: sourceB } }));
      await page.route("**/pallets/*/move", async route => {
        const code = new URL(route.request().url()).pathname.split("/").at(-2) ?? "";
        const body = route.request().postDataJSON() as MovePalletRequest; mutations.push({ code, body });
        if (loseResponse) { loseResponse = false; await route.abort("failed"); return; }
        await route.fulfill({ json: { movementId: "1", palletId: "1", palletCode: code,
          fromLocationId: "1", fromLocationCode: "USINE1-STOCK-E-02-N1-P05", toLocationId: "2", toLocationCode: body.toLocationCode } });
      });
      await page.goto("/");
      for (const mode of ["scan", "move"] as const) {
        await navigate(page, mode === "scan" ? /^Scanner/u : /^Mouvement de palette/u);
        const source = page.getByLabel(mode === "scan" ? "Code scan manuel" : "Code palette a deplacer", { exact: true });
        const target = page.getByLabel(mode === "scan" ? "Emplacement destination" : "Emplacement destination mouvement", { exact: true });
        const load = page.getByRole("button", { name: mode === "scan" ? "Lire le code" : "Charger palette", exact: true });
        const prepare = page.getByRole("button", { name: mode === "scan" ? "Préparer" : "Préparer le mouvement", exact: true });
        const confirm = page.getByRole("button", { name: mode === "scan" ? "Confirmer" : "Confirmer le mouvement", exact: true });
        await source.fill(sourceA); await load.click();
        await expect(target).toBeVisible(); await expect(prepare).toBeDisabled();
        await target.fill(destination); await expect(prepare).toBeEnabled();
        sourcePending = true; await source.fill(sourceB); await load.click();
        await expect.poll(() => waitingSource).toBe(true);
        await expect.poll(() => load.isDisabled()).toBe(true);
        await target.fill(destination); await expect(prepare).toBeDisabled(); await expect(confirm).toBeDisabled();
        releaseSource(); sourcePending = false; waitingSource = false; await expect(load).toBeEnabled();
        await expect(source).toHaveValue(sourceB); await expect(target).toHaveValue(""); await expect(confirm).toBeDisabled();
        await target.fill(destination); await prepare.click();
        if (mode === "scan") {
          const capture = page.getByLabel("Confirmation mouvement capturée", { exact: true });
          await expect(capture).toContainText(sourceB); await expect(capture).toContainText(destination);
        }
        else await expect(page.getByLabel("Confirmation mouvement")).toContainText(sourceB);
        const before = mutations.length;
        loseResponse = true; await confirm.click();
        await expect(page.getByRole("alert").filter({ hasText: "Résultat serveur non confirmé" })).toBeVisible();
        await expect(page.getByRole("button", { name: "Vérifier le déplacement" })).toBeInViewport();
        await expect(confirm).toHaveCount(0);
        await expect(source).toBeDisabled(); await expect(target).toBeDisabled();
        await page.getByText("Si aucune preuve n’est disponible").click();
        await page.getByRole("button", { name: "Réessayer la même demande" }).click();
        await expect(page.getByRole("status").filter({ hasText: `Palette ${sourceB} déplacée` })).toBeVisible();
        expect(mutations.slice(before)).toHaveLength(2);
        expect(mutations[before + 1]).toEqual(mutations[before]);
        expect(mutations[before]).toMatchObject({ code: sourceB, body: { toLocationCode: destination } });
        await expectNoPageOverflow(page);
      }
    });

    test(`préserve les exceptions et envoie un PATCH de catégorie seul sur ${viewport.name}`, async ({ page }) => {
      await page.setViewportSize(viewport);
      let rack = reviewRackFixture(); const patches: unknown[] = [];
      await page.route("**/racks**", async route => {
        const path = new URL(route.request().url()).pathname.replace(/^\/api(?=\/)/u, "");
        if (path === "/racks") { await route.fulfill({ json: { racks: [rack], total: 1 } }); return; }
        if (route.request().method() === "PATCH") {
          const body = route.request().postDataJSON() as { storageCategoryId: string; reason: string }; patches.push(body);
          rack = { ...rack, storageCategoryId: body.storageCategoryId };
          await route.fulfill({ json: { rack, auditLogId: "1" } }); return;
        }
        await route.fulfill({ json: rack });
      });
      await page.goto("/"); await navigate(page, /[ÉE]diteur de rack/u);
      await page.locator(".rack-editor-rack-main").filter({ hasText: rack.rackCode }).click();
      await expect(page.getByLabel("Largeur emplacement mm", { exact: true })).toHaveValue("1000");
      await expect(page.getByLabel("X origine mm", { exact: true })).toHaveValue("-2000");
      await page.getByLabel("Catégorie acceptée", { exact: true }).selectOption("FRAGILE");
      await page.getByRole("button", { name: "Enregistrer", exact: true }).click();
      await expect(page.getByRole("status").filter({ hasText: `Rack ${rack.rackCode} enregistré.` })).toBeVisible();
      expect(patches).toEqual([{ expectedVersion: 1, storageCategoryId: "FRAGILE", reason: "Modification rack" }]);
      expect(rack.locations[0]).toMatchObject({ widthMm: 800, xMm: -2050, geometryOverride: true });
      await expectNoPageOverflow(page);
    });

    test(`alterne retrait et sortie explicite d'une cible mixte sur ${viewport.name}`, async ({ page }) => {
      await page.setViewportSize(viewport);
      let mission = missionFixture({ status: "IN_PROGRESS", currentAction: "REMOVE_BLOCKER", removedPalletCodes: [], shippedPalletCodes: [],
        nextInstruction: { action: "REMOVE_BLOCKER", title: "Retirer la cible devant", description: "La cible devant bloque le fond.", palletCode: "PAL-TARGET", destination: null, availablePalletCodes: ["PAL-TARGET"] } });
      const actions: string[] = [];
      await page.route("**/pallet-exit-missions**", async route => {
        const path = new URL(route.request().url()).pathname.replace(/^\/api(?=\/)/u, "");
        if (route.request().method() === "POST") {
          const action = path.split("/").at(-1) ?? ""; actions.push(action);
          expect(route.request().postDataJSON()).toMatchObject({ palletCode: "PAL-TARGET", expectedMissionVersion: mission.version,
            verification:{mode:"SCAN",palletCode:"PAL-TARGET",locationCode:"SITE-ZONE-A1-01-N1-P01"} });
          mission = { ...mission, version: mission.version + 1, removedPalletCodes: ["PAL-TARGET"],
            ...(action === "remove" ? { currentAction: "SHIP_TARGET", nextInstruction: { action: "SHIP_TARGET", title: "Sortir la cible", description: "Confirmez la sortie entière de la palette mixte.", palletCode: "PAL-TARGET", destination: null, availablePalletCodes: ["PAL-TARGET"] } } :
              { shippedPalletCodes: ["PAL-TARGET"], currentAction: "REMOVE_BLOCKER", nextInstruction: { action: "REMOVE_BLOCKER", title: "Retirer le bloqueur suivant", description: "Le retrait suivant reste distinct.", palletCode: "PAL-BLOCK-A", destination: null, availablePalletCodes: ["PAL-BLOCK-A"] } }) };
          await route.fulfill({ json: { mission, message: "Étape enregistrée" } });
        } else if (path === "/pallet-exit-missions") await route.fulfill({ json: { page: 1, pageSize: 25, total: 1, missions: [mission], generatedAt: "2026-01-01" } });
        else await route.fulfill({ json: mission });
      });
      await page.goto("/"); await navigate(page, /^Sorties palettes/u);
      await fillMissionScans(page,"PAL-TARGET","SITE-ZONE-A1-01-N1-P01");
      await page.getByRole("button", { name: "J'ai sorti PAL-TARGET", exact: true }).click();
      await expect(page.getByRole("button", { name: "J'ai sorti la cible PAL-TARGET", exact: true })).toBeVisible();
      expect(actions).toEqual(["remove"]);
      await fillMissionScans(page,"PAL-TARGET","SITE-ZONE-A1-01-N1-P01");
      await page.getByRole("button", { name: "J'ai sorti la cible PAL-TARGET", exact: true }).click();
      await expect(page.getByRole("button", { name: "J'ai sorti PAL-BLOCK-A", exact: true })).toBeVisible();
      expect(actions).toEqual(["remove", "ship-target"]);
      await expectNoPageOverflow(page);
    });
  }
});

/** Le défaut canonique et la case dérogatoire sont volontairement différents pour détecter toute reconstruction depuis la première case. */
function reviewRackFixture(): RackEditorDetails {
  return { version: 1, id: "1", rackCode: "USINE1-STOCK-A1-01", siteCode: "USINE1", zoneCode: "STOCK", aisle: "A1", bay: 1,
    status: "AVAILABLE", accessMode: "SINGLE_SIDE_LIFO", storageCategoryId: null, storageCategoryLabel: null,
    firstLevelOnGround: false, maxWeightKg: "5000", levels: 2, depths: 3, totalLocations: 6, activePalletCount: 0,
    archivedAt: null, createdAt: "2026-01-01T00:00:00Z", updatedAt: "2026-01-01T00:00:00Z", geometryConfigurationRequired: false,
    geometryDefaults: { levels: 2, depths: 3, locationWidthMm: 1000, locationDepthMm: 1100, locationHeightMm: 1500,
      locationMaxWeightKg: "700", xOriginMm: -2000, yOriginMm: 0, zOriginMm: 0, xStepMm: -1200, yStepMm: 0, zStepMm: 1700 },
    locations: [{ id: "l1", code: "USINE1-STOCK-A1-01-N1-P01", version: 1, localStatus: "AVAILABLE", status: "AVAILABLE", level: 1, depth: 1, isGroundLevel: false,
      widthMm: 800, depthMm: 900, heightMm: 1300, maxWeightKg: "300", xMm: -2050, yMm: 50, zMm: 0,
      palletCode: null, geometryOverride: true, overrideReason: "Exception relevée" }] };
}

test.describe("régressions terrain PC et mobile", () => {
  for (const viewport of [{ name: "PC", width: 1366, height: 768 }, { name: "mobile", width: 390, height: 844 }]) {
    test(`exige deux lectures et refuse une mauvaise paire avant la remise sur ${viewport.name}`,async({page})=>{
      await page.setViewportSize(viewport);let mission=missionFixture();let committed=0;
      await page.route("**/pallet-exit-missions**",async route=>{
        const path=new URL(route.request().url()).pathname;
        if(path.endsWith("/restack") && route.request().method()==="POST") {
          const body=route.request().postDataJSON() as RestackPalletExitMissionPalletRequest;
          if(body.verification?.palletCode!=="PAL-BLOCK-A" || body.verification.locationCode!=="SITE-ZONE-A1-02-N1-P01") {
            await route.fulfill({status:400,json:{code:"MISSION_SCAN_MISMATCH",message:"Relisez la palette et l'emplacement attendus."}});return;
          }
          committed+=1;mission={...mission,version:mission.version+1};
          await route.fulfill({json:{mission,message:"Remise vérifiée enregistrée"}});return;
        }
        await route.fulfill({json:path.endsWith("/pallet-exit-missions")?{page:1,pageSize:25,total:1,missions:[mission],generatedAt:"2026-10-17"}:mission});
      });
      await page.goto("/");await navigate(page,/^Sorties palettes/u);
      const confirm=page.getByRole("button",{name:"Palette remise a cet emplacement",exact:true});
      await expect(confirm).toBeDisabled();
      await fillMissionScans(page,"PAL-BLOCK-B","SITE-ZONE-A1-02-N1-P02");await confirm.click();
      await expect(page.getByRole("alert")).toContainText("Relisez");expect(committed).toBe(0);
      await fillMissionScans(page,"PAL-BLOCK-A","SITE-ZONE-A1-02-N1-P01");await confirm.click();
      await expect(page.getByRole("status").filter({hasText:"Remise vérifiée enregistrée"})).toBeVisible();expect(committed).toBe(1);
      await expect(page.getByLabel("Scanner la palette",{exact:true})).toHaveValue("");
      await expect(confirm).toBeDisabled();await expectNoPageOverflow(page);
    });
    test(`prépare une remise alternative et reconfirme une adresse après conflit sur ${viewport.name}`, async ({ page }) => {
      // Je contrôle l'intention visible et les requêtes navigateur ; les transactions réelles sont testées côté API.
      await page.setViewportSize(viewport);
      let mission = missionFixture();
      const confirmations: RestackPalletExitMissionPalletRequest[] = [];
      await page.route("**/pallet-exit-missions**", async route => {
        const url = new URL(route.request().url()); const path = url.pathname.replace(/^\/api(?=\/)/u, "");
        if (path.endsWith("/restack-suggestion")) {
          const palletCode = url.searchParams.get("palletCode") ?? "";
          await route.fulfill({ json: { missionVersion: mission.version, palletCode,
            destination: restackDestination(palletCode, mission.version === 7 ? "SITE-ZONE-B1-03-N1-P01" : "SITE-ZONE-D1-05-N1-P01") } });
        } else if (path.endsWith("/restack") && route.request().method() === "POST") {
          confirmations.push(route.request().postDataJSON() as RestackPalletExitMissionPalletRequest);
          if (confirmations.length === 1) {
            mission = missionFixture({ version: 8, nextInstruction: { ...missionFixture().nextInstruction,
              destination: restackDestination("PAL-BLOCK-A", "SITE-ZONE-C1-04-N1-P01") } });
            await route.fulfill({ status: 409, json: { code: "MISSION_VERSION_CONFLICT", message: "La mission a changé." } });
          } else {
            mission = { ...mission, version: 9, restackedPalletCodes: ["PAL-BLOCK-B"] };
            await route.fulfill({ json: { mission, message: "Remise enregistrée" } });
          }
        } else if (path === "/pallet-exit-missions") {
          await route.fulfill({ json: { page: 1, pageSize: 25, total: 1, missions: [mission], generatedAt: "2026-01-01" } });
        } else {
          await route.fulfill({ json: mission });
        }
      });
      await page.goto("/"); await navigate(page, /^Sorties palettes/u);
      await page.getByRole("button", { name: "Préparer la remise de PAL-BLOCK-B", exact: true }).click();
      await expect(page.locator(".pallet-exit-restack-card")).toContainText("PAL-BLOCK-B vers SITE-ZONE-B1-03-N1-P01");
      expect(confirmations).toEqual([]);
      await fillMissionScans(page,"PAL-BLOCK-B","SITE-ZONE-B1-03-N1-P01");
      await page.getByRole("button", { name: "Palette remise a cet emplacement", exact: true }).click();
      await expect(page.getByRole("alert")).toContainText("confirmez à nouveau");
      expect(confirmations).toHaveLength(1);
      expect(confirmations[0]).toMatchObject({ palletCode: "PAL-BLOCK-B", toLocationCode: "SITE-ZONE-B1-03-N1-P01", expectedMissionVersion: 7 });
      await page.getByRole("button", { name: "Préparer la remise de PAL-BLOCK-B", exact: true }).click();
      await expect(page.locator(".pallet-exit-restack-card")).toContainText("PAL-BLOCK-B vers SITE-ZONE-D1-05-N1-P01");
      expect(confirmations).toHaveLength(1);
      await fillMissionScans(page,"PAL-BLOCK-B","SITE-ZONE-D1-05-N1-P01");
      await page.getByRole("button", { name: "Palette remise a cet emplacement", exact: true }).click();
      await expect(page.getByRole("status").filter({ hasText: "Remise enregistrée" })).toBeVisible();
      expect(confirmations[1]).toMatchObject({ palletCode: "PAL-BLOCK-B", toLocationCode: "SITE-ZONE-D1-05-N1-P01", expectedMissionVersion: 8 });
      expect(confirmations[1]?.idempotencyKey).not.toBe(confirmations[0]?.idempotencyKey);
      await expectNoPageOverflow(page);
    });

    test(`conserve un seul site/zone et la préférence de carte sur ${viewport.name}`, async ({ page }) => {
      // Les deux dépôts réutilisent les mêmes allées et coordonnées ; le choix de zone doit les séparer.
      await page.setViewportSize(viewport);
      await page.route("**/installation", route => route.fulfill({ json: { companyName: "Entreprise", version: 1, sites: [
        { id: "site-a", code: "USINE1", name: "Usine", zones: [{ id: "a", code: "STOCK", name: "Stock" }] },
        { id: "site-b", code: "DEPOT", name: "Dépôt", zones: [{ id: "b", code: "STOCK", name: "Stock" }] },
      ] } }));
      const contexts: string[] = [];
      await page.route("**/storage-locations/rack-map?*", async route => {
        const url = new URL(route.request().url());
        const site = url.searchParams.get("siteCode"); const zone = url.searchParams.get("zoneCode");
        contexts.push(`${site}/${zone}`);
        expect(zone).toBe("STOCK"); expect(["USINE1", "DEPOT"]).toContain(site);
        const payload = rackMapResponse() as { locations: Array<{ id: string; code: string; siteCode: string; zoneCode: string }> };
        await route.fulfill({ json: { ...payload, locations: payload.locations.map(location => ({ ...location,
          id: `${site}-${location.id}`, siteCode: site, code: location.code.replace("USINE1", site ?? "") })) } });
      });
      await page.goto("/"); await navigate(page, /^Carte racks/u);
      await expect(page.getByText("Choisissez un site et une zone pour afficher la carte.", { exact: true })).toBeVisible();
      expect(contexts).toEqual([]);
      await page.getByLabel("Site et zone de la carte", { exact: true }).selectOption("USINE1::STOCK");
      await expect(page.getByLabel("Detail emplacement")).toContainText("USINE1-STOCK");
      await page.getByLabel("Site et zone de la carte", { exact: true }).selectOption("DEPOT::STOCK");
      await expect(page.getByLabel("Detail emplacement")).toContainText("DEPOT-STOCK");
      await page.getByLabel("Recherche carte racks", { exact: true }).fill("PAL");
      await page.getByRole("button", { name: "Réinitialiser", exact: true }).click();
      await expect(page.getByLabel("Site et zone de la carte", { exact: true })).toHaveValue("DEPOT::STOCK");
      await navigate(page, /^Scanner/u);
      await navigate(page, /^Carte racks/u);
      await expect(page.getByLabel("Detail emplacement")).toContainText("DEPOT-STOCK");
      expect(contexts.every(value => value.endsWith("/STOCK"))).toBe(true);
      await expectNoPageOverflow(page);
    });

    test(`annule une acquisition caméra tardive sur ${viewport.name}`, async ({ page }) => {
      // Une vraie piste vidéo issue d'un canvas permet de contrôler sa libération sans caméra matérielle.
      await page.setViewportSize(viewport);
      await page.addInitScript(() => {
        const driver = window as unknown as { releaseCamera: () => void; cameraStream: MediaStream | null; acquisitionCount: number };
        driver.cameraStream = null; driver.acquisitionCount = 0;
        Object.defineProperty(navigator, "mediaDevices", { configurable: true, value: { getUserMedia: () => {
          driver.acquisitionCount += 1;
          return new Promise<MediaStream>(resolve => {
            driver.releaseCamera = () => {
              const canvas = document.createElement("canvas"); canvas.width = 64; canvas.height = 64;
              const stream = canvas.captureStream(30); driver.cameraStream = stream;
              const context = canvas.getContext("2d");
              const draw = (): void => { context?.fillRect(0, 0, 64, 64); if (stream.getVideoTracks().some(track => track.readyState === "live")) requestAnimationFrame(draw); };
              draw(); resolve(stream);
            };
          });
        } } });
      });
      await page.goto("/"); await navigate(page, /^Scanner/u);
      await page.getByRole("button", { name: "Caméra arrière", exact: true }).click();
      await expect.poll(() => page.evaluate(() => (window as unknown as { acquisitionCount: number }).acquisitionCount)).toBe(1);
      await page.getByRole("button", { name: "Stop", exact: true }).click();
      await page.evaluate(() => (window as unknown as { releaseCamera: () => void }).releaseCamera());
      await expect.poll(() => page.evaluate(() => (window as unknown as { cameraStream: MediaStream | null }).cameraStream?.getTracks().map(track => track.readyState))).toEqual(["ended"]);
      await expect(page.getByText("Caméra arrêtée", { exact: true })).toBeVisible();
      await expectNoPageOverflow(page);
    });
  }
});

test.describe("responsive shell DONJ STOCK PRO", () => {
  for (const viewport of [{ name: "mobile catalogue", width: 390, height: 844 }, { name: "desktop catalogue", width: 1366, height: 768 }]) {
    test(`garde les catalogues et la composition libre utilisables en ${viewport.name}`, async ({ page }) => {
      // Je controle les nouveaux formulaires avec des references libres longues et plusieurs lignes de palette.
      await page.setViewportSize(viewport);
      await page.goto("/");
      await navigate(page, /Ajouter une palette/u);
      await page.getByRole("button", { name: "Ajouter une ligne produit", exact: true }).click();
      await expect(page.getByLabel("Produit ligne 2", { exact: true })).toBeVisible();
      await expectNoPageOverflow(page);
      await navigate(page, /Catalogues/u);
      await expect(page.locator("#catalogue-title")).toBeVisible();
      await expect(page.getByLabel("Reference produit", { exact: true })).toBeVisible();
      await expectNoPageOverflow(page);
      await page.getByRole("tab", { name: "Supports palettes", exact: true }).click();
      await expect(page.getByLabel("Libelle", { exact: true })).toBeVisible();
      await expect(page.getByLabel("Largeur (mm)", { exact: true })).toBeVisible();
      await expectNoPageOverflow(page);
    });
  }

  for (const viewport of responsiveViewports) {
    test(`ne cree pas de debordement horizontal en ${viewport.name}`, async ({ page }) => {
      await page.setViewportSize({ width: viewport.width, height: viewport.height });
      await page.goto("/");

      await expect(page.locator(viewport.width >= 1024 ? ".sidebar" : ".mobile-nav")).toBeVisible();
      await expectCompactBanner(page, readBannerExpectation(viewport.width));
      await expect(page.getByRole("button", { name: viewport.width < 760 ? /^Stock$/u : /Recherche stock/u })).toBeVisible();
      await expect(page.getByLabel("API OK")).toBeVisible();
      // Le diagnostic détaillé n'est pas activé dans cette configuration.
      // La barre ne doit pas faire croire qu'une base saine est indisponible.
      await expect(page.locator(".system-status")).not.toContainText("DB");

      await expectNoPageOverflow(page);
      await expectTouchableButtons(page);
    });
  }

  for (const viewport of [
    { name: "mobile atelier", width: 390, height: 844 },
    { name: "desktop compact", width: 1366, height: 768 },
  ]) {
    test(`garde Visualiser emplacement exploitable dans les propositions en ${viewport.name}`, async ({ page }) => {
      await page.setViewportSize({ width: viewport.width, height: viewport.height });

      await page.goto("/");
      await navigate(page, /Ajouter une palette/u);
      await page.getByLabel("Support palette", { exact: true }).selectOption("EPAL_1_EURO");
      await page.getByLabel("Produit ligne 1", { exact: true }).selectOption("product-default");
      await page.getByLabel("Quantite ligne 1", { exact: true }).fill("500");
      await page.locator(".composition-optional").first().locator("summary").click();
      await page.getByLabel("Numero de lot ligne 1").fill("LOT-2026-001");
      await page.getByLabel("DLC ligne 1").fill("2026-12-31");
      await page.getByRole("textbox", { name: "Poids brut palette" }).fill("520");
      await page.getByRole("spinbutton", { name: "Hauteur totale chargee" }).fill("1450");
      await page.getByRole("textbox", { name: "Poids net ligne 1" }).fill("500");
      await page.getByRole("button", { name: /Proposition rangement auto palette/u }).click();

      const suggestion = page.locator(".putaway-suggestion").filter({ hasText: EMPTY_SUGGESTED_LOCATION }).first();
      const viewButton = suggestion.getByRole("button", {
        name: `Visualiser emplacement ${EMPTY_SUGGESTED_LOCATION} dans la carte 3D`,
      });
      const chooseButton = suggestion.getByRole("button", { name: /^Choisir$/u });

      await expect(suggestion).toBeVisible();
      await expect(viewButton).toBeVisible();
      await expect(chooseButton).toBeVisible();
      await expectElementInside(suggestion, viewButton);
      await expectElementInside(suggestion, chooseButton);
      await expectNoPageOverflow(page);

      await viewButton.click();
      await expect(page.getByRole("dialog", { name: "Apercu 3D en lecture seule" })).toBeVisible();
      await expect(page.getByLabel("Detail emplacement")).toContainText(EMPTY_SUGGESTED_LOCATION);
      await expectNoPageOverflow(page);
    });
  }

  test("affiche les lignes et le détail côte à côte sur PC compact", async ({ page }) => {
    await page.setViewportSize({ width: 1024, height: 768 });
    await page.goto("/");
    await navigate(page, /Consulter le stock/u);
    await expect(page.locator(".stock-row").first()).toContainText("PAL-2026-000001");

    await expect(page.locator(".stock-table")).toBeHidden();
    await expect(page.locator(".stock-row").first()).toBeVisible();
    await expect(page.getByLabel("Detail palette")).toContainText("PAL-2026-000001");

    const listBox = await page.locator(".stock-results-panel").boundingBox();
    const detailBox = await page.getByLabel("Detail palette").boundingBox();

    expect(listBox).not.toBeNull();
    expect(detailBox).not.toBeNull();

    if (listBox && detailBox) {
      expect(detailBox.x).toBeGreaterThanOrEqual(listBox.x + listBox.width - 1);
    }

    await expectNoPageOverflow(page);
  });

  test("garde la consultation stock exploitable sur mobile atelier", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/");
    await navigate(page, /Consulter le stock/u);
    await expect(page.locator(".stock-row").first()).toContainText("PAL-2026-000001");

    await expect(page.locator(".stock-table")).toBeHidden();
    await expect(page.locator(".stock-row").first()).toBeVisible();
    await expect(page.locator(".stock-row-actions").first()).toBeVisible();
    await expect(
      page.locator(".stock-row-actions").first().getByRole("button", { name: /Preparer le mouvement de PAL-2026-000001/u }),
    ).toBeVisible();
    await expect(page.getByLabel("Detail palette")).toBeHidden();

    await page.getByRole("button", { name: /Selectionner PAL-2026-000002/u }).click();
    await expect(page.getByLabel("Detail palette")).toContainText("PAL-2026-000002");
    await expect(page.getByLabel("Detail palette")).toContainText("Bloquée");
    await expect(page.getByLabel("Detail palette").getByRole("button", { name: /Déplacement indisponible pour PAL-2026-000002/ })).toBeDisabled();

    await expect(page.locator(".stock-results-panel")).toBeHidden();
    await page.getByRole("button", { name: "Retour à la liste", exact: true }).click();
    await expect(page.locator(".stock-results-panel")).toBeVisible();

    await expectNoPageOverflow(page);
    await expectTouchableButtons(page);
  });

  test("garde les actions stock lisibles sur desktop large sans tableau sticky", async ({ page }) => {
    await page.setViewportSize({ width: 1366, height: 768 });
    await page.goto("/");
    await navigate(page, /Consulter le stock/u);
    await expect(page.locator(".stock-row").first()).toContainText("PAL-2026-000001");

    await expect(page.locator(".stock-table")).toBeHidden();
    await expect(page.locator(".stock-card-list")).toBeHidden();
    await expect(page.locator(".stock-row-actions").first().getByRole("button", { name: /Voir PAL-2026-000001 dans la carte 3D/u })).toBeVisible();
    await expect(page.locator(".stock-row-meta").first()).toContainText("USINE1-STOCK-F-20-N3-P05");
    await expect(page.locator(".stock-row-meta").first()).toContainText("504 kg brut / 474 kg net");

    const resultsBox = await page.locator(".stock-results-panel").boundingBox();
    const detailBox = await page.getByLabel("Detail palette").boundingBox();

    expect(resultsBox).not.toBeNull();
    expect(detailBox).not.toBeNull();

    if (resultsBox && detailBox) {
      expect(detailBox.x).toBeGreaterThanOrEqual(resultsBox.x + resultsBox.width - 1);
    }

    await expectStockMetaValuesReadable(page);
    await expectNoPageOverflow(page);
  });

  for (const viewport of rackEditorFilterViewports) {
    test(`garde les filtres editeur rack dans le conteneur en ${viewport.name}`, async ({ page }) => {
      await page.setViewportSize({ width: viewport.width, height: viewport.height });
      await page.goto("/");
      await navigate(page, /[ÉE]diteur de rack/u);

      const toolbar = page.locator(".rack-editor-toolbar");
      const filterGrid = page.locator(".rack-editor-filter-grid");
      const archiveControl = page.locator(".rack-editor-check");
      const filterButton = filterGrid.getByRole("button", { name: /^Filtrer$/u });

      await expect(filterGrid).toBeVisible();
      await expect(page.getByLabel("Filtres racks")).toContainText("Archives");
      await expect(filterButton).toBeVisible();

      await expectElementInside(toolbar, archiveControl);
      await expectElementInside(toolbar, filterButton);
      await expectNoPageOverflow(page);
    });
  }

  for (const viewport of rackEditorFilterViewports) {
    test(`garde la configuration rapide de l'editeur rack lisible en ${viewport.name}`, async ({ page }) => {
      await page.setViewportSize({ width: viewport.width, height: viewport.height });
      await page.goto("/");
      await navigate(page, /[ÉE]diteur de rack/u);

      const fastGrid = page.locator(".rack-editor-fast-grid");
      const depthInput = page.getByLabel("Profondeur palettes");
      const certificationSelect = page.getByLabel("Catégorie acceptée", { exact: true });

      await expect(fastGrid).toBeVisible();
      await expect(depthInput).toBeVisible();
      await expect(certificationSelect).toBeVisible();
      await expectElementInside(fastGrid, depthInput);
      await expectElementInside(fastGrid, certificationSelect);
      await expectSelectedOptionReadable(certificationSelect);
      await expectNoPageOverflow(page);
    });
  }

  test("rend Modifier palette exploitable en mobile et desktop", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/");
    await navigate(page, /Modifier palette/u);

    await expect(page.getByLabel("Code palette")).toBeVisible();
    await expect(page.locator(".edit-pallet-stock-table-grid")).toBeHidden();
    await expect(page.locator(".edit-pallet-stock-card-list .stock-card").first()).toBeVisible();
    await page.locator('.edit-pallet-stock-card-list [aria-label="Modifier PAL-2026-000001"]').click();
    await expect(page.locator(".edit-pallet-form")).toBeVisible();
    await expect(page.locator(".edit-pallet-action-bar")).toBeVisible();
    await expect(page.locator(".edit-pallet-action-bar").getByRole("button", { name: /Enregistrer la correction/u })).toBeVisible();
    await expectNoPageOverflow(page);

    await page.setViewportSize({ width: 1024, height: 768 });
    await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
    await expect(page.locator(".edit-pallet-action-bar")).toBeVisible();

    const topbarBox = await page.locator(".app-topbar").boundingBox();
    const actionBarBox = await page.locator(".edit-pallet-action-bar").boundingBox();

    expect(topbarBox).not.toBeNull();
    expect(actionBarBox).not.toBeNull();

    if (topbarBox && actionBarBox) {
      expect(actionBarBox.y).toBeGreaterThanOrEqual(topbarBox.y + topbarBox.height - 1);
    }

    await page.setViewportSize({ width: 1366, height: 768 });
    await navigate(page, /Modifier palette/u);
    await expect(page.locator(".edit-pallet-stock-table-grid")).toBeVisible();
    await expect(page.locator(".edit-pallet-stock-card-list")).toBeHidden();
    await expect(page.locator('.edit-pallet-stock-table-grid [aria-label="Aller au formulaire PAL-2026-000001"]')).toBeVisible();
    await expect(page.locator('.edit-pallet-stock-table-grid [aria-label="Voir PAL-2026-000001 dans la carte 3D"]')).toBeVisible();
    await expectNoPageOverflow(page);
  });

  test("rend Scanner lisible sur mobile sans masquer le fallback manuel", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/");
    await navigate(page, /Scanner/u);

    await expect(page.getByLabel("Mode scan")).toContainText("Confirmation requise");
    await expect(page.getByLabel("Code scan manuel")).toBeVisible();
    await expect(page.getByLabel("Camera scan")).toBeVisible();
    await expect(page.getByRole("button", { name: /Lire le code/u })).toBeVisible();
    await expect(page.getByRole("button", { name: /Caméra/u })).toBeVisible();
    await expectNoPageOverflow(page);
    await expectTouchableButtons(page);
  });

  test("rend Etiquettes avec QR et code-barres sans debordement mobile et desktop", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/");
    await navigate(page, /Étiquettes/u);
    await page.getByLabel("Code palette etiquette generale").fill("PAL-2026-000001");
    await page.getByLabel("Preparer etiquette generale").click();

    await expect(page.getByText("Etiquette prete a imprimer.")).toBeVisible();
    await expect(page.getByAltText("QR PAL-2026-000001")).toBeVisible();
    await expect(page.getByAltText("Code barre PAL-2026-000001")).toBeVisible();
    await expect(page.getByRole("button", { name: /Confirmer impression/u })).toBeDisabled();
    await expectNoPageOverflow(page);
    await expectTouchableButtons(page);

    const labelBox = await page.locator(".print-label-card").first().boundingBox();
    expect(labelBox).not.toBeNull();

    if (labelBox) {
      expect(labelBox.width).toBeGreaterThan(120);
      expect(labelBox.height).toBeGreaterThan(70);
    }

    await page.setViewportSize({ width: 1366, height: 768 });
    await expect(page.locator(".labels-print-panel")).toBeVisible();
    await expect(page.locator(".print-label-card").first()).toBeVisible();
    await expectNoPageOverflow(page);
  });

  test("rend la carte 3D lisible sur mobile sans toolbar hors ecran", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/");
    await navigate(page, /Carte racks/u);
    await expect(page.getByText("Carte racks 3D")).toBeVisible();

    // Le premier écran doit déjà montrer la carte. Replier les options ne perd aucun filtre.
    const advanced = page.locator(".rack-map-advanced summary");
    const lot = page.getByLabel("Filtre lot carte", { exact: true });
    await expect(lot).toBeHidden();
    await expect(page.locator(".rack-map-canvas-panel")).toBeInViewport();
    await advanced.click();
    await lot.fill("LOT");
    await advanced.click();
    await expect(page.locator(".rack-map-filter-actions")).toContainText("1 filtre");
    await advanced.click();
    await expect(lot).toHaveValue("LOT");
    await advanced.click();
    await page.getByRole("button", { name: "Réinitialiser", exact: true }).click();

    const canvasPanel = page.locator(".rack-map-canvas-panel");
    const toolbar = page.getByLabel("Outils carte 3D");

    await expect(canvasPanel).toBeVisible();
    await expect(toolbar).toBeVisible();
    await expect(page.locator(".rack-map-canvas canvas, .rack-map-fallback").first()).toBeVisible();

    const toolbarBox = await toolbar.boundingBox();
    const panelBox = await canvasPanel.boundingBox();

    expect(toolbarBox).not.toBeNull();
    expect(panelBox).not.toBeNull();

    if (toolbarBox && panelBox) {
      expect(toolbarBox.x).toBeGreaterThanOrEqual(panelBox.x - 1);
      expect(toolbarBox.x + toolbarBox.width).toBeLessThanOrEqual(panelBox.x + panelBox.width + 1);
      expect(toolbarBox.y + toolbarBox.height).toBeLessThanOrEqual(panelBox.y + panelBox.height + 1);
    }

    await expectNoPageOverflow(page);
    await expectTouchableButtons(page);
  });

  test("ouvre les caracteristiques en menu superpose sans deformer la carte racks", async ({ page }) => {
    await page.setViewportSize({ width: 1366, height: 768 });
    await page.route("**/pallet-characteristics", async (route) => {
      await route.fulfill({ json: manyPalletCharacteristicsResponse() });
    });

    await page.goto("/");
    await navigate(page, /Carte racks/u);
    await expect(page.getByText("Carte racks 3D")).toBeVisible();

    await page.locator(".rack-map-advanced summary").click();
    const selector = page.locator(".pallet-characteristic-selector").filter({ hasText: "Caracteristiques" }).first();
    const trigger = selector.locator(".pallet-characteristic-trigger");
    const picker = selector.locator(".pallet-characteristic-picker");
    const stats = page.locator(".rack-map-stats");
    const canvasPanel = page.locator(".rack-map-canvas-panel");

    await expect(trigger).toHaveAttribute("aria-expanded", "false");
    await expect(stats).toBeVisible();
    await expect(canvasPanel).toBeVisible();

    const statsBefore = await stats.boundingBox();
    const canvasBefore = await canvasPanel.boundingBox();
    const scrollBefore = await page.evaluate(() => window.scrollY);

    await trigger.click();
    await expect(trigger).toHaveAttribute("aria-expanded", "true");
    await expect(picker).toBeVisible();

    const menuState = await picker.evaluate((element) => {
      const style = window.getComputedStyle(element);
      const rect = element.getBoundingClientRect();

      return {
        clientHeight: element.clientHeight,
        left: rect.left,
        position: style.position,
        right: rect.right,
        scrollHeight: element.scrollHeight,
        zIndex: style.zIndex,
      };
    });
    const viewport = page.viewportSize();
    const statsAfterOpen = await stats.boundingBox();
    const canvasAfterOpen = await canvasPanel.boundingBox();
    const scrollAfter = await page.evaluate(() => window.scrollY);

    expect(statsBefore).not.toBeNull();
    expect(canvasBefore).not.toBeNull();
    expect(statsAfterOpen).not.toBeNull();
    expect(canvasAfterOpen).not.toBeNull();
    expect(viewport).not.toBeNull();
    expect(menuState.position).toBe("absolute");
    expect(menuState.scrollHeight).toBeGreaterThan(menuState.clientHeight);
    expect(Number.parseInt(menuState.zIndex, 10)).toBeGreaterThanOrEqual(90);

    if (statsBefore && statsAfterOpen) {
      expect(Math.abs(statsAfterOpen.y + scrollAfter - statsBefore.y - scrollBefore)).toBeLessThanOrEqual(1);
    }

    if (canvasBefore && canvasAfterOpen) {
      expect(Math.abs(canvasAfterOpen.y + scrollAfter - canvasBefore.y - scrollBefore)).toBeLessThanOrEqual(1);
    }

    if (viewport) {
      expect(menuState.left).toBeGreaterThanOrEqual(0);
      expect(menuState.right).toBeLessThanOrEqual(viewport.width + 1);
    }

    const whiteCheckbox = selector.locator('input[type="checkbox"][aria-label="Blanc"]');

    await whiteCheckbox.check();
    await expect(trigger).toContainText("1 caracteristique : Blanc");
    await whiteCheckbox.uncheck();
    await expect(trigger).toContainText("Aucune caracteristique");
    await expectNoPageOverflow(page);
  });
});

test.describe("praticité cariste et entreprise", () => {
  for (const viewport of [{ name: "PC", width: 1366, height: 900 }, { name: "mobile", width: 390, height: 844 }]) {
    /** Une douchette peut remplir deux codes, mais seul le geste volontaire de confirmation écrit le stock. */
    test(`enchaîne palette et destination sans confirmer par Entrée sur ${viewport.name}`, async ({ page }) => {
      await page.setViewportSize(viewport);
      let writes = 0;
      await page.route("**/scan/resolve", async route => {
        const { code } = route.request().postDataJSON() as { code: string };
        if (code === EMPTY_SUGGESTED_LOCATION) {
          const location = { ...(rackMapLocation("target", code, "E", 30, 5, null) as object), isAccessible: true };
          await route.fulfill({ json: { kind: "LOCATION", code, location } }); return;
        }
        await route.fulfill({ json: { kind: "PALLET", code, pallet: { ...palletDetailsResponse() as StockPalletDetails, code } } });
      });
      await page.route("**/pallets/*/move", route => { writes += 1; return route.abort(); });
      await page.goto("/"); await navigate(page, /^Scanner/u);
      const source = page.getByLabel("Code scan manuel", { exact: true });
      await source.fill("PAL-2026-000001"); await source.press("Enter");
      const target = page.getByLabel("Emplacement destination", { exact: true });
      await expect(target).toBeVisible(); await target.fill(EMPTY_SUGGESTED_LOCATION); await target.press("Enter");
      const capture = page.getByLabel("Confirmation mouvement capturée", { exact: true });
      await expect(capture).toContainText("PAL-2026-000001"); await expect(capture).toContainText(EMPTY_SUGGESTED_LOCATION);
      expect(writes).toBe(0);
      await expect(capture).toContainText("Site USINE1"); await expect(capture).toContainText("Niveau 1");
      const captures = resolve(process.env.PLAYWRIGHT_CAPTURE_DIR ?? resolve(__dirname, "../../../.temp/practicality-captures"));
      mkdirSync(captures, { recursive: true });
      await page.screenshot({ path: resolve(captures, `scanner-confirmation-${viewport.width}.png`), fullPage: true });
      const details = page.getByLabel("Détails de la palette scannée", { exact: true });
      await expect(details).not.toHaveAttribute("open", "");
      expect(await target.evaluate((element, detail) => Boolean(element.compareDocumentPosition(detail as Node) & Node.DOCUMENT_POSITION_FOLLOWING), await details.elementHandle())).toBe(true);
      await source.fill("PAL-2026-000002");
      await expect(page.getByRole("button", { name: "Confirmer", exact: true })).toBeDisabled();
      await expect(page.getByRole("button", { name: "Préparer", exact: true })).toBeDisabled();
      await expect(capture).toHaveCount(0);
      await page.getByRole("button", { name: "Scanner la palette suivante", exact: true }).click();
      await expect(source).toHaveValue(""); await expect(source).toBeFocused(); expect(writes).toBe(0);
      await expectNoPageOverflow(page);
    });

    /** Les filtres repliés restent visibles, et une lecture récente ne réinitialise pas la recherche. */
    test(`retire un filtre et actualise le même stock sur ${viewport.name}`, async ({ page }) => {
      await page.setViewportSize(viewport);
      const queries: string[] = [];
      await page.route("**/pallets?**", route => { queries.push(new URL(route.request().url()).search); return route.fulfill({ json: stockResponse() }); });
      await page.goto("/"); await navigate(page, /^Consulter le stock/u);
      await page.getByLabel("Filtre statut").selectOption("IN_STOCK");
      await page.locator(".stock-advanced-filters > summary").click();
      await page.getByLabel("Filtre numero de lot").fill("LOT-ATELIER");
      await page.getByLabel("Filtre palette simple ou mixte").selectOption("false");
      await page.locator(".stock-advanced-filters > summary").click();
      const filters = page.getByLabel("Filtres de stock actifs");
      await expect(filters).toContainText("LOT-ATELIER"); await expect(filters).toContainText("simples");
      await page.getByRole("button", { name: "Retirer le filtre Lot", exact: true }).click();
      await expect.poll(() => queries.at(-1)).toContain("isMixed=false");
      expect(queries.at(-1)).not.toContain("lotNumber");
      const before = queries.at(-1); const count = queries.length;
      await page.getByRole("button", { name: "Actualiser le stock", exact: true }).click();
      await expect.poll(() => queries.length).toBe(count + 1); expect(queries.at(-1)).toBe(before);
      await expectNoPageOverflow(page);
      const captures = resolve(process.env.PLAYWRIGHT_CAPTURE_DIR ?? resolve(__dirname, "../../../.temp/practicality-captures"));
      mkdirSync(captures, { recursive: true });
      await page.screenshot({ path: resolve(captures, `stock-filtres-${viewport.width}.png`), fullPage: true });
    });

    /** Le changement de rubrique et de vue doit rester une décision explicite lorsqu'une fiche est en cours de saisie. */
    test(`conserve un brouillon catalogue et le focus du nouvel écran sur ${viewport.name}`, async ({ page }) => {
      await page.setViewportSize(viewport); await page.goto("/"); await navigate(page, /^Catalogues/u);
      const field = page.getByLabel("Nom produit", { exact: true });
      await field.fill("Produit en préparation");
      const captures = resolve(process.env.PLAYWRIGHT_CAPTURE_DIR ?? resolve(__dirname, "../../../.temp/practicality-captures"));
      mkdirSync(captures, { recursive: true });
      await page.screenshot({ path: resolve(captures, `catalogue-brouillon-${viewport.width}.png`), fullPage: true });
      page.once("dialog", dialog => dialog.dismiss());
      await page.getByRole("tab", { name: "Unités", exact: true }).click();
      await expect(field).toHaveValue("Produit en préparation");
      page.once("dialog", dialog => dialog.dismiss());
      await navigate(page, /^Accueil/u);
      await expect(page.locator(".app-topbar h1")).toHaveText("Catalogues");
      if (viewport.width < 1024) await page.getByRole("dialog", { name: "Menu", exact: true }).getByRole("button", { name: "Fermer le dialogue", exact: true }).click();
      await expect(field).toHaveValue("Produit en préparation");
      page.once("dialog", dialog => dialog.accept());
      await navigate(page, /^Accueil/u);
      const title = page.locator(".app-topbar h1");
      await expect(title).toHaveText("Accueil"); await expect(title).toBeFocused();
      await expectNoPageOverflow(page);
    });
  }
});

test.describe("refonte complète et recette visuelle", () => {
  for (const viewport of responsiveViewports) {
    test(`parcourt chaque écran sans débordement à ${viewport.width} px`, async ({ page }) => {
      test.setTimeout(120000);
      await page.setViewportSize(viewport);
      await page.emulateMedia({ reducedMotion: "reduce" });
      await page.route("**/pallet-exit-missions**", route => route.fulfill({ json: { page: 1, pageSize: 25, total: 0, missions: [], generatedAt: "2026-10-06" } }));
      await page.goto("/");
      const captures = resolve(process.env.PLAYWRIGHT_CAPTURE_DIR ?? resolve(__dirname, "../../../.temp/frontend-refresh-captures"));
      mkdirSync(captures, { recursive: true });
      const destinations: Array<{ name: RegExp; slug: string }> = [
        { name: /^Accueil/u, slug: "accueil" },
        { name: /^Scanner/u, slug: "scanner" },
        { name: /^Ajouter une palette/u, slug: "creation" },
        { name: /^Mouvement de palette/u, slug: "deplacement" },
        { name: /^Sorties palettes/u, slug: "missions" },
        { name: /^Consulter le stock/u, slug: "stock" },
        { name: /^Calcul sortie palette/u, slug: "sortie" },
        { name: /^Carte racks/u, slug: "carte" },
        { name: /^Étiquettes/u, slug: "etiquettes" },
        { name: /^Modifier palette/u, slug: "correction" },
        { name: /^Catalogues/u, slug: "catalogues" },
        { name: /^[ÉE]diteur de rack/u, slug: "racks" },
        { name: /^Mon entreprise/u, slug: "entreprise" },
      ];
      for (const destination of destinations) {
        await navigate(page, destination.name);
        await expect(page.locator(".app-topbar h1")).toHaveCount(1);
        await expect(page.locator(".workspace, .installation-view, .rack-editor-workspace").first()).toBeVisible();
        await expectNoPageOverflow(page);
        if (destination.slug === "missions") {
          await expect(page.locator(".pallet-exit-missions-list")).toContainText("0 mission");
          await expect(page.getByRole("button", { name: "Page suivante" })).toBeDisabled();
        }
        if (destination.slug === "correction") {
          await expect(page.getByText("L'identité de l'installation doit être chargée avant une correction.")).toHaveCount(0);
        }
        if ([360, 390, 1366, 1920].includes(viewport.width)) {
          await page.screenshot({ path: resolve(captures, `${destination.slug}-${viewport.width}.png`), fullPage: true });
        }
      }
      expect(await page.locator(".primary-button, .ui-button").first().evaluate(element => getComputedStyle(element).transitionDuration)).toBe("1e-05s");
    });
  }

  test("le menu mobile enferme le focus, se ferme par Échap et rend le focus", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/");
    const menu = page.locator(".mobile-nav").getByRole("button", { name: "Menu", exact: true });
    await menu.focus();
    await page.keyboard.press("Enter");
    const dialog = page.getByRole("dialog", { name: "Menu", exact: true });
    await expect(dialog).toBeVisible();
    for (let index = 0; index < 18; index++) {
      await page.keyboard.press("Tab");
      expect(await dialog.evaluate(element => element.contains(document.activeElement))).toBe(true);
    }
    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
    await expect(menu).toBeFocused();
    const focus = await menu.evaluate(element => getComputedStyle(element).outlineWidth);
    expect(Number.parseFloat(focus)).toBeGreaterThanOrEqual(3);
  });

  test("contraste du thème, état vide, erreur lisible et dimensions papier conservées", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/");
    const theme = await page.evaluate(() => {
      const style = getComputedStyle(document.documentElement);
      return { ink: style.getPropertyValue("--color-ink").trim(), background: style.getPropertyValue("--color-soft").trim(),
        primary: style.getPropertyValue("--color-primary").trim(), bordeaux: style.getPropertyValue("--color-bordeaux").trim(),
        muted: style.getPropertyValue("--color-muted").trim(), size: getComputedStyle(document.body).fontSize };
    });
    const luminance = (hex: string): number => {
      const parts = [1, 3, 5].map(start => Number.parseInt(hex.slice(start, start + 2), 16) / 255)
        .map(value => value <= .04045 ? value / 12.92 : ((value + .055) / 1.055) ** 2.4);
      return (parts[0] ?? 0) * .2126 + (parts[1] ?? 0) * .7152 + (parts[2] ?? 0) * .0722;
    };
    const contrast = (a: string, b: string): number => (Math.max(luminance(a), luminance(b)) + .05) / (Math.min(luminance(a), luminance(b)) + .05);
    expect(theme.size).toBe("16px");
    expect(theme.background).toBe("#f5f7f6");
    for (const color of [theme.ink, theme.muted, theme.primary, theme.bordeaux]) expect(contrast(color, "#ffffff")).toBeGreaterThanOrEqual(4.5);
    expect(contrast(theme.ink, theme.background)).toBeGreaterThanOrEqual(4.5);
    const captures = resolve(process.env.PLAYWRIGHT_CAPTURE_DIR ?? resolve(__dirname, "../../../.temp/frontend-refresh-captures"));
    mkdirSync(captures, { recursive: true });
    await page.route("**/pallets?**", route => route.fulfill({ json: { ...stockResponse() as object, items: [], total: 0 } }));
    await navigate(page, /^Consulter le stock/u);
    await expect(page.getByRole("heading", { name: "Votre stock est vide" })).toBeVisible();
    await page.screenshot({ path: resolve(captures, "stock-vide-390.png"), fullPage: true });
    await navigate(page, /^Accueil/u);
    await page.route("**/pallets?**", route => route.fulfill({ status: 503, json: { message: "Le serveur est momentanément indisponible." } }));
    await navigate(page, /^Consulter le stock/u);
    await expect(page.getByRole("alert")).toContainText("indisponible");
    await page.screenshot({ path: resolve(captures, "stock-erreur-390.png"), fullPage: true });
    await navigate(page, /^Étiquettes/u);
    await page.getByLabel("Code palette etiquette generale").fill("PAL-2026-000001");
    await page.getByLabel("Preparer etiquette generale").click();
    const paper = page.locator(".print-label-card").first();
    await expect(paper).toBeVisible();
    await page.emulateMedia({ media: "print" });
    const dimensions = await paper.boundingBox();
    expect(dimensions?.width).toBeCloseTo(90 * 96 / 25.4, 0);
    expect(dimensions?.height).toBeCloseTo(50 * 96 / 25.4, 0);
    await expect(page.getByAltText("QR PAL-2026-000001")).toHaveAttribute("src", "data:image/svg+xml;base64,PHN2Zy8+");
    await expect(page.locator(".mobile-nav")).toBeHidden();
    await page.screenshot({ path: resolve(captures, "etiquette-impression.png"), fullPage: true });
  });
});

/** Le texte blanc doit tenir sur le fond du logo et rester distinct des commandes de session. */
test("conserve le logo complet et les commandes avec des noms longs", async ({ page }) => {
  const companyName = "Entreprise" + "A".repeat(150);
  const displayName = "Responsable" + "B".repeat(100);
  await page.route("**/installation", route => route.fulfill({ json: { companyName, version: 1, sites: [] } }));
  await page.route("**/auth/session", route => route.fulfill({ json: authSessionResponse(displayName) }));
  await page.goto("/");
  await expect(page.locator(".app-topbar-kicker")).toHaveText(companyName);
  await expect(page.locator(".app-topbar .session-pill")).toContainText(displayName);
  for (const width of [320, 390, 480, 481, 760, 761, 768, 1023, 1024, 1181, 1321, 1366]) {
    await page.setViewportSize({ width, height: 844 });
    const logo = page.getByRole("img", { name: "DONJ STOCK PRO", exact: true });
    await expect(logo).toBeVisible();
    await expect(logo.locator("img")).toHaveJSProperty("naturalWidth", 171);
    const clipped = await logo.evaluate(el => el.scrollWidth > el.clientWidth + 1);
    expect(clipped, `Marque tronquée à ${width} px`).toBe(false);
    await expectCompactBanner(page, readBannerExpectation(width));
    await expectNoPageOverflow(page);
    const logout = page.getByRole("button", { name: "Déconnexion", exact: true });
    await expect(logout).toBeVisible();
    const brandBox = await logo.boundingBox(), sessionBox = await page.locator(".app-topbar-actions").boundingBox();
    expect(brandBox && sessionBox && !boxesOverlap(brandBox, sessionBox)).toBe(true);
  }
});

/** Le raccourci doit fonctionner sur ordinateur et l'aide rester utilisable au toucher, sans écriture de stock. */
test("retrouve une action par son usage et cadre la carte sans défilement sur PC", async ({ page }) => {
  await page.setViewportSize({ width: 1366, height: 768 });
  await page.goto("/");
  const trigger = page.getByRole("button", { name: "Trouver une action" });
  await expect(trigger).toBeVisible();
  await page.keyboard.press("Control+k");
  const field = page.getByRole("searchbox", { name: "Rechercher une action" });
  await expect(field).toBeFocused();
  await field.fill("plan entrepôt");
  await field.press("Enter");
  await expect(page.locator("h1")).toHaveText("Carte racks");
  const stage = page.locator(".rack-map-canvas-shell.is-main-map");
  await expect(stage.locator(".rack-map-canvas")).toBeInViewport({ ratio: .99 });
  await expect(stage.locator(".rack-map-toolbar")).toBeInViewport({ ratio: .99 });
  await page.setViewportSize({ width: 360, height: 740 });
  await trigger.click();
  await field.fill("introuvable");
  await expect(page.getByText("Aucune action trouvée.", { exact: false })).toBeVisible();
  await expectNoPageOverflow(page);
  await page.keyboard.press("Escape");
  await expect(field).toBeHidden();
  await expect(trigger).toBeFocused();
});

/** Je déplie réellement la fiche. Une position absolue sur le dessin masquerait à nouveau le rack. */
test("la palette sélectionnée et les outils restent sous le rack", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/?view=rack-map");
  const shell = page.locator(".rack-map-canvas-shell.is-main-map");
  const stage = shell.locator(".rack-map-canvas");
  const panel = shell.locator(".rack-map-pallet-tooltip");
  const toolbar = shell.locator(".rack-map-toolbar");
  await expect(panel).toBeVisible();
  await panel.locator("summary").click();
  await expect(panel.locator("dl")).toBeVisible();
  for (const width of [320, 390, 768, 1024, 1366]) {
    await page.setViewportSize({ width, height: 844 });
    await expectNoPageOverflow(page);
    const area = await stage.boundingBox(), card = await panel.boundingBox(), buttons = await toolbar.boundingBox();
    expect(area && card && buttons && area.height >= 300 && area.y + area.height <= buttons.y + 1 &&
      buttons.y + buttons.height <= card.y + 1, `Éléments superposés à ${width} px`).toBe(true);
    if (process.env.PLAYWRIGHT_CAPTURE_DIR && (width === 390 || width === 1366)) {
      await stage.screenshot({ path: resolve(process.env.PLAYWRIGHT_CAPTURE_DIR, `rack-${width}.png`) });
    }
  }
  await toolbar.getByRole("button", { name: "Vue d’ensemble" }).click();
  await expect(panel).toBeHidden();
  await expect(stage).toBeVisible();
});

/** Une erreur de connexion doit laisser les trois champs et la commande de reprise accessibles. */
test("garde la connexion lisible après refus sur un petit écran", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 568 });
  await page.route("**/auth/session", route => route.fulfill({ status: 401, json: {} }));
  await page.route("**/auth/login", route => route.fulfill({ status: 401, json: {} }));
  await page.goto("/");
  await expect(page).toHaveTitle("DONJ STOCK PRO");
  await expect(page.getByRole("img", { name: "DONJ STOCK PRO" })).toBeVisible();
  await page.getByLabel("Utilisateur", { exact: true }).fill("test");
  await page.getByLabel("Mot de passe", { exact: true }).fill("test-invalide");
  await page.getByRole("button", { name: "Se connecter" }).click();
  await expect(page.getByRole("alert")).toContainText("identifiants invalides");
  await expect(page.getByLabel("Code d'authentification", { exact: true })).toBeVisible();
  await expectTouchableButtons(page);
  await expectNoPageOverflow(page);
});

/** Un bouton derrière la barre basse paraît visible dans le DOM mais ne reçoit aucun toucher. */
test("le menu bas laisse les actions du scanner accessibles au toucher", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 568 });
  await page.goto("/");
  await navigate(page, /^Scanner/u);
  await expect(page.getByLabel("Code scan manuel")).toBeVisible();
  for (const width of [320, 390, 768]) {
    await page.setViewportSize({ width, height: width === 320 ? 568 : 844 });
    await expectNoPageOverflow(page);
    for (const button of await page.locator(".scan-actions button:enabled").all()) {
      const reachable = await button.evaluate(element => {
        element.scrollIntoView({ block: "nearest" });
        const rect = element.getBoundingClientRect();
        return element.contains(document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2));
      });
      expect(reachable, `Commande masquée à ${width} px`).toBe(true);
    }
  }
});

/** Je contrôle la lisibilité du contexte et l'absence de recouvrement dans l'en-tête compact. */
async function expectCompactBanner(page: Page, { maxTopbarHeight }: { maxHeight:number; maxTopbarHeight:number }): Promise<void> {
  await expect(page.locator(".app-topbar")).toBeVisible();
  await expect(page.locator(".app-topbar h1")).toHaveCount(1);
  await expect(page.locator(".app-topbar-actions")).toBeVisible();
  const topbar=await page.locator(".app-topbar").boundingBox();
  expect(topbar?.height).toBeLessThanOrEqual(maxTopbarHeight);
  const pills=page.locator(".system-status .system-pill");
  for(const pill of await pills.all()) for(const button of await page.locator(".app-topbar-actions button").all()) {
    const a=await pill.boundingBox(), b=await button.boundingBox();
    if(a&&b) expect(boxesOverlap(a,b)).toBe(false);
  }
}

/** Je passe par le menu visible, pour prouver que chaque destination reste accessible au clavier et au toucher. */
async function navigate(page:Page, name:RegExp):Promise<void> {
  if ((page.viewportSize()?.width??1366)<1024) {
    await page.locator(".mobile-nav").getByRole("button",{name:"Menu",exact:true}).click();
    await page.getByRole("dialog").getByRole("button",{name}).click();
  } else await page.getByRole("complementary",{name:"Navigation principale"}).getByRole("button",{name}).click();
}

function readBannerExpectation(width: number): { maxHeight: number; maxTopbarHeight: number } {
  if (width <= 560) {
    return { maxHeight: 62, maxTopbarHeight: 280 };
  }

  if (width <= 620) {
    return { maxHeight: 74, maxTopbarHeight: 290 };
  }

  if (width <= 820) {
    return { maxHeight: 74, maxTopbarHeight: 190 };
  }

  if (width <= 900) {
    return { maxHeight: 82, maxTopbarHeight: 190 };
  }

  if (width <= 1100) {
    return { maxHeight: 82, maxTopbarHeight: 205 };
  }

  return { maxHeight: 96, maxTopbarHeight: 140 };
}

function boxesOverlap(
  first: { height: number; width: number; x: number; y: number },
  second: { height: number; width: number; x: number; y: number },
): boolean {
  return (
    first.x < second.x + second.width &&
    first.x + first.width > second.x &&
    first.y < second.y + second.height &&
    first.y + first.height > second.y
  );
}

async function expectNoPageOverflow(page: Page): Promise<void> {
  const overflow = await page.evaluate(() => {
    const viewportWidth = Math.max(document.documentElement.clientWidth, window.innerWidth);
    const documentWidth = document.documentElement.scrollWidth;
    const bodyWidth = document.body.scrollWidth;
    const offenders = Array.from(document.body.querySelectorAll<HTMLElement>("*"))
      .map((element) => {
        const rect = element.getBoundingClientRect();
        return {
          className: String(element.className),
          left: rect.left,
          right: rect.right,
          tagName: element.tagName,
          text: element.textContent?.trim().slice(0, 80) ?? "",
        };
      })
      .filter((item) => item.left < -1 || item.right > viewportWidth + 1)
      .slice(0, 5);

    return { bodyWidth, documentWidth, offenders, viewportWidth };
  });

  expect(overflow.documentWidth, JSON.stringify(overflow.offenders)).toBeLessThanOrEqual(overflow.viewportWidth + 1);
  expect(overflow.bodyWidth, JSON.stringify(overflow.offenders)).toBeLessThanOrEqual(overflow.viewportWidth + 1);
}

async function expectTouchableButtons(page: Page): Promise<void> {
  const tooSmallButtons = await page.locator("button:visible").evaluateAll((buttons) =>
    buttons
      .map((button) => {
        const rect = button.getBoundingClientRect();
        return {
          height: rect.height,
          label: button.getAttribute("aria-label") ?? button.textContent?.trim() ?? button.className,
          width: rect.width,
        };
      })
      .filter((button) => button.height < 47.5),
  );

  expect(tooSmallButtons).toEqual([]);
}

async function expectStockMetaValuesReadable(page: Page): Promise<void> {
  const crampedValues = await page
    .locator(".stock-row")
    .first()
    .locator(".stock-meta-item")
    .evaluateAll((items) =>
      items
        .map((item) => {
          const itemRect = item.getBoundingClientRect();
          const value = item.querySelector("strong");
          const valueRect = value?.getBoundingClientRect();

          return {
            lineCount: value ? value.getClientRects().length : 0,
            text: value?.textContent?.trim() ?? "",
            valueHeight: valueRect?.height ?? 0,
            width: itemRect.width,
          };
        })
        .filter((item) => item.text.length > 0 && (item.width < 140 || item.lineCount > 3 || item.valueHeight > 74)),
    );

  expect(crampedValues).toEqual([]);
}

async function expectSelectedOptionReadable(select: ReturnType<Page["locator"]>): Promise<void> {
  const state = await select.evaluate((element) => {
    const selectElement = element as HTMLSelectElement;
    const style = window.getComputedStyle(selectElement);
    const selectedText = selectElement.selectedOptions[0]?.textContent?.trim() ?? "";
    const paddingLeft = Number.parseFloat(style.paddingLeft || "0");
    const paddingRight = Number.parseFloat(style.paddingRight || "0");
    const canvas = document.createElement("canvas");
    const context = canvas.getContext("2d");

    if (context) {
      context.font = style.font || `${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
    }

    return {
      availableWidth: selectElement.clientWidth - paddingLeft - paddingRight,
      selectedText,
      selectWidth: selectElement.clientWidth,
      textWidth: context?.measureText(selectedText).width ?? 0,
    };
  });

  expect(["Non renseigné", "Sans restriction"]).toContain(state.selectedText);
  expect(state.availableWidth, JSON.stringify(state)).toBeGreaterThanOrEqual(state.textWidth - 1);
  expect(state.selectWidth, JSON.stringify(state)).toBeGreaterThanOrEqual(150);
}

async function expectElementInside(container: ReturnType<Page["locator"]>, element: ReturnType<Page["locator"]>): Promise<void> {
  const containerBox = await container.boundingBox();
  const elementBox = await element.boundingBox();

  expect(containerBox).not.toBeNull();
  expect(elementBox).not.toBeNull();

  if (containerBox && elementBox) {
    expect(elementBox.x).toBeGreaterThanOrEqual(containerBox.x - 1);
    expect(elementBox.y).toBeGreaterThanOrEqual(containerBox.y - 1);
    expect(elementBox.x + elementBox.width).toBeLessThanOrEqual(containerBox.x + containerBox.width + 1);
    expect(elementBox.y + elementBox.height).toBeLessThanOrEqual(containerBox.y + containerBox.height + 1);
  }
}

async function mockApi(page: Page): Promise<void> {
  await page.route("**/*", async (route) => {
    const url = new URL(route.request().url());
    const pathname = url.pathname.replace(/^\/api(?=\/)/u, "");

    if (pathname === "/auth/session" && route.request().method() === "GET") {
      await route.fulfill({ json: authSessionResponse() });
      return;
    }

    if (pathname === "/health") {
      await route.fulfill({ json: healthResponse("api") });
      return;
    }

    if (pathname === "/health/db") {
      await route.fulfill({
        json: {
          ...healthResponse("database"),
          database: {
            configured: true,
            latencyMs: 4,
            reachable: true,
          },
        },
      });
      return;
    }

    if (pathname === "/installation") {
      await route.fulfill({ json: { instanceId: "12345678-1234-4123-8123-123456789012", companyName: "Entreprise test", version: 1, sites: [{ id: "site", code: "USINE1", name: "Site test", zones: [{ id: "zone", code: "STOCK", name: "Stock" }] }] } });
      return;
    }
    if (pathname === "/catalogue/entries") {
      const kind = new URL(route.request().url()).searchParams.get("kind") as CatalogueEntryKind | null;
      await route.fulfill({ json: await testListCatalogueEntries(kind ? { kind } : {}) });
      return;
    }
    if (pathname === "/catalogue/products") {
      await route.fulfill({ json: await testListProducts() });
      return;
    }
    if (pathname === "/pallet-characteristics" && route.request().method() === "GET") {
      await route.fulfill({ json: palletCharacteristicsResponse() });
      return;
    }

    if (pathname === "/pallets" && route.request().method() === "GET") {
      await route.fulfill({ json: stockResponse() });
      return;
    }

    if (pathname === "/pallets/PAL-2026-000001" && route.request().method() === "GET") {
      await route.fulfill({ json: palletDetailsResponse() });
      return;
    }

    if (pathname === "/pallets/putaway-suggestions" && route.request().method() === "POST") {
      await route.fulfill({ json: putawaySuggestionResponse() });
      return;
    }

    if (pathname === "/storage-locations/rack-map") {
      await route.fulfill({ json: rackMapResponse() });
      return;
    }

    if (pathname === "/racks" && route.request().method() === "GET") {
      await route.fulfill({ json: rackListResponse() });
      return;
    }

    if (pathname === "/pallets/exit-calculation") {
      await route.fulfill({ json: palletExitResponse() });
      return;
    }

    if (pathname === "/labels/pallets/PAL-2026-000001/print-jobs" && route.request().method() === "POST") {
      await route.fulfill({ json: labelPrintJobResponse("PALLET", "PAL-2026-000001", "REQUESTED") });
      return;
    }

    if (pathname === "/labels/print-jobs/1/confirm" && route.request().method() === "POST") {
      await route.fulfill({ json: labelPrintJobResponse("PALLET", "PAL-2026-000001", "PRINTED") });
      return;
    }

    await route.fallback();
  });
}

function palletCharacteristicsResponse(): unknown {
  return {
    items: [
      {
        id: "tag-white",
        label: "Blanc",
        archivedAt: null,
        createdAt: "2026-06-16T10:00:00.000Z",
        palletCount: 1,
        updatedAt: "2026-06-16T10:00:00.000Z",
        version: 1,
      },
      {
        id: "tag-grilled",
        label: "Grille",
        archivedAt: null,
        createdAt: "2026-06-16T10:00:00.000Z",
        palletCount: 1,
        updatedAt: "2026-06-16T10:00:00.000Z",
        version: 1,
      },
    ],
    total: 2,
  };
}

function manyPalletCharacteristicsResponse(): unknown {
  const baseItems = (palletCharacteristicsResponse() as { items: unknown[] }).items;
  const generatedItems = Array.from({ length: 30 }, (_, index) => {
    const itemNumber = index + 3;

    return {
      id: `tag-generated-${itemNumber}`,
      label: `Caracteristique ${String(itemNumber).padStart(2, "0")}`,
      archivedAt: null,
      createdAt: "2026-06-16T10:00:00.000Z",
      palletCount: 0,
      updatedAt: "2026-06-16T10:00:00.000Z",
      version: 1,
    };
  });
  const items = [...baseItems, ...generatedItems];

  return {
    items,
    total: items.length,
  };
}

function authSessionResponse(displayName = "Administrateur"): unknown {
  return {
    csrfToken: "csrf-test",
    user: {
      id: "1",
      username: "dev.admin",
      displayName,
      roles: ["READ_ONLY", "OPERATOR", "FORKLIFT_DRIVER", "STOCK_MANAGER", "ADMIN"],
    },
  };
}

function healthResponse(service: string): { service: string; status: "ok"; timestamp: string } {
  return {
    service,
    status: "ok",
    timestamp: "2026-06-16T10:00:00.000Z",
  };
}

function stockResponse(): unknown {
  return {
    items: [
      {
        id: "pallet-1",
        aisle: "F",
        batchLotNumber: "LOT-2026-001",
        bay: 20,
        code: "PAL-2026-000001",
        createdAt: "2026-06-14T08:00:00.000Z",
        currentLocationCode: "USINE1-STOCK-F-20-N3-P05",
        depth: 5,
        dlc: "2026-12-31",
        grossWeightKg: "504.000",
        isMixed: false,
        items: [
          {
            batchLotNumber: "LOT-2026-001",
            dlc: "2026-12-31",
            netWeightKg: "474.000",

            formatId: "PLAQUES",
          formatLabel: "Format libre",
            productName: "Carton - Plaques",
            productReference: "CARTON-PLAQUES",
          productId: "product-default",
          quantity: "12", unitId: "unit-kg", unitLabel: "kg",
            familyId: "CARTON",
          familyLabel: "Famille libre",
            qualityStatus: "OK",
          },
        ],
        lastMovementAt: "2026-06-14T08:00:00.000Z",
        lastMovementType: "PUTAWAY",
        level: 3,
          isGroundLevel: false,
        netWeightKg: "474.000",

        formatId: "PLAQUES",
          formatLabel: "Format libre",
        productName: "Carton - Plaques",
        productReference: "CARTON-PLAQUES",
          productId: "product-default",
          quantity: "12", unitId: "unit-kg", unitLabel: "kg",
        familyId: "CARTON",
          familyLabel: "Famille libre",
        palletCharacteristics: [{ id: "tag-white", label: "Blanc", archivedAt: null }],
        storageCategoryId: "STANDARD",
          storageCategoryLabel: "Categorie libre",
        palletSupportId: "EPAL_1_EURO",
          palletSupportLabel: "Support libre",
        status: "IN_STOCK",
        updatedAt: "2026-06-14T08:00:00.000Z",
      },
      {
        id: "pallet-2",
        aisle: "F",
        batchLotNumber: "LOT-2026-BLOCKED",
        bay: 8,
        code: "PAL-2026-000002",
        createdAt: "2026-06-14T09:00:00.000Z",
        currentLocationCode: "USINE1-STOCK-F-08-N2-P04",
        depth: 4,
        dlc: "2027-01-15",
        grossWeightKg: "610.000",
        isMixed: false,
        items: [],
        lastMovementAt: "2026-06-14T09:30:00.000Z",
        lastMovementType: "MOVE",
        level: 2,
          isGroundLevel: false,
        netWeightKg: "580.000",

        formatId: "50_M",
          formatLabel: "Format libre",
        productName: "Film - 50 m",
        productReference: "FILM-50-M",
          productId: "product-default",
          quantity: "12", unitId: "unit-kg", unitLabel: "kg",
        familyId: "FILM",
          familyLabel: "Famille libre",
        palletCharacteristics: [{ id: "tag-grilled", label: "Grille", archivedAt: null }],
        storageCategoryId: "STANDARD",
          storageCategoryLabel: "Categorie libre",
        palletSupportId: "H1_PLASTIC_1200_800",
          palletSupportLabel: "Support libre",
        status: "BLOCKED",
        updatedAt: "2026-06-14T09:30:00.000Z",
      },
    ],
    page: 1,
    pageSize: 20,
    total: 2,
  };
}

function rackListResponse(): unknown {
  const racks = [
    rackSummary({ id: "rack-e-02", rackCode: "USINE1-STOCK-E-02", aisle: "E", bay: 2, levels: 4, depths: 5 }),
    rackSummary({ id: "rack-f-20", rackCode: "USINE1-STOCK-F-20", aisle: "F", bay: 20, levels: 3, depths: 10 }),
  ];

  return {
    racks,
    total: racks.length,
  };
}

function rackSummary(
  input: {
    readonly aisle?: string;
    readonly bay?: number;
    readonly depths?: number;
    readonly id?: string;
    readonly levels?: number;
    readonly rackCode?: string;
  } = {},
): unknown {
  const levels = input.levels ?? 3;
  const depths = input.depths ?? 5;

  return {
    accessMode: "SINGLE_SIDE_LIFO",
    storageCategoryId: "STANDARD",
          storageCategoryLabel: "Categorie libre",
    activePalletCount: input.aisle === "F" ? 1 : 0,
    aisle: input.aisle ?? "E",
    archivedAt: null,
    availableLocationCount: levels * depths - (input.aisle === "F" ? 1 : 0),
    bay: input.bay ?? 2,
    blockedLocationCount: 0,
    createdAt: "2026-06-16T10:00:00.000Z",
    depths,
    disabledLocationCount: 0,
    id: input.id ?? "rack-e-02",
    levels,
    maintenanceLocationCount: 0,
    maxWeightKg: "4800.000",
    occupiedLocationCount: input.aisle === "F" ? 1 : 0,
    rackCode: input.rackCode ?? "USINE1-STOCK-E-02",
          firstLevelOnGround: false,
    reservedLocationCount: 0,
    siteCode: "USINE1",
    status: "AVAILABLE",
    totalLocations: levels * depths,
    updatedAt: "2026-06-16T10:00:00.000Z",
    zoneCode: "STOCK",
  };
}

function palletDetailsResponse(): unknown {
  const response = stockResponse() as {
    items: Array<Record<string, unknown>>;
  };
  const pallet = response.items[0];

  return {
    ...pallet,
    heightMm: 1450,
    sscc: "SSCC-DEMO-001",
    version: 4,
  };
}

function putawaySuggestionResponse(): unknown {
  return {
    generatedAt: "2026-06-16T10:00:00.000Z",
    message: null,
    recommendations: [
      {
        locationCode: EMPTY_SUGGESTED_LOCATION,
        aisle: "E",
        bay: 30,
        level: 1,
          isGroundLevel: false,
        depth: 5,
        rackAccessMode: "SINGLE_SIDE_LIFO",
        score: 12,
        reason: "Meme lot deja present dans ce rack, emplacement compatible avec l'ordre de rangement.",
        warnings: [],
        sameProductPalletCount: 1,
        sameLotPalletCount: 1,
        nearestDlc: "2026-12-31",
      },
    ],
  };
}

function rackMapResponse(): unknown {
  return {
    generatedAt: "2026-06-16T10:00:00.000Z",
    locations: [
      rackMapLocation("loc-e-1", "USINE1-STOCK-E-02-N1-P05", "E", 2, 5, "PAL-2026-000001"),
      rackMapLocation("loc-e-30", EMPTY_SUGGESTED_LOCATION, "E", 30, 5, null),
      rackMapLocation("loc-f-1", "USINE1-STOCK-F-08-N2-P04", "F", 8, 4, "PAL-2026-000002"),
      rackMapLocation("loc-f-2", "USINE1-STOCK-F-08-N2-P03", "F", 8, 3, null),
    ],
    stats: {
      availableLocations: 2,
      blockedLocations: 0,
      byFormat: {},
      occupiedLocations: 2,
      palletCount: 2,
      totalLocations: 4,
    },
  };
}

function rackMapLocation(
  id: string,
  code: string,
  aisle: "E" | "F",
  bay: number,
  depth: number,
  palletCode: string | null,
): unknown {
  return {
    id,
    aisle,
    bay,
    blockedByPalletCodes: depth > 1 && palletCode ? ["PAL-2026-000010"] : [],
    code,
    depth,
    depthMm: 1200,
    heightMm: 1600,
    isAccessible: depth === 1,
    level: aisle === "F" ? 2 : 1,
    maxWeightKg: aisle === "F" ? "800.000" : null,
    pallet: palletCode
      ? {
          id: `pallet-${id}`,
          batchLotNumber: "LOT-2026-001",
          code: palletCode,
          dlc: "2026-12-31",
          grossWeightKg: "520.000",
          heightMm: 1450,
          isMixed: false,
          items: [],
          netWeightKg: "500.000",

          formatId: "PLAQUES",
          formatLabel: "Format libre",
          productName: "Carton - Plaques",
          productReference: "CARTON-PLAQUES",
          productId: "product-default",
          quantity: "12", unitId: "unit-kg", unitLabel: "kg",
          familyId: "CARTON",
          familyLabel: "Famille libre",
          palletCharacteristics: [{ id: "tag-white", label: "Blanc", archivedAt: null }],
          storageCategoryId: "STANDARD",
          storageCategoryLabel: "Categorie libre",
          palletSupportId: "EPAL_1_EURO",
          palletSupportLabel: "Support libre",
          status: "IN_STOCK",
        }
      : null,
    rackAccessMode: "SINGLE_SIDE_LIFO",
    rackStatus: "AVAILABLE",
    storageCategoryId: "STANDARD",
          storageCategoryLabel: "Categorie libre",
    siteCode: "USINE1",
    status: palletCode ? "OCCUPIED" : "AVAILABLE",
    widthMm: 1200,
    xMm: bay * 1400,
    yMm: (aisle === "F" ? 15300 : 0) + depth * 1300,
    zMm: 1800,
    zoneCode: "STOCK",
  };
}

function palletExitResponse(): unknown {
  return {
    alternatives: [],
    recommendation: {
      id: "pallet-rec",
      accessCost: {
        approachTravelSeconds: 25,
        blockerHandlingSeconds: 0,
        depthBlockerHandlingSeconds: 0,
        heightBlockerHandlingSeconds: 0,
        depthTravelSeconds: 100,
        estimatedMinutes: 3.6,
        estimatedSeconds: 215,
        fifoPenaltySeconds: 0,
        liftSeconds: 0,
        palletPickSeconds: 90,
        rackManeuverSeconds: 0,
        score: 215,
      },
      aisle: "F",
      batchLotNumber: "LOT-2026-001",
      bay: 8,
      blockedByPalletCodes: [],
      depthBlockedByPalletCodes: [],
      heightBlockedByPalletCodes: [],
      blockingPalletCount: 0,
      code: "PAL-2026-000002",
      currentLocationCode: "USINE1-STOCK-F-08-N2-P04",
      depth: 4,
      dlc: "2027-01-15",
      dlcDeltaDays: 0,
      dlcTargetDeltaDays: null,
      quantityDelta: null,
      quantityDeltaPercent: null,
      fifoRank: 1,
      grossWeightKg: "610.000",
      isMixed: false,
      level: 2,
          isGroundLevel: false,
      matchingItems: [],
      netWeightKg: "580.000",

      formatId: "50_M",
          formatLabel: "Format libre",
      productName: "Film - 50 m",
      productReference: "FILM-50-M",
          productId: "product-default",
          quantity: "12", unitId: "unit-kg", unitLabel: "kg",
      familyId: "FILM",
          familyLabel: "Famille libre",
      storageCategoryId: "STANDARD",
          storageCategoryLabel: "Categorie libre",
      palletSupportId: "H1_PLASTIC_1200_800",
          palletSupportLabel: "Support libre",
      palletCharacteristics: [{ id: "tag-white", label: "Blanc", archivedAt: null }],
      selectionReason:
        "DLC courte demandee : meilleure rotation FEFO. Aucune quantite cible : pas de penalite quantite. Palette directement accessible, temps estime 215 s. Score 215 : acces 215, DLC 0, quantite 0.",
      selectionScore: {
        accessScore: 215,
        blockerScore: 0,
        dlcScore: 0,
        quantityScore: 0,
        reasonCode: "DIRECT_MATCH",
        total: 215,
      },
      status: "IN_STOCK",
    },
    request: {
      dlcPreference: "FEFO",
      maxAlternatives: 5,
      maxDlcDeltaDays: 90,
      maxDlcDeltaYears: 0.2,
      optimizationMode: "BALANCED",
      familyId: "CARTON",
          familyLabel: "Famille libre",
      quantityTolerancePercent: 5,
    },
    stats: {
      earliestDlc: "2027-01-15",
      latestDlc: "2027-01-15",
      eligiblePallets: 1,
      generatedAt: "2026-06-16T10:00:00.000Z",
      totalMatchingPallets: 1,
    },
    strategy: {
      dlcPreference: "FEFO",
      maxDlcDeltaDays: 90,
      maxDlcDeltaYears: 0.2,
      mode: "BALANCED",
      quantityTolerancePercent: 5,
      scoringWeights: {
        accessMultiplier: 1,
        blockerPenaltySeconds: 20,
        dlcDayPenaltySeconds: 75,
        missingDlcPenaltySeconds: 18000,
        missingQuantityPenaltySeconds: 9000,
        quantityPercentPenaltySeconds: 28,
      },
      timingModel: {
        blockerMoveSeconds: 180,
        depthStepSeconds: 20,
        heightBlockerMoveSeconds: 210,
        levelLiftSeconds: 35,
        palletPickSeconds: 90,
        rackManeuverSeconds: 25,
        travelMmPerSecond: 900,
      },
    },
  };
}

function labelPrintJobResponse(
  labelType: "PALLET" | "RACK" | "LOCATION",
  targetCode: string,
  status: "REQUESTED" | "PRINTED",
): unknown {
  return {
    job: {
      id: "1",
      labelType,
      template: labelType,
      codeFormat: "QR_AND_BARCODE",
      sizePreset: "STANDARD_90X50",
      widthMm: 90,
      heightMm: 50,
      targetCode,
      status,
      printerName: null,
      reason: null,
      createdAt: "2026-06-16T10:00:00.000Z",
      completedAt: status === "PRINTED" ? "2026-06-16T10:01:00.000Z" : null,
    },
    label: {
      title: "Etiquette palette",
      code: targetCode,
      template: labelType,
      codeFormat: "QR_AND_BARCODE",
      widthMm: 90,
      heightMm: 50,
      qrDataUri: "data:image/svg+xml;base64,PHN2Zy8+",
      barcodeDataUri: "data:image/svg+xml;base64,PHN2Zy8+",
      textLines: [targetCode],
    },
  };
}

// Je simule ici le catalogue du client sans precharger la base reelle pendant les tests de mise en page.
const testCatalogueEntries: CatalogueEntryDto[] = [
  ["unit-kg", "UNIT", "kg"], ["pieces", "UNIT", "pieces"],
  ["CARTON", "FAMILY", "Carton"], ["FILM", "FAMILY", "Film"], ["RUBAN", "FAMILY", "Ruban"],
  ["PLAQUES", "FORMAT", "Plaques"], ["ROULEAU", "FORMAT", "Rouleau"], ["LOT4", "FORMAT", "Lot de 4"], ["50_M", "FORMAT", "50 m"],
  ["STANDARD", "STORAGE_CATEGORY", "Standard"], ["FRAGILE", "STORAGE_CATEGORY", "Fragile"], ["DRY", "STORAGE_CATEGORY", "Au sec"],
  ["EPAL_1_EURO", "SUPPORT", "Palette Europe"], ["H1_PLASTIC_1200_800", "SUPPORT", "Palette plastique"],
].map(([id, kind, label]) => ({ id: id!, kind: kind as CatalogueEntryDto["kind"], label: label!, widthMm: kind === "SUPPORT" ? 1200 : null, depthMm: kind === "SUPPORT" ? 800 : null, heightMm: null, version: 1, archivedAt: null }));

const testCatalogueProducts: ProductDto[] = [{ id: "product-default", reference: "REFERENCE-LIBRE", name: "Produit choisi par l'entreprise", unitId: "unit-kg", unitLabel: "kg", familyId: null, familyLabel: null, formatId: null, formatLabel: null, version: 1, archivedAt: null, unitLockedAt: null }];

function testListCatalogueEntries(query: ListCatalogueEntriesQuery = {}) {
  const items = testCatalogueEntries.filter((entry) => !query.kind || entry.kind === query.kind);
  return Promise.resolve({ items, total: items.length, page: 1, pageSize: 100 });
}
function testListProducts() { return Promise.resolve({ items: testCatalogueProducts, total: testCatalogueProducts.length, page: 1, pageSize: 50 }); }

/** Une destination complète permet de vérifier ce que l'opérateur confirme réellement. */
function restackDestination(palletCode = "PAL-BLOCK-A", toLocationCode = "SITE-ZONE-A1-02-N1-P01"): PalletExitMissionRestackSuggestion {
  return { palletCode, toLocationId: toLocationCode, toLocationCode, rackLabel: "SITE / ZONE A1 02", aisle: "A1", bay: 2, level: 1, depth: 1, reason: "Compatible", warnings: [] };
}
function outsidePallet(code: string): PalletExitMissionPallet {
  return { id: code, code, role: "BLOCKER", currentStatus: "IN_STOCK", currentLocationCode: null, initialStatus: "IN_STOCK",
    initialLocationId: `${code}-source`, initialLocationCode: "SITE-ZONE-A1-01-N1-P01", initialRackId: "source", initialRackLabel: "SITE / ZONE A1 01",
    aisle: "A1", bay: 1, level: 1, depth: 1, isRemoved: true, isShipped: false, isRestacked: false };
}
/** La mission possède deux palettes dehors afin de tester le choix alternatif et la reprise supervisée. */
function missionFixture(overrides: Partial<PalletExitMissionDetails> = {}): PalletExitMissionDetails {
  return { id: "mission", code: "RPM-2026-000001", version: 7, stopRequestedAt: null, stopReason: null, requiresReplanning: false,
    status: "WAITING_RESTACK", currentAction: "RESTACK", targetPalletCodes: ["PAL-TARGET"], blockerPalletCodes: ["PAL-BLOCK-A", "PAL-BLOCK-B"],
    removedPalletCodes: ["PAL-BLOCK-A", "PAL-BLOCK-B"], shippedPalletCodes: ["PAL-TARGET"], restackedPalletCodes: [], totalPalletCount: 3, blockerCount: 2,
    rackLabels: ["SITE / ZONE A1 01"], reason: null, createdByDisplayName: "Responsable", createdAt: "2026-01-01T00:00:00Z", updatedAt: "2026-01-01T00:00:00Z",
    request: { productId: "product" }, plan: { id: "plan", selectedPallets: [], palletCount: 1, totalQuantity: 1, unitLabel: "pièce",
      targetQuantity: 1, quantityGap: 0, missingQuantity: 0, surplusQuantity: 0, quantityCoveragePercent: 100, uniqueRackCount: 1,
      rackKeys: ["SITE::ZONE::A1::1"], blockedByPalletCodes: ["PAL-BLOCK-A", "PAL-BLOCK-B"], depthBlockedByPalletCodes: [], heightBlockedByPalletCodes: [],
      accessCost: { estimatedSeconds: 0, estimatedMinutes: 0, palletPickSeconds: 0, blockerHandlingSeconds: 0, depthBlockerHandlingSeconds: 0,
        heightBlockerHandlingSeconds: 0, depthTravelSeconds: 0, liftSeconds: 0, approachTravelSeconds: 0, rackManeuverSeconds: 0, rackSwitchSeconds: 0, fifoPenaltySeconds: 0, score: 0 },
      selectionScore: { total: 0, accessScore: 0, dlcScore: 0, quantityScore: 0, routeScore: 0, blockerScore: 0, palletCountScore: 0, reasonCode: "BALANCED_SCORE" },
      selectionReason: "Test", warnings: [] }, pallets: [outsidePallet("PAL-BLOCK-A"), outsidePallet("PAL-BLOCK-B")], unavailableLocationCodes: [],
    nextInstruction: { action: "RESTACK", title: "Remettre la palette", description: "Remettez à l'adresse confirmée", palletCode: "PAL-BLOCK-A",
      destination: restackDestination(), availablePalletCodes: ["PAL-BLOCK-A", "PAL-BLOCK-B"] }, ...overrides };
}

/** Je simule deux lectures de douchette sans prendre les valeurs d'un bouton de confirmation. */
async function fillMissionScans(page:Page,palletCode:string,locationCode:string):Promise<void> {
  await page.getByLabel("Scanner la palette",{exact:true}).fill(palletCode);
  await page.getByLabel("Scanner l'emplacement",{exact:true}).fill(locationCode);
}
