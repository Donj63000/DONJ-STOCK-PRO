/**
 * Je sépare la première vue 3D de la fiche obtenue par la liste. J'observe
 * les pixels du canevas et j'actionne le vrai bouton de zoom dans le navigateur.
 * Je n'injecte ni réponse, ni caméra, ni temporisation dans l'application.
 */
import assert from "node:assert/strict";
import {writeFile} from "node:fs/promises";
import {join} from "node:path";

const repetitions = 20;

/** Le rang supérieur garde le 19e temps sur 20, même si le dernier paraît atypique.
 * Un échec ne devient jamais un temps nul ni une preuve de conformité. */
export function statistics(values) {
  const sorted = values.toSorted((a, b) => a - b);
  const n = sorted.length;
  return {
    n,
    median: n ? (sorted[Math.floor((n - 1) / 2)] + sorted[Math.floor(n / 2)]) / 2 : null,
    p95: n ? sorted[Math.ceil(n * .95) - 1] : null,
    max: sorted.at(-1) ?? null,
  };
}

/** Je rejette un fond vide et le bruit de quelques pixels. Sur l'aperçu
 * réduit, un changement doit concerner au moins 1 % des pixels et dépasser
 * 24 niveaux sur un canal. Ces seuils décrivent cette scène synthétique. */
export function comparePixels(pixels, previous) {
  assert.ok(pixels.length && pixels.length % 4 === 0);
  if (previous) assert.equal(previous.length, pixels.length);
  let dark = 0, vivid = 0, changed = 0;
  const count = pixels.length / 4;
  for (let at = 0; at < pixels.length; at += 4) {
    const red = pixels[at], green = pixels[at + 1], blue = pixels[at + 2];
    if (red + green + blue < 3 * 150) dark++;
    if (Math.max(red, green, blue) - Math.min(red, green, blue) > 40) vivid++;
    if (previous && Math.max(Math.abs(red - previous[at]), Math.abs(green - previous[at + 1]),
      Math.abs(blue - previous[at + 2])) > 24) changed++;
  }
  return {drawn: dark * 200 >= count && vivid * 200 >= count, moved: changed * 100 >= count, changed, count};
}

/** Le PNG provient de la surface affichée, indépendamment de la politique de
 * conservation du tampon WebGL. Le canevas hors écran sert uniquement au
 * décodage. Il n'est jamais ajouté à l'interface et n'intercepte aucun rendu. */
async function decode(page, png) {
  return page.evaluate(async encoded => {
    const data = Uint8Array.from(globalThis.atob(encoded), character => character.charCodeAt(0));
    const source = await globalThis.createImageBitmap(new globalThis.Blob([data], {type:"image/png"}));
    try {
      const probe = new globalThis.OffscreenCanvas(160, 90);
      const context = probe.getContext("2d");
      context.drawImage(source, 0, 0, probe.width, probe.height);
      return Array.from(context.getImageData(0, 0, probe.width, probe.height).data);
    } finally { source.close(); }
  }, png.toString("base64"));
}

/** Je date chaque capture à réception du PNG, avant son analyse. Un nouveau
 * contrôle est utile si le navigateur n'a pas encore présenté la scène. */
async function visibleFrame(page, canvas, start, previous) {
  const deadline = start + 30_000;
  do {
    const png = await canvas.screenshot();
    const captured = performance.now();
    const pixels = await decode(page, png);
    const check = comparePixels(pixels, previous);
    if (check.drawn && (!previous || check.moved)) {
      return {png, pixels, elapsed:Math.round(captured - start), changed:check.changed};
    }
  } while (performance.now() < deadline);
  throw new Error(previous ? "Le zoom ne change pas la scène." : "Le canevas reste vide.");
}

/** Je recharge la page complète à chaque ouverture et conserve le même compte.
 * Le premier passage reste inclus. La base, le navigateur et le serveur ne
 * sont donc pas remis à froid entre les passages. */
async function sample(page, origin, step, directory, n) {
  step("ouverture 3D " + n);
  const first = performance.now();
  const [response] = await Promise.all([
    page.waitForResponse(item => new URL(item.url()).pathname === "/api/storage-locations/rack-map"),
    page.goto(origin + "/?view=rack-map"),
  ]);
  assert.equal(response.status(), 200);
  const http = Math.round(performance.now() - first);
  await page.getByText("Secteur 1 sur 50", {exact:true}).waitFor();
  const shell = page.getByLabel("Scene 3D des racks", {exact:true});
  const canvas = shell.locator("canvas");
  const zoom = shell.getByRole("button", {name:"Zoom avant", exact:true});
  await canvas.waitFor();
  await zoom.click({trial:true});
  const controls = Math.round(performance.now() - first);
  step("première image 3D " + n);
  const before = await visibleFrame(page, canvas, first);
  step("effet du zoom " + n);
  const click = performance.now();
  await zoom.click();
  const after = await visibleFrame(page, canvas, click, before.pixels);
  // Je relis la taille et la portée après la mesure pour ne pas inclure
  // une seconde désérialisation de la réponse dans le chargement ordinaire.
  const bytes = await response.body();
  assert.ok(bytes.length <= 8 * 1024 * 1024);
  const data = JSON.parse(bytes.toString("utf8"));
  assert.equal(data.locations.length, 2500);
  assert.equal(data.options.scopeLocations, 125000);
  if (n === 1) {
    await writeFile(join(directory, "avant-zoom.png"), before.png);
    await writeFile(join(directory, "apres-zoom.png"), after.png);
  }
  return {n, http, controls, view:before.elapsed, zoom:after.elapsed,
    changedPixels:after.changed, sampledPixels:160*90, bytes:bytes.length};
}

/** Le rapport reste lisible même si une erreur interrompt la campagne.
 * Le plafond de la première vue ne sert pas de délai d'attente au navigateur. */
export async function inspectVolumeTimes({page, origin}, step, directory) {
  const samples = [];
  let errors = 0;
  const start = performance.now();
  try {
    for (let n = 1; n <= repetitions; n++) {
      const row = await sample(page, origin, step, directory, n);
      samples.push(row);
      console.log("3D " + n + " sur " + repetitions + ", vue " + row.view + " ms, zoom " + row.zoom + " ms.");
    }
  } catch (error) {
    errors++;
    throw error;
  } finally {
    const summary = Object.fromEntries(["http", "controls", "view", "zoom"].map(key =>
      [key, statistics(samples.map(item => item[key]))]));
    const complete = !errors && samples.length === repetitions;
    const result = {
      complete, errors, expected:repetitions, unit:"ms", elapsed:Math.round(performance.now() - start),
      profile:"release", client:"Vite", pallets:100000, locations:125000, sector:2500, users:1,
      viewport:page.viewportSize(), captureIncluded:true,
      viewP95: {target:1500, limit:3000,
        verdict:!complete ? "incomplet" : summary.view.p95 <= 1500 ? "cible atteinte"
          : summary.view.p95 <= 3000 ? "sous le plafond" : "plafond dépassé"},
      summary, samples,
    };
    console.table(summary);
    await writeFile(join(directory, "temps-3d.json"), JSON.stringify(result, null, 2));
  }
}
