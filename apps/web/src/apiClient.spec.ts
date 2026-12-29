/**
 * Commentaire pedagogique :
 * Ce fichier concerne l interface utilisateur React utilisee sur PC et mobile.
 * Ce test explique le scenario verifie, le risque evite et la garantie attendue.
 * Je commente ce code pour qu un non-dev comprenne quel comportement est protege par le test.
 * Les commentaires expliquent l intention metier sans changer le comportement du code.
 */
import { afterEach, describe, expect, it, vi } from "vitest";

const originalFetch = globalThis.fetch;

afterEach(() => {
  document.cookie = "rsp_csrf=; Max-Age=0; path=/";
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  globalThis.fetch = originalFetch;
});

describe("apiClient", () => {
  /** La lecture d'une preuve ne rejoue jamais le POST, même lorsque son résultat est encore inconnu. */
  it("consulte le déplacement sans cache et conserve le statut 404", async () => {
    vi.resetModules();
    const key = "12345678-1111-4111-8111-111111111111";
    const request = vi.fn<typeof fetch>().mockResolvedValueOnce(new Response(JSON.stringify({ code: "MOVE_PROOF_UNAVAILABLE" }), { status: 404 }));
    globalThis.fetch = request;
    const client = await import("./apiClient");
    await expect(client.getMoveProof(key)).rejects.toMatchObject({ status: 404 });
    expect(request).toHaveBeenCalledOnce();
    expect(request.mock.calls[0]?.[0]).toBe(`http://127.0.0.1:3000/pallets/move-intents/${key}`);
    expect(request.mock.calls[0]?.[1]).toMatchObject({ method: "GET", cache: "no-store" });
  });
  it("conserve le statut et le code d'un refus de déplacement pour distinguer refus et résultat incertain", async () => {
    vi.resetModules();
    globalThis.fetch = vi.fn<typeof fetch>().mockResolvedValue(new Response(JSON.stringify({ code: "LOCATION_OCCUPIED", message: "Emplacement occupé." }), { status: 409 }));
    const client = await import("./apiClient");
    await expect(client.movePallet("PAL-2026-000001", { toLocationCode: "SITE-ZONE-A1-01-N1-P01", expectedVersion: 1, expectedSourceLocationCode: null }))
      .rejects.toMatchObject({ status: 409, code: "LOCATION_OCCUPIED", message: "Emplacement occupé." });
  });
  // Le cookie CSRF de api.exemple appartient à cet hôte ; seule la réponse bootstrap est lisible par app.exemple.
  it.each(["getCurrentSession", "createDesktopSession", "login"] as const)("emploie le CSRF renvoyé par %s sans cookie lisible", async operation => {
    vi.resetModules();
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValueOnce(new Response(JSON.stringify({ user: {}, csrfToken: "session-csrf" }), { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ kind: "RACK", code: "SITE-ZONE-A1-01", rack: null }), { status: 200 }));
    globalThis.fetch = fetchMock;
    const client = await import("./apiClient");
    if (operation === "login") await client.login({ username: "test", password: "test" });
    else await client[operation]();
    await client.resolveScannedCode({ code: "SITE-ZONE-A1-01" });
    expect(new Headers(fetchMock.mock.calls[1]?.[1]?.headers).get("X-CSRF-Token")).toBe("session-csrf");
    expect(document.cookie).not.toContain("session-csrf");
  });

  it("ignore un ancien bootstrap reçu après le verrouillage du poste", async () => {
    vi.resetModules();
    let finish: (response: Response) => void = () => undefined;
    const fetchMock = vi.fn<typeof fetch>().mockImplementationOnce(() => new Promise<Response>(resolve => { finish = resolve; }))
      .mockResolvedValueOnce(new Response("{}", { status: 200 }));
    globalThis.fetch = fetchMock;
    const client = await import("./apiClient");
    const bootstrap = client.getCurrentSession();
    client.clearSessionCredentials();
    finish(new Response(JSON.stringify({ user: {}, csrfToken: "stale-token" }), { status: 200 }));
    await bootstrap;
    await client.resolveScannedCode({ code: "SITE-ZONE-A1-01" });
    expect(new Headers(fetchMock.mock.calls[1]?.[1]?.headers).has("X-CSRF-Token")).toBe(false);
  });
  // Je reproduis le build Windows realise depuis une configuration intranet : seule
  // l'API de la fenetre locale doit recevoir les requetes, jamais le proxy ou un serveur tiers.
  it.each(["/api", "https://api.example.invalid"])(
    "ignore la base intranet %s en mode Windows et conserve l'origine locale", async configuredBase => {
      vi.stubEnv("MODE", "production");
      vi.stubEnv("VITE_DESKTOP_MODE", "true");
      vi.stubEnv("VITE_API_BASE_URL", configuredBase);
      vi.resetModules();
      const fetchMock = vi.fn<typeof fetch>(() => Promise.resolve(new Response("{}", {
        status: 200,
        headers: { "Content-Type": "application/json" },
      })));
      globalThis.fetch = fetchMock;

      const { createDesktopSession, resolveScannedCode } = await import("./apiClient");
      await createDesktopSession();
      await resolveScannedCode({ code: "PAL-2026-000001" });

      expect(fetchMock.mock.calls[0]?.[0]).toBe(`${window.location.origin}/auth/desktop-session`);
      expect(fetchMock.mock.calls[1]?.[0]).toBe(`${window.location.origin}/scan/resolve`);
      expect(new Headers(fetchMock.mock.calls[0]?.[1]?.headers).has("X-StockPro-Desktop-Token")).toBe(false);
    },
  );

  // Je preserve la configuration du deploiement web, qui peut legitiment utiliser une API separee.
  it("conserve une API distante configuree hors edition Windows", async () => {
    vi.stubEnv("MODE", "production");
    vi.stubEnv("VITE_DESKTOP_MODE", "false");
    vi.stubEnv("VITE_API_BASE_URL", "https://api.example.invalid");
    vi.resetModules();
    const fetchMock = vi.fn<typeof fetch>(() => Promise.resolve(new Response("{}", { status: 200 })));
    globalThis.fetch = fetchMock;

    const { resolveScannedCode } = await import("./apiClient");
    await resolveScannedCode({ code: "PAL-2026-000001" });

    expect(fetchMock.mock.calls[0]?.[0]).toBe("https://api.example.invalid/scan/resolve");
  });

  it("accepte une base API relative pour passer par le proxy Vite mobile", async () => {
    vi.stubEnv("MODE", "development");
    vi.stubEnv("VITE_API_BASE_URL", "/api");
    vi.resetModules();

    const fetchMock = vi.fn<typeof fetch>(() =>
      Promise.resolve(
        new Response(
          JSON.stringify({
            kind: "RACK",
            code: "USINE1-STOCK-E-02",
            rack: null,
          }),
          {
            status: 200,
            headers: {
              "Content-Type": "application/json",
            },
          },
        ),
      ),
    );
    globalThis.fetch = fetchMock;

    const { resolveScannedCode } = await import("./apiClient");

    await resolveScannedCode({ code: "USINE1-STOCK-E-02" });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0]?.[0]).toBe("/api/scan/resolve");
  });

  it("bascule sur le proxy API en developpement sans base API explicite", async () => {
    vi.stubEnv("MODE", "development");
    vi.stubEnv("DEV", true);
    vi.stubEnv("VITE_API_BASE_URL", "");
    vi.resetModules();

    const fetchMock = vi.fn<typeof fetch>(() =>
      Promise.resolve(
        new Response(
          JSON.stringify({
            kind: "RACK",
            code: "USINE1-STOCK-E-02",
            rack: null,
          }),
          {
            status: 200,
            headers: {
              "Content-Type": "application/json",
            },
          },
        ),
      ),
    );
    globalThis.fetch = fetchMock;

    const { resolveScannedCode } = await import("./apiClient");

    await resolveScannedCode({ code: "USINE1-STOCK-E-02" });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0]?.[0]).toBe("/api/scan/resolve");
  });

  it("envoie les cookies et le jeton CSRF navigateur sur les appels mutants", async () => {
    vi.stubEnv("MODE", "development");
    vi.stubEnv("VITE_API_BASE_URL", "/api");
    vi.resetModules();
    document.cookie = "rsp_csrf=csrf-test";

    const fetchMock = vi.fn<typeof fetch>(() =>
      Promise.resolve(
        new Response(
          JSON.stringify({
            kind: "RACK",
            code: "USINE1-STOCK-E-02",
            rack: null,
          }),
          {
            status: 200,
            headers: {
              "Content-Type": "application/json",
            },
          },
        ),
      ),
    );
    globalThis.fetch = fetchMock;

    const { resolveScannedCode } = await import("./apiClient");

    await resolveScannedCode({ code: "USINE1-STOCK-E-02" });

    const requestInit = fetchMock.mock.calls[0]?.[1];

    expect(requestInit?.credentials).toBe("include");
    expect(new Headers(requestInit?.headers).get("X-CSRF-Token")).toBe("csrf-test");
    expect(new Headers(requestInit?.headers).get("Accept")).toBe("application/json");
  });

  it("ouvre une session via /auth/login avec les cookies inclus", async () => {
    vi.stubEnv("MODE", "development");
    vi.stubEnv("VITE_API_BASE_URL", "/api");
    vi.resetModules();

    const fetchMock = vi.fn<typeof fetch>(() =>
      Promise.resolve(
        new Response(
          JSON.stringify({
            csrfToken: "csrf-test",
            user: {
              id: "1",
              username: "dev.admin",
              displayName: "Administrateur",
              roles: ["ADMIN"],
            },
          }),
          {
            status: 200,
            headers: {
              "Content-Type": "application/json",
            },
          },
        ),
      ),
    );
    globalThis.fetch = fetchMock;

    const { login } = await import("./apiClient");

    const session = await login({ username: "dev.admin", password: "secret-test" });
    const requestInit = fetchMock.mock.calls[0]?.[1];

    expect(fetchMock.mock.calls[0]?.[0]).toBe("/api/auth/login");
    expect(new Headers(requestInit?.headers).get("X-RackPro-Login")).toBe("1");
    expect(requestInit?.method).toBe("POST");
    expect(requestInit?.credentials).toBe("include");
    expect(readJsonBody(requestInit?.body)).toEqual({ username: "dev.admin", password: "secret-test" });
    expect(session.user.roles).toEqual(["ADMIN"]);
  });

  it("controle la session courante via /auth/session", async () => {
    vi.stubEnv("MODE", "development");
    vi.stubEnv("VITE_API_BASE_URL", "/api");
    vi.resetModules();

    const fetchMock = vi.fn<typeof fetch>(() =>
      Promise.resolve(
        new Response(
          JSON.stringify({
            csrfToken: "csrf-test",
            user: {
              id: "1",
              username: "dev.admin",
              displayName: "Administrateur",
              roles: ["ADMIN"],
            },
          }),
          {
            status: 200,
            headers: {
              "Content-Type": "application/json",
            },
          },
        ),
      ),
    );
    globalThis.fetch = fetchMock;

    const { getCurrentSession } = await import("./apiClient");

    await expect(getCurrentSession()).resolves.toMatchObject({
      user: { username: "dev.admin" },
      csrfToken: "csrf-test",
    });
    expect(fetchMock.mock.calls[0]?.[0]).toBe("/api/auth/session");
    expect(fetchMock.mock.calls[0]?.[1]?.credentials).toBe("include");
  });

  it("genere les filtres avances de consultation stock dans la query string", async () => {
    vi.stubEnv("MODE", "development");
    vi.stubEnv("VITE_API_BASE_URL", "/api");
    vi.resetModules();

    const fetchMock = vi.fn<typeof fetch>(() =>
      Promise.resolve(
        new Response(JSON.stringify({ items: [], total: 0, page: 1, pageSize: 20 }), {
          status: 200,
          headers: {
            "Content-Type": "application/json",
          },
        }),
      ),
    );
    globalThis.fetch = fetchMock;

    const { listPallets } = await import("./apiClient");

    await listPallets({
      q: "carton rouleau",
      familyId: "CARTON",
      formatId: "ROULEAU",
      storageCategoryId: "FRAGILE",
      palletSupportId: "H1_PLASTIC_1200_800",
      palletCharacteristicIds: ["1", "2"],
      lotNumber: "LOT-2026",
      dlcFrom: "2026-07-01",
      dlcTo: "2026-12-31",
      grossWeightMinKg: "100.5",
      grossWeightMaxKg: "650",
      netWeightMinKg: "90",
      netWeightMaxKg: "620.125",
      heightMinMm: 800,
      heightMaxMm: 1600,
      isMixed: false,
      aisle: "E",
      page: 2,
      pageSize: 20,
    });

    const requestInput = fetchMock.mock.calls[0]?.[0];

    if (typeof requestInput !== "string") {
      throw new Error("URL de consultation stock introuvable.");
    }

    const url = new URL(requestInput, "http://rack-stock-pro.local");

    expect(url.pathname).toBe("/api/pallets");
    expect(url.searchParams.get("palletSupportId")).toBe("H1_PLASTIC_1200_800");
    expect(url.searchParams.getAll("palletCharacteristicIds")).toEqual(["1", "2"]);
    expect(url.searchParams.get("lotNumber")).toBe("LOT-2026");
    expect(url.searchParams.get("dlcFrom")).toBe("2026-07-01");
    expect(url.searchParams.get("dlcTo")).toBe("2026-12-31");
    expect(url.searchParams.get("grossWeightMinKg")).toBe("100.5");
    expect(url.searchParams.get("netWeightMaxKg")).toBe("620.125");
    expect(url.searchParams.get("heightMinMm")).toBe("800");
    expect(url.searchParams.get("heightMaxMm")).toBe("1600");
    expect(url.searchParams.get("isMixed")).toBe("false");
  });

  it("deconnecte la session avec le jeton CSRF courant", async () => {
    vi.stubEnv("MODE", "development");
    vi.stubEnv("VITE_API_BASE_URL", "/api");
    vi.resetModules();
    document.cookie = "rsp_csrf=csrf-test";

    const fetchMock = vi.fn<typeof fetch>(() => Promise.resolve(new Response(null, { status: 204 })));
    globalThis.fetch = fetchMock;

    const { logout } = await import("./apiClient");

    await logout();

    const requestInit = fetchMock.mock.calls[0]?.[1];

    expect(fetchMock.mock.calls[0]?.[0]).toBe("/api/auth/logout");
    expect(requestInit?.method).toBe("POST");
    expect(new Headers(requestInit?.headers).get("X-CSRF-Token")).toBe("csrf-test");
  });

  it("expose le statut et le code des erreurs API", async () => {
    vi.stubEnv("MODE", "development");
    vi.stubEnv("VITE_API_BASE_URL", "/api");
    vi.resetModules();

    const fetchMock = vi.fn<typeof fetch>(() =>
      Promise.resolve(
        new Response(JSON.stringify({ code: "AUTH_REQUIRED", message: "Impossible : authentification obligatoire." }), {
          status: 401,
          headers: {
            "Content-Type": "application/json",
          },
        }),
      ),
    );
    globalThis.fetch = fetchMock;

    const { ApiClientError, getCurrentSession } = await import("./apiClient");

    await expect(getCurrentSession()).rejects.toMatchObject({
      name: "ApiClientError",
      status: 401,
      code: "AUTH_REQUIRED",
    });
    await expect(getCurrentSession()).rejects.toBeInstanceOf(ApiClientError);
  });

  it("desactive le diagnostic DB detaille sans flag explicite", async () => {
    vi.stubEnv("VITE_ENABLE_DETAILED_HEALTH", "");
    vi.resetModules();

    const { isDetailedHealthEnabled } = await import("./apiClient");

    expect(isDetailedHealthEnabled()).toBe(false);
  });

  it("active le diagnostic DB detaille uniquement avec un flag explicite", async () => {
    vi.stubEnv("VITE_ENABLE_DETAILED_HEALTH", "true");
    vi.resetModules();

    const { isDetailedHealthEnabled } = await import("./apiClient");

    expect(isDetailedHealthEnabled()).toBe(true);
  });
});

function readJsonBody(body: BodyInit | null | undefined): unknown {
  if (typeof body !== "string") {
    return null;
  }

  return JSON.parse(body) as unknown;
}
