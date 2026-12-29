/**
 * Je configure le premier poste par l’API du stock, sous la session locale
 * administrateur. Les droits, les versions et l’audit restent gérés par Rust.
 * Une réponse perdue se traite en relisant la situation réelle au démarrage suivant.
 */
import type { FirstRun } from "./first-run";

type Zone = { code: string; name: string };
type Site = Zone & { id: string; zones: Zone[] };
type Installation = { instanceId: string; companyName: string | null; version: number; sites: Site[] };
type Entries = { total: number; items: { kind: string; label: string; archivedAt: string | null }[] };
type Action = { method: "PUT" | "POST"; path: string; data: Record<string, string | number> };
export type SetupCookie = { name: string; value: string; url: string; path: "/"; httpOnly: true; sameSite: "strict"; expirationDate: number };

const demoName = "Démonstration DONJ STOCK PRO";
const mismatch = () => new Error("La configuration du poste ne correspond pas à la fiche initiale. Vérification requise.");

/** À chaque étape je reconnais seulement un préfixe exact des choix de la
 * fiche. Je n’écrase jamais un nom déjà choisi, même en cas d’interruption. */
function next(plan: FirstRun, current: Installation, entries: Entries | null): Action | null {
  const trial = plan.edition === "trial";
  const initial = trial ? demoName : null;
  const expected = plan.companyName || initial;
  const originalVersion = trial ? 1 : 0;
  const rename = current.companyName === initial && expected !== initial;
  const version = originalVersion + Number(!rename && expected !== initial);
  if (current.version !== version || (!rename && current.companyName !== expected)) throw mismatch();
  const first = current.sites[0];
  const zone = first?.zones[0];
  if (trial) {
    // Les adresses de l’exemple ne sont pas modifiables depuis l’installateur.
    if (current.sites.length !== 1 || first?.code !== "DEPOT" || first.zones.length !== 1 || zone?.code !== "RESERVE") throw mismatch();
  } else {
    if (!entries || entries.total !== entries.items.length || entries.total > 1 || current.sites.length > 1) throw mismatch();
    if (first && (rename || first.code !== plan.siteCode || first.name !== plan.siteName
      || !/^[0-9a-f-]{36}$/u.test(first.id) || first.zones.length > 1)) throw mismatch();
    if (zone && (zone.code !== plan.zoneCode || zone.name !== plan.zoneName)) throw mismatch();
    const item = entries.items[0];
    if (item && (rename || (plan.siteCode && !first) || (plan.zoneCode && !zone)
      || item.kind !== "UNIT" || item.label !== plan.unit || item.archivedAt !== null)) throw mismatch();
  }
  if (rename && expected) {
    return { method: "PUT", path: "/installation", data: { companyName: expected, expectedVersion: originalVersion } };
  }
  if (trial) return null;
  if (plan.siteCode && !first) {
    return { method: "POST", path: "/installation/sites", data: { code: plan.siteCode, name: plan.siteName } };
  }
  if (plan.zoneCode && first && !zone) {
    return { method: "POST", path: "/installation/sites/" + first.id + "/zones", data: { code: plan.zoneCode, name: plan.zoneName } };
  }
  if (plan.unit && entries?.total === 0) {
    return { method: "POST", path: "/catalogue/entries", data: { kind: "UNIT", label: plan.unit } };
  }
  return null;
}

/** Je ne transmets à Chromium que les deux cookies attendus. Le ticket,
 * le mot de passe du poste et l’en-tête CSRF ne passent jamais par un script de page. */
function cookies(response: Response, origin: string): SetupCookie[] {
  const values = response.headers.getSetCookie().map(line => {
    const found = /^(donj_stock_session|donj_stock_csrf)=([A-Za-z0-9_-]{43}); Path=\/; Max-Age=43200; HttpOnly; SameSite=Strict$/u.exec(line);
    if (!found) throw mismatch();
    return { name: found[1]!, value: found[2]!, url: origin, path: "/", httpOnly: true, sameSite: "strict",
      expirationDate: Math.floor(Date.now() / 1000) + 43200 } as const;
  });
  if (values.length !== 2 || values[0]!.name === values[1]!.name) throw mismatch();
  return values;
}

/** Je borne chaque appel et refuse toute redirection du ticket ou de la session.
 * Chaque opération est suivie d’une relecture. Le même démarrage ne répète
 * jamais une écriture dont le résultat est incertain. */
export async function provisionFirstRun(
  plan: FirstRun, installationId: string, port: number, ticket: string, signal: AbortSignal,
  running: () => boolean, storeCookie: (cookie: SetupCookie) => Promise<void>,
): Promise<void> {
  const origin = "http://127.0.0.1:" + port;
  const request = async (path: string, init: RequestInit, expected = 200): Promise<Response> => {
    signal.throwIfAborted();
    if (!running()) throw mismatch();
    const response = await fetch(origin + path, { ...init, redirect: "error", signal: AbortSignal.any([signal, AbortSignal.timeout(15_000)]) });
    if (response.status !== expected) throw mismatch();
    return response;
  };
  try {
    const response = await request("/auth/desktop-session", { method: "POST", headers: { origin, "X-StockPro-Desktop-Token": ticket } });
    const auth = await response.json() as { csrfToken: string };
    const tokens = cookies(response, origin);
    if (!tokens.some(token => token.name === "donj_stock_csrf" && token.value === auth.csrfToken)) throw mismatch();
    const headers = { origin, cookie: tokens.map(token => token.name + "=" + token.value).join("; "),
      "X-CSRF-Token": auth.csrfToken, "Content-Type": "application/json" };
    const read = async <T>(path: string): Promise<T> => (await request(path, { headers })).json() as Promise<T>;
    const stock = await read<{ total: number }>("/pallets?scopeMode=ALL_SITES&pageSize=1");
    if (stock.total !== (plan.edition === "trial" ? 7 : 0)) throw mismatch();
    const sent = new Set<string>();
    for (;;) {
      const current = await read<Installation>("/installation");
      if (current.instanceId !== installationId) throw mismatch();
      const entries = plan.edition === "company" ? await read<Entries>("/catalogue/entries?includeArchived=true") : null;
      const action = next(plan, current, entries);
      if (!action) break;
      if (sent.has(action.path) || sent.size >= 4) throw mismatch();
      sent.add(action.path);
      const result = await request(action.path, { method: action.method, headers, body: JSON.stringify(action.data) },
        action.method === "PUT" ? 200 : 201);
      await result.body?.cancel();
    }
    signal.throwIfAborted();
    for (const token of tokens) await storeCookie(token);
  } catch {
    // Je ne propage jamais les en-têtes HTTP ni les données nominatives vers le journal.
    throw new Error("Configuration initiale non confirmée. Relancez le logiciel pour reprendre la même fiche. Si l’échec persiste, faites contrôler le dossier de données.");
  }
}
