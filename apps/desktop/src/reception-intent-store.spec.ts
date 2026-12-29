/**
 * Je vérifie le disque Windows réel : redémarrage, concurrence, cloisonnement et erreurs de lecture.
 * Une réception reste la même intention complète jusqu'à sa résolution, même sans référence au port HTTP.
 */
import { mkdtemp, mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve, sep } from "node:path";
import { describe, expect, it, onTestFinished } from "vitest";
import { ReceptionIntentStore, validateReceptionIntent, type ReceptionIntent } from "./reception-intent-store";

const instanceId = "12345678-1234-4123-8123-123456789012";
const scope = `${instanceId}:1`;
const key = "12345678-1234-4123-8123-123456789011";

/** Ces données représentent le corps exact envoyé au serveur ; aucun jeton de connexion n'est conservé. */
function intent(): ReceptionIntent {
  return { scope, request: { idempotencyKey: key, grossWeightKg: "20.125", heightMm: 900,
    palletSupportId: "support", locationCode: "TEST-STOCK-A1-01-N1-P01", storageCategoryId: null,
    palletCharacteristicIds: ["characteristic"], items: [{ productId: "product", quantity: "12", lotNumber: "L1", dlc: null, netWeightKg: "8.5" }] } };
}

/** Je nettoie uniquement le dossier temporaire que ce test vient de créer, jamais le dossier de données du logiciel. */
async function workspace(): Promise<{ directory: string; file: string }> {
  const directory = await mkdtemp(join(tmpdir(), "rackpro-reception-"));
  onTestFinished(async () => {
    if (!resolve(directory).startsWith(resolve(tmpdir()) + sep)) throw new Error("Dossier de test hors du répertoire temporaire.");
    await rm(directory, { recursive: true, force: true });
  });
  return { directory, file: join(directory, "DonJDevRackPro-data", "reception-intents.json") };
}

describe("intentions de réception Windows", () => {
  /** Une coupure avant la réponse du serveur Rust ne doit perdre ni le site ni la zone visés. */
  it("retrouve les adresses UUID du nouveau serveur sans assouplir les intentions historiques", async () => {
    const { file } = await workspace();
    const current = intent();
    current.scope = `${instanceId}:aabbccdd-2345-4567-8abc-123456789012`;
    current.request.siteId = "aabbccdd-2345-4567-8abc-123456789013";
    current.request.zoneId = "aabbccdd-2345-4567-8abc-123456789014";
    await new ReceptionIntentStore(file).save(current);
    expect(await new ReceptionIntentStore(file).load(current.scope)).toEqual(current);
    expect(() => validateReceptionIntent({ ...current, scope })).toThrow();
    for (const zoneId of ["0", "../site", "00000000-0000-0000-0000-000000000000", "2"]) {
      expect(() => validateReceptionIntent({ ...current, request: { ...current.request, zoneId } })).toThrow();
    }
  });

  it("retrouve le même UUID et le même corps après redémarrage, indépendamment de tout port", async () => {
    const { file, directory } = await workspace();
    const first = new ReceptionIntentStore(file);
    await expect(first.load(scope)).resolves.toBeNull();
    const request = intent(); await first.save(request);
    request.request.items[0]!.quantity = "99";
    const restarted = new ReceptionIntentStore(file);
    expect(await restarted.load(scope)).toEqual(intent());
    expect(await readdir(join(directory, "DonJDevRackPro-data"))).toEqual(["reception-intents.json"]);
    expect(JSON.parse(await readFile(file, "utf8"))).toEqual({ formatVersion: 1, intentions: [intent()] });
  });

  it("sérialise deux premières écritures et refuse le remplacement d'une réception incertaine", async () => {
    const { file } = await workspace();
    const first = new ReceptionIntentStore(file); const second = new ReceptionIntentStore(file);
    const other = intent(); other.request.idempotencyKey = "12345678-1234-4123-8123-123456789099";
    const results = await Promise.allSettled([first.save(intent()), second.save(other)]);
    expect(results.map(result => result.status)).toEqual(["fulfilled", "rejected"]);
    expect(await first.load(scope)).toEqual(intent());
    await first.save(intent());
    const changed = intent(); changed.request.items[0]!.quantity = "13";
    await expect(first.save(changed)).rejects.toThrow("réception à résoudre");
    expect(await second.load(scope)).toEqual(intent());
  });

  it("isole installations et opérateurs et ne retire que l'UUID résolu", async () => {
    const { file } = await workspace(); const store = new ReceptionIntentStore(file);
    const operator = { ...intent(), scope: `${instanceId}:2` };
    const company = { ...intent(), scope: "87654321-4321-4321-8321-210987654321:1" };
    await Promise.all([store.save(intent()), store.save(operator), store.save(company)]);
    await store.remove(scope, "12345678-1234-4123-8123-123456789099");
    expect(await store.load(scope)).toEqual(intent());
    await store.remove(scope, key);
    expect(await store.load(scope)).toBeNull();
    expect(await store.load(operator.scope)).toEqual(operator);
    expect(await store.load(company.scope)).toEqual(company);
  });

  it("refuse un fichier illisible, une panne de lecture ou une première écriture interrompue", async () => {
    const { file } = await workspace(); const store = new ReceptionIntentStore(file);
    await mkdir(join(file, ".."), { recursive: true });
    await writeFile(`${file}.test.pending`, "partiel");
    await expect(store.load(scope)).rejects.toThrow("interrompue");
    await writeFile(file, "{ tronqué");
    await expect(store.load(scope)).rejects.toThrow("illisible");
    await expect(store.save(intent())).rejects.toThrow("illisible");
    await rm(file); await mkdir(file);
    await expect(store.load(scope)).rejects.toThrow("ne peut pas être lu");
  });

  it("refuse les champs supplémentaires, les chemins et les fichiers contenant plusieurs intentions d'un opérateur", async () => {
    const { file } = await workspace(); const store = new ReceptionIntentStore(file);
    expect(() => validateReceptionIntent({ ...intent(), filename: "secret" })).toThrow("invalide");
    await expect(store.load("../autre-fichier")).rejects.toThrow("invalide");
    const withSecret = { ...intent(), request: { ...intent().request, token: "secret" } };
    await expect(store.save(withSecret)).rejects.toThrow("invalide");
    await mkdir(join(file, ".."), { recursive: true });
    await writeFile(file, JSON.stringify({ formatVersion: 1, intentions: [intent(), intent()] }));
    await expect(store.load(scope)).rejects.toThrow("plusieurs réceptions");
  });
});

/** Une réception au quai conserve ses valeurs NULL au redémarrage ; elles ne sont jamais converties en zéro. */
it("persiste site, document et mesures inconnues seulement avec une réception versionnée",async()=>{
 const {file}=await workspace();const store=new ReceptionIntentStore(file);const received=intent();
 received.request.siteId="1";received.request.receiptId="2";received.request.expectedReceiptVersion=3;
 received.request.locationCode="POS-DEPOT-STOCK-Q01";received.request.grossWeightKg=null;received.request.heightMm=null;
 await store.save(received);expect(await new ReceptionIntentStore(file).load(scope)).toEqual(received);
 const invalid=intent();invalid.request.grossWeightKg=null;expect(()=>validateReceptionIntent(invalid)).toThrow();
 received.request.expectedReceiptVersion=0;expect(()=>validateReceptionIntent(received)).toThrow();
});
