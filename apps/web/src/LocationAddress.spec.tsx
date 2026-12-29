/**
 * Je protège la lecture des adresses : deux zones homonymes doivent rester distinguables.
 * Une indication visuelle ne doit inventer ni le sol, ni l'accessibilité physique d'une palette.
 */
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { LocationAddress } from "./LocationAddress";

let container: HTMLDivElement;
let root: Root;
beforeEach(() => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(() => { act(() => root.unmount()); container.remove(); });

describe("Repères d'adresse terrain", () => {
  /** Je conserve tous les segments pour éviter de ranger dans un autre site à la même allée. */
  it("garde le code complet et les repères multisites sans inventer le sol ni le sens de chargement", () => {
    act(() => root.render(<LocationAddress code="USINE2-STOCK-A1-02-N1-P01" label="Destination" />));
    expect(container.querySelector(".location-address-code")?.textContent).toBe("USINE2-STOCK-A1-02-N1-P01");
    expect(container.textContent).toContain("Site USINE2 · Zone STOCK");
    expect(container.textContent).toContain("Allée A1 · Travée 02");
    expect(container.textContent).toContain("Niveau 1 · Profondeur 01");
    expect(container.textContent).not.toMatch(/sol|accessible|côté allée|entrée/iu);
  });

  /** Une occupation historique reste consultable même si son ancien code ne suit pas la convention. */
  it("affiche une adresse historique telle quelle et distingue une absence", () => {
    act(() => root.render(<LocationAddress code="Ancienne adresse" compact />));
    expect(container.textContent).toBe("Ancienne adresse");
    expect(container.querySelector(".location-address-landmarks")).toBeNull();
    act(() => root.render(<LocationAddress code={null} />));
    expect(container.textContent).toBe("Sans emplacement");
  });

  /** Une profondeur éloignée de l'allée n'est pas présentée comme une entrée opérateur. */
  it("ne promet pas un accès côté allée pour une position profonde", () => {
    act(() => root.render(<LocationAddress code="USINE1-RESERVE-A1-12-N3-P09" />));
    expect(container.textContent).toContain("Niveau 3 · Profondeur 09");
    expect(container.textContent).not.toContain("côté allée");
  });
});
