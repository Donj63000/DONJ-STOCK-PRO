/**
 * Je reproduis les cas d’une installation neuve et d’une reprise après coupure.
 * Les dossiers et la session de test n’appartiennent à aucune installation réelle.
 */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { completeFirstRun, parseFirstRun, prepareFirstRun } from "./first-run";
import { provisionFirstRun, type SetupCookie } from "./first-run-api";
import { loadOrCreateRuntimeConfig } from "./runtime-config";
import { resolveRuntimePaths } from "./runtime-paths";

const input = { version: 1, edition: "company", companyName: "Atelier de test", siteCode: "site1", siteName: "Dépôt",
  zoneCode: "abc", zoneName: "Réserve", unit: "rouleau" };
const plan = parseFirstRun(input, "company");

function fixture() {
  const root = mkdtempSync(join(tmpdir(), "donj-test-fiche-"));
  const paths = resolveRuntimePaths({ isPackaged: true, executablePath: join(root, "donj.exe"), resourcesPath: root, desktopProjectDirectory: root });
  mkdirSync(paths.dataDirectory);
  const config = loadOrCreateRuntimeConfig(paths.runtimeConfigPath, paths.edition);
  return { paths, config, file: join(root, "first-run.json"), marker: join(paths.dataDirectory, "cluster.pending") };
}

describe("fiche de première installation", () => {
  it("autorise une entreprise vierge, le seul libellé de la démo, les accents et des choix indépendants", () => {
    expect(parseFirstRun({ version: 1, edition: "company" }, "company").siteCode).toBe("");
    expect(parseFirstRun({ version: 1, edition: "company", unit: "pièce" }, "company").unit).toBe("pièce");
    expect(parseFirstRun({ version: 1, edition: "trial", companyName: " Démo " }, "trial").companyName).toBe("Démo");
    expect(plan).toMatchObject({ zoneCode: "ABC", siteCode: "SITE1", zoneName: "Réserve" });
  });

  it("refuse les champs hors contrat, les groupes incomplets et les longueurs incompatibles", () => {
    for (const patch of [{ version: 2 }, { edition: "trial" }, { key: true }, { unit: null }, { unit: "é".repeat(65) },
      { companyName: "🏭".repeat(81) }, { siteName: "" }, { zoneCode: "" }, { zoneName: "\t" }, { siteCode: "a-b" },
      { siteCode: "", siteName: "" }, { siteCode: "ß" }, { zoneCode: "a".repeat(21) }]) {
      expect(() => parseFirstRun({ ...input, ...patch }, "company")).toThrow("invalide");
    }
    expect(() => parseFirstRun({ ...input, edition: "trial" }, "trial")).toThrow("invalide");
  });

  it("ignore toute fiche tardive et conserve le démarrage sans installateur", () => {
    const { paths, config, file, marker } = fixture();
    expect(prepareFirstRun(paths, config)).toBeNull();
    unlinkSync(marker);
    writeFileSync(file, "invalide");
    expect(prepareFirstRun(paths, config)).toBeNull();
  });

  it("refuse les doublons, le BOM, le mauvais encodage et les fichiers volumineux avant création de la base", () => {
    const { paths, config, file } = fixture();
    for (const invalid of ["{", '{"version":1,"version":1,"edition":"company"}', "\uFEFF" + JSON.stringify(input),
      Buffer.from([255, 254, 0]), "x".repeat(8193)]) {
      writeFileSync(file, invalid);
      expect(() => prepareFirstRun(paths, config)).toThrow("invalide");
    }
  });

  it("reprend la seule fiche authentifiée et conserve tout fichier de remplacement", () => {
    const { paths, config, file, marker } = fixture();
    writeFileSync(file, JSON.stringify(input));
    const pending = prepareFirstRun(paths, config)!;
    unlinkSync(marker);
    writeFileSync(file, "remplacée");
    expect(prepareFirstRun(paths, config)).toEqual(pending);
    expect(() => prepareFirstRun(paths, { ...config, installationId: "autre" })).toThrow("invalide");
    expect(completeFirstRun(paths, pending)).toBe(false);
    expect(readFileSync(file, "utf8")).toBe("remplacée");
    expect(prepareFirstRun(paths, config)).toBeNull();
  });

  it("retire la fiche consommée et neutralise un ancien témoin après succès", () => {
    const { paths, config, file } = fixture();
    writeFileSync(file, JSON.stringify(input));
    const pending = prepareFirstRun(paths, config)!;
    const state = join(paths.dataDirectory, "first-run.pending.json");
    const backup = readFileSync(state);
    writeFileSync(state, backup.toString().replace("Dépôt", "Autre"));
    expect(() => prepareFirstRun(paths, config)).toThrow("invalide");
    writeFileSync(state, backup);
    expect(completeFirstRun(paths, pending)).toBe(true);
    expect(existsSync(file)).toBe(false);
    writeFileSync(state, backup);
    expect(prepareFirstRun(paths, config)).toBeNull();
  });
});

// Je simule seulement les réponses de l’API. Une perte de réponse intervient
// après l’enregistrement du site pour vérifier le rapprochement à la relance.
function service() {
  const created: string[] = [];
  const cookies: SetupCookie[] = [];
  const zones: { name: string; code: string }[] = [];
  const sites: { id: string; code: string; name: string; zones: typeof zones }[] = [];
  const entries: { kind: string; label: string; archivedAt: null }[] = [];
  const data = { instanceId: "poste", version: 0, companyName: null as string | null, sites };
  const id = "34567890-3456-4567-8456-789012345678";
  const request = vi.fn((url: string, init: RequestInit) => {
    const route = new URL(url).pathname;
    expect(init.redirect).toBe("error");
    const csrf = "t".repeat(43);
    if (route === "/auth/desktop-session") {
      const headers = new Headers();
      for (const [key, value] of [["session","s".repeat(43)], ["csrf",csrf]]) {
        headers.append("set-cookie", "donj_stock_" + key + "=" + value + "; Path=/; Max-Age=43200; HttpOnly; SameSite=Strict");
      }
      return Response.json({ csrfToken: csrf }, { headers });
    }
    expect(new Headers(init.headers).get("x-csrf-token")).toBe(csrf);
    if (route === "/pallets") return Response.json({ total: 0 });
    if (!init.method) return Response.json(route === "/installation" ? data : { total: entries.length, items: entries });
    created.push(route);
    if (route === "/installation") { data.companyName = plan.companyName; data.version++; }
    else if (route === "/installation/sites") {
      sites.push({ id, name: plan.siteName, code: plan.siteCode, zones });
      throw new Error("réponse perdue");
    } else if (route === "/installation/sites/" + id + "/zones") zones.push({ code: plan.zoneCode, name: plan.zoneName });
    else if (route === "/catalogue/entries") entries.push({ kind: "UNIT", label: plan.unit, archivedAt: null });
    else throw new Error("route inattendue");
    return Response.json({}, { status: init.method === "PUT" ? 200 : 201 });
  });
  vi.stubGlobal("fetch", request);
  const apply = () => provisionFirstRun(plan, "poste", 3578, "éphémère", new AbortController().signal, () => true,
    cookie => { cookies.push(cookie); return Promise.resolve(); });
  return { apply, cookies, data, created };
}

describe("ouverture de la première session par Rust", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("ne livre les témoins HttpOnly qu’après contrôle, reprend au bon endroit et n’écrit jamais deux fois", async () => {
    const { apply, created, cookies } = service();
    await expect(apply()).rejects.toThrow("non confirmée");
    expect(cookies).toHaveLength(0);
    await apply();
    expect(cookies).toHaveLength(2);
    expect(cookies.every(value => value.httpOnly && value.sameSite === "strict")).toBe(true);
    await apply();
    expect(created).toHaveLength(4);
    expect(new Set(created).size).toBe(4);
  });

  it("bloque les écritures sur une identité différente et une entreprise déjà nommée", async () => {
    const { apply, created, data, cookies } = service();
    data.instanceId = "autre";
    await expect(apply()).rejects.toThrow("non confirmée");
    Object.assign(data, { instanceId: "poste", companyName: "Déjà configurée", version: 1 });
    await expect(apply()).rejects.toThrow("non confirmée");
    expect(created).toHaveLength(0);
    expect(cookies).toHaveLength(0);
  });
});
