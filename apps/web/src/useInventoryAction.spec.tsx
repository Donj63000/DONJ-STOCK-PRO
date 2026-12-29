/** Je vérifie que l'inventaire et les anomalies affichent uniquement les alertes du contexte en cours. */
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { loadStockMutationIntent, saveStockMutationIntent } from "./stockMutationIntent";
import { useInventoryAction } from "./useInventoryAction";

vi.mock("./stockMutationIntent", () => ({ loadStockMutationIntent: vi.fn(), saveStockMutationIntent: vi.fn(), removeStockMutationIntent: vi.fn() }));

let root: Root;
let container: HTMLDivElement;

/** Je reproduis les deux indicateurs affichés par l'écran sans lancer de mouvement de stock. */
function InventoryStatus({ scope }: { scope: string | undefined }) {
  const { ready, error, run, busy } = useInventoryAction(scope);
  return <div><button disabled={!ready || busy} onClick={() => void run("/inventory/sessions/1/observations", { locationCode: "A" })}>Confirmer</button>{error && <p role="alert">{error}</p>}</div>;
}

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  container = document.createElement("div");
  root = createRoot(container);
  vi.mocked(saveStockMutationIntent).mockReset();
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(JSON.stringify({ id: "1" }))));
  vi.mocked(loadStockMutationIntent).mockReset().mockResolvedValue(null);
});

afterEach(() => {
  act(() => root.unmount());
  vi.unstubAllGlobals();
});

/** J’attends aussi le résultat de la lecture locale avant de vérifier l’état du bouton. */
async function displayScope(scope: string | undefined) {
  await act(async () => {
    root.render(<InventoryStatus scope={scope} />);
    await Promise.resolve();
  });
}

/** En accès direct, le serveur transmet l'identité après le premier affichage de la page. */
it("retire l'alerte d'identité après réception du contexte sans avoir à quitter l'écran", async () => {
  await displayScope(undefined);
  expect(container.querySelector("[role=alert]")?.textContent).toContain("l'identité");
  expect(container.querySelector("button")?.disabled).toBe(true);
  expect(loadStockMutationIntent).not.toHaveBeenCalled();

  await displayScope("depot:1");
  expect(loadStockMutationIntent).toHaveBeenCalledWith("depot:1:inventory", "WORKFLOW");
  expect(container.querySelector("[role=alert]")).toBeNull();
  expect(container.querySelector("button")?.disabled).toBe(false);
});

/** Une panne de lecture reste bloquante même si l'identité est désormais connue. */
it("affiche l'échec réel de lecture des confirmations et garde la validation désactivée", async () => {
  vi.mocked(loadStockMutationIntent).mockRejectedValueOnce(new Error("Stockage indisponible"));
  await displayScope(undefined);
  await displayScope("depot:1");
  expect(container.querySelector("[role=alert]")?.textContent).toBe("Stockage indisponible");
  expect(container.querySelector("button")?.disabled).toBe(true);
});

/** Je déclenche les deux clics dans le même rendu, avant que le bouton grisé puisse protéger le second. */
it("ne conserve et ne transmet qu'une observation lorsque le stockage local prend du temps", async () => {
  await displayScope("depot:1");
  let release = (): void => undefined;
  vi.mocked(saveStockMutationIntent).mockImplementationOnce(() => new Promise(resolve => { release = resolve; }));
  const button = container.querySelector("button")!;
  await act(async () => { button.click(); button.click(); await Promise.resolve(); });
  expect(saveStockMutationIntent).toHaveBeenCalledOnce();
  expect(fetch).not.toHaveBeenCalled();
  expect(button.disabled).toBe(true);
  await act(async () => { release(); await Promise.resolve(); });
  expect(fetch).toHaveBeenCalledOnce();
  expect(button.disabled).toBe(false);
});

/** Sans stockage durable, je n'émets aucune demande puis je rends la main à l'opérateur. */
it("permet une nouvelle tentative après un refus du stockage local", async () => {
  await displayScope("depot:1");
  vi.mocked(saveStockMutationIntent).mockRejectedValueOnce(new Error("Stockage plein"));
  const button = container.querySelector("button")!;
  await act(async () => { button.click(); await Promise.resolve(); });
  expect(fetch).not.toHaveBeenCalled();
  expect(container.textContent).toContain("Stockage plein");
  expect(button.disabled).toBe(false);
  await act(async () => { button.click(); await Promise.resolve(); });
  expect(fetch).toHaveBeenCalledOnce();
});
