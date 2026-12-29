/**
 * Je représente deux travées et leur allée en projection axonométrique.
 * Ce dessin est décoratif. Il ne contient aucun code scannable, aucune adresse
 * et ne charge pas la carte réelle ni les données de l'entreprise.
 */
import { memo, useId, type ReactElement } from "react";

// Les deux axes du sol sont communs aux cartons, à la structure et au marquage.
// En gardant la verticale droite, je peux superposer les palettes sans déformer les étages.
const floor = "matrix(1 .27 .7 -.43 0 0)";
const face = "matrix(1 .27 0 -1 0 0)";
const side = "matrix(.7 -.43 0 -1 0 0)";
const bays = [0, 84, 168];
const columns = [...bays, 252];
const levels = [9, 56, 103];
type Load = "kraft" | "pair" | "stack" | "green" | null;

/** Une origine commune évite que les pieds du rack ou des colis flottent au-dessus du sol. */
function at(x: number, depth: number, height = 0): string {
  return `translate(${x + .7 * depth} ${.27 * x - .43 * depth - height})`;
}

/** Trois faces éclairées séparément rendent le carton lisible en petit format. */
function Carton({ width, height, light = false }: { width: number; height: number; light?: boolean }): ReactElement {
  const tape = width / 2 - 3;
  return <g>
    <g transform={`${at(width, 0)} ${side}`}>
      <rect width="44" height={height} fill={light ? "#bf935e" : "#b57b45"} />
      <path d={`M0 1h44M0 ${height - 1}h44`} stroke="#986334" opacity=".45" />
      <path d={`M0 ${height}h44v-4H0Z`} fill="#fff" opacity=".09" />
    </g>
    <g transform={face}>
      <rect width={width} height={height} fill={light ? "#f1d2a3" : "#e4ae72"} />
      <rect x={tape} y={height - 7} width="6" height="7" fill="#ffefcb" opacity=".85" />
      <path d={`M0 .6h${width}M0 ${height - .6}h${width}`} stroke="#a26736" opacity=".26" />
      <rect x="4" y="4" width="13" height="7.5" rx=".7" fill="#fffdf5" />
      <path d="M6 9h8M6 7h5M6 5.5h7" stroke="#675f51" strokeWidth=".85" opacity=".67" />
      {width > 40 && <path d="M53 6h7M55 8v5l-1.6-2m1.6 2 1.6-2m2.4-3v5l-1.6-2m1.6 2 1.6-2"
        fill="none" stroke="#946339" strokeWidth="1.15" />}
    </g>
    <g transform={`${at(0, 0, height)} ${floor}`}>
      <rect width={width} height="44" fill={light ? "#ffe9c4" : "#f9d59d"} />
      <rect x={tape} width="6" height="44" fill="#fff3d4" />
      <path d={`M${tape + 3} 0v44`} stroke="#c19665" opacity=".45" />
    </g>
  </g>;
}

/** Les fourreaux sombres et les traverses montrent la palette sous sa charge. */
function WoodPallet(): ReactElement {
  return <g>
    <g transform={face}>
      <rect width="68" height="8" fill="#9e683d" />
      <path d="M7 2h23v4H7zm31 0h23v4H38z" fill="#493826" />
      <path d="M0 1h68M0 7h68" stroke="#daa46e" strokeWidth="2" />
    </g>
    <g transform={`${at(68, 0)} ${side}`}>
      <rect width="48" height="8" fill="#865632" />
      <path d="M5 2h16v4H5zm22 0h16v4H27z" fill="#53341f" />
      <path d="M0 1h48M0 7h48" stroke="#be8651" strokeWidth="2" />
    </g>
    <rect transform={`${at(0, 0, 8)} ${floor}`} width="68" height="48" fill="#edc58e" />
  </g>;
}

/** Un bac nervuré alterne avec les cartons pour distinguer les volumes des deux rangées. */
function GreenBin(): ReactElement {
  return <g>
    <g transform={face}>
      <rect width="64" height="28" fill="#319f8d" />
      <path d="M0 22h64M2 3h60" stroke="#17675e" strokeWidth="2" />
      <path d="M5 5v15M11 5v15M53 5v15M59 5v15" stroke="#67bdab" strokeWidth="2" />
      <rect x="23" y="9" width="18" height="9" rx="1" fill="#eafff8" />
    </g>
    <g transform={`${at(64, 0)} ${side}`}>
      <rect width="44" height="28" fill="#177266" />
      <path d="M0 22h44M0 3h44" stroke="#15554e" strokeWidth="2" />
      <path d="M7 5v15M37 5v15" stroke="#329a87" strokeWidth="2" />
    </g>
    <g transform={`${at(0, 0, 28)} ${floor}`}>
      <rect width="64" height="44" fill="#6ec7b1" />
      <rect x="4" y="4" width="56" height="36" rx="2" fill="#4ab099" />
    </g>
  </g>;
}

/** Les montants, les lisses et les charges sont définis une seule fois.
 * Les instances SVG réutilisent ces pièces sans répéter leurs détails dans le DOM. */
function Components({ prefix }: { prefix: string }): ReactElement {
  return <defs>
    <g id={`${prefix}-pallet`}><WoodPallet /></g>
    <g id={`${prefix}-kraft`}><Carton width={64} height={32} /></g>
    <g id={`${prefix}-green`}><GreenBin /></g>
    <g id={`${prefix}-pair`}>
      <Carton width={31} height={30} light />
      <g transform={at(33, 0)}><Carton width={31} height={30} /></g>
    </g>
    <g id={`${prefix}-stack`}>
      <Carton width={64} height={15} />
      <g transform={at(0, 0, 16)}><Carton width={64} height={15} light /></g>
    </g>
    <g id={`${prefix}-post`}>
      <path d="M-3 0v-145l6 1.6v145Z" fill="#285568" />
      <path d="M-3-145 1-147.5 7-146 3-143.4Z" fill="#7794a1" />
      <path d="M3-143.4 7-146V-1L3 1.6Z" fill="#113847" />
      <path d="M-2-144V0" stroke="#638799" strokeWidth="1.5" />
      <path d="M.6-139V-9" stroke="#102f3f" strokeWidth="1.35" strokeDasharray="2.4 4.1" />
      <path d="M-5-4 3-2 9-5v5L3 3-5 1Z" fill="#1c4152" />
    </g>
    <g id={`${prefix}-frame`} transform={side} fill="none">
      <path d="M0 7 60 51 0 96 60 141M0 141h60M0 52h60M0 99h60M0 6h60"
        stroke="#1b4353" strokeWidth="5.5" />
      <path d="M0 8 60 52 0 97 60 142M0 142h60M0 53h60M0 100h60M0 7h60"
        stroke="#547b89" strokeWidth="2" />
    </g>
    <g id={`${prefix}-deck`}>
      <g transform={floor}>
        <rect width="252" height="60" fill="#b9c9c8" />
        <path d="M0 5h252M0 20h252M0 35h252M0 50h252" stroke="#e7eeea" strokeWidth="7" />
      </g>
      <g transform={face}>
        <path d="M0 0h252v-6H0Z" fill="#f57b30" />
        <path d="M0 0h252" stroke="#ffb568" strokeWidth="1.7" />
        <path d="M0-6h252" stroke="#b94d19" strokeWidth="1.55" />
        {bays.map(x => <rect key={x} x={x + 8} y="-5" width="10" height="3.3" fill="#fffbea" />)}
      </g>
    </g>
    <linearGradient id={`${prefix}-shade`} x1="0" x2="0" y1="0" y2="1">
      <stop stopColor="#0d3641" stopOpacity=".23" />
      <stop offset="1" stopColor="#0d3641" stopOpacity="0" />
    </linearGradient>
    <filter id={`${prefix}-shadow`} x="-30%" y="-70%" width="170%" height="250%">
      <feGaussianBlur stdDeviation="7" />
    </filter>
  </defs>;
}

/** Je dessine le fond, les charges puis les montants visibles. L'ordre des couches
 * conserve les ouvertures lorsqu'une case est vide, même en vue réduite. */
function Rack({ prefix, loads }: { prefix: string; loads: Load[][] }): ReactElement {
  return <g>
    <path d="M-1 0 251 68l50-30L48-30Z" fill="#174440" opacity=".21" />
    {columns.map(x => <use key={x} href={`#${prefix}-post`} transform={at(x, 60)} />)}
    {levels.map(z => <path key={z} transform={`${at(0, 60, z)} ${face}`} d="M0 0h252v-6H0Z" fill="#d66021" />)}
    {columns.slice(0, -1).map(x => <use key={x} href={`#${prefix}-frame`} transform={at(x, 0)} />)}
    {levels.map((z, level) => <g key={z} transform={at(0, 0, z)}>
      <use href={`#${prefix}-deck`} />
      {bays.map((x, bay) => {
        const cargo = loads[level]?.[bay];
        if (!cargo) return null;
        return <g key={x} transform={at(x + 8, 6)}>
          <use href={`#${prefix}-pallet`} />
          <use href={`#${prefix}-${cargo}`} transform={at(2, 2, 8)} />
        </g>;
      })}
      {level > 0 && <path transform={`matrix(1 .27 0 1 0 6)`} d="M0 0h252v25H0Z" fill={`url(#${prefix}-shade)`} />}
    </g>)}
    <use href={`#${prefix}-frame`} transform={at(252, 0)} />
    {columns.map(x => <use key={x} href={`#${prefix}-post`} transform={at(x, 0)} />)}
  </g>;
}

/** Je fais converger le regard vers l'allée avec les traits du sol et les ombres.
 * Les chevrons sont uniquement décoratifs et ne prescrivent aucun sens de circulation. */
function Floor({ prefix }: { prefix: string }): ReactElement {
  return <g>
    <g transform={`translate(45 235) ${floor}`} stroke="#7ea69e" strokeWidth="1.15" opacity=".26">
      {Array.from({ length: 27 }, (_, i) => <path key={i} d={`M-500 ${i * 50 - 400}h1350M${i * 50 - 500} -400v1350`} />)}
    </g>
    <g transform="translate(280 176)">
      <g transform={floor}>
        <path d="M-45-14h332M-45-102h332" fill="none" stroke="#e3b146" strokeWidth="3" />
        <path d="M-35-58h280" fill="none" stroke="#fff" strokeWidth="3" strokeDasharray="18 13" />
        <path d="M245-77l17 19-17 19m19-38 17 19-17 19" fill="none" stroke="#fff" strokeWidth="7" />
      </g>
    </g>
    <g filter={`url(#${prefix}-shadow)`} fill="#0c4545" opacity=".22">
      <path transform="translate(50 240)" d="M-8 0 255 74 365 13 103-58Z" />
      <path transform="translate(285 181)" d="M-8 0 255 74 365 13 103-58Z" />
      <path transform="translate(421 285)" d="M-3 0 69 21 117-6 44-27Z" />
    </g>
  </g>;
}

/** Le repère attire l'œil sur un colis fictif sans simuler une sélection de stock.
 * L'identifiant local évite les collisions si deux aperçus coexistent à l'écran. */
export const HomeRackIllustration = memo(function HomeRackIllustration(): ReactElement {
  const prefix = useId();
  return <svg className="home-rack-art" viewBox="0 -8 628 324" aria-hidden="true" focusable="false">
    <Components prefix={prefix} />
    <Floor prefix={prefix} />
    <g transform="translate(280 176)">
      <Rack prefix={prefix} loads={[["pair", "stack", "green"], [null, "kraft", "pair"], ["stack", null, "kraft"]]} />
    </g>
    <g transform="translate(45 235)">
      <Rack prefix={prefix} loads={[["kraft", null, "pair"], ["stack", "green", "kraft"], [null, "kraft", "stack"]]} />
    </g>
    <g transform="translate(421 285)">
      <use href={`#${prefix}-pallet`} />
      <use href={`#${prefix}-pair`} transform={at(2, 2, 8)} />
    </g>
    <g transform="translate(192 114)">
      <ellipse rx="18" ry="7" fill="#007c69" opacity=".25" />
      <ellipse rx="9" ry="3.7" fill="#007c69" stroke="white" strokeWidth="2.4" />
      <path d="M0-9C-6-15-23-32-23-43a23 23 0 1 1 46 0C23-32 6-15 0-9Z"
        fill="#008b75" stroke="#fff" strokeWidth="3.5" strokeLinejoin="round" />
      <circle cy="-43" r="8" fill="white" />
    </g>
  </svg>;
});
