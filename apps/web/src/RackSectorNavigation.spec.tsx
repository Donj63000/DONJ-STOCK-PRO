/**
 * Je vérifie le changement de secteur depuis la carte ou un formulaire de
 * mouvement. Parcourir la liste ne doit ni charger le stock ni soumettre le formulaire.
 */
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { RackMapOptions } from "@rack-stock-pro/contracts";
import { RackSectorNavigation } from "./RackSectorNavigation";

let host: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
const change = vi.fn();
const submit = vi.fn();
const options: RackMapOptions = {
  aisles: [],
  sector: 1, sectorCount: 50, scopeLocations: 125000,
  sectors: Array.from({ length: 50 }, (_, index) => ({
    sector: index + 1,
    firstRack: "DEPOT-Z-A" + (index + 1) + "-01",
    lastRack: "DEPOT-Z-A" + (index + 1) + "-50",
    locationCount: 2500,
  })),
};

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

/** Le formulaire parent détecte toute validation accidentelle du mouvement. */
function render(data = options, disabled = false) {
  act(() => root.render(<form onSubmit={event => { event.preventDefault(); submit(); }}>
    <RackSectorNavigation options={data} disabled={disabled} onChange={change} />
  </form>));
}

function button(label: string): HTMLButtonElement {
  const match = Array.from(host.querySelectorAll("button")).find(item => item.textContent === label);
  if (!match) throw new Error("Bouton introuvable " + label);
  return match;
}

/** Je passe par le setter natif pour reproduire une saisie opérateur dans React. */
function enter(value: string) {
  const input = host.querySelector("input")!;
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  const event = new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true });
  act(() => { input.dispatchEvent(event); });
  expect(event.defaultPrevented).toBe(true);
}

describe("Sommaire des secteurs", () => {
  it("affiche les bornes, parcourt six groupes à la fois et atteint directement la fin", () => {
    render();
    expect(host.textContent).toContain("Secteur 1 sur 50");
    expect(host.querySelector('[role="status"]')?.textContent).toContain("De DEPOT-Z-A1-01 à DEPOT-Z-A1-50");
    expect(host.querySelector('[role="status"]')?.textContent).toContain((2500).toLocaleString("fr-FR") + " emplacements");
    expect(button("Secteur précédent").disabled).toBe(true);
    act(() => host.querySelector("summary")!.click());
    const rows = () => host.querySelectorAll<HTMLButtonElement>("details button:not(.secondary-button)");
    expect(rows()).toHaveLength(6);
    expect(rows()[0]?.disabled).toBe(true);
    expect(button("Groupe précédent").disabled).toBe(true);
    for (let i = 0; i < 8; i++) act(() => button("Groupe suivant").click());
    expect(rows()).toHaveLength(2);
    expect(rows()[1]?.textContent).toContain("DEPOT-Z-A50-50");
    expect(button("Groupe suivant").disabled).toBe(true);
    expect(change).not.toHaveBeenCalled();
    act(() => rows()[1]!.click());
    expect(change).toHaveBeenCalledExactlyOnceWith(50);
    expect(submit).not.toHaveBeenCalled();
  });

  it("refuse les numéros invalides et intercepte Entrée sans confirmer un mouvement", () => {
    render();
    for (const value of ["", "0", "51", "1.5", "2e1", "-3"]) {
      enter(value);
      expect(button("Afficher").disabled).toBe(true);
      expect(host.querySelector('[role="alert"]')?.textContent).toContain("1 à 50");
    }
    enter("1");
    expect(change).not.toHaveBeenCalled();
    enter("27");
    expect(change).toHaveBeenCalledExactlyOnceWith(27);
    render({ ...options, sector: 27 });
    expect(host.querySelector("input")?.value).toBe("27");
    expect(host.querySelector('[aria-current="page"]')?.textContent).toContain("DEPOT-Z-A27-01");
    expect(submit).not.toHaveBeenCalled();
  });

  it("désactive le saut et les raccourcis pendant une opération en cours", () => {
    render({ ...options, sector: 50 }, true);
    expect(host.querySelector("input")?.disabled).toBe(true);
    expect(host.querySelector("button:enabled")).toBeNull();
    render({ ...options, sector: 50 });
    expect(button("Secteur suivant").disabled).toBe(true);
    act(() => button("Secteur précédent").click());
    expect(change).toHaveBeenCalledExactlyOnceWith(49);
  });

  it("conserve la navigation sans sommaire et masque le volet des petites cartes", () => {
    render({ aisles: [], sector: 1, sectorCount: 3, scopeLocations: 6500 });
    expect(host.querySelector("details")).toBeNull();
    act(() => button("Secteur suivant").click());
    expect(change).toHaveBeenCalledExactlyOnceWith(2);
    render({ aisles: [] });
    expect(host.querySelector("nav")).toBeNull();
    render({ aisles: [], sector: 1, sectorCount: 1 });
    expect(host.querySelector("nav")).toBeNull();
  });
});
