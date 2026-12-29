/** Je vérifie qu'un poste partagé reste verrouillé malgré une coupure réseau et qu'une nouvelle connexion attend l'ancienne révocation. */
import { beforeEach, describe, expect, it, vi } from "vitest";
const api = vi.hoisted(() => ({ getCurrentSession: vi.fn(), login: vi.fn(), logout: vi.fn(), clearSessionCredentials: vi.fn() }));
vi.mock("./apiClient", () => ({ ...api, ApiClientError: class extends Error { constructor(message: string, readonly status: number) { super(message); } } }));
const session = { user: { id: "operator", username: "operateur", displayName: "Opérateur", roles: ["OPERATOR"] }, csrfToken: "token-memory-only" };
beforeEach(() => { window.localStorage.clear(); vi.resetModules(); vi.clearAllMocks(); api.getCurrentSession.mockResolvedValue(session); api.login.mockResolvedValue(session); api.logout.mockResolvedValue(undefined); });

describe("verrou durable du navigateur", () => {
  it("conserve uniquement l'intention après une révocation en panne, y compris au rechargement du module", async () => {
    const client = await import("./browserSession");
    expect(client.lockBrowserSession().durable).toBe(true);
    api.logout.mockRejectedValueOnce(new Error("réseau coupé"));
    await expect(client.retryBrowserLogout()).rejects.toThrow("réseau coupé");
    vi.resetModules();
    const reloaded = await import("./browserSession");
    expect(reloaded.readBrowserLogoutIntent()?.status).toBe("REVOCATION_PENDING");
    const stored = window.localStorage.getItem(reloaded.browserLogoutStorageKey);
    expect(stored).not.toContain("operateur");
    expect(stored).not.toContain("token-memory-only");
    await reloaded.retryBrowserLogout();
    expect(reloaded.readBrowserLogoutIntent()?.status).toBe("SIGNED_OUT");
  });

  it("ne lance pas la nouvelle connexion avant la fin d'une révocation déjà en cours", async () => {
    const client = await import("./browserSession");
    let finishLogout: () => void = () => undefined;
    api.logout.mockImplementationOnce(() => new Promise<void>(resolve => { finishLogout = resolve; }));
    client.lockBrowserSession();
    const revoke = client.retryBrowserLogout();
    await vi.waitFor(() => expect(api.logout).toHaveBeenCalledOnce());
    const connect = client.loginBrowserSession({ username: "nouveau", password: "test" });
    expect(api.login).not.toHaveBeenCalled();
    finishLogout();
    await revoke;
    await connect;
    expect(api.logout).toHaveBeenCalledOnce();
    expect(api.login).toHaveBeenCalledOnce();
    expect(client.readBrowserLogoutIntent()).toBeNull();
  });

  it("refuse de connecter tant que l'ancienne session n'a pas pu être révoquée", async () => {
    const client = await import("./browserSession");
    client.lockBrowserSession();
    api.getCurrentSession.mockRejectedValueOnce(new Error("hors ligne"));
    await expect(client.loginBrowserSession({ username: "nouveau", password: "test" })).rejects.toThrow("hors ligne");
    expect(api.login).not.toHaveBeenCalled();
    expect(client.readBrowserLogoutIntent()?.status).toBe("REVOCATION_PENDING");
  });

  it("considère le 401 du serveur comme une session déjà close", async () => {
    const client = await import("./browserSession");
    const { ApiClientError } = await import("./apiClient");
    client.lockBrowserSession();
    api.getCurrentSession.mockRejectedValueOnce(new ApiClientError("déjà fermée", 401, null));
    await client.retryBrowserLogout();
    expect(api.logout).not.toHaveBeenCalled();
    expect(client.readBrowserLogoutIntent()?.status).toBe("SIGNED_OUT");
  });

  it("ferme la session créée si un autre onglet verrouille le poste pendant la connexion", async () => {
    const client = await import("./browserSession");
    let finishLogin: (value: typeof session) => void = () => undefined;
    api.login.mockImplementationOnce(() => new Promise(resolve => { finishLogin = resolve; }));
    const connect = client.loginBrowserSession({ username: "nouveau", password: "test" });
    await vi.waitFor(() => expect(api.login).toHaveBeenCalledOnce());
    client.lockBrowserSession();
    finishLogin(session);
    await expect(connect).rejects.toThrow("verrouillé depuis un autre onglet");
    expect(api.logout).toHaveBeenCalledOnce();
    expect(client.readBrowserLogoutIntent()?.status).toBe("REVOCATION_PENDING");
  });
});
