/**
 * Commentaire pedagogique :
 * Ce fichier concerne l interface utilisateur React utilisee sur PC et mobile.
 * Le composant React affiche ou prepare une action, mais ne devient jamais source de verite du stock.
 * Je commente ce code pour rendre l intention lisible et eviter les modifications futures dangereuses.
 * Les commentaires expliquent l intention metier sans changer le comportement du code.
 */
import type { ErrorInfo, FormEvent, ReactElement, ReactNode } from "react";
import { Component, Suspense, lazy, useCallback, useEffect, useRef, useState } from "react";
import {
  Barcode,
  BookOpen,
  Boxes,
  Building2,
  ChartColumn,
  CircleAlert,
  FileDown,
  FileUp,
  KeyRound,
  Plug,
  Truck,
  Users,
  Warehouse,
  ClipboardList,
  Database,
  Home,
  LogIn,
  LogOut,
  Map,
  Menu,
  MoveRight,
  PackagePlus,
  Printer,
  Route,
  ScanLine,
  Search,
  Server,
  SquarePen,
  UserCircle,
} from "lucide-react";
import type { AuthenticatedUserDto, UserRoleDto, InstallationDto } from "@rack-stock-pro/contracts";
import { InstallationView } from "./InstallationView";
import { WorkspaceFinder } from "./WorkspaceFinder";
import { ProductBrand } from "./ProductBrand";
import { getInstallation } from "./installationApi";
import { AddPalletView } from "./AddPalletView";
import { StockView } from "./StockView";
import { isLocalStockDemo, isViewAvailable, readViewFromUrl, writeViewToHistory } from "./viewNavigation";
import {
  ApiClientError,
  clearSessionCredentials,
  createDesktopSession,
  getCurrentSession,
  getDatabaseHealth,
  getHealth,
  isDesktopMode,
  isDetailedHealthEnabled,
  login as loginUser,
  logout as logoutUser,
} from "./apiClient";
import type { RackMapTarget } from "./RackMapView";
import { browserLogoutStorageKey, lockBrowserSession, loginBrowserSession, readBrowserLogoutIntent, retryBrowserLogout } from "./browserSession";
import { RackMapContextProvider, type RackMapContext } from "./rackMapContext";
import { HomeView } from "./HomeView";
import { getUiCapabilities, UiCapabilitiesContext, NavigationProtectionContext, type MainViewKey, type NavigationProtection } from "./uiCapabilities";
import { UiButton, UiDialog, UiMessage } from "./ui";
import { UsersView } from "./UsersView";
import { UserSecurityView } from "./UserSecurityView";
import { UserAccessView } from "./UserAccessView";
import { ExportsView } from "./ExportsView";
import { IntegrationsView } from "./IntegrationsView";
import { ReceiptsView } from "./ReceiptsView";
import { ExternalCodesView } from "./ExternalCodesView";
import { ImportView } from "./ImportView";
import { InventoryView } from "./InventoryView";
import { BatchQualityPanel } from "./BatchQualityPanel";
import { AnomaliesView, type AnomalyReportContext } from "./AnomaliesView";
import { StockSummaryView } from "./StockSummaryView";
import { OutboundOrdersView } from "./OutboundOrdersView";
import { TransfersView } from "./TransfersView";

const RackMapView = lazy(async () => {
  const module = await import("./RackMapView");
  return { default: module.RackMapView };
});

const PalletExitCalculationView = lazy(async () => {
  const module = await import("./PalletExitCalculationView");
  return { default: module.PalletExitCalculationView };
});

const PalletExitMissionsView = lazy(async () => {
  const module = await import("./PalletExitMissionsView");
  return { default: module.PalletExitMissionsView };
});

const ScanView = lazy(async () => {
  const module = await import("./ScanView");
  return { default: module.ScanView };
});

const LabelsView = lazy(async () => {
  const module = await import("./LabelsView");
  return { default: module.LabelsView };
});

const EditPalletView = lazy(async () => {
  const module = await import("./EditPalletView");
  return { default: module.EditPalletView };
});

const MovePalletView = lazy(async () => {
  const module = await import("./MovePalletView");
  return { default: module.MovePalletView };
});

const RackEditorView = lazy(async () => {
  const module = await import("./RackEditorView");
  return { default: module.RackEditorView };
});
const CatalogueView = lazy(async () => ({default:(await import("./CatalogueView")).CatalogueView}));

type MainView = MainViewKey;
type AuthStatus = "checking" | "anonymous" | "authenticated";
type SystemCheckStatus = "checking" | "ok" | "degraded" | "unavailable";

const legacyDemoPathPattern = /^\/demo\/(?:login|logout)\/?$/u;

const mainViews: Array<{
  readonly id: MainView;
  readonly label: string;
  readonly description: string;
  readonly Icon: typeof PackagePlus;
  readonly roles: readonly UserRoleDto[];
}> = [
  {id:"home",label:"Accueil",description:"Vos actions et la préparation de l'installation",Icon:Home,roles:["READ_ONLY","OPERATOR","FORKLIFT_DRIVER","STOCK_MANAGER","ADMIN"]},
  {id:"installation",label:"Mon entreprise",description:"Sites et zones",Icon:Building2,roles:["ADMIN"]},
  {id:"users",label:"Équipe et accès",description:"Invitations, rôles et sessions",Icon:Users,roles:["ADMIN"]},
  {id:"exports",label:"Exports de mon entreprise",description:"Fichier métier privé et versionné",Icon:FileDown,roles:["STOCK_MANAGER","ADMIN"]},
  {id:"integrations",label:"Intégrations",description:"Logiciels raccordés et clés d'accès",Icon:Plug,roles:["ADMIN"]},
  {id:"receipts",label:"Réceptions et quais",description:"Contrôler les arrivées avant rangement",Icon:Truck,roles:["READ_ONLY","OPERATOR","FORKLIFT_DRIVER","STOCK_MANAGER","ADMIN"]},
  {id:"external-codes",label:"Codes externes",description:"Associations client et identifiants GS1",Icon:Barcode,roles:["STOCK_MANAGER","ADMIN"]},
  {id:"imports",label:"Importer mes données",description:"Prévisualiser puis confirmer les fichiers",Icon:FileUp,roles:["ADMIN"]},
  {id:"inventory",label:"Inventaires",description:"Compter les positions et les palettes",Icon:ClipboardList,roles:["READ_ONLY","OPERATOR","FORKLIFT_DRIVER","STOCK_MANAGER","ADMIN"]},
  {id:"anomalies",label:"Écarts et signalements",description:"Signaler puis décider avec une preuve",Icon:CircleAlert,roles:["READ_ONLY","OPERATOR","FORKLIFT_DRIVER","STOCK_MANAGER","ADMIN"]},
  {id:"batch-quality",label:"Qualité des lots",description:"Contrôler un lot sur tous les sites",Icon:ClipboardList,roles:["STOCK_MANAGER","ADMIN"]},
  {id:"stock-summary",label:"Synthèse et alertes",description:"Quantités exactes par site et unité",Icon:ChartColumn,roles:["READ_ONLY","OPERATOR","FORKLIFT_DRIVER","STOCK_MANAGER","ADMIN"]},
  {id:"outbound-orders",label:"Demandes de sortie",description:"Préparer les palettes puis confirmer le départ",Icon:Truck,roles:["READ_ONLY","OPERATOR","FORKLIFT_DRIVER","STOCK_MANAGER","ADMIN"]},
  {id:"transfers",label:"Transferts entre sites",description:"Suivre le départ, le trajet et la réception",Icon:Route,roles:["READ_ONLY","OPERATOR","FORKLIFT_DRIVER","STOCK_MANAGER","ADMIN"]},
  {id:"security",label:"Sécurité de mon compte",description:"Mot de passe et authentificateur",Icon:KeyRound,roles:["READ_ONLY","OPERATOR","FORKLIFT_DRIVER","STOCK_MANAGER","ADMIN"]},
  {id:"catalogue",label:"Catalogues",description:"Produits et référentiels",Icon:BookOpen,roles:["READ_ONLY","OPERATOR","FORKLIFT_DRIVER","STOCK_MANAGER","ADMIN"]},
  {
    id: "add-pallet",
    label: "Ajouter une palette",
    description: "Enregistrer son contenu et ses mesures",
    Icon: PackagePlus,
    roles: ["OPERATOR", "STOCK_MANAGER", "ADMIN"],
  },
  {
    id: "scan",
    label: "Scanner",
    description: "QR + code-barres",
    Icon: ScanLine,
    roles: ["READ_ONLY", "OPERATOR", "FORKLIFT_DRIVER", "STOCK_MANAGER", "ADMIN"],
  },
  {
    id: "labels",
    label: "Étiquettes",
    description: "Impression de QR et codes-barres",
    Icon: Printer,
    roles: ["OPERATOR", "STOCK_MANAGER", "ADMIN"],
  },
  {
    id: "edit-pallet",
    label: "Modifier palette",
    description: "Correction avec historique",
    Icon: SquarePen,
    roles: ["STOCK_MANAGER", "ADMIN"],
  },
  {
    id: "stock",
    label: "Consulter le stock",
    description: "Recherche de palettes",
    Icon: Boxes,
    roles: ["READ_ONLY", "OPERATOR", "FORKLIFT_DRIVER", "STOCK_MANAGER", "ADMIN"],
  },
  {
    id: "pallet-movement",
    label: "Mouvement de palette",
    description: "Déplacer une palette avec confirmation",
    Icon: MoveRight,
    roles: ["FORKLIFT_DRIVER", "STOCK_MANAGER", "ADMIN"],
  },
  {
    id: "pallet-exit",
    label: "Calcul sortie palette",
    description: "Dates limites et accessibilité",
    Icon: Route,
    roles: ["READ_ONLY", "OPERATOR", "FORKLIFT_DRIVER", "STOCK_MANAGER", "ADMIN"],
  },
  {
    id: "pallet-exit-missions",
    label: "Sorties palettes",
    description: "Missions cariste",
    Icon: ClipboardList,
    roles: ["READ_ONLY", "OPERATOR", "FORKLIFT_DRIVER", "STOCK_MANAGER", "ADMIN"],
  },
  {
    id: "rack-map",
    label: "Carte racks",
    description: "Repérer une palette en 2D ou en 3D",
    Icon: Map,
    roles: ["READ_ONLY", "OPERATOR", "FORKLIFT_DRIVER", "STOCK_MANAGER", "ADMIN"],
  },
  {
    id: "rack-editor",
    label: "Éditeur de rack",
    description: "Structure des racks",
    Icon: Warehouse,
    roles: ["ADMIN"],
  },
];

export function App(): ReactElement {
  const authGeneration = useRef(0);
  const [accessToken, setAccessToken] = useState<string | null>(() => new URLSearchParams(window.location.hash.slice(1)).get("access"));
  useEffect(() => {
    // Le lien secret reste seulement dans ce composant ; aucune requête ni historique navigateur ne le conserve.
    if (accessToken) window.history.replaceState(null, "", `${window.location.pathname}${window.location.search}`);
  }, [accessToken]);
  const desktopMode = isDesktopMode();
  const [activeView, setActiveView] = useState<MainView>(() => readViewFromUrl(mainViews.map(view => view.id)));
  const [authStatus, setAuthStatus] = useState<AuthStatus>("checking");
  const [currentUser, setCurrentUser] = useState<AuthenticatedUserDto | null>(null);
  const [installation,setInstallation]=useState<InstallationDto|null>(null);
  const [installationKnown, setInstallationKnown] = useState(false);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const mobileNavigation = useMobileNavigation();
  useEffect(() => { if (!mobileNavigation) setMobileMenuOpen(false); }, [mobileNavigation]);
  // Après une rotation, le menu ne doit pas recouvrir une saisie déjà engagée.
  useEffect(() => {
    const orientation = window.matchMedia?.("(orientation: portrait)");
    const close = (): void => setMobileMenuOpen(false);
    orientation?.addEventListener?.("change", close);
    return () => orientation?.removeEventListener?.("change", close);
  }, []);
  const [authError, setAuthError] = useState<string | null>(null);
  const [isLoginPending, setIsLoginPending] = useState(false);
  const [isLogoutPending, setIsLogoutPending] = useState(false);
  const [rackMapTarget, setRackMapTarget] = useState<RackMapTarget | null>(null);
  const [preferredMapContext, setPreferredMapContext] = useState<RackMapContext | null>(null);
  const [movePalletCode, setMovePalletCode] = useState<string | null>(null);
  const [exitMissionCode, setExitMissionCode] = useState<string | null>(null);
  const [anomalyContext, setAnomalyContext] = useState<AnomalyReportContext | undefined>();
  const [scanPalletCode, setScanPalletCode] = useState<string | undefined>();
  const [anomalyTarget, setAnomalyTarget] = useState<string | undefined>();
  const [inventoryTarget, setInventoryTarget] = useState<string | undefined>();
  const [transferTarget, setTransferTarget] = useState<string | undefined>();
  useEffect(() => { setAnomalyContext(undefined); setScanPalletCode(undefined); setAnomalyTarget(undefined); setInventoryTarget(undefined); setTransferTarget(undefined); }, [currentUser?.id, installation?.instanceId]);
  const editPalletDirtyRef = useRef(false);
  const catalogueDirtyRef = useRef(false);
  const screenTitleRef = useRef<HTMLHeadingElement | null>(null);
  const focusNextViewRef = useRef(false);
  const navigationProtectionRef = useRef<NavigationProtection | null>(null);
  const [navigationProtection, setNavigationProtection] = useState<NavigationProtection | null>(null);
  const [navigationNotice, setNavigationNotice] = useState<string | null>(null);
  const protectionOwner = `${authGeneration.current}:${activeView}`;
  const protectionOwnerRef = useRef(protectionOwner);
  protectionOwnerRef.current = protectionOwner;
  /** Une session perdue retire son ancien garde ; sa réponse tardive ne peut pas bloquer l'utilisateur suivant. */
  const resetNavigationSessionState = useCallback((): void => {
    navigationProtectionRef.current = null;
    editPalletDirtyRef.current = false;
    catalogueDirtyRef.current = false;
    focusNextViewRef.current = false;
    setNavigationProtection(null);
    setNavigationNotice(null);
    setMobileMenuOpen(false);
  }, []);
  const [systemHealth, setSystemHealth] = useState<{
    readonly api: SystemCheckStatus;
    readonly database: SystemCheckStatus;
  }>({
    api: "checking",
    database: "checking",
  });
  const availableViews = currentUser ? mainViews.filter((view) => userCanAccessView(currentUser, view)) : [];
  const activeViewConfig = getMainViewConfig(activeView, availableViews);
  const capabilities = getUiCapabilities(currentUser?.roles ?? []);

  /** Après un changement accepté, je ramène l'utilisateur au titre ; un refus laisse son geste et son focus intacts. */
  useEffect(() => {
    if (!focusNextViewRef.current) return;
    focusNextViewRef.current = false;
    if (activeView === "scan") focusScanEntry();
    else screenTitleRef.current?.focus({ preventScroll: true });
    screenTitleRef.current?.closest("header")?.scrollIntoView?.({ block: "start", behavior: "auto" });
  }, [activeView]);

  useEffect(() => { if (!currentUser) resetNavigationSessionState(); }, [currentUser, resetNavigationSessionState]);

  useEffect(()=>{
    let current=true;
    setInstallationKnown(false);
    // Une session limitée à l’enrôlement ne doit pas interroger le stock.
    if(!currentUser || currentUser.mfaRequired){setInstallation(null);return;}
    void getInstallation().then(value=>{
      if(!current)return;
      setInstallation(value);
      setInstallationKnown(true);
    }).catch(()=>undefined);
    return ()=>{current=false;};
  },[currentUser]);

  useEffect(() => {
    normalizeLegacyDemoRoute();
  }, []);

  useEffect(() => {
    let isCurrent = true;
    const generation = authGeneration.current;

    async function loadSession(): Promise<void> {
      // Une déconnexion demandée avant une panne interdit toute réouverture silencieuse au rechargement.
      if (!desktopMode && readBrowserLogoutIntent()) {
        setAuthStatus("anonymous");
        if (readBrowserLogoutIntent()?.status === "REVOCATION_PENDING") {
          try { await retryBrowserLogout(); }
          catch {
            if (isCurrent && generation === authGeneration.current) {
              setAuthError("Poste verrouillé. Déconnexion serveur non confirmée. Réessayez lorsque le réseau revient.");
            }
          }
        }
        return;
      }
      try {
        let session;

        try {
          session = await getCurrentSession();
        } catch (error) {
          // Dans l'EXE uniquement, un 401 declenche la session silencieuse protegee par Electron.
          if (!desktopMode || !(error instanceof ApiClientError) || error.status !== 401) {
            throw error;
          }

          session = await createDesktopSession();
        }

        if (!isCurrent || generation !== authGeneration.current || (!desktopMode && readBrowserLogoutIntent())) {
          return;
        }

        setCurrentUser(session.user);
        const requestedView = readViewFromUrl(mainViews.filter(view => userCanAccessView(session.user, view)).map(view => view.id));
        setActiveView(requestedView); writeViewToHistory(requestedView, true);
        setAuthStatus("authenticated");
        setAuthError(null);
      } catch (error) {
        if (!isCurrent || generation !== authGeneration.current) {
          return;
        }

        setCurrentUser(null);
        setAuthStatus("anonymous");
        setAuthError(error instanceof ApiClientError && error.status === 401 ? null : readAuthErrorMessage(error));
      }
    }

    void loadSession();

    return () => {
      isCurrent = false;
    };
  }, [desktopMode]);

  useEffect(() => {
    if (desktopMode) return;
    const lockFromOtherTab = (event: StorageEvent): void => {
      if (event.key !== browserLogoutStorageKey || !readBrowserLogoutIntent()) return;
      authGeneration.current += 1;
      clearSessionCredentials();
      resetNavigationSessionState();
      setCurrentUser(null);
      setAuthStatus("anonymous");
      setActiveView("home");
      setAuthError(readBrowserLogoutIntent()?.status === "REVOCATION_PENDING"
        ? "Poste verrouillé. Déconnexion serveur non confirmée." : null);
    };
    const retryOnOnline = (): void => { void retryLockedLogout(); };
    window.addEventListener("storage", lockFromOtherTab);
    window.addEventListener("online", retryOnOnline);
    return () => {
      window.removeEventListener("storage", lockFromOtherTab);
      window.removeEventListener("online", retryOnOnline);
      authGeneration.current += 1;
      clearSessionCredentials();
    };
  }, [desktopMode, resetNavigationSessionState]);

  useEffect(() => {
    if (!currentUser || userCanAccessView(currentUser, activeViewConfig)) {
      return;
    }

    setActiveView("home");
  }, [activeViewConfig, currentUser]);

  useEffect(() => {
    let isCurrent = true;
    let healthRequest = 0;

    async function loadSystemHealth(): Promise<void> {
      const request = ++healthRequest;
      if (!isDetailedHealthEnabled() || currentUser?.mfaRequired || !currentUser?.roles.includes("ADMIN")) {
        try {
          const health = await getHealth();

          if (!isCurrent || request !== healthRequest) {
            return;
          }

          setSystemHealth({
            api: health.status === "ok" ? "ok" : "unavailable",
            database: "checking",
          });
        } catch {
          if (!isCurrent || request !== healthRequest) {
            return;
          }

          setSystemHealth({
            api: "unavailable",
            database: "checking",
          });
        }

        return;
      }

      const [apiResult, databaseResult] = await Promise.allSettled([getHealth(), getDatabaseHealth()]);

      if (!isCurrent || request !== healthRequest) {
        return;
      }

      setSystemHealth({
        api: apiResult.status === "fulfilled" && apiResult.value.status === "ok" ? "ok" : "unavailable",
        database:
          databaseResult.status === "fulfilled"
            ? readDatabaseHealthStatus(databaseResult.value.database.configured, databaseResult.value.database.reachable)
            : "unavailable",
      });
    }

    // Une coupure puis un retour réseau peuvent encadrer une ancienne réponse.
    // Le numéro de requête empêche celle-ci d'écraser le dernier contrôle.
    const recheck = (): void => { void loadSystemHealth(); };
    const offline = (): void => {
      healthRequest += 1;
      setSystemHealth({ api: "unavailable", database: "checking" });
    };
    window.addEventListener("online", recheck);
    window.addEventListener("offline", offline);
    void loadSystemHealth();
    const intervalId = window.setInterval(() => {
      void loadSystemHealth();
    }, 30000);

    return () => {
      isCurrent = false;
      window.removeEventListener("online", recheck);
      window.removeEventListener("offline", offline);
      window.clearInterval(intervalId);
    };
  }, [currentUser]);

  const handleEditPalletDirtyChange = useCallback((hasUnsavedChanges: boolean): void => {
    editPalletDirtyRef.current = hasUnsavedChanges;
  }, []);

  /** Le brouillon reste dans son écran : une ancienne vue démontée ne peut pas modifier celui de la suivante. */
  const handleCatalogueDirtyChange = useCallback((hasUnsavedChanges: boolean): void => {
    if (protectionOwnerRef.current === protectionOwner) catalogueDirtyRef.current = hasUnsavedChanges;
  }, [protectionOwner]);

  /** J'ignore les callbacks d'une ancienne vue/session, afin qu'ils ne libèrent pas une nouvelle opération. */
  const handleNavigationProtectionChange = useCallback((protection: NavigationProtection | null): void => {
    if (protectionOwnerRef.current !== protectionOwner) return;
    navigationProtectionRef.current = protection;
    setNavigationProtection(protection);
    if (!protection?.pending && !protection?.uncertain) setNavigationNotice(null);
  }, [protectionOwner]);

  function openRackMapTarget(target: RackMapTarget): void {
    if (!openMainView("rack-map")) return;
    setRackMapTarget(target);
  }

  function openMovePallet(palletCode: string): void {
    if (!openMainView("pallet-movement")) return;
    setMovePalletCode(palletCode);
  }

  function openExitMission(missionCode: string): void {
    if (!openMainView("pallet-exit-missions")) return;
    setExitMissionCode(missionCode);
  }
  function openAnomalyReport(context: AnomalyReportContext): void {
    if (!openMainView("anomalies")) return;
    setAnomalyContext(context);
  }
  function openPalletRead(palletCode: string): void {
    if (!openMainView("scan")) return;
    setScanPalletCode(palletCode);
  }

  /** Je garde l'écran qui porte l'intention capturée tant que son POST est en cours ou son résultat incertain. */
  function openMainView(view: MainView, historyMode: "PUSH" | "NONE" = "PUSH"): boolean {
    if (!currentUser || !userCanAccessView(currentUser, getMainViewConfig(view, mainViews))) {
      return false;
    }
    const protection = navigationProtectionRef.current;
    if (protection?.pending || protection?.uncertain) {
      setNavigationNotice(protection.uncertain
        ? "Le résultat n'est pas confirmé. Vérifiez-le ou réessayez la même action sur cet écran avant de changer de vue."
        : "Une action est en cours. Attendez la réponse du serveur avant de changer de vue.");
      return false;
    }
    if (view === activeView) {
      setMobileMenuOpen(false);
      if (view === "scan" && historyMode === "PUSH") focusScanEntry(true);
      return true;
    }

    if (activeView === "edit-pallet" && editPalletDirtyRef.current) {
      const canLeaveView = window.confirm(
        "Une correction non enregistree est en cours. Changer de vue supprimera ces modifications. Continuer ?",
      );

      if (!canLeaveView) {
        return false;
      }

      editPalletDirtyRef.current = false;
    }

    if (activeView === "catalogue" && catalogueDirtyRef.current) {
      if (!window.confirm("Des modifications du catalogue ne sont pas enregistrées. Changer de vue les supprimera. Continuer ?")) return false;
      catalogueDirtyRef.current = false;
    }

    if (view === "rack-map") {
      setRackMapTarget(null);
    }

    if (view === "pallet-movement") {
      setMovePalletCode(null);
    }

    if (view === "pallet-exit-missions") {
      setExitMissionCode(null);
    }
    if (view === "scan") setScanPalletCode(undefined);
    if (view === "anomalies") { setAnomalyTarget(undefined); setAnomalyContext(undefined); }
    if (view === "inventory") setInventoryTarget(undefined);
    if (view === "transfers") setTransferTarget(undefined);

    focusNextViewRef.current = true;
    if (historyMode === "PUSH") writeViewToHistory(view);
    setActiveView(view);
    setMobileMenuOpen(false);
    setNavigationNotice(null);
    navigationProtectionRef.current = null;
    setNavigationProtection(null);
    return true;
  }

  // Le retour navigateur suit le même garde : il ne démonte jamais une intention envoyée à résultat incertain.
  useEffect(() => {
    const onHistory = (): void => {
      const view = readViewFromUrl(mainViews.map(item => item.id));
      if (!openMainView(view, "NONE")) writeViewToHistory(activeView, true);
    };
    window.addEventListener("popstate", onHistory);
    return () => window.removeEventListener("popstate", onHistory);
  }, [activeView, currentUser]);

  async function handleLogin(username: string, password: string, otpCode = ""): Promise<void> {
    const generation = ++authGeneration.current;
    setIsLoginPending(true);
    setAuthError(null);

    try {
      const credentials = { username, password, ...(otpCode ? { otpCode } : {}) };
      const session = await (desktopMode ? loginUser(credentials) : loginBrowserSession(credentials));
      if (generation !== authGeneration.current) return;

      setCurrentUser(session.user);
      const requestedView = readViewFromUrl(mainViews.filter(view => userCanAccessView(session.user, view)).map(view => view.id));
      setActiveView(requestedView); writeViewToHistory(requestedView, true);
      setAuthStatus("authenticated");
    } catch (error) {
      if (generation !== authGeneration.current) return;
      setCurrentUser(null);
      setAuthStatus("anonymous");
      setAuthError(readAuthErrorMessage(error));
    } finally {
      setIsLoginPending(false);
    }
  }

  async function handleLogout(): Promise<void> {
    authGeneration.current += 1;
    setIsLogoutPending(true);
    setAuthError(null);
    setCurrentUser(null);
    setAuthStatus("anonymous");
    setActiveView("home");
    resetNavigationSessionState();
    const durable = desktopMode ? true : lockBrowserSession().durable;
    try {
      await (desktopMode ? logoutUser() : retryBrowserLogout());
    } catch {
      setAuthError(durable
        ? "Poste verrouillé. Déconnexion serveur non confirmée. Réessayez lorsque le réseau revient."
        : "Poste verrouillé pour cette page. Le navigateur refuse le stockage : ne rechargez pas ce poste partagé avant la déconnexion serveur.");
    } finally {
      setIsLogoutPending(false);
    }
  }

  /** Le retour du réseau clôt seulement l'ancienne session ; il ne reconnecte jamais l'opérateur. */
  async function retryLockedLogout(): Promise<void> {
    if (readBrowserLogoutIntent()?.status !== "REVOCATION_PENDING") return;
    setIsLogoutPending(true);
    try {
      await retryBrowserLogout();
      setAuthError(null);
    } catch {
      setAuthError("Poste verrouillé. Déconnexion serveur non confirmée. Réessayez lorsque le réseau revient.");
    } finally { setIsLogoutPending(false); }
  }

  if (accessToken) return <UserAccessView token={accessToken} onComplete={() => { setAccessToken(null); void handleLogout(); }} />;

  if (authStatus === "checking") {
    return (
      <main className="auth-layout">
        <section className="login-panel" aria-live="polite">
          <ProductBrand />
          <h1>Contrôle de session</h1>
          <p>Vérification de l’accès en cours…</p>
        </section>
      </main>
    );
  }

  if (authStatus === "anonymous" || !currentUser) {
    if (desktopMode) {
      return (
        <main className="auth-layout">
          <section className="login-panel" role="alert">
            <ProductBrand />
            <h1>Démarrage local impossible</h1>
            <p>{authError ?? "Impossible d’ouvrir la session locale."}</p>
            <p>Fermez complètement le logiciel puis relancez DONJ STOCK PRO.</p>
          </section>
        </main>
      );
    }

    return <LoginView errorMessage={authError} isPending={isLoginPending || isLogoutPending} onLogin={handleLogin}
      onRetryLogout={readBrowserLogoutIntent()?.status === "REVOCATION_PENDING" ? retryLockedLogout : undefined} />;
  }
  // Le nom automatique du poste n'aide pas le cariste à reconnaître sa session.
  const profileName = desktopMode && currentUser.displayName === currentUser.username && /^desktop\.[a-f0-9]+$/iu.test(currentUser.username)
    ? "Poste local" : currentUser.displayName;

  if (currentUser.mfaRequired) return <main className="auth-layout"><section className="login-panel"><ProductBrand /><UserSecurityView required onSessionRevoked={() => void handleLogout()} /><UiButton onClick={() => void handleLogout()}>Fermer la session</UiButton></section></main>;

  if (availableViews.length === 0) {
    return (
      <main className="auth-layout">
        <section className="login-panel" role="alert">
          <ProductBrand />
          <h1>Aucune vue disponible</h1>
          <p>Aucun rôle n’est associé à cette session.</p>
          {!desktopMode && (
            <button className="secondary-button" type="button" onClick={() => void handleLogout()}>
              <LogOut size={17} aria-hidden="true" />
              Déconnexion
            </button>
          )}
        </section>
      </main>
    );
  }

  return (
    <main className="app-layout">
      {!mobileNavigation && <aside className="sidebar" aria-label="Navigation principale">
        <ProductBrand />

        <MainNavigation views={availableViews} activeView={activeView} onNavigate={openMainView} />
      </aside>}

      <div className="app-main">
        <header className="app-topbar" aria-label="Contexte opérationnel">
          {mobileNavigation && <ProductBrand />}
          {mobileNavigation && <UiButton className="mobile-menu-button" variant="ghost" aria-label="Ouvrir le menu" aria-haspopup="dialog" onClick={() => setMobileMenuOpen(true)}><Menu size={22} aria-hidden="true" /></UiButton>}
          <div className="app-topbar-title">
            {isLocalStockDemo() && <p className="app-topbar-kicker is-demo" title="Démo locale · données temporaires">Démo locale · données temporaires</p>}
            {!isLocalStockDemo() && installation?.companyName && <p className="app-topbar-kicker" title={installation.companyName}>{installation.companyName}</p>}
            <h1 ref={screenTitleRef} tabIndex={-1}>{activeViewConfig.label}</h1>
            <p className="visually-hidden">{activeViewConfig.description}</p>
          </div>

          <div className="system-status" aria-label="État des services">
            <SystemStatusPill Icon={Server} label="API" status={systemHealth.api} />
            {isDetailedHealthEnabled() && currentUser.roles.includes("ADMIN") &&
              <SystemStatusPill Icon={Database} label="DB" status={systemHealth.database} />}
          </div>
          <div className="app-topbar-actions">
            <WorkspaceFinder views={availableViews} onNavigate={openMainView} />
            <button className="quick-stock-button quick-stock-search" type="button" aria-label="Recherche stock · Ouvrir la consultation" title="Recherche stock" onClick={() => openMainView("stock")}>
              <Search size={17} aria-hidden="true" />
              <span>Recherche stock</span>
            </button>
            <div className="session-pill" aria-label={`Session ${profileName}`}>
              <UserCircle size={17} aria-hidden="true" />
              <span title={currentUser.displayName}>{profileName}</span>
            </div>
            {!desktopMode && (
              <button
                className="quick-stock-button session-logout"
                aria-label="Déconnexion"
                title="Déconnexion"
                type="button"
                disabled={isLogoutPending}
                onClick={() => void handleLogout()}
              >
                <LogOut size={17} aria-hidden="true" />
                <span>Déconnexion</span>
              </button>
            )}
          </div>
        </header>

        {(navigationNotice || navigationProtection?.pending || navigationProtection?.uncertain) && <UiMessage tone="warning" className="navigation-protection-message">
          {navigationNotice ?? (navigationProtection?.uncertain ? "Le résultat de l'action n'est pas confirmé. Conservez cet écran pour le vérifier ou rejouer la même action." : "Action en cours : attendez la réponse du serveur avant de changer de vue.")}
        </UiMessage>}
        <UiCapabilitiesContext.Provider value={capabilities}>
        <NavigationProtectionContext.Provider value={handleNavigationProtectionChange}>
        <RackMapContextProvider installation={installation} preferredContext={preferredMapContext} onContextChange={setPreferredMapContext}>
        <ViewErrorBoundary key={activeView} onReset={() => openMainView("home")}>
          {activeView === "home" && <HomeView user={currentUser} capabilities={capabilities} installation={installation} installationKnown={installationKnown} onNavigate={openMainView} />}
          {activeView === "installation" && <InstallationView onSaved={value => { setInstallation(value); setInstallationKnown(true); }} capabilities={capabilities} onNavigate={openMainView} onNavigationProtectionChange={handleNavigationProtectionChange} />}
          {activeView === "users" && <UsersView />}
          {activeView === "exports" && <ExportsView />}
          {activeView === "integrations" && <IntegrationsView />}
          {activeView === "external-codes" && <ExternalCodesView />}
          {activeView === "imports" && <ImportView installation={installation} onNavigate={openMainView} />}
          {activeView === "inventory" && <InventoryView contextScope={installation?.instanceId ? `${installation.instanceId}:${currentUser.id}` : undefined} initialSessionId={inventoryTarget} onOpenAnomalies={() => openMainView("anomalies")} />}
          {activeView === "anomalies" && <AnomaliesView onRecount={id => { if (openMainView("inventory")) setInventoryTarget(id); }} contextScope={installation?.instanceId ? `${installation.instanceId}:${currentUser.id}` : undefined} initialContext={anomalyContext} initialAnomalyId={anomalyTarget} />}
          {activeView === "batch-quality" && <BatchQualityPanel standalone
            contextScope={installation?.instanceId ? `${installation.instanceId}:${currentUser.id}` : undefined}
            onChanged={() => window.dispatchEvent(new Event("rackpro:stock-changed"))} />}
          {activeView === "stock-summary" && <StockSummaryView
            canManage={capabilities.canCorrectPallet}
            onOpenPallet={openPalletRead}
            onOpenAnomaly={id => { if (openMainView("anomalies")) { setAnomalyContext(undefined); setAnomalyTarget(id); } }}
            onOpenInventory={id => { if (openMainView("inventory")) setInventoryTarget(id); }}
            onOpenMission={openExitMission}
            onOpenTransfer={id => { if (openMainView("transfers")) setTransferTarget(id); }}
          />}
          {activeView === "receipts" && (installation ? <ReceiptsView installation={installation} contextScope={`${installation.instanceId}:${currentUser.id}`} onMovePallet={openMovePallet} /> : <p role="status">Chargement des sites de réception…</p>)}
          {activeView === "outbound-orders" && (installation ? <OutboundOrdersView installation={installation} contextScope={`${installation.instanceId}:${currentUser.id}`} onOpenMission={openExitMission} /> : <p role="status">Chargement des sites d'expédition…</p>)}
          {activeView === "transfers" && (installation ? <TransfersView installation={installation} contextScope={`${installation.instanceId}:${currentUser.id}`} initialTransferId={transferTarget} onMovePallet={openMovePallet} /> : <p role="status">Chargement des sites de transfert…</p>)}
          {activeView === "security" && <UserSecurityView onSessionRevoked={() => void handleLogout()} />}
          {activeView === "catalogue" && <Suspense fallback={<p>Chargement des catalogues…</p>}><CatalogueView canManage={capabilities.canManageCatalogue} onDirtyStateChange={handleCatalogueDirtyChange} onNavigationProtectionChange={handleNavigationProtectionChange}/></Suspense>}
          {activeView === "add-pallet" && <AddPalletView capabilities={capabilities} creationScope={installation?.instanceId ? `${installation.instanceId}:${currentUser.id}` : undefined} onMovePallet={openMovePallet} onNavigationProtectionChange={handleNavigationProtectionChange} />}
          {activeView === "scan" && (
            <Suspense fallback={<p className="stock-state">Chargement du scanner...</p>}>
              <ScanView key={`${installation?.instanceId}:${currentUser.id}`} moveScope={installation?.instanceId ? `${installation.instanceId}:${currentUser.id}` : undefined}
                onOpenMissions={() => openMainView("pallet-exit-missions")}
                onOpenTransfer={id => { if (openMainView("transfers")) setTransferTarget(id); }}
                onOpenReceipts={() => openMainView("receipts")} initialCode={scanPalletCode} onViewRackMap={openRackMapTarget} onMovePallet={openMovePallet} {...(isViewAvailable("anomalies") ? { onReportAnomaly: openAnomalyReport } : {})} capabilities={capabilities} onNavigationProtectionChange={handleNavigationProtectionChange} />
            </Suspense>
          )}
          {activeView === "labels" && (
            <Suspense fallback={<p className="stock-state">Chargement des etiquettes...</p>}>
              <LabelsView capabilities={capabilities} onNavigationProtectionChange={handleNavigationProtectionChange} />
            </Suspense>
          )}
          {activeView === "edit-pallet" && (
            <Suspense fallback={<p className="stock-state">Chargement de la correction palette...</p>}>
              <EditPalletView correctionScope={installation?.instanceId ? `${installation.instanceId}:${currentUser.id}` : undefined} onDirtyStateChange={handleEditPalletDirtyChange} onViewRackMap={openRackMapTarget} capabilities={capabilities} onNavigationProtectionChange={handleNavigationProtectionChange} />
            </Suspense>
          )}
          {activeView === "stock" && <StockView contextScope={installation?.instanceId ? `${installation.instanceId}:${currentUser.id}` : undefined} onViewRackMap={openRackMapTarget} onMovePallet={openMovePallet} capabilities={capabilities} onCreatePallet={() => openMainView("add-pallet")} />}
          {activeView === "pallet-movement" && (
            <Suspense fallback={<p className="stock-state">Chargement du mouvement palette...</p>}>
              <MovePalletView key={`${installation?.instanceId}:${currentUser.id}`} moveScope={installation?.instanceId ? `${installation.instanceId}:${currentUser.id}` : undefined}
                onOpenReceipts={() => openMainView("receipts")} initialPalletCode={movePalletCode} capabilities={capabilities} onNavigationProtectionChange={handleNavigationProtectionChange} />
            </Suspense>
          )}
          {activeView === "pallet-exit" && (
            <Suspense fallback={<p className="stock-state">Chargement du calcul sortie palette...</p>}>
              <PalletExitCalculationView onViewRackMap={openRackMapTarget} onOpenExitMission={openExitMission} capabilities={capabilities} onNavigationProtectionChange={handleNavigationProtectionChange} />
            </Suspense>
          )}
          {activeView === "pallet-exit-missions" && (
            <Suspense fallback={<p className="stock-state">Chargement des missions sortie palette...</p>}>
              <PalletExitMissionsView initialMissionCode={exitMissionCode}
                onReportAnomaly={missionCode => openAnomalyReport({ missionCode })}
                canRecover={capabilities.canSuperviseExitMission}
                capabilities={capabilities} onNavigationProtectionChange={handleNavigationProtectionChange}
                onReplan={() => openMainView("pallet-exit")} />
            </Suspense>
          )}
          {activeView === "rack-map" && (
            <Suspense fallback={<p className="stock-state">Chargement de la carte racks...</p>}>
              <RackMapView target={rackMapTarget} />
            </Suspense>
          )}
          {activeView === "rack-editor" && (
            <Suspense fallback={<p className="stock-state">Chargement de l'editeur de rack...</p>}>
              <RackEditorView capabilities={capabilities} onNavigationProtectionChange={handleNavigationProtectionChange} />
            </Suspense>
          )}
        </ViewErrorBoundary>
        </RackMapContextProvider>
        </NavigationProtectionContext.Provider>
        </UiCapabilitiesContext.Provider>
      </div>
      {mobileNavigation && <nav className="mobile-nav" aria-label="Actions terrain">
        <MobileNavigationButton view="home" activeView={activeView} label="Accueil" Icon={Home} onNavigate={openMainView} />
        <MobileNavigationButton view="scan" activeView={activeView} label="Scanner" Icon={ScanLine} onNavigate={openMainView} />
        <MobileNavigationButton view="stock" activeView={activeView} label="Stock" Icon={Boxes} onNavigate={openMainView} />
        {capabilities.canMovePallet && <MobileNavigationButton view="pallet-movement" activeView={activeView} label="Déplacer" Icon={MoveRight} onNavigate={openMainView} />}
        <button type="button" aria-haspopup="dialog" onClick={() => setMobileMenuOpen(true)}><Menu size={20} aria-hidden="true" /><span>Menu</span></button>
      </nav>}
      {mobileNavigation && mobileMenuOpen && <UiDialog open title="Menu" className="mobile-menu" onClose={() => setMobileMenuOpen(false)}>
        {navigationNotice && <UiMessage tone="warning">{navigationNotice}</UiMessage>}
        <MainNavigation views={availableViews} activeView={activeView} onNavigate={openMainView} />
        <p className="session-pill"><UserCircle size={17} aria-hidden="true" />{profileName}</p>
        {!desktopMode && <UiButton onClick={() => void handleLogout()} disabled={isLogoutPending}><LogOut size={17} aria-hidden="true" />Déconnexion</UiButton>}
      </UiDialog>}
    </main>
  );
}

/** Je garde les mêmes destinations sur PC et dans le menu mobile, regroupées par tâche terrain. */
function MainNavigation({ views, activeView, onNavigate }: { views: readonly (typeof mainViews)[number][]; activeView: MainView; onNavigate: (view: MainView) => void }): ReactElement {
  const groups: Array<{ label: string; views: readonly MainView[] }> = [
    { label: "Terrain", views: ["scan", "add-pallet", "pallet-movement", "receipts"] },
    { label: "Expédition", views: ["outbound-orders", "pallet-exit", "pallet-exit-missions", "transfers"] },
    { label: "Stock", views: ["stock", "stock-summary", "rack-map", "labels", "edit-pallet"] },
    { label: "Contrôle", views: ["inventory", "anomalies", "batch-quality"] },
    { label: "Configuration", views: ["catalogue", "rack-editor", "installation", "external-codes"] },
    { label: "Données", views: ["imports", "exports"] },
  ];
  function button(view: (typeof mainViews)[number]): ReactElement {
    const Icon = view.Icon;
    return <button key={view.id} className={`side-nav-button ${activeView === view.id ? "active" : ""}`} type="button" aria-current={activeView === view.id ? "page" : undefined} onClick={() => onNavigate(view.id)}>
      <Icon size={19} aria-hidden="true" /><span><strong>{view.label}</strong><small>{view.description}</small></span>
    </button>;
  }
  return <nav className="side-nav" aria-label="Navigation principale">
    {views.filter(view => view.id === "home").map(button)}
    {groups.map(group => {
      const items = group.views.flatMap(id => views.filter(view => view.id === id));
      return items.length ? <section className="nav-group" key={group.label} aria-label={group.label}><h2 className="nav-group-title">{group.label}</h2>{items.map(button)}</section> : null;
    })}
  </nav>;
}

/** Je conserve cinq raccourcis maximum ; les gestes de mutation absents des droits n'apparaissent pas. */
function MobileNavigationButton({ view, activeView, label, Icon, onNavigate }: { view: MainView; activeView: MainView; label: string; Icon: typeof Home; onNavigate: (view: MainView) => void }): ReactElement {
  return <button type="button" aria-current={activeView === view ? "page" : undefined} onClick={() => onNavigate(view)}><Icon size={20} aria-hidden="true" /><span>{label}</span></button>;
}

/** Le seuil partagé avec la feuille de style conserve une vraie navigation clavier aux deux formats. */
/** Le focus du titre ne doit pas détourner les caractères envoyés par la douchette.
 * Lors du tout premier chargement, le champ chargé en différé possède déjà autoFocus. */
function focusScanEntry(scroll = false): void {
  const field = document.querySelector<HTMLInputElement>("input[data-scan-entry]");
  if (!field || field.disabled) return;
  field.focus({ preventScroll: true });
  field.select();
  if (scroll) field.scrollIntoView?.({ block: "center" });
}

function useMobileNavigation(): boolean {
  const read = (): boolean => typeof window.matchMedia === "function" ? window.matchMedia("(max-width: 1023px)").matches : window.innerWidth <= 1023;
  const [mobile, setMobile] = useState(read);
  useEffect(() => {
    const media = typeof window.matchMedia === "function" ? window.matchMedia("(max-width: 1023px)") : null;
    const update = (): void => setMobile(media ? media.matches : window.innerWidth <= 1023);
    media?.addEventListener("change", update);
    window.addEventListener("resize", update);
    return () => { media?.removeEventListener("change", update); window.removeEventListener("resize", update); };
  }, []);
  return mobile;
}

function LoginView({
  errorMessage,
  isPending,
  onLogin,
  onRetryLogout,
}: {
  readonly errorMessage: string | null;
  readonly isPending: boolean;
  readonly onLogin: (username: string, password: string, otpCode?: string) => Promise<void>;
  readonly onRetryLogout?: (() => Promise<void>) | undefined;
}): ReactElement {
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [otpCode, setOtpCode] = useState("");

  function handleSubmit(event: FormEvent<HTMLFormElement>): void {
    event.preventDefault();
    void onLogin(username, password, otpCode);
  }

  return (
    <main className="auth-layout">
      <section className="login-panel" aria-labelledby="login-title">
        <ProductBrand />

        <form className="login-form" onSubmit={handleSubmit}>
          <div>
            <h1 id="login-title">Connexion</h1>
          </div>

          <label className="login-field">
            <span>Utilisateur</span>
            <input
              aria-label="Utilisateur"
              autoComplete="username"
              autoFocus
              name="username"
              required
              value={username}
              onChange={(event) => setUsername(event.currentTarget.value)}
            />
          </label>

          <label className="login-field">
            <span>Mot de passe</span>
            <input
              aria-label="Mot de passe"
              autoComplete="current-password"
              name="password"
              required
              type="password"
              value={password}
              onChange={(event) => setPassword(event.currentTarget.value)}
            />
          </label>

          <label className="login-field"><span>Code d'authentification (si activé)</span><input aria-label="Code d'authentification" inputMode="numeric" autoComplete="one-time-code" maxLength={6} pattern="[0-9]{6}" value={otpCode} onChange={event => setOtpCode(event.currentTarget.value)} /></label>

          {errorMessage && (
            <p className="form-message error" role="alert">
              {errorMessage}
            </p>
          )}

          {onRetryLogout && <button className="secondary-button" type="button" disabled={isPending}
            onClick={() => void onRetryLogout()}>Réessayer la déconnexion serveur</button>}

          <button className="primary-button" type="submit" disabled={isPending}>
            <LogIn size={18} aria-hidden="true" />
            {isPending ? "Connexion..." : "Se connecter"}
          </button>
        </form>
      </section>
    </main>
  );
}

function SystemStatusPill({
  Icon,
  label,
  status,
}: {
  readonly Icon: typeof Server;
  readonly label: string;
  readonly status: SystemCheckStatus;
}): ReactElement {
  return (
    <span className={`system-pill system-pill-${status}`} aria-label={`${label} ${readSystemStatusLabel(status)}`}>
      <Icon size={15} aria-hidden="true" />
      {label} {readSystemStatusLabel(status)}
    </span>
  );
}

function readSystemStatusLabel(status: SystemCheckStatus): string {
  if (status === "ok") {
    return "OK";
  }

  if (status === "degraded") {
    return "dégradée";
  }

  if (status === "unavailable") {
    return "indisponible";
  }

  return "non vérifiée";
}

function readDatabaseHealthStatus(configured: boolean, reachable: boolean): SystemCheckStatus {
  if (configured && reachable) {
    return "ok";
  }

  if (configured) {
    return "degraded";
  }

  return "unavailable";
}

function getMainViewConfig(
  activeView: MainView,
  views: readonly (typeof mainViews)[number][],
): (typeof mainViews)[number] {
  const viewConfig = views.find((view) => view.id === activeView) ?? views[0] ?? mainViews[0];

  if (!viewConfig) {
    throw new Error("Vue principale inconnue.");
  }

  return viewConfig;
}

function userCanAccessView(user: AuthenticatedUserDto, view: (typeof mainViews)[number]): boolean {
  return isViewAvailable(view.id) && (user.roles.includes("ADMIN") || view.roles.some((role) => user.roles.includes(role)));
}

function readAuthErrorMessage(error: unknown): string {
  if (error instanceof ApiClientError) {
    if (error.status === 401) {
      return "Impossible : identifiants invalides ou session expirée.";
    }

    if (error.status === 403) {
      return "Impossible : accès refusé pour cette session.";
    }

    return error.message;
  }

  if (error instanceof Error) {
    return error.message;
  }

  return "Impossible : la connexion a échoué.";
}

function normalizeLegacyDemoRoute(): void {
  if (!legacyDemoPathPattern.test(window.location.pathname)) {
    return;
  }

  // Ces anciennes URL demo ne portent plus de logique d'acces : je les ramene a l'accueil metier.
  window.history.replaceState(window.history.state, "", "/");
}

class ViewErrorBoundary extends Component<
  {
    readonly children: ReactNode;
    readonly onReset: () => void;
  },
  {
    readonly hasError: boolean;
  }
> {
  override readonly state = {
    hasError: false,
  };

  static getDerivedStateFromError(): { hasError: boolean } {
    return { hasError: true };
  }

  override componentDidCatch(error: Error, errorInfo: ErrorInfo): void {
    console.error("Erreur d'affichage de la vue active.", error, errorInfo);
  }

  override render(): ReactNode {
    if (!this.state.hasError) {
      return this.props.children;
    }

    return (
      <section className="workspace" aria-labelledby="view-error-title">
        <article className="view-error-panel" role="alert">
          <p className="summary-kicker">Erreur interface</p>
          <h2 id="view-error-title">La vue n’a pas pu être affichée.</h2>
          <p>Si vous venez de valider une opération, vérifiez son résultat avant de réessayer.</p>
          <button className="secondary-button" type="button" onClick={this.props.onReset}>
            Retourner à l’accueil
          </button>
        </article>
      </section>
    );
  }
}
