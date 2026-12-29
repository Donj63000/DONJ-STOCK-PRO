/** Je vérifie le choix explicite du site et l'effacement d'une zone précédente sans écrire le stock. */
import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { InstallationSiteDto, OperationScopeInput } from "@rack-stock-pro/contracts";
import { OperationScopeFields } from "./operationScope";

let root: Root;
let container: HTMLDivElement;
const changed = vi.fn();
const sites: InstallationSiteDto[] = [
  { id: "1", code: "NORD", name: "Nord", zones: [{ id: "11", code: "STOCK", name: "Stock nord" }] },
  { id: "2", code: "SUD", name: "Sud", zones: [{ id: "22", code: "STOCK", name: "Stock sud" }] },
];
beforeEach(() => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  container = document.createElement("div"); document.body.appendChild(container); root = createRoot(container); changed.mockClear();
});
afterEach(async () => { await act(() => Promise.resolve(root.unmount())); container.remove(); });

/** Le petit écran de recette conserve l'état comme les formulaires métier réels. */
function Fixture({ single = false, allowAll = false }) {
  const [scope, setScope] = useState<OperationScopeInput>({});
  return <OperationScopeFields value={scope} sites={single ? sites.slice(0, 1) : sites} allowAll={allowAll}
    onChange={value => { changed(value); setScope(value); }} />;
}
async function select(label: string, value: string) {
  await act(() => {
    const input = container.querySelector<HTMLSelectElement>(`[aria-label="${label}"]`)!;
    input.value = value; input.dispatchEvent(new Event("change", { bubbles: true }));
    return Promise.resolve();
  });
}

it("exige le choix multi-site puis retire la zone devenue étrangère", async () => {
  await act(() => Promise.resolve(root.render(<Fixture />)));
  expect(changed).not.toHaveBeenCalled();
  await select("Site de travail", "1"); await select("Zone de travail", "11");
  expect(changed).toHaveBeenLastCalledWith({ siteId: "1", zoneId: "11" });
  await select("Site de travail", "2");
  expect(changed).toHaveBeenLastCalledWith({ siteId: "2" });
  expect(container.querySelector<HTMLSelectElement>('[aria-label="Zone de travail"]')?.value).toBe("");
});
it("résout le seul site pour une opération et garde la consultation globale explicite", async () => {
  await act(() => Promise.resolve(root.render(<Fixture single />)));
  expect(changed).toHaveBeenLastCalledWith({ siteId: "1" });
  await act(() => Promise.resolve(root.render(<Fixture key="global" single allowAll />)));
  expect(container.textContent).toContain("Tous les sites — consultation globale");
  expect(container.querySelector<HTMLSelectElement>('[aria-label="Site de travail"]')?.value).toBe("");
});
