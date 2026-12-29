/**
 * Je dessine un schéma de principe sans charger WebGL. Tant que les niveaux et
 * profondeurs manquent, le pictogramme n'annonce aucun nombre d'emplacements.
 * La grille ensuite reflète uniquement la saisie, jamais une capacité validée.
 */
import type { ReactElement } from "react";
import type { RackAccessModeDto } from "@rack-stock-pro/contracts";

/** Un trait par niveau et par profondeur suffit, même pour une grande travée.
 * Une numérotation P01, P02 ne suffit pas à déduire le sens de chargement. */
export function RackEditorSketch({ levels, depths, accessMode, firstLevelOnGround }: {
  levels: number;
  depths: number;
  accessMode: RackAccessModeDto | "";
  firstLevelOnGround: boolean;
}): ReactElement {
  const ready = levels > 0 && depths > 0;
  const hasEntry = ready && accessMode === "SINGLE_SIDE_LIFO" && depths > 1;
  const width = Math.min(196, 104 * depths / levels);
  const height = Math.min(104, 196 * levels / depths);
  const left = (240 - width) / 2;
  const bottom = (132 + height) / 2;
  return <div className="editor-sketch">
    {hasEntry ? <LaneSketch levels={levels} depths={depths} ground={firstLevelOnGround} />
      : ready ? <svg viewBox="0 0 240 136" fill="none" aria-hidden="true">
      <rect x={left} y={bottom - height} width={width} height={height} fill="#ffffff" />
      {Array.from({ length: depths + 1 }, (_, index) =>
        <path key={index} d={`M${left + index * width / depths} ${bottom - height - 4}v${height + 8}`} stroke="#145278" strokeWidth={index === 0 || index === depths ? 3 : 1.5} />,
      )}
      {Array.from({ length: levels + 1 }, (_, index) =>
        <path key={index} d={`M${left} ${bottom - index * height / levels}h${width}`} stroke="#dc6917" strokeWidth={2} />,
      )}
    </svg> : <svg viewBox="0 0 240 136" fill="none" aria-hidden="true" strokeLinejoin="round" strokeLinecap="round">
      <path d="M25 101 134 57l84 33-109 44Z" fill="#dbeae7" />
      <path d="M57 83 126 56l58 23-68 29Z" fill="#fff" />
      <g stroke="#708f9d" strokeWidth="2">
        <path d="M57 19 126 58V11L57 87M116 112l68-76v47l-68-39" />
        <path d="M57 26 126 4M116 50l68-24" />
      </g>
      <g stroke="#145278" strokeWidth="5">
        <path d="M57 94V22M126 65V4M184 90V27M116 119V44" />
      </g>
      <path d="M57 87l59 24 68-28M57 33l59 24 68-25" stroke="#e97119" strokeWidth="5" />
      <path d="M41 25v70m-5-70h10m-10 70h10m83 34 68-28m-71 24 4 9m64-38 4 9" stroke="#568779" strokeWidth="1.5" />
    </svg>}
    <span>{hasEntry ? "Entrée côté allée · P01" : ready ? "Niveaux et positions" : "Schéma de principe"}</span>
  </div>;
}

/** Je dessine la file depuis l'allée, en perspective. Chaque niveau repose
 * sur les côtés. Le centre reste ouvert depuis le sol jusqu'en haut de la file. */
function LaneSketch({ levels, depths, ground }: {
  levels: number; depths: number; ground: boolean;
}): ReactElement {
  return <svg viewBox="0 0 240 136" fill="none" aria-hidden="true" strokeLinejoin="round">
    <path d="M37 118 91 82H149L203 118Z" fill="#e2ece9" />
    {[-1, 1].map(side => <g key={side}>
      {Array.from({ length: depths + 1 }, (_, index) => {
        const distance = index / depths;
        const x = 120 + side * (83 - 54 * distance);
        return <path key={index} d={`M${x} ${118 - 36 * distance}V${10 + 31 * distance}`}
          stroke="#145278" strokeWidth={index === 0 ? 4 : 1.4} />;
      })}
      {Array.from({ length: levels + 1 }, (_, level) => {
        if (ground && level === 0) return null;
        const fraction = level / levels;
        return <path key={level} d={`M${120 + side * 83} ${118 - fraction * 108}L${120 + side * 29} ${82 - fraction * 41}`}
          stroke="#52758b" strokeWidth="2.6" />;
      })}
    </g>)}
    <path d="M120 129V96m-8 9 8-9 8 9" stroke="#04785d" strokeWidth="3" strokeLinecap="round" />
  </svg>;
}
