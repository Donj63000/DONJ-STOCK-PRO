/** J'isole l'écran d'administration avec des réponses simulées. La version
 * locale ne demande jamais de mot de passe pour un service indisponible
 * et le secret d'un raccordement ne reste visible que sur demande. */
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ApiClientError, apiRequest } from "./apiClient";
import { IntegrationsView } from "./IntegrationsView";

vi.mock("./apiClient", async importOriginal => {
  const actual = await importOriginal<{ ApiClientError: typeof ApiClientError }>();
  return { ApiClientError: actual.ApiClientError, apiRequest: vi.fn() };
});

let root: Root, host: HTMLDivElement;
beforeEach(() => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => { root.unmount(); await Promise.resolve(); });
  host.remove();
  vi.resetAllMocks();
});

/** Une installation désactivée ne présente aucun formulaire de secret. */
it("explique l’absence du service puis contrôle une activation ultérieure", async () => {
  vi.mocked(apiRequest).mockRejectedValueOnce(new ApiClientError("Indisponible", 404, "NOT_FOUND"))
    .mockResolvedValueOnce({ items: [], total: 0 });
  await act(async () => { root.render(<IntegrationsView />); await Promise.resolve(); });
  expect(host.textContent).toContain("Raccordements désactivés");
  expect(host.querySelector("input")).toBeNull();
  await act(async () => { host.querySelector("button")!.click(); await Promise.resolve(); });
  expect(host.textContent).toContain("Nouveau raccordement");
  expect(host.textContent).toContain("sortir des palettes");
  expect(host.querySelector('input[type="password"]')).not.toBeNull();
});

/** Aucun secret ne doit être affiché pendant une consultation ou après
 * fermeture explicite de la seule réponse qui l'a fourni. */
it("présente les droits sans exposer la clé et efface le mot de passe après rotation", async () => {
  const item = { id: "1", status: "ACTIVE", name: "Outil test", rateLimitPerMinute: 60, dailyQuota: 500,
    keys: [{ id: "2", name: "Lecture", status: "ACTIVE", scopes: ["stock:read"] }] };
  const page = { items: [item], total: 1 };
  vi.mocked(apiRequest).mockResolvedValueOnce(page).mockResolvedValueOnce({ rawKey: "valeur-fictive", keyId: "3" }).mockResolvedValueOnce(page);
  await act(async () => { root.render(<IntegrationsView />); await Promise.resolve(); });
  expect(host.textContent).toContain("Lire le stock");
  expect(host.querySelector("code")).toBeNull();
  const password = host.querySelector<HTMLInputElement>('input[type="password"]')!;
  const reason = host.querySelector("textarea")!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(password, "test");
    password.dispatchEvent(new Event("input", { bubbles: true }));
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set?.call(reason, "Remplacement de recette");
    reason.dispatchEvent(new Event("input", { bubbles: true }));
    await Promise.resolve();
  });
  const button = [...host.querySelectorAll("button")].find(node => node.textContent?.startsWith("Remplacer le secret"))!;
  await act(async () => { button.click(); button.click(); await Promise.resolve(); });
  expect(apiRequest).toHaveBeenCalledTimes(3);
  expect(password.value).toBe("");
  expect(host.querySelector("code")?.textContent).toBe("valeur-fictive");
  await act(async () => { host.querySelector<HTMLButtonElement>("aside button")!.click(); await Promise.resolve(); });
  expect(host.querySelector("code")).toBeNull();
});
