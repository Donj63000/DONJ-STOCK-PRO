/**
 * Je protège l'accueil contre les faux états de préparation et les actions interdites au rôle courant.
 * Les listes ne sont vérifiées qu'à la demande ; une panne ne doit jamais devenir une preuve de liste vide.
 */
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AuthenticatedUserDto, InstallationDto, UserRoleDto } from "@rack-stock-pro/contracts";
import { HomeView } from "./HomeView";
import { getUiCapabilities, type MainViewKey } from "./uiCapabilities";
import { listPallets, listRacks } from "./apiClient";
import { listCatalogueEntries, listProducts } from "./catalogueApi";
import { getActivationEvidence } from "./importsApi";

vi.mock("./apiClient", () => ({ listPallets: vi.fn(), listRacks: vi.fn() }));
vi.mock("./catalogueApi", () => ({ listCatalogueEntries: vi.fn(), listProducts: vi.fn() }));
vi.mock("./importsApi", () => ({ getActivationEvidence: vi.fn() }));
let root: Root;
let container: HTMLDivElement;
const installation: InstallationDto = { companyName: "Entreprise de test", version: 1,
  sites: [{ id: "site", code: "SITE", name: "Site", zones: [{ id: "zone", code: "ZONE", name: "Zone" }] }] };

beforeEach(() => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.resetAllMocks();
  vi.mocked(listCatalogueEntries).mockResolvedValue({ items: [], total: 0, page: 1, pageSize: 1 });
  vi.mocked(listProducts).mockResolvedValue({ items: [], total: 0, page: 1, pageSize: 1 });
  vi.mocked(listRacks).mockResolvedValue({ racks: [], total: 0 });
  vi.mocked(listPallets).mockResolvedValue({ items: [], total: 0, page: 1, pageSize: 1 });
  vi.mocked(getActivationEvidence).mockResolvedValue({ firstPallet: false, printedLabel: false, verifiedScan: false, confirmedMovement: false, complete: false });
  container = document.createElement("div"); document.body.appendChild(container); root = createRoot(container);
});
afterEach(async () => { await act(async () => { root.unmount(); await Promise.resolve(); }); container.remove(); });

/** Je monte un rôle réel avec les capacités dérivées de ses droits, sans lui prêter d'autres permissions. */
async function renderHome(role: UserRoleDto = "ADMIN", known = true, data: InstallationDto | null = installation, onNavigate: (view: MainViewKey) => void = () => undefined): Promise<void> {
  const user: AuthenticatedUserDto = { id: "user", username: "test", displayName: "Utilisateur test", roles: [role] };
  await act(async () => { root.render(<HomeView user={user} capabilities={getUiCapabilities(user.roles)} installation={data}
    installationKnown={known} onNavigate={onNavigate} />); await Promise.resolve(); });
}
async function verify(): Promise<void> {
  const button = [...container.querySelectorAll("button")].find(value => value.textContent === "Vérifier la préparation");
  await act(async () => { button?.click(); await Promise.resolve(); });
}
function statuses(): string[] { return [...container.querySelectorAll(".home-setup-item .ui-badge")].map(value => value.textContent ?? ""); }

describe("accueil opérationnel", () => {
  /** L’illustration n’est pas un état de stock. Tous les rôles ouvrent la véritable carte sur demande. */
  it.each<UserRoleDto>(["READ_ONLY", "OPERATOR", "FORKLIFT_DRIVER", "STOCK_MANAGER", "ADMIN"])(
    "ouvre la carte depuis l’en-tête sans inventer d’emplacement pour %s",
    async role => {
      const navigate = vi.fn();
      await renderHome(role, false, null, navigate);
      const hero = container.querySelector(".home-hero");
      expect(hero?.querySelector(".home-rack-art")?.getAttribute("aria-hidden")).toBe("true");
      expect(hero?.querySelector("button")?.textContent).toBe("Ouvrir la carte");
      expect(container.textContent).not.toContain("Le nom de votre installation est enregistré");
      expect(navigate).not.toHaveBeenCalled();
      act(() => { hero?.querySelector("button")?.click(); });
      expect(navigate).toHaveBeenCalledExactlyOnceWith("rack-map");
      expect(listRacks).not.toHaveBeenCalled();
      expect(listPallets).not.toHaveBeenCalled();
    },
  );

  it.each<{ role: UserRoleDto; create: boolean; move: boolean; print: boolean; setup: boolean }>([
    { role: "READ_ONLY", create: false, move: false, print: false, setup: false },
    { role: "OPERATOR", create: true, move: false, print: false, setup: false },
    { role: "FORKLIFT_DRIVER", create: false, move: true, print: false, setup: false },
    { role: "STOCK_MANAGER", create: true, move: true, print: true, setup: false },
    { role: "ADMIN", create: true, move: true, print: true, setup: true },
  ])("présente les raccourcis permis pour $role", async ({ role, create, move, print, setup }) => {
    const navigate = vi.fn(); await renderHome(role, true, installation, navigate);
    const actions = container.querySelector(".home-action-grid");
    expect(actions?.textContent?.includes("Créer une palette")).toBe(create);
    expect(actions?.textContent?.includes("Déplacer une palette")).toBe(move);
    expect(actions?.textContent?.includes("Imprimer des étiquettes")).toBe(print);
    expect(actions?.textContent?.includes("Configurer l'entreprise")).toBe(setup);
    await act(async () => { actions?.querySelector<HTMLButtonElement>("button")?.click(); await Promise.resolve(); });
    expect(navigate).toHaveBeenCalledWith("scan");
    expect(container.querySelector("h1")).toBeNull();
  });

  it("montre seulement les preuves d'installation déjà lues et ne charge aucune liste automatiquement", async () => {
    await renderHome();
    expect(statuses()).toEqual(["Vérifié", "Vérifié", "Non vérifié", "Non vérifié", "Non vérifié", "Non vérifié", "Non vérifié"]);
    expect(listCatalogueEntries).not.toHaveBeenCalled(); expect(listProducts).not.toHaveBeenCalled();
    expect(listRacks).not.toHaveBeenCalled(); expect(listPallets).not.toHaveBeenCalled();
    expect(container.textContent).toContain("distincte de la capacité à y ranger une palette");
  });

  /** Le lecteur peut ouvrir ou refermer les explications sans déclencher le
   * chargement du stock et sans confondre des étapes inconnues avec des échecs. */
  it("affiche la progression réelle et déplie le guide sur demande sans requête", async () => {
    await renderHome();
    const toggle = container.querySelector<HTMLButtonElement>(".home-guide-toggle");
    const guide = container.querySelector<HTMLOListElement>("#home-setup-list");
    expect(container.querySelector(".home-guide-progress")?.textContent).toBe("2 étapes vérifiées sur 7");
    expect(toggle?.getAttribute("aria-controls")).toBe(guide?.id);
    expect(toggle?.getAttribute("aria-expanded")).toBe("false");
    expect(guide?.hidden).toBe(true);
    act(() => { toggle?.click(); });
    expect(toggle?.getAttribute("aria-expanded")).toBe("true");
    expect(guide?.hidden).toBe(false);
    act(() => { toggle?.click(); });
    expect(guide?.hidden).toBe(true);
    expect(listPallets).not.toHaveBeenCalled();
    expect(listRacks).not.toHaveBeenCalled();
    expect(getActivationEvidence).not.toHaveBeenCalled();
  });

  /** Une installation vierge doit expliquer les premières actions avant même
   * qu'un administrateur ait saisi le nom ou créé le premier emplacement. */
  it("ouvre le guide sur une installation vierge et permet de nommer l'entreprise", async () => {
    const navigate = vi.fn();
    await renderHome("ADMIN", true, { companyName: null, version: 0, sites: [] }, navigate);
    expect(container.querySelector<HTMLOListElement>("#home-setup-list")?.hidden).toBe(false);
    expect(container.querySelector(".home-guide-progress")?.textContent).toBe("0 étapes vérifiées sur 7");
    expect(container.querySelector(".home-hero button")?.textContent).toBe("Commencer la configuration");
    act(() => { container.querySelector<HTMLButtonElement>(".home-setup-item button")?.click(); });
    expect(navigate).toHaveBeenCalledExactlyOnceWith("installation");
  });

  /** Les trois gestes de terrain conservent leurs destinations même lorsque
   * des écrans secondaires ne figurent pas dans l'édition de démonstration. */
  it("ouvre les raccourcis du cariste sans créer de mouvement ni charger le stock", async () => {
    const navigate = vi.fn();
    await renderHome("FORKLIFT_DRIVER", true, installation, navigate);
    const actions = container.querySelectorAll<HTMLButtonElement>(".home-action-grid button");
    act(() => { actions[0]?.click(); actions[1]?.click(); actions[2]?.click(); });
    expect(navigate.mock.calls).toEqual([["scan"], ["stock"], ["pallet-movement"]]);
    expect(listPallets).not.toHaveBeenCalled();
    expect(getActivationEvidence).not.toHaveBeenCalled();
  });

  it("vérifie explicitement l'existence à partir des totaux serveur avec une ligne par liste paginée", async () => {
    vi.mocked(listCatalogueEntries).mockResolvedValue({ items: [], total: 1, page: 1, pageSize: 1 });
    vi.mocked(listProducts).mockResolvedValue({ items: [], total: 1, page: 1, pageSize: 1 });
    vi.mocked(listRacks).mockResolvedValue({ racks: [], total: 1 });
    vi.mocked(listPallets).mockResolvedValue({ items: [], total: 1, page: 1, pageSize: 1 });
    vi.mocked(getActivationEvidence).mockResolvedValue({ firstPallet: true, printedLabel: true, verifiedScan: true, confirmedMovement: true, complete: true });
    await renderHome(); await verify();
    expect(statuses()).toEqual(Array.from({ length: 5 }, () => "Vérifié"));
    expect(container.querySelector(".home-guide-progress")?.textContent).toBe("7 étapes vérifiées sur 7");
    expect(container.querySelector<HTMLOListElement>("#home-setup-list")?.hidden).toBe(false);
    expect(listCatalogueEntries).toHaveBeenCalledWith({ kind: "UNIT", pageSize: 1 });
    expect(listCatalogueEntries).toHaveBeenCalledWith({ kind: "SUPPORT", pageSize: 1 });
    expect(listProducts).toHaveBeenCalledWith({ pageSize: 1 }); expect(listPallets).toHaveBeenCalledWith({ scopeMode: "ALL_SITES", page: 1, pageSize: 1 });
  });

  /** Un dépôt sans catalogue ne peut pas commencer par la création d'une palette. */
  it("propose l'étape manquante après contrôle des listes", async () => {
    const navigate = vi.fn();
    vi.mocked(listProducts).mockResolvedValue({ items: [], total: 0, page: 1, pageSize: 1 });
    vi.mocked(listCatalogueEntries).mockResolvedValue({ items: [], total: 1, page: 1, pageSize: 1 });
    await renderHome("ADMIN", true, installation, navigate); await verify();
    expect(container.querySelector(".home-hero")?.textContent).toContain("une unité, un support et un produit");
    act(() => container.querySelector<HTMLButtonElement>(".home-hero button")?.click());
    expect(navigate).toHaveBeenCalledWith("catalogue");
  });

  it("garde une erreur comme état inconnu et distingue les listes effectivement vides", async () => {
    vi.mocked(listCatalogueEntries).mockRejectedValue(new Error("indisponible"));
    vi.mocked(listRacks).mockRejectedValue(new Error("indisponible"));
    await renderHome(); await verify();
    expect(statuses()).toEqual(["Vérifié", "Vérifié", "Non vérifié", "Non vérifié", "À préparer", "À préparer", "À préparer"]);
    expect(container.textContent).toContain("Certaines étapes n'ont pas pu être vérifiées");
  });

  it("ne confond pas une installation inconnue avec une entreprise vide et réserve les liens de configuration", async () => {
    await renderHome("READ_ONLY", false, null);
    expect(statuses().slice(0, 2)).toEqual(["Non vérifié", "Non vérifié"]);
    await renderHome("READ_ONLY", true, { companyName: null, version: 0, sites: [] });
    expect(statuses().slice(0, 2)).toEqual(["À préparer", "À préparer"]);
    expect(container.textContent).toContain("préparée par un administrateur");
    expect([...container.querySelectorAll("button")].some(button => button.textContent === "Configurer l'entreprise")).toBe(false);
  });
});
