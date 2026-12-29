/**
 * Je représente les niveaux et profondeurs depuis les emplacements reçus du serveur.
 * Ce dialogue reste utilisable au clavier sans WebGL et rend le focus à son bouton d'ouverture.
 * Les couleurs et les textes décrivent l'accessibilité ; ils ne valident jamais un déplacement.
 */
import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactElement } from "react";
import { createPortal } from "react-dom";
import { X } from "lucide-react";
import type { RackMapLocation } from "@rack-stock-pro/contracts";
import { parseScannedCode } from "@rack-stock-pro/domain";
import { formatLocationAccessibility, isReachable, locationRestriction } from "./rackLocationAccess";

interface RackAccessibility2DDialogProps {
  readonly open: boolean;
  readonly locations: readonly RackMapLocation[];
  readonly targetLocationCode: string | null;
  readonly selectedPalletCodes?: readonly string[];
  readonly title?: string;
  readonly onClose: () => void;
}

interface RackAccessibilityPlan {
  /** Je distingue une adresse P01 d'une entrée physique confirmée pour cette travée. */
  readonly layout: "DEEP" | "SINGLE" | "FREE" | "UNKNOWN";
  /**
   * Position principale ayant servi à ouvrir le dialogue.
   * Elle reste utile pour le titre et pour garder un comportement compatible
   * avec la carte 3D classique.
   */
  readonly target: RackMapLocation;

  /**
   * Toutes les positions palettes qui font partie du plan opérateur dans ce rack.
   *
   * Correction du bug :
   * dans une mission de sortie multi-palettes, chaque palette sélectionnée du rack
   * doit être verte, pas seulement celle qui a ouvert le schéma.
   */
  readonly targetLocations: readonly RackMapLocation[];
  readonly targetLocationIds: ReadonlySet<string>;
  readonly targetPalletCodes: ReadonlySet<string>;

  readonly depths: readonly number[];
  readonly levels: readonly number[];
  readonly locationByCoordinate: ReadonlyMap<string, RackMapLocation>;

  /**
   * Bloqueurs externes uniquement.
   *
   * Les palettes déjà sélectionnées pour sortir restent des cibles vertes,
   * même si elles sont physiquement devant ou sous une autre cible du même plan.
   */
  readonly blockerCodes: ReadonlySet<string>;
  readonly orderedBlockers: readonly RackMapLocation[];
}

export function RackAccessibility2DDialog({
  open,
  locations,
  targetLocationCode,
  selectedPalletCodes = [],
  title = "Schéma 2D accessibilité",
  onClose,
}: RackAccessibility2DDialogProps): ReactElement | null {
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const previousFocusRef = useRef<Element | null>(null);
  const [activePageIndex, setActivePageIndex] = useState(0);

  const plans = useMemo(
    () => buildRackAccessibilityPlans(locations, targetLocationCode, selectedPalletCodes),
    [locations, selectedPalletCodes, targetLocationCode],
  );

  const pagesSignature = useMemo(() => buildPlansSignature(plans), [plans]);

  useEffect(() => {
    if (!open) {
      return;
    }

    // A chaque ouverture, on demarre sur le rack demande par la palette ciblee.
    // Les boutons precedent/suivant permettent ensuite de faire tourner toutes les pages de racks utiles.
    setActivePageIndex(findPreferredPageIndex(plans, targetLocationCode));
  }, [open, pagesSignature, plans, targetLocationCode]);

  useEffect(() => {
    if (!open) {
      return;
    }

    const rootElement = document.getElementById("root");
    const rootWasAlreadyInert = rootElement?.hasAttribute("inert") ?? false;
    const previousOverflow = document.body.style.overflow;

    previousFocusRef.current = document.activeElement;
    rootElement?.setAttribute("inert", "");
    document.body.style.overflow = "hidden";

    const focusTimer = window.setTimeout(() => {
      focusFirstDialogElement(dialogRef.current);
    }, 0);

    return () => {
      window.clearTimeout(focusTimer);
      if (rootElement && !rootWasAlreadyInert) {
        rootElement.removeAttribute("inert");
      }

      document.body.style.overflow = previousOverflow;

      if (previousFocusRef.current instanceof HTMLElement) {
        previousFocusRef.current.focus();
      }
    };
  }, [open]);

  if (!open) {
    return null;
  }

  const pageIndex = clampPageIndex(activePageIndex, plans.length);
  const activePlan = plans[pageIndex] ?? null;

  function goToPreviousPage(): void {
    setActivePageIndex((current) => wrapPageIndex(current - 1, plans.length));
  }

  function goToNextPage(): void {
    setActivePageIndex((current) => wrapPageIndex(current + 1, plans.length));
  }

  function goToPage(index: number): void {
    setActivePageIndex(clampPageIndex(index, plans.length));
  }

  return createPortal(
    <div className="rack-preview-backdrop" onMouseDown={(event) => event.currentTarget === event.target && onClose()}>
      <div
        ref={dialogRef}
        aria-labelledby="rack-access-2d-title"
        aria-modal="true"
        className="rack-preview-dialog rack-access-2d-dialog"
        role="dialog"
        tabIndex={-1}
        onKeyDown={(event) =>
          handleDialogKeyDown(
            event,
            dialogRef.current,
            onClose,
            plans.length > 1 ? goToPreviousPage : null,
            plans.length > 1 ? goToNextPage : null,
          )
        }
      >
        <header className="rack-preview-header rack-access-2d-header">
          <div>
            <p className="summary-kicker">Accessibilité cariste</p>
            <h2 id="rack-access-2d-title">{title}</h2>
          </div>

          <button
            className="icon-button rack-preview-close-button"
            type="button"
            aria-label="Fermer le schéma 2D"
            onClick={onClose}
          >
            <X size={20} aria-hidden="true" />
          </button>
        </header>

        {plans.length > 1 && (
          <RackAccessibility2DPageSwitcher
            activeIndex={pageIndex}
            plans={plans}
            onNext={goToNextPage}
            onPrevious={goToPreviousPage}
            onSelect={goToPage}
          />
        )}

        {activePlan ? (
          <RackAccessibility2DPlanView pageCount={plans.length} pageIndex={pageIndex} plan={activePlan} />
        ) : (
          <RackAccessibility2DEmpty targetLocationCode={targetLocationCode} />
        )}

        <footer className="rack-preview-footer rack-access-2d-footer">
          <p>Ce plan sert à se repérer. Le serveur vérifie chaque mouvement avant son enregistrement.</p>
          <button className="secondary-button" type="button" onClick={onClose}>
            Fermer le schéma
          </button>
        </footer>
      </div>
    </div>,
    document.body,
  );
}

function RackAccessibility2DPageSwitcher({
  activeIndex,
  plans,
  onNext,
  onPrevious,
  onSelect,
}: {
  readonly activeIndex: number;
  readonly plans: readonly RackAccessibilityPlan[];
  readonly onNext: () => void;
  readonly onPrevious: () => void;
  readonly onSelect: (index: number) => void;
}): ReactElement {
  return (
    <nav className="rack-access-2d-page-switcher" aria-label="Pages de racks du schéma 2D">
      <button className="secondary-button" type="button" onClick={onPrevious}>
        ← Rack précédent
      </button>

      <div className="rack-access-2d-page-tabs" role="group" aria-label="Racks concernés par la mission">
        {plans.map((plan, index) => {
          const isActive = index === activeIndex;

          return (
            <button
              key={readRackIdentityKey(plan.target)}
              className={isActive ? "is-active" : undefined}
              type="button"
              aria-current={isActive ? "page" : undefined}
              onClick={() => onSelect(index)}
            >
              <strong>{formatRackLabel(plan.target)}</strong>
              <small>
                Page {index + 1}/{plans.length} • {plan.targetLocations.length} palette
                {plan.targetLocations.length > 1 ? "s" : ""}
              </small>
            </button>
          );
        })}
      </div>

      <button className="secondary-button" type="button" onClick={onNext}>
        Rack suivant →
      </button>
    </nav>
  );
}

function RackAccessibility2DPlanView({
  pageCount,
  pageIndex,
  plan,
}: {
  readonly pageCount: number;
  readonly pageIndex: number;
  readonly plan: RackAccessibilityPlan;
}): ReactElement {
  // L'absence de croix ne garantit pas l'accès. Le serveur peut signaler une restriction
  // même lorsque les cases chargées ne permettent pas de situer la palette qui bloque.
  const blockerCount = plan.blockerCodes.size;
  const missingBlockers = blockerCount > plan.orderedBlockers.length;
  const emptyTarget = plan.targetPalletCodes.size === 0;
  const hasEntry = plan.layout === "DEEP";
  const restriction = plan.targetLocations.map(locationRestriction).find(Boolean);
  const restricted = plan.targetLocations.some(item => !isReachable(item));
  // Sur un terminal étroit, le premier obstacle doit être identifiable dès le résumé.
  const obstacle = plan.orderedBlockers[0];
  const accessLabel = restriction ?? (missingBlockers ? "Plan incomplet" : obstacle?.pallet
    ? `${blockerCount > 1 ? "Premier obstacle · " : ""}${obstacle.pallet.code} · N${obstacle.level} · P${String(obstacle.depth).padStart(2, "0")}`
    : restricted ? "Accès à vérifier" : emptyTarget ? "Sans palette" : "Accès direct");

  return (
    <div className="rack-access-2d-content">
      <section className="rack-access-2d-summary" aria-label="Résumé accessibilité 2D">
        <div>
          <span>{emptyTarget ? "Emplacement sélectionné" : plan.targetLocations.length > 1 ? "Palettes cibles" : "Palette cible"}</span>
          <strong>{formatTargetPalletSummary(plan.targetLocations)}</strong>
          <small>{formatTargetLocationSummary(plan.targetLocations)}</small>
        </div>

        <div>
          <span>{pageCount > 1 ? `Rack ${pageIndex + 1}/${pageCount}` : "Position"}</span>
          <strong>
            {formatRackLabel(plan.target)} • {formatTargetPositionSummary(plan.targetLocations)}
          </strong>
          <small>{hasEntry ? "Rack en profondeur" : plan.layout === "FREE" ? "Mode libre"
            : plan.layout === "SINGLE" ? "Une position par niveau" : "Configuration à vérifier"}</small>
        </div>

        <div className={blockerCount || restricted ? "is-blocked" : "is-clear"}>
          <span>Palettes qui bloquent le passage</span>
          <strong>{blockerCount}</strong>
          <small>{accessLabel}</small>
        </div>
      </section>

      <div className="rack-access-2d-rule" role="note">
        <strong>Repère</strong>
        <span>{restriction ? `${restriction}. Ne déplacez aucune palette vers ou depuis cette position.`
          : restricted && !blockerCount ? "Le serveur ne confirme pas le passage. Vérifiez la position avant toute intervention."
          : buildRuleText(plan)}</span>
      </div>

      <div className="rack-access-2d-stage" aria-label="Schéma 2D du rack">
        {hasEntry && <div className="rack-access-2d-entry" aria-hidden="true">
          <span>Entrée P01</span>
          <i />
        </div>}

        <div className="rack-access-2d-table-scroll" tabIndex={0} role="region" aria-label="Niveaux et positions du rack">
          <table className="rack-access-2d-table">
            <caption>{formatRackLabel(plan.target)} — {hasEntry ? "entrée côté P01 à gauche" : "niveaux et positions"}</caption>
            <thead>
              <tr>
                <th scope="col">Niveau</th>
                {plan.depths.map((depth) => (
                  <th key={`depth-${depth}`} scope="col">
                    P{depth.toString().padStart(2, "0")}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {plan.levels.map((level) => (
                <tr key={`level-${level}`}>
                  <th scope="row">N{level}</th>
                  {plan.depths.map((depth) => (
                    <RackAccessibility2DCell
                      key={`${level}-${depth}`}
                      depth={depth}
                      level={level}
                      location={plan.locationByCoordinate.get(buildCoordinateKey(level, depth)) ?? null}
                      plan={plan}
                    />
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      <div className="rack-access-2d-legend" aria-label="Légende schéma 2D accessibilité">
        <span>
          <i className={restricted ? "rack-access-2d-legend-restricted" : "rack-access-2d-legend-target"} aria-hidden="true" />
          {emptyTarget ? "Emplacement sélectionné" : "Palette sélectionnée"}
        </span>
        <span>
          <i className="rack-access-2d-legend-blocker" aria-hidden="true" />
          Palette sur le passage
        </span>
        <span>
          <i className="rack-access-2d-legend-occupied" aria-hidden="true" />
          Autre palette
        </span>
        <span>
          <i className="rack-access-2d-legend-empty" aria-hidden="true" />
          Emplacement vide
        </span>
      </div>

      <section className="rack-access-2d-sequence" aria-label="Ordre indicatif des palettes à déplacer">
        <h3>{blockerCount ? "Palettes sur le passage" : "Accès à la position"}</h3>
        {missingBlockers && <p role="alert">Certaines palettes signalées par le serveur ne figurent pas sur le plan. Vérifiez la situation avant tout mouvement.</p>}
        {plan.orderedBlockers.length > 0 ? (
          <ol>
            {plan.orderedBlockers.map((location) => (
              <li key={location.id}>
                <strong>{location.pallet?.code}</strong>
                <span>
                  N{location.level} • P{location.depth.toString().padStart(2, "0")} • {location.code}
                </span>
              </li>
            ))}
          </ol>
        ) : !missingBlockers && (
          <p>{restriction ? "Demandez au responsable du stock de vérifier la restriction."
            : emptyTarget ? "Cette case ne contient aucune palette. Sa disponibilité reste à vérifier avant le rangement."
            : restricted ? "Le serveur ne confirme pas l’accès direct à cette sélection. Vérifiez la fiche de la palette."
            : hasEntry ? "Aucune autre palette à retirer devant la sélection."
            : "Aucune palette ne bloque cette sélection."}</p>
        )}
      </section>
    </div>
  );
}

function RackAccessibility2DCell({
  depth,
  level,
  location,
  plan,
}: {
  readonly depth: number;
  readonly level: number;
  readonly location: RackMapLocation | null;
  readonly plan: RackAccessibilityPlan;
}): ReactElement {
  const palletCode = location?.pallet?.code ?? null;
  const isTarget = location !== null && plan.targetLocationIds.has(location.id);
  const isBlocker = palletCode !== null && plan.blockerCodes.has(normalizePalletCode(palletCode)) && !isTarget;
  const restriction = location && locationRestriction(location);
  const isRestricted = location !== null && !isReachable(location);

  const className = [
    "rack-access-2d-cell",
    location ? "has-location" : "is-missing-location",
    palletCode ? "is-occupied" : "is-empty",
    isTarget ? "is-target" : "",
    isRestricted ? "is-restricted" : "",
    isBlocker ? "is-blocker" : "",
  ]
    .filter(Boolean)
    .join(" ");

  return (
    <td>
      <div className={className} aria-label={buildCellAriaLabel({ depth, level, location, isTarget, isBlocker })}>
        <span className="rack-access-2d-position">
          N{level} P{depth.toString().padStart(2, "0")}{level === 1 && location?.isGroundLevel && " · Sol"}
        </span>

        {palletCode ? <strong title={palletCode}>{formatPalletShortCode(palletCode)}</strong> : <small>{location ? "Vide" : "Hors rack"}</small>}

        {isBlocker && (
          <span className="rack-access-2d-cross" aria-hidden="true">
            ×
          </span>
        )}

        {isTarget && !isRestricted && (
          <span className="rack-access-2d-check" aria-hidden="true">
            ✓
          </span>
        )}

        {isBlocker && <em>obstacle</em>}
        {isTarget && <em>cible</em>}
        {isRestricted && <em>{restriction ?? "Accès à vérifier"}</em>}
      </div>
    </td>
  );
}

function RackAccessibility2DEmpty({ targetLocationCode }: { readonly targetLocationCode: string | null }): ReactElement {
  return (
    <div className="rack-access-2d-empty" role="alert">
      <strong>Impossible d'afficher le schéma 2D.</strong>
      <p>
        La position cible {targetLocationCode ? `(${targetLocationCode}) ` : ""}n'est pas présente dans les données de
        rack chargées. Recharge la carte ou ouvre la vue depuis une palette avec emplacement courant.
      </p>
    </div>
  );
}

function buildRackAccessibilityPlans(
  locations: readonly RackMapLocation[],
  targetLocationCode: string | null,
  selectedPalletCodes: readonly string[],
): RackAccessibilityPlan[] {
  const selectedCodeSet = new Set(selectedPalletCodes.map(normalizePalletCode));
  const selectedCodeOrder = new Map(selectedPalletCodes.map((code, index) => [normalizePalletCode(code), index] as const));
  const target = targetLocationCode ? locations.find((location) => location.code === targetLocationCode) ?? null : null;
  const rackKeys = new Set<string>();

  if (target) {
    rackKeys.add(readRackIdentityKey(target));
  }

  for (const location of locations) {
    const palletCode = location.pallet?.code;

    if (palletCode && selectedCodeSet.has(normalizePalletCode(palletCode))) {
      rackKeys.add(readRackIdentityKey(location));
    }
  }

  if (rackKeys.size === 0 && target) {
    rackKeys.add(readRackIdentityKey(target));
  }

  return [...rackKeys]
    .map((rackKey) => {
      const rackLocations = locations.filter((location) => readRackIdentityKey(location) === rackKey).sort(compareRackLocations);
      const pageTarget = choosePageTargetLocation(rackLocations, target, selectedCodeOrder);

      return pageTarget ? buildRackAccessibilityPlanForTarget(rackLocations, pageTarget, selectedCodeSet) : null;
    })
    .filter((plan): plan is RackAccessibilityPlan => plan !== null)
    .sort((left, right) => compareRackAccessibilityPlans(left, right, selectedCodeOrder));
}

/** Je ne dessine une entrée que si la travée est explicitement en profondeur d'un seul côté.
 * La présence de P01 seule ne suffit pas. Si la carte est partielle, je ne pointe pas vers une colonne absente.
 */
function readRackLayout(rackLocations: readonly RackMapLocation[], depths: readonly number[]): RackAccessibilityPlan["layout"] {
  if (rackLocations.every(location => location.rackAccessMode === "FREE")) return "FREE";
  if (depths[0] !== 1 || !rackLocations.every(location => location.rackAccessMode === "SINGLE_SIDE_LIFO")) return "UNKNOWN";
  return depths.some(depth => depth > 1) ? "DEEP" : "SINGLE";
}

function buildRackAccessibilityPlanForTarget(
  rackLocations: readonly RackMapLocation[],
  target: RackMapLocation,
  selectedCodeSet: ReadonlySet<string>,
): RackAccessibilityPlan {
  const targetLocations = rackLocations.filter((location) => {
    const palletCode = location.pallet?.code ?? null;

    return location.id === target.id || (palletCode !== null && selectedCodeSet.has(normalizePalletCode(palletCode)));
  });

  const targetLocationIds = new Set(targetLocations.map((location) => location.id));
  const targetPalletCodes = new Set(
    targetLocations
      .map((location) => location.pallet?.code ?? null)
      .filter((code): code is string => code !== null)
      .map(normalizePalletCode),
  );
  const depths = [...new Set(rackLocations.map((location) => location.depth))].sort((left, right) => left - right);
  const levels = [...new Set(rackLocations.map((location) => location.level))].sort((left, right) => right - left);
  const locationByCoordinate = new Map(rackLocations.map((location) => [buildCoordinateKey(location.level, location.depth), location]));
  const blockerCodes = buildBlockerCodeSet(targetLocations, rackLocations, targetPalletCodes);
  const orderedBlockers = rackLocations
    .filter((location) => {
      const palletCode = location.pallet?.code;

      return palletCode !== undefined && blockerCodes.has(normalizePalletCode(palletCode));
    })
    .sort((left, right) => left.depth - right.depth || right.level - left.level || left.code.localeCompare(right.code));

  return {
    layout: readRackLayout(rackLocations, depths),
    target,
    targetLocations,
    targetLocationIds,
    targetPalletCodes,
    depths,
    levels,
    locationByCoordinate,
    blockerCodes,
    orderedBlockers,
  };
}

function choosePageTargetLocation(
  rackLocations: readonly RackMapLocation[],
  preferredTarget: RackMapLocation | null,
  selectedCodeOrder: ReadonlyMap<string, number>,
): RackMapLocation | null {
  if (preferredTarget && rackLocations.some((location) => location.id === preferredTarget.id)) {
    return preferredTarget;
  }

  const selectedLocations = rackLocations
    .filter((location) => {
      const palletCode = location.pallet?.code;

      return palletCode !== undefined && selectedCodeOrder.has(normalizePalletCode(palletCode));
    })
    .sort((left, right) => readSelectedLocationOrder(left, selectedCodeOrder) - readSelectedLocationOrder(right, selectedCodeOrder));

  return selectedLocations[0] ?? rackLocations[0] ?? null;
}

function buildBlockerCodeSet(
  targetLocations: readonly RackMapLocation[],
  rackLocations: readonly RackMapLocation[],
  targetPalletCodes: ReadonlySet<string>,
): Set<string> {
  const blockerCodes = new Set<string>();

  for (const target of targetLocations) {
    for (const rawBlockerCode of target.blockedByPalletCodes) {
      const blockerCode = normalizePalletCode(rawBlockerCode);

      if (!targetPalletCodes.has(blockerCode)) {
        blockerCodes.add(blockerCode);
      }
    }

    if (target.rackAccessMode !== "SINGLE_SIDE_LIFO") {
      continue;
    }

    for (const location of rackLocations) {
      const palletCode = location.pallet?.code;

      if (!palletCode || location.id === target.id) {
        continue;
      }

      const normalizedPalletCode = normalizePalletCode(palletCode);

      /**
       * Correction importante :
       * une palette sélectionnée dans la mission est une cible verte.
       * Elle ne doit jamais devenir une palette rouge à bouger dans ce schéma,
       * sinon le cariste croit qu'elle doit être sortie puis remise.
       */
      if (targetPalletCodes.has(normalizedPalletCode)) {
        continue;
      }

      if (location.depth < target.depth && location.level <= target.level) {
        blockerCodes.add(normalizedPalletCode);
      }
    }
  }

  return blockerCodes;
}

function compareRackAccessibilityPlans(
  left: RackAccessibilityPlan,
  right: RackAccessibilityPlan,
  selectedCodeOrder: ReadonlyMap<string, number>,
): number {
  return (
    readPlanSelectedOrder(left, selectedCodeOrder) - readPlanSelectedOrder(right, selectedCodeOrder) ||
    left.target.aisle.localeCompare(right.target.aisle) ||
    left.target.bay - right.target.bay
  );
}

function readPlanSelectedOrder(plan: RackAccessibilityPlan, selectedCodeOrder: ReadonlyMap<string, number>): number {
  const orders = plan.targetLocations.map((location) => readSelectedLocationOrder(location, selectedCodeOrder));

  return Math.min(...orders, Number.MAX_SAFE_INTEGER);
}

function readSelectedLocationOrder(location: RackMapLocation, selectedCodeOrder: ReadonlyMap<string, number>): number {
  const palletCode = location.pallet?.code;

  if (!palletCode) {
    return Number.MAX_SAFE_INTEGER;
  }

  return selectedCodeOrder.get(normalizePalletCode(palletCode)) ?? Number.MAX_SAFE_INTEGER;
}

function findPreferredPageIndex(plans: readonly RackAccessibilityPlan[], targetLocationCode: string | null): number {
  if (!targetLocationCode) {
    return 0;
  }

  const index = plans.findIndex(
    (plan) => plan.target.code === targetLocationCode || plan.targetLocations.some((location) => location.code === targetLocationCode),
  );

  return index >= 0 ? index : 0;
}

function buildPlansSignature(plans: readonly RackAccessibilityPlan[]): string {
  return plans
    .map((plan) => `${readRackIdentityKey(plan.target)}:${plan.targetLocations.map((location) => location.id).join("+")}`)
    .join("|");
}

function readRackIdentityKey(location: RackMapLocation): string {
  return `${location.siteCode}::${location.zoneCode}::${location.aisle}::${location.bay}`;
}

function formatRackLabel(location: RackMapLocation): string {
  return `Rack ${location.aisle}${location.bay.toString().padStart(2, "0")}`;
}

function clampPageIndex(index: number, pageCount: number): number {
  if (pageCount <= 0) {
    return 0;
  }

  return Math.min(pageCount - 1, Math.max(0, index));
}

function wrapPageIndex(index: number, pageCount: number): number {
  if (pageCount <= 0) {
    return 0;
  }

  return ((index % pageCount) + pageCount) % pageCount;
}

function compareRackLocations(left: RackMapLocation, right: RackMapLocation): number {
  return left.level - right.level || left.depth - right.depth || left.code.localeCompare(right.code);
}

function buildCoordinateKey(level: number, depth: number): string {
  return `${level}:${depth}`;
}

/** Dans la case compacte, je garde le numéro entier, même après le million. */
function formatPalletShortCode(code: string): string {
  const parsed = parseScannedCode(code).parsedCode;
  return parsed?.kind === "PALLET" ? `PAL-${parsed.code.slice(9)}` : code;
}

function normalizePalletCode(code: string): string {
  return code.trim().toUpperCase();
}

function formatTargetPalletSummary(targetLocations: readonly RackMapLocation[]): string {
  const palletCodes = targetLocations
    .map((location) => location.pallet?.code ?? null)
    .filter((code): code is string => code !== null);
  const firstCode = palletCodes[0] ?? "Sans palette";

  if (palletCodes.length <= 1) {
    return firstCode;
  }

  return `${firstCode} +${palletCodes.length - 1}`;
}

function formatTargetLocationSummary(targetLocations: readonly RackMapLocation[]): string {
  if (targetLocations.length === 0) {
    return "Aucune position cible";
  }

  if (targetLocations.length === 1) {
    return targetLocations[0]?.code ?? "Position cible";
  }

  return `${targetLocations.length} positions sélectionnées dans ce rack`;
}

function formatTargetPositionSummary(targetLocations: readonly RackMapLocation[]): string {
  if (targetLocations.length === 0) {
    return "Position cible";
  }

  if (targetLocations.length === 1) {
    const target = targetLocations[0];

    return target ? `N${target.level} • P${target.depth.toString().padStart(2, "0")}` : "Position cible";
  }

  const depthSummary = [...new Set(targetLocations.map((location) => `P${location.depth.toString().padStart(2, "0")}`))]
    .sort((left, right) => left.localeCompare(right))
    .join(", ");
  const levelSummary = [...new Set(targetLocations.map((location) => `N${location.level}`))]
    .sort((left, right) => left.localeCompare(right))
    .join(", ");

  return `${targetLocations.length} positions • ${levelSummary} • ${depthSummary}`;
}

function buildRuleText(plan: RackAccessibilityPlan): string {
  // Seule une travée LIFO effectivement profonde permet de donner une consigne directionnelle.
  if (plan.layout === "FREE") return "Les positions de ce rack sont en accès libre. Vérifiez le niveau et la position indiqués.";
  if (plan.layout === "SINGLE") return "Chaque niveau comporte une seule position. Vérifiez le niveau indiqué.";
  if (plan.layout === "UNKNOWN") return "Vérifiez la configuration de cette travée avant toute intervention.";
  if (plan.targetLocations.every(item => item.depth === 1)) {
    return "P01 est la première position du rack, du côté de l’allée.";
  }
  if (plan.targetLocations.length <= 1) {
    const level = plan.target.level === 1 ? "au niveau N1" : `des niveaux N1 à N${plan.target.level}`;
    return `Pour atteindre P${plan.target.depth.toString().padStart(2, "0")}, vérifiez les positions devant la cible ${level}. Les palettes situées sous la cible à la même profondeur restent en place.`;
  }

  const maxLevel = Math.max(...plan.targetLocations.map((location) => location.level));
  const maxDepth = Math.max(...plan.targetLocations.map((location) => location.depth));

  return `Pour ${plan.targetLocations.length} cibles dans le même rack, le cariste doit libérer les profondeurs devant les cibles jusqu'à P${maxDepth
    .toString()
    .padStart(2, "0")} et sur les niveaux nécessaires jusqu'à N${maxLevel}. Les autres palettes sélectionnées dans la mission restent des cibles.`;
}

function buildCellAriaLabel({
  depth,
  level,
  location,
  isTarget,
  isBlocker,
}: {
  readonly depth: number;
  readonly level: number;
  readonly location: RackMapLocation | null;
  readonly isTarget: boolean;
  readonly isBlocker: boolean;
}): string {
  const parts = [`Niveau ${level}`, `profondeur ${depth}`];

  if (!location) {
    return `${parts.join(", ")} : emplacement absent.`;
  }

  if (level === 1 && location.isGroundLevel) parts.push("au sol");
  if (location.pallet) {
    parts.push(`palette ${location.pallet.code}`);
  } else {
    parts.push("emplacement vide");
  }

  if (isTarget) {
    parts.push(location.pallet ? "palette cible du plan" : "emplacement sélectionné");
  }

  if (isBlocker) {
    parts.push("palette sur le passage");
  }
  if (!isReachable(location)) parts.push(formatLocationAccessibility(location));

  return `${parts.join(", ")}.`;
}

function handleDialogKeyDown(
  event: KeyboardEvent<HTMLDivElement>,
  dialogElement: HTMLDivElement | null,
  onClose: () => void,
  onPreviousPage: (() => void) | null,
  onNextPage: (() => void) | null,
): void {
  if (event.key === "Escape") {
    event.preventDefault();
    onClose();
    return;
  }

  // Si les cases dépassent l’écran, les flèches permettent de parcourir le tableau au clavier.
  if (event.target instanceof HTMLElement && event.target.classList.contains("rack-access-2d-table-scroll")
    && event.target.scrollWidth > event.target.clientWidth && ["ArrowLeft", "ArrowRight"].includes(event.key)) return;

  if (event.key === "ArrowLeft" && onPreviousPage) {
    event.preventDefault();
    onPreviousPage();
    return;
  }

  if (event.key === "ArrowRight" && onNextPage) {
    event.preventDefault();
    onNextPage();
    return;
  }

  if (event.key !== "Tab" || !dialogElement) {
    return;
  }

  const focusableElements = readFocusableDialogElements(dialogElement);

  if (focusableElements.length === 0) {
    event.preventDefault();
    dialogElement.focus();
    return;
  }

  const firstElement = focusableElements[0];
  const lastElement = focusableElements.at(-1);

  if (!firstElement || !lastElement) {
    event.preventDefault();
    dialogElement.focus();
    return;
  }

  if (event.shiftKey && document.activeElement === firstElement) {
    event.preventDefault();
    lastElement.focus();
    return;
  }

  if (!event.shiftKey && document.activeElement === lastElement) {
    event.preventDefault();
    firstElement.focus();
  }
}

function focusFirstDialogElement(dialogElement: HTMLDivElement | null): void {
  if (!dialogElement) {
    return;
  }

  const firstElement = readFocusableDialogElements(dialogElement)[0];

  if (firstElement) {
    firstElement.focus();
    return;
  }

  dialogElement.focus();
}

function readFocusableDialogElements(dialogElement: HTMLDivElement): HTMLElement[] {
  return [
    ...dialogElement.querySelectorAll<HTMLElement>(
      'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
    ),
  ].filter((element) => !element.hasAttribute("disabled") && element.getAttribute("aria-hidden") !== "true");
}
