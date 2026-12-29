/** Je vérifie les ressources caméra tardives : Arrêter ou quitter la page doit empêcher tout scan et libérer les pistes. */
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ScanView } from "./ScanView";
const decoder = vi.hoisted(() => ({ decodeFromConstraints: vi.fn(), decodeFromVideoDevice: vi.fn() }));
vi.mock("@zxing/browser", () => ({ BrowserMultiFormatReader: class { decodeFromConstraints = decoder.decodeFromConstraints; decodeFromVideoDevice = decoder.decodeFromVideoDevice; } }));
// Deux dépôts peuvent utiliser le même code externe pour des objets différents.
vi.mock("./installationApi", () => ({ getInstallation: () => Promise.resolve({ companyName: null, version: 0,
  sites: ["A", "B"].map(code => ({ id: code, code, name: "Dépôt " + code, zones: [] })) }) }));
let root: Root;
let container: HTMLDivElement;
let mounted: boolean;
beforeEach(() => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  container = document.createElement("div"); document.body.appendChild(container); root = createRoot(container); mounted = true;
  vi.stubGlobal("fetch", vi.fn());
  Object.defineProperty(navigator, "mediaDevices", { configurable: true, value: { getUserMedia: vi.fn() } });
  decoder.decodeFromConstraints.mockReset(); decoder.decodeFromVideoDevice.mockReset();
});
afterEach(async () => { if (mounted) await act(async () => { root.unmount(); await Promise.resolve(); }); container.remove(); vi.unstubAllGlobals(); });
async function render(): Promise<void> { await act(async () => { root.render(<ScanView onViewRackMap={() => undefined} onMovePallet={() => undefined} />); await Promise.resolve(); }); }
async function click(text: string): Promise<void> { await act(async () => { [...container.querySelectorAll("button")].find(button => button.textContent?.trim() === text)?.click(); await Promise.resolve(); }); }

describe("annulation caméra", () => {
  /** Une image du dépôt précédent est inutilisable dès le changement de site,
   * y compris si l'opérateur relit ensuite la même étiquette à la douchette. */
  it.each(["caméra", "clavier"])("écarte la lecture du premier site et reprend au second par %s", async mode => {
    const previous = { stop: vi.fn() };
    const fresh = { stop: vi.fn() };
    decoder.decodeFromConstraints.mockResolvedValueOnce(previous).mockResolvedValueOnce(fresh);
    vi.mocked(fetch).mockResolvedValueOnce(new Response(JSON.stringify({
      kind: "PRODUCT", code: "B-ARTICLE", product: { name: "Article B", reference: "B-ARTICLE", unitLabel: "Pièce" },
    })));
    await render();
    const sites = container.querySelector<HTMLSelectElement>('[aria-label="Site des codes externes"]')!;
    const selectSite = (id: string) => act(async () => {
      sites.value = id;
      sites.dispatchEvent(new Event("change", { bubbles: true }));
      await Promise.resolve();
    });
    const readCode = (index: number, controls: typeof previous) => act(async () => {
      const callback = decoder.decodeFromConstraints.mock.calls[index]?.[2] as
        (result: { getText: () => string }, error: undefined, controls: typeof previous) => void;
      callback({ getText: () => "ARTICLE-42" }, undefined, controls);
      await Promise.resolve();
    });
    await selectSite("A");
    await click("Caméra arrière");
    await selectSite("B");
    expect(previous.stop).toHaveBeenCalled();
    expect(container.textContent).toContain("Caméra arrêtée");
    await readCode(0, previous);
    expect(fetch).not.toHaveBeenCalled();
    if (mode === "caméra") {
      await click("Caméra arrière");
      await readCode(1, fresh);
    } else {
      const input = container.querySelector<HTMLInputElement>('[aria-label="Code scan manuel"]')!;
      await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, "ARTICLE-42");
        input.dispatchEvent(new Event("input", { bubbles: true }));
        await Promise.resolve();
      });
      await click("Lire le code");
    }
    expect(fetch).toHaveBeenCalledOnce();
    const [url, options] = vi.mocked(fetch).mock.calls[0]!;
    expect(url).toMatch(/\/scan\/resolve$/u);
    if (typeof options?.body !== "string") throw new Error("Lecture sans requête JSON");
    expect(JSON.parse(options.body)).toEqual({ code: "ARTICLE-42", siteId: "B" });
    expect(container.textContent).toContain("Article B");
    await selectSite("A");
    expect(container.textContent).not.toContain("Article B");
  });

  /** La première étape est toujours l'identification. Un simple affichage
   * ne doit ni allumer la caméra ni préparer une opération d'écriture. */
  it("commence sur la lecture du code et annonce la prochaine réponse", async () => {
    await render();
    expect(container.querySelectorAll('[aria-current="step"]')).toHaveLength(1);
    expect(container.querySelector('[aria-current="step"]')?.textContent).toContain("Identifier");
    expect(container.querySelector('[aria-label="Resultat scan courant"]')?.getAttribute("aria-live")).toBe("polite");
    expect(container.querySelector(".scan-move-form")).toBeNull();
    expect(decoder.decodeFromConstraints).not.toHaveBeenCalled();
  });
  it.each(["stop", "unmount"])("libère les contrôles reçus après %s et ignore leur résultat", async action => {
    let acquired: (controls: { stop: () => void }) => void = () => undefined;
    decoder.decodeFromConstraints.mockImplementationOnce(() => new Promise(resolve => { acquired = resolve; }));
    await render(); await click("Caméra arrière");
    expect(decoder.decodeFromConstraints).toHaveBeenCalledOnce();
    const callback = decoder.decodeFromConstraints.mock.calls[0]?.[2] as (result: { getText: () => string }, error: unknown, controls: { stop: () => void }) => void;
    if (action === "stop") await click("Stop");
    else { await act(async () => { root.unmount(); await Promise.resolve(); }); mounted = false; }
    const controls = { stop: vi.fn() };
    await act(async () => { acquired(controls); await Promise.resolve(); callback({ getText: () => "PAL-2026-000001" }, undefined, controls); });
    expect(controls.stop).toHaveBeenCalled(); expect(fetch).not.toHaveBeenCalled();
    if (action === "stop") expect(container.textContent).toContain("Caméra arrêtée");
  });

  it("ne démarre pas le fallback après l'annulation d'une acquisition refusée tardivement", async () => {
    let rejectAcquisition: (error: Error) => void = () => undefined;
    decoder.decodeFromConstraints.mockImplementationOnce(() => new Promise((_resolve, reject) => { rejectAcquisition = reject; }));
    await render(); await click("Caméra arrière"); await click("Stop");
    await act(async () => { rejectAcquisition(new Error("permission refusée")); await Promise.resolve(); });
    expect(decoder.decodeFromVideoDevice).not.toHaveBeenCalled();
    expect(container.textContent).toContain("Caméra arrêtée");
    expect(container.querySelector('[role="alert"]')).toBeNull();
  });

  it("isole un redémarrage de l'ancienne génération caméra", async () => {
    let acquired: (controls: { stop: () => void }) => void = () => undefined;
    const fresh = { stop: vi.fn() };
    decoder.decodeFromConstraints.mockImplementationOnce(() => new Promise(resolve => { acquired = resolve; })).mockResolvedValueOnce(fresh);
    await render(); await click("Caméra arrière"); await click("Stop"); await click("Caméra arrière");
    const old = { stop: vi.fn() };
    await act(async () => { acquired(old); await Promise.resolve(); });
    expect(old.stop).toHaveBeenCalledOnce(); expect(fresh.stop).not.toHaveBeenCalled();
    expect(container.textContent).toContain("Caméra active");
    await click("Stop"); expect(fresh.stop).toHaveBeenCalledOnce();
  });
});
