/** Les quantités du serveur sont des textes décimaux. J'affiche la virgule
 * française et j'espace les milliers sans conversion en nombre flottant.
 * L'absence de mesure reste distincte d'une mesure égale à zéro. */
export function formatMeasure(value: string | null | undefined, unknown = "Non renseigné"): string {
  if (value == null || value === "") return unknown;
  const match = /^(-?)([0-9]+)(?:[.,]([0-9]+))?$/u.exec(value);
  if (!match) return value;
  const [, sign, integer, decimal] = match;
  const main = (integer ?? "").replace(/\B(?=(\d{3})+(?!\d))/gu, "\u202f");
  const fraction = (decimal ?? "").replace(/0+$/u, "");
  return `${sign}${main}${fraction ? "," + fraction : ""}`;
}

/** Une unité ne s'affiche qu'avec un poids réellement fourni. */
export function formatWeights(gross?: string | null, net?: string | null): string {
  const part = (amount: string | null | undefined, name: string) =>
    amount ? `${formatMeasure(amount)} kg ${name}` : `Poids ${name} non renseigné`;
  return `${part(gross, "brut")} / ${part(net, "net")}`;
}
