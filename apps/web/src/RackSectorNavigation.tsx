/**
 * Je rends explicite le périmètre des compteurs et du dessin. Les postes de
 * déplacement et la carte passent d'un groupe de travées au suivant sans
 * télécharger tous les emplacements de l'entreprise.
 */
import { useState, type ReactElement } from "react";
import type { RackMapOptions } from "@rack-stock-pro/contracts";

type Controls = {
  onChange: (page: number) => void;
  disabled: boolean;
};
type Directory = NonNullable<RackMapOptions["sectors"]>;
const GROUP_SIZE = 6;

/** Une petite zone conserve son affichage habituel, sans étape supplémentaire. */
export function RackSectorNavigation({ options, onChange, disabled }: Controls & {
  options: RackMapOptions;
}): ReactElement | null {
  // Les anciennes cartes sans métadonnées représentent déjà la zone entière.
  if (!options) return null;
  const { sector, sectorCount, scopeLocations, sectors } = options;
  if (!sector || !sectorCount || sectorCount < 2) return null;
  const entries = sectors?.length === sectorCount && sectors.every((row, i) => row.sector === i + 1)
    ? sectors : undefined;
  const current = entries?.[sector - 1];
  return <nav className="rack-sector-nav" aria-label="Secteurs de la carte">
    <button className="secondary-button" type="button" disabled={disabled || sector === 1}
      onClick={() => onChange(sector - 1)}>Secteur précédent</button>
    <div role="status">
      <strong>Secteur {sector} sur {sectorCount}</strong>
      {current && <RackBounds entry={current} />}
      <span>{scopeLocations?.toLocaleString("fr-FR")} emplacements au total. Les filtres et les compteurs des racks concernent ce secteur.</span>
    </div>
    <button className="secondary-button" type="button" disabled={disabled || sector >= sectorCount}
      onClick={() => onChange(sector + 1)}>Secteur suivant</button>
    {entries && current && <SectorDirectory key={[current.firstRack, sector, sectorCount].join(":")}
      entries={entries} sector={sector} onChange={onChange} disabled={disabled} />}
  </nav>;
}

/** L'adresse complète distingue des travées homonymes dans des zones différentes. */
function RackBounds({ entry }: { entry: Directory[number] }): ReactElement {
  return <span>De <span>{entry.firstRack}</span> à <span>{entry.lastRack}</span> · <span>{entry.locationCount.toLocaleString("fr-FR")} emplacement{entry.locationCount > 1 ? "s" : ""}</span></span>;
}

/** Je ne monte que six lignes à la fois. Parcourir le sommaire n'interroge
 * pas le stock et ne modifie pas la destination d'un déplacement en cours. */
function SectorDirectory({ entries, sector, onChange, disabled }: Controls & {
  entries: Directory;
  sector: number;
}): ReactElement {
  const [offset, setOffset] = useState(() => Math.floor((sector - 1) / GROUP_SIZE) * GROUP_SIZE);
  const [input, setInput] = useState(String(sector));
  const target = Number(input);
  const valid = /^[1-9]\d*$/u.test(input) && target <= entries.length;
  const canJump = valid && !disabled && target !== sector;
  const end = Math.min(offset + GROUP_SIZE, entries.length);
  return <>
    <div className="rack-sector-jump">
      <label>Numéro de secteur
        <input type="text" inputMode="numeric" value={input} disabled={disabled}
          aria-invalid={!valid} onFocus={event => event.currentTarget.select()}
          onChange={event => setInput(event.currentTarget.value)}
          onKeyDown={event => {
            // Entrée doit changer la carte sans soumettre le formulaire de mouvement.
            if (event.key !== "Enter") return;
            event.preventDefault();
            if (canJump && !event.repeat) onChange(target);
          }} />
      </label>
      <button className="secondary-button" type="button" disabled={!canJump}
        onClick={() => onChange(target)}>Afficher</button>
      {!valid && <span role="alert">Entrez un numéro de 1 à {entries.length}.</span>}
    </div>
    <details className="rack-sector-directory">
      <summary>Sommaire des secteurs</summary>
      <div className="rack-sector-list">
        {entries.slice(offset, end).map(entry => <button type="button" key={entry.sector}
          aria-current={entry.sector === sector ? "page" : undefined}
          disabled={disabled || entry.sector === sector} onClick={() => onChange(entry.sector)}>
          <strong>Secteur {entry.sector}</strong>
          <RackBounds entry={entry} />
        </button>)}
      </div>
      {entries.length > GROUP_SIZE && <div className="rack-sector-pages">
        <button className="secondary-button" type="button" disabled={disabled || offset === 0}
          onClick={() => setOffset(offset - GROUP_SIZE)}>Groupe précédent</button>
        <span role="status">Secteurs {offset + 1} à {end} sur {entries.length}</span>
        <button className="secondary-button" type="button" disabled={disabled || end === entries.length}
          onClick={() => setOffset(end)}>Groupe suivant</button>
      </div>}
    </details>
  </>;
}
