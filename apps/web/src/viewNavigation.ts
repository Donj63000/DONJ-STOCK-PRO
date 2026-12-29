/** Je ne mets dans l'URL qu'une destination d'écran ; les sessions et intentions métier restent protégées ailleurs. */
import type { MainViewKey } from "./uiCapabilities";

/** Seul le lanceur local active cette sélection. Les rôles de la session restent
 * indispensables et le serveur contrôle toujours chaque lecture et écriture. */
export function isLocalStockDemo(): boolean {
  return import.meta.env.VITE_DONJ_RUST_DEMO === "1";
}

/** Je ne présente que les parcours couverts par docs/rust/stock-routes.txt.
 * L'accès temporaire ne donne pas le mot de passe de l'administrateur.
 * Je laisse donc les changements de compte et les invitations à l'édition normale. */
const demoViews = new Set<MainViewKey>([
  "home", "installation", "catalogue", "external-codes", "inventory", "anomalies", "batch-quality", "imports", "exports",
  "edit-pallet", "pallet-exit", "pallet-exit-missions", "outbound-orders", "transfers",
  "receipts", "add-pallet", "scan", "labels", "stock", "stock-summary", "pallet-movement", "rack-map", "rack-editor",
]);

export function isViewAvailable(view: MainViewKey): boolean {
  return !isLocalStockDemo() || demoViews.has(view);
}

/** Un lien ne donne aucun droit : le shell filtre encore la destination avec les rôles de la session courante. */
export function readViewFromUrl(allowed: readonly MainViewKey[], url = window.location.href): MainViewKey {
  const view = new URL(url).searchParams.get("view");
  return allowed.find(candidate => candidate === view && isViewAvailable(candidate)) ?? "home";
}

/** Je laisse les boutons précédent/suivant naviguer dans les seules vues acceptées par le garde du shell. */
export function writeViewToHistory(view: MainViewKey, replace = false): void {
  const url = new URL(window.location.href);
  if (!replace && url.searchParams.get("view") === view) return;
  url.searchParams.set("view", view);
  const state = { rackProView: view };
  if (replace) window.history.replaceState(state, "", `${url.pathname}${url.search}${url.hash}`);
  else window.history.pushState(state, "", `${url.pathname}${url.search}${url.hash}`);
}
