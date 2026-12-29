/**
 * Je donne à chaque rôle un point d'entrée simple vers ses actions réellement autorisées.
 * Le guide distingue les preuves lues de ce qui n'a pas été vérifié : aucune donnée initiale n'est inventée.
 * Un rack enregistré ne garantit jamais qu'une palette peut y être rangée ; l'API contrôle chaque action.
 */
import { useRef, useEffect, useState, type ReactElement } from "react";
import { ArrowRightLeft, ArrowUpRight, Boxes, Check, ChevronDown, ChevronRight, ClipboardList, FileUp, ListChecks, Map, PackagePlus, Printer, RefreshCw, ScanLine, Settings2, UserRound } from "lucide-react";
import type { ActivationEvidenceDto, AuthenticatedUserDto, InstallationDto } from "@rack-stock-pro/contracts";
import { getActivationEvidence } from "./importsApi";
import { listPallets, listRacks } from "./apiClient";
import { listCatalogueEntries, listProducts } from "./catalogueApi";
import { HomeRackIllustration } from "./HomeRackIllustration";
import { UiBadge, UiButton, UiMessage, UiPanel } from "./ui";
import type { MainViewKey, UiCapabilities } from "./uiCapabilities";
import { isViewAvailable } from "./viewNavigation";

type Evidence = "unknown" | "missing" | "present";
interface PreparationEvidence { readonly catalogue: Evidence; readonly racks: Evidence; readonly pallets: Evidence; }
interface HomeAction { readonly view: MainViewKey; readonly label: string; readonly detail: string; readonly Icon: typeof ScanLine; }

export interface HomeViewProps {
  readonly user: AuthenticatedUserDto;
  readonly capabilities: UiCapabilities;
  readonly installation: InstallationDto | null;
  readonly installationKnown: boolean;
  readonly onNavigate: (view: MainViewKey) => void;
}

/** Je ne consulte les listes qu'à la demande. Les listes paginées sont limitées
 * à une seule ligne, car seule la présence d'au moins un élément est utile ici. */
export function HomeView({ user, capabilities, installation, installationKnown, onNavigate }: HomeViewProps): ReactElement {
  const [evidence, setEvidence] = useState<PreparationEvidence>({ catalogue: "unknown", racks: "unknown", pallets: "unknown" });
  const [checking, setChecking] = useState(false);
  const [verificationFailed, setVerificationFailed] = useState(false);
  const [flowEvidence, setFlowEvidence] = useState<ActivationEvidenceDto | null>(null);
  const [guideChoice, setGuideChoice] = useState<boolean | null>(null);
  const mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  const actions = homeActions(capabilities).filter(action => isViewAvailable(action.view));
  const company: Evidence = !installationKnown ? "unknown" : installation?.companyName ? "present" : "missing";
  const addresses: Evidence = !installationKnown ? "unknown" : installation?.sites.some(site => site.zones.length > 0) ? "present" : "missing";
  // J'ouvre le guide sur une installation vide, sans interpréter une panne comme une absence de configuration.
  const guideOpen = guideChoice ?? (company === "missing" || addresses === "missing");

  /** Je garde chaque erreur comme « non vérifié », au lieu de faire passer une panne pour une liste vide. */
  async function verifyPreparation(): Promise<void> {
    if (checking) return;
    setGuideChoice(true);
    setChecking(true);
    setVerificationFailed(false);
    const flowCheck = capabilities.canManageInstallation ? getActivationEvidence().then(value => ({ value, failed: false }), () => ({ value: null, failed: true })) : null;
    const results = await Promise.allSettled([
      listCatalogueEntries({ kind: "UNIT", pageSize: 1 }),
      listCatalogueEntries({ kind: "SUPPORT", pageSize: 1 }),
      listProducts({ pageSize: 1 }),
      listRacks(),
      listPallets({ scopeMode: "ALL_SITES", page: 1, pageSize: 1 }),
    ]);
    if (!mounted.current) return;
    const flowResult = await flowCheck;
    if (!mounted.current) return;
    if (flowResult) setFlowEvidence(flowResult.value);
    const catalogueResults = results.slice(0, 3);
    setEvidence({
      catalogue: catalogueResults.some(result => result.status === "rejected") ? "unknown"
        : catalogueResults.every(result => result.status === "fulfilled" && result.value.total > 0) ? "present" : "missing",
      racks: readEvidence(results[3]),
      pallets: readEvidence(results[4]),
    });
    setVerificationFailed(results.some(result => result.status === "rejected") || flowResult?.failed === true);
    setChecking(false);
  }

  const steps: Array<{ title: string; description: string; evidence: Evidence; target: MainViewKey; action: string }> = [
    { title: "Nommer l'entreprise", description: "Ce nom identifie votre espace de travail.", evidence: company, target: "installation", action: "Configurer l'entreprise" },
    { title: "Définir les sites et zones", description: "Ajoutez un site et sa première zone de stockage.", evidence: addresses, target: "installation", action: "Configurer les adresses" },
    { title: "Préparer les référentiels", description: "Vérifiez qu’une unité, un support et un produit sont actifs.", evidence: evidence.catalogue, target: "catalogue", action: capabilities.canManageCatalogue ? "Préparer les catalogues" : "Consulter les catalogues" },
    { title: "Configurer les racks", description: "L'existence d'un rack reste distincte de la capacité à y ranger une palette.", evidence: evidence.racks, target: capabilities.canManageRacks ? "rack-editor" : "rack-map", action: capabilities.canManageRacks ? "Configurer les racks" : "Consulter la carte" },
    { title: "Enregistrer une première palette", description: "Renseignez le contenu, les mesures et la position.", evidence: evidence.pallets, target: capabilities.canCreatePallet ? "add-pallet" : "stock", action: capabilities.canCreatePallet ? "Créer une palette" : "Consulter le stock" },
  ];
  if (capabilities.canManageInstallation && !flowEvidence?.complete) steps.push(
    { title: "Imprimer et contrôler une étiquette", description: "Confirmez l’impression, puis scannez le code de contrôle de la palette.", evidence: flowEvidence ? flowEvidence.printedLabel && flowEvidence.verifiedScan ? "present" : "missing" : "unknown", target: "labels", action: "Imprimer et contrôler" },
    { title: "Confirmer le premier mouvement", description: "Déplacez cette même palette après le contrôle de son étiquette.", evidence: flowEvidence ? flowEvidence.complete ? "present" : "missing" : "unknown", target: "pallet-movement", action: "Déplacer la palette" },
  );

  // Une fois le premier parcours attesté, ses deux lignes sont remplacées par un
  // message de réussite. Je conserve leur poids dans la progression pour éviter un recul.
  const completedFlow = capabilities.canManageInstallation && flowEvidence?.complete ? 2 : 0;
  const verified = steps.filter(step => step.evidence === "present").length + completedFlow;
  const total = steps.length + completedFlow;
  // L'accueil ne dirige jamais vers une carte vide quand l'administrateur
  // doit d'abord nommer l'entreprise, son site ou sa zone de rangement.
  const next = steps.find(step => step.evidence !== "present");
  const help = capabilities.canManageInstallation && next?.evidence === "missing"
    && isViewAvailable(next.target) ? next : null;
  const needsSetup = company === "missing" || addresses === "missing";

  return <section className="workspace home-workspace" aria-label="Accueil opérationnel">
    <UiPanel className="home-hero" aria-labelledby="home-map-title">
      <div className="home-hero-content">
        {help ? <>
          <span className="home-next-label">Première mise en service</span>
          <h2 id="home-map-title">{help.title}</h2>
          <p>{help.target === "catalogue" ? "Créez une unité, un support et un produit. Vous pourrez ensuite composer votre première palette." : help.description}</p>
          <UiButton variant="primary" onClick={() => onNavigate(help.target)}>
            <ArrowRightLeft size={18} aria-hidden="true"/>{help.target === "installation" ? "Commencer la configuration" : help.action}
            <ArrowUpRight size={16} aria-hidden="true" />
          </UiButton>
        </> : needsSetup ? <>
          <h2 id="home-map-title">Entrepôt à configurer</h2>
          <p>Un administrateur doit d’abord renseigner les sites et les zones de stockage.</p>
        </> : <>
          <h2 id="home-map-title">Explorer l’entrepôt</h2>
          <p>Repérez une palette et vérifiez son accès sur la carte des racks en 2D ou en 3D.</p>
          <UiButton variant="primary" onClick={() => onNavigate("rack-map")}>
            <Map size={18} aria-hidden="true" />Ouvrir la carte<ArrowUpRight size={16} aria-hidden="true" />
          </UiButton>
        </>}
      </div>
      <HomeRackIllustration />
    </UiPanel>
    <section aria-labelledby="home-actions-title">
      <div className="home-section-heading">
        <h2 id="home-actions-title">Actions rapides</h2>
        <UiBadge className="home-role"><UserRound size={15} aria-hidden="true" />{roleLabel(user)}</UiBadge>
      </div>
      <div className="home-action-grid">{actions.map(({ view, label, detail, Icon }) => <button key={view} type="button" className="home-action-card" data-action={view} onClick={() => onNavigate(view)}>
        <span className="home-action-icon"><Icon size={21} strokeWidth={1.75} aria-hidden="true" /></span>
        <span className="home-action-copy"><span className="home-action-title">{label}</span><span className="home-action-description">{detail}</span></span>
        <ChevronRight className="home-action-arrow" size={16} aria-hidden="true" />
      </button>)}</div>
    </section>
    <UiPanel className="home-setup" aria-labelledby="home-setup-title">
      <div className="home-guide-header">
        <div className="home-guide-summary">
          <span className="home-guide-icon"><ListChecks size={23} strokeWidth={1.8} aria-hidden="true" /></span>
          <div className="home-guide-copy">
            <h2 id="home-setup-title">Préparer votre utilisation</h2>
            <p className="home-guide-context">Premier parcours de stockage et de déplacement</p>
            <div className="home-guide-progress" role="status">
              <span className="home-guide-steps" aria-hidden="true">
                {Array.from({ length: total }, (_, i) => <span className={i < verified ? "verified" : ""} key={i} />)}
              </span>
              <span>{verified} {verified === 1 ? "étape vérifiée" : "étapes vérifiées"} sur {total}</span>
            </div>
          </div>
        </div>
        <div className="home-setup-tools">
          {capabilities.canManageInstallation && isViewAvailable("imports") && <UiButton onClick={() => onNavigate("imports")}><FileUp size={17} aria-hidden="true" />Importer les données</UiButton>}
          <UiButton disabled={checking} onClick={() => void verifyPreparation()}><RefreshCw size={16} aria-hidden="true" />{checking ? "Vérification…" : "Vérifier la préparation"}</UiButton>
          <UiButton variant="ghost" className="home-guide-toggle" aria-controls="home-setup-list" aria-expanded={guideOpen} onClick={() => setGuideChoice(!guideOpen)}>
            {guideOpen ? "Masquer les étapes" : "Voir les étapes"}<ChevronDown size={17} aria-hidden="true" />
          </UiButton>
        </div>
      </div>
      {!capabilities.canManageInstallation && (company === "missing" || addresses === "missing") && <UiMessage tone="info">La configuration des sites et zones doit être préparée par un administrateur.</UiMessage>}
      {verificationFailed && <UiMessage tone="warning">Certaines étapes n'ont pas pu être vérifiées. Leur état reste inconnu. Vous pouvez réessayer.</UiMessage>}
      {help && <p className="home-guide-next"><strong>Étape conseillée</strong> {help.title}</p>}
      {flowEvidence?.complete && <UiMessage tone="success">Une première palette a été déplacée après impression et contrôle de son étiquette. Cette vérification couvre le premier parcours. Les sorties, l’inventaire et la reprise sur incident se testent séparément.</UiMessage>}
      <ol className="home-setup-list" id="home-setup-list" hidden={!guideOpen} aria-busy={checking}>{steps.map((step, index) => <li key={step.title} className="home-setup-item">
        <span className="home-step-number" aria-hidden="true">{step.evidence === "present" ? <Check size={17} /> : index + 1}</span>
        <div className="home-setup-content"><h3>{step.title}</h3><p>{step.description}</p></div>
        <UiBadge tone={step.evidence === "present" ? "success" : step.evidence === "missing" ? "warning" : "info"}>{evidenceLabel(step.evidence)}</UiBadge>
        {step.evidence !== "present" && isViewAvailable(step.target) && (step.target !== "installation" || capabilities.canManageInstallation) && <UiButton onClick={() => onNavigate(step.target)}>{step.action}</UiButton>}
      </li>)}</ol>
    </UiPanel>
  </section>;
}

/** Je laisse le scan et la recherche en tête pour tous les rôles. Chaque bouton
 * ouvre l'écran de travail, sans valider une opération à la place du cariste. */
function homeActions(capabilities: UiCapabilities): HomeAction[] {
  const actions: HomeAction[] = [
    { view: "scan", label: "Scanner", detail: "Palette ou emplacement", Icon: ScanLine },
    { view: "stock", label: "Consulter le stock", detail: "Produits, lots et quantités", Icon: Boxes },
  ];
  if (capabilities.canMovePallet) actions.push({ view: "pallet-movement", label: "Déplacer une palette", detail: "Choisir une destination", Icon: ArrowRightLeft });
  if (capabilities.canCreatePallet) actions.push({ view: "add-pallet", label: "Créer une palette", detail: "Contenu et mesures", Icon: PackagePlus });
  if (capabilities.canCreateExitMission || capabilities.canExecuteExitMission) actions.push({ view: "pallet-exit-missions", label: "Sorties et missions", detail: "Retraits et remises en rack", Icon: ClipboardList });
  if (capabilities.canPrintLabels) actions.push({ view: "labels", label: "Imprimer des étiquettes", detail: "Impression et contrôle QR", Icon: Printer });
  if (capabilities.canManageInstallation) actions.push({ view: "installation", label: "Configurer l'entreprise", detail: "Sites et zones", Icon: Settings2 });
  return actions;
}

/** Je ne présente que l'existence attestée par le total serveur, sans calculer un stock dans la vue. */
function readEvidence(result: PromiseSettledResult<{ total: number }> | undefined): Evidence {
  return !result || result.status === "rejected" ? "unknown" : result.value.total > 0 ? "present" : "missing";
}
function evidenceLabel(evidence: Evidence): string { return evidence === "present" ? "Vérifié" : evidence === "missing" ? "À préparer" : "Non vérifié"; }
function roleLabel(user: AuthenticatedUserDto): string {
  if (user.roles.includes("ADMIN")) return "Administration";
  if (user.roles.includes("STOCK_MANAGER")) return "Gestion du stock";
  if (user.roles.includes("FORKLIFT_DRIVER")) return "Conduite et mouvements";
  if (user.roles.includes("OPERATOR")) return "Opérations terrain";
  return "Consultation";
}
