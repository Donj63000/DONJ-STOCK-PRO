/** Je protège la correction d'une palette historique : une caractéristique archivée reste retirable et libère une place. */
import { act, useState, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PalletCharacteristicSelector } from "./PalletCharacteristicSelector";
import { getUiCapabilities, UiCapabilitiesContext } from "./uiCapabilities";
import type { UserRoleDto } from "@rack-stock-pro/contracts";
let root: Root;
let container: HTMLDivElement;
const archived = { id: "old", label: "Ancienne", archivedAt: "2026-01-01T00:00:00Z" };
const active = Array.from({ length: 10 }, (_, index) => ({ id: `tag-${index}`, label: `Active ${index}`, archivedAt: null }));
beforeEach(() => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  container = document.createElement("div"); document.body.appendChild(container); root = createRoot(container);
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(JSON.stringify({ items: active, total: active.length }), { status: 200 })));
});
afterEach(async () => { await act(async () => { root.unmount(); await Promise.resolve(); }); container.remove(); vi.unstubAllGlobals(); });

describe("caractéristique archivée", () => {
  /** Je protège aussi les filtres de consultation : choisir un tag ne donne pas le droit de modifier son référentiel. */
  it.each<{ role: UserRoleDto; canManage: boolean }>([
    { role: "READ_ONLY", canManage: false }, { role: "OPERATOR", canManage: false },
    { role: "FORKLIFT_DRIVER", canManage: false }, { role: "STOCK_MANAGER", canManage: true }, { role: "ADMIN", canManage: true },
  ])("respecte le droit de gestion pour $role", async ({ role, canManage }) => {
    await act(async () => { root.render(<UiCapabilitiesContext.Provider value={getUiCapabilities([role])}>
      <PalletCharacteristicSelector id="tags" label="Caractéristiques" selectedIds={[]} onChange={() => undefined} />
    </UiCapabilitiesContext.Provider>); await Promise.resolve(); });
    expect(Array.from(container.querySelectorAll("button")).some(button => button.textContent?.includes("Editeur de caracteristiques"))).toBe(canManage);
    expect(container.querySelector(".pallet-characteristic-trigger")).not.toBeNull();
  });
  it("permet le retrait même avec dix sélections puis interdit de la réajouter", async () => {
    function Form(): ReactElement {
      const [selected, setSelected] = useState([archived.id, ...active.slice(0, 9).map(value => value.id)]);
      return <PalletCharacteristicSelector id="tags" label="Caractéristiques" selectedIds={selected}
        selectedCharacteristics={[archived, ...active]} onChange={setSelected} />;
    }
    await act(async () => { root.render(<Form />); await Promise.resolve(); });
    const trigger = container.querySelector<HTMLButtonElement>(".pallet-characteristic-trigger");
    await act(async () => { trigger?.click(); await Promise.resolve(); });
    const old = container.querySelector<HTMLInputElement>('[aria-label="Ancienne"]');
    const remaining = container.querySelector<HTMLInputElement>('[aria-label="Active 9"]');
    expect(old?.checked).toBe(true); expect(old?.disabled).toBe(false); expect(remaining?.disabled).toBe(true);
    await act(async () => { old?.click(); await Promise.resolve(); });
    expect(old?.checked).toBe(false); expect(old?.disabled).toBe(true); expect(remaining?.disabled).toBe(false);
    expect(container.textContent).toContain("archive");
  });
});
