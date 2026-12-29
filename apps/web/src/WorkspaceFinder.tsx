/**
 * Je permets de trouver un écran à partir de mots du terrain, sans connaître
 * son nom dans le menu. Cette recherche locale ne consulte ni ne modifie le stock.
 */
import { useEffect, useRef, useState, type ReactElement } from "react";
import { createPortal } from "react-dom";
import { ArrowRight, Compass, Search, type LucideIcon } from "lucide-react";
import { UiDialog } from "./ui";
import type { MainViewKey } from "./uiCapabilities";

interface Destination {
  readonly id: MainViewKey;
  readonly label: string;
  readonly description: string;
  readonly Icon: LucideIcon;
}

// L'ordre privilégie les gestes quotidiens. Aucun mot-clé ne donne accès à un écran supplémentaire.
const terms: Record<MainViewKey, string> = {
  scan: "lire douchette caméra scanner étiquette QR palette emplacement",
  stock: "où trouver localiser chercher voir palette produit lot quantité disponible",
  "rack-map": "où trouver localiser voir racks plan entrepôt position place allée rayon emplacement profondeur accessibilité",
  "add-pallet": "ajouter créer nouvelle palette enregistrer entrée",
  "pallet-movement": "ranger mettre rayon déplacer bouger changer emplacement palette destination",
  labels: "imprimer réimprimer étiquette palette emplacement",
  "stock-summary": "combien reste bilan niveaux seuils ruptures total",
  receipts: "recevoir marchandise livraison entrée quai",
  inventory: "vérifier compter recompter inventaire",
  "batch-quality": "contrôle qualité produit lot blocage quarantaine libérer rappel traçabilité",
  anomalies: "erreur problème signaler anomalie casse",
  "edit-pallet": "corriger erreur poids palette",
  "pallet-exit": "sortir choisir palette date péremption",
  "pallet-exit-missions": "sortir palette préparer mission",
  "outbound-orders": "expédier commande charger départ",
  transfers: "envoyer autre dépôt transfert",
  catalogue: "créer article référence famille format support unité",
  "rack-editor": "créer modifier rack étagère travée niveau",
  installation: "configurer site zone dépôt entreprise",
  "external-codes": "référence externe associer client",
  users: "ajouter collègue utilisateur droits",
  security: "changer mot passe connexion",
  imports: "import fichier données",
  exports: "export télécharger récupérer fichier données",
  integrations: "connecter logiciel API",
  home: "commencer retour aide démarrage",
};

/** Les accents et les petits mots d'une question ne doivent pas empêcher de retrouver une action. */
function normalize(text: string): string {
  return text.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/gu, "").replace(/[^a-z0-9]+/gu, " ").trim();
}

/** Je classe d'abord les noms explicites et ne propose que les destinations fournies par la session. */
function findViews(views: readonly Destination[], query: string): Destination[] {
  const words = normalize(query).split(" ").filter(word => word && !/^(?:a|d|de|des|du|un|une|ma|mon|les|le|la|l|en|sur|est|comment|je|veux|pour|au)$/u.test(word));
  const order = Object.keys(terms);
  return views.map(view => {
    const label = normalize(view.label);
    const searchable = normalize([view.label, view.description, terms[view.id]].join(" "));
    const score = words.every(word => searchable.includes(word))
      ? words.filter(word => label.includes(word)).length
      : -1;
    return { view, score };
  }).filter(item => item.score >= 0)
    .sort((a, b) => b.score - a.score || order.indexOf(a.view.id) - order.indexOf(b.view.id))
    .map(item => item.view);
}

/** Je laisse les champs de saisie, les dialogues et les raccourcis du terminal prioritaires. */
export function WorkspaceFinder({ views, onNavigate }: {
  readonly views: readonly Destination[];
  readonly onNavigate: (view: MainViewKey) => void;
}): ReactElement {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (open) return;
    function shortcut(event: KeyboardEvent): void {
      if (!(event.ctrlKey || event.metaKey) || event.altKey || event.shiftKey || event.defaultPrevented ||
        event.isComposing || event.key.toLowerCase() !== "k" || document.querySelector("dialog[open]") ||
        (event.target instanceof Element && event.target.closest("input, textarea, select, [contenteditable]"))) return;
      event.preventDefault();
      setOpen(true);
    }
    window.addEventListener("keydown", shortcut);
    return () => window.removeEventListener("keydown", shortcut);
  }, [open]);

  function close(): void {
    setOpen(false);
    setQuery("");
  }
  // Je passe par la navigation normale, qui protège les brouillons et les mouvements en attente.
  function choose(view: Destination): void {
    close();
    onNavigate(view.id);
  }
  const matches = open ? findViews(views, query) : [];
  return <>
    <button className="quick-stock-button finder-trigger" aria-haspopup="dialog" type="button"
      aria-label="Trouver une action" title="Trouver une action" aria-keyshortcuts="Control+k Meta+k" onClick={() => setOpen(true)}>
      <Compass size={18} aria-hidden="true" /><span>Trouver une action</span><kbd>Ctrl K</kbd>
    </button>
    {open && createPortal(<UiDialog open title="Que voulez-vous faire ?" className="finder" onClose={close}>
      <label className="finder-input">
        <Search size={20} aria-hidden="true" />
        <input ref={input} data-dialog-focus type="search" aria-label="Rechercher une action" value={query} autoComplete="off"
          placeholder="Ranger, imprimer, compter…" onChange={event => setQuery(event.target.value)}
          onKeyDown={event => {
            // Les navigateurs effacent parfois un champ de recherche sans fermer le dialogue.
            // Une pression sur Échap doit toujours rendre la main à l'écran précédent.
            if (event.nativeEvent.isComposing) return;
            if (event.key === "Escape") {
              event.preventDefault();
              close();
            } else if (event.key === "Enter" && matches[0]) {
              event.preventDefault();
              choose(matches[0]);
            }
          }} />
      </label>
      <p className="finder-hint" role="status">{matches.length
        ? matches.length === 1 ? "1 action disponible" : matches.length + " actions disponibles"
        : "Aucune action trouvée. Essayez un autre mot."}</p>
      <div className="finder-results">
        {matches.map(view => <button key={view.id} type="button" onClick={() => choose(view)}>
          <view.Icon size={21} aria-hidden="true" />
          <span><strong>{view.label}</strong><small>{view.description}</small></span>
          <ArrowRight size={17} aria-hidden="true" />
        </button>)}
        {!matches.length && <button type="button" onClick={() => { setQuery(""); input.current?.focus(); }}>Voir toutes les actions</button>}
      </div>
    </UiDialog>, document.body)}
  </>;
}
