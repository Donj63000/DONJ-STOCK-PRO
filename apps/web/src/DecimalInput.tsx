/**
 * Je laisse l'opérateur taper la virgule du clavier français ou le point d'une
 * balance. Je garde les chiffres tels quels pour contrôler la précision avant
 * enregistrement, sans confondre 125,5 kg et 1 255 kg.
 */
import type { ReactElement } from "react";

/** Les champs numériques natifs peuvent ignorer une virgule selon le navigateur.
 * Je ne retire jamais un caractère inconnu qui pourrait changer la valeur.
 * Le serveur et le formulaire vérifient ensuite les limites de chaque mesure. */
export function DecimalInput({ value, onValue, label, required = false }: {
  value: string;
  onValue: (value: string) => void;
  label?: string;
  required?: boolean;
}): ReactElement {
  return <input aria-label={label} type="text" inputMode="decimal" autoComplete="off"
    value={value} required={required} pattern="[0-9]{1,9}([.][0-9]{1,3})?"
    title="Utilisez un nombre positif avec au plus trois décimales, par exemple 125,5."
    onChange={event => onValue(event.target.value.replace(",", "."))} />;
}
