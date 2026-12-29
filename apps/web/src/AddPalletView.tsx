/**
 * Je crée une palette à partir des produits et des racks de cette installation.
 * L'aperçu reflète la saisie. Seule l'API confirme la création et son historique.
 */
import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent, type ReactElement } from "react";
import { ArrowRight, Barcode, Box, Boxes, CircleCheck, Layers3, LocateFixed, MapPin, PackageOpen, Ruler, Scale } from "lucide-react";
import type { CreatePalletRequest, CreatePalletResponse, PutawaySuggestion, RackEditorSummary } from "@rack-stock-pro/contracts";
import { FieldResult, revealFieldResult } from "./MoveReview";
import { ApiClientError, createPallet, getPalletCreationResult, listRacks, suggestPutawayLocations } from "./apiClient";
import { loadPalletCreationIntent, savePalletCreationIntent, removePalletCreationIntent } from "./palletCreationIntent";
import { PalletCompositionFields } from "./PalletCompositionFields";
import { compositionItemRequest, emptyComposition, emptyCompositionLine, knownNetWeight, validateComposition, type PalletComposition } from "./palletComposition";
import { PalletCharacteristicSelector } from "./PalletCharacteristicSelector";
import { RackMapPreviewDialog } from "./RackMapPreviewDialog";
import type { RackMapTarget } from "./RackMapView";
import type { NavigationProtection, UiCapabilities } from "./uiCapabilities";
import { OperationScopeFields, useOperationSites } from "./operationScope";
import type { OperationScopeInput } from "@rack-stock-pro/contracts";
import { usePalletDraft } from "./usePalletDraft";
import type { PalletDraftData } from "./palletDraft";
import { ReceptionLabelActions } from "./ReceptionLabelActions";
import "./styles/creation.css";

export function AddPalletView({capabilities,onNavigationProtectionChange,creationScope,onMovePallet}: {capabilities?:Partial<UiCapabilities>;onNavigationProtectionChange?:(protection:NavigationProtection|null)=>void;creationScope?:string|undefined;onMovePallet?:((code:string)=>void)|undefined}): ReactElement {
  const sites = useOperationSites();
  const [scope, setScope] = useState<OperationScopeInput>({});
  const [form, setForm] = useState(emptyComposition);
  const [supportLabel, setSupportLabel] = useState("");
  const inputRef = useRef<HTMLFormElement>(null);
  const reviewRef = useRef<HTMLElement>(null);
  const submitting = useRef(false);
  const [characteristicIds, setCharacteristicIds] = useState<string[]>([]);
  const [racks, setRacks] = useState<RackEditorSummary[]>([]);
  const [rackCode, setRackCode] = useState("");
  const [level, setLevel] = useState(1);
  const [depth, setDepth] = useState(1);
  const [rackError, setRackError] = useState<string | null>(null);
  const [rackLoading, setRackLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [created, setCreated] = useState<CreatePalletResponse | null>(null);
  const [isSubmitting, setSubmitting] = useState(false);
  const [isSuggesting, setSuggesting] = useState(false);
  const [suggestions, setSuggestions] = useState<PutawaySuggestion[]>([]);
  const [preview, setPreview] = useState<RackMapTarget | null>(null);
  const [rackRevision, setRackRevision] = useState(0);
  const [pendingReception, setPendingReception] = useState<CreatePalletRequest | null>(null);
  const [isReadingIntent, setReadingIntent] = useState(true);
  const [hasIntentStorageFailure, setIntentStorageFailure] = useState(false);
  const [isUncertain, setUncertain] = useState(false);
  const [labelProtection, setLabelProtection] = useState<NavigationProtection | null>(null);
  const canFirstLabel = capabilities?.canPrintFirstPalletLabel === true;
  const locked = isSubmitting || isReadingIntent || isUncertain || hasIntentStorageFailure || Boolean(labelProtection?.pending || labelProtection?.uncertain) || Boolean(created && canFirstLabel);
  const canCreate = capabilities?.canCreatePallet === true;
  // Dès la réponse du serveur, je montre le résultat et l'action d'étiquetage.
  useEffect(() => {
    if (created) revealFieldResult(reviewRef.current?.querySelector(".creation-preview-header") ?? null);
  }, [created]);

  /** Pour une série, je ne reporte que le support et les références sur demande.
   * Chaque lot, mesure, quantité, emplacement et identifiant sera propre à la nouvelle palette. */
  function startNext(repeat = false): void {
    if (repeat && created) {
      const pallet = created.pallet;
      setForm({ ...emptyComposition(), palletSupportId: pallet.palletSupportId,
        items: pallet.items.map(line => ({
          ...emptyCompositionLine(), productId: line.productId, productLabel: line.productName, unitLabel: line.unitLabel,
        })),
      });
      setSupportLabel(pallet.palletSupportLabel);
    }
    setMessage(null); setCreated(null); setError(null);
    setLevel(1); setDepth(1);
    window.requestAnimationFrame(() => {
      const form = inputRef.current;
      form?.scrollIntoView?.({ block: "start" });
      form?.querySelector<HTMLElement>(repeat ? '[aria-label="Poids brut palette"]' : '[aria-label="Support palette"]')?.focus({ preventScroll: true });
    });
  }
  useEffect(()=>{onNavigationProtectionChange?.({pending:isSubmitting || labelProtection?.pending === true,uncertain:isUncertain || labelProtection?.uncertain === true});return()=>onNavigationProtectionChange?.(null);},[isSubmitting,isUncertain,labelProtection,onNavigationProtectionChange]);
  useEffect(() => {
    let current = true;
    setReadingIntent(true); setIntentStorageFailure(false);
    // Une autre identité doit relire sa propre intention avant de pouvoir reprendre quoi que ce soit.
    setPendingReception(null); setUncertain(false);
    if (!creationScope) { setReadingIntent(false); return; }
    void loadPalletCreationIntent(creationScope).then(intent => {
      if (!current) return;
      setPendingReception(intent?.request ?? null); setUncertain(intent !== null);
    }).catch(failure => { if (current) { setError(readError(failure)); setIntentStorageFailure(true); } })
      .finally(() => { if (current) setReadingIntent(false); });
    return () => { current = false; };
  }, [creationScope]);
  const suggestionRequest = useRef(0);
  const closePreview = useCallback(() => setPreview(null), []);
  const rack = racks.find((candidate) => candidate.rackCode === rackCode);
  const availableRacks = useMemo(() => {
    const site = sites.find(candidate => candidate.id === scope.siteId);
    const zone = site?.zones.find(candidate => candidate.id === scope.zoneId);
    // Je réduis aussi les choix visibles au périmètre sélectionné ; l'API revalide toujours la destination.
    return racks.filter(candidate => candidate.archivedAt === null
      && (!candidate.storageCategoryId || candidate.storageCategoryId === form.storageCategoryId)
      && (!scope.siteId || candidate.siteCode === site?.code)
      && (!scope.zoneId || candidate.zoneCode === zone?.code));
  }, [form.storageCategoryId, racks, scope.siteId, scope.zoneId, sites]);
  // Le mode du rack choisi décide de la légende. Une adresse P01 peut
  // également désigner une place en accès direct, sans sens de chargement.
  const hasEntry = rack?.accessMode === "SINGLE_SIDE_LIFO" && rack.depths > 1
    && rack.levels > 0 && availableRacks.includes(rack);
  const locationCode = rack ? `${rack.siteCode}-${rack.zoneCode}-${rack.aisle}-${String(rack.bay).padStart(2, "0")}-N${level}-P${String(depth).padStart(2, "0")}` : "";
  const draftData = useMemo<PalletDraftData>(() => ({ form, characteristicIds, operationScope: scope, rackCode, level, depth }),
    [form, characteristicIds, scope, rackCode, level, depth]);
  const draft = usePalletDraft(creationScope, draftData, !locked && canCreate, data => {
    setForm(data.form); setCharacteristicIds(data.characteristicIds); setScope(data.operationScope);
    setRackCode(data.rackCode); setLevel(data.level); setDepth(data.depth); setSuggestions([]);
  });

  useEffect(() => {
    let current = true;
    setRackLoading(true);
    setRackError(null);
    void listRacks().then((response) => { if (current) setRacks(response.racks); })
      .catch((failure: unknown) => { if (current) { setRacks([]); setRackError(readError(failure)); } })
      .finally(() => { if (current) setRackLoading(false); });
    return () => { current = false; };
  }, [rackRevision]);

  /** Je garde le brouillon après un conflit et j'attends la confirmation du serveur. */
  async function submit(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    if (locked || !canCreate || draft.saved || submitting.current || created) return;
    if (!creationScope) { setError("Impossible : l'identité de l'installation n'est pas disponible. Rechargez la page."); return; }
    setError(null); setCreated(null); setMessage(null);
    const validation = validateComposition(form);
    if (validation) { setError(validation); return; }
    if (!rack || !locationCode || level > rack.levels || depth > rack.depths || !availableRacks.includes(rack)) {
      setError("Choisissez un emplacement dans un rack configuré et compatible."); return;
    }
    const request: CreatePalletRequest = { ...scope, idempotencyKey: crypto.randomUUID(), grossWeightKg: form.grossWeightKg,
      heightMm: Number(form.heightMm), palletSupportId: form.palletSupportId,
      storageCategoryId: form.storageCategoryId || null, palletCharacteristicIds: characteristicIds, locationCode, items: form.items.map(compositionItemRequest) };
    // Deux validations tactiles dans le même rendu ne doivent produire qu'une intention.
    submitting.current = true;
    setSubmitting(true);
    let sent = false;
    try {
      await savePalletCreationIntent({ scope: creationScope, request });
      setPendingReception(request); sent = true;
      const response = await createPallet(request);
      await resolveReception(response, request);
    } catch (failure) {
      setError(readError(failure));
      if (sent && !(failure instanceof ApiClientError && failure.creationRejectedKey === request.idempotencyKey)) {
        setUncertain(true);
      } else if (!sent) {
        // Un échec de conservation peut survenir après le remplacement du fichier : je demande une relecture avant toute nouvelle clé.
        setIntentStorageFailure(true);
      } else if (sent) {
        try { await removePalletCreationIntent(creationScope, request.idempotencyKey); setPendingReception(null); }
        catch (storageError) { setError(readError(storageError)); setUncertain(true); }
      }
    }
    finally { submitting.current = false; setSubmitting(false); }
  }

  /** Un succès retrouvé est le même que celui du premier commit, même si la palette a depuis été déplacée. */
  async function resolveReception(response: CreatePalletResponse, request: CreatePalletRequest): Promise<void> {
    await draft.clearAfterSuccess();
    await removePalletCreationIntent(creationScope!, request.idempotencyKey);
    setPendingReception(null); setUncertain(false); setError(null);
    setCreated(response); setForm(emptyComposition()); setCharacteristicIds([]); setRackCode(""); setSuggestions([]);
    setMessage(`Palette ${response.pallet.code} créée dans ${response.pallet.currentLocationCode}.`);
  }

  /** Une erreur de reprise ne prouve pas que le premier envoi a échoué : je garde toujours cette intention. */
  async function recoverReception(): Promise<void> {
    if (isSubmitting || isReadingIntent || hasIntentStorageFailure || !pendingReception || !creationScope || !canCreate) return;
    setSubmitting(true); setError(null);
    try {
      const response = await getPalletCreationResult(pendingReception.idempotencyKey) ?? await createPallet(pendingReception);
      await resolveReception(response, pendingReception);
    } catch (failure) {
      setError(readError(failure));
      if (failure instanceof ApiClientError && failure.creationRejectedKey === pendingReception.idempotencyKey) {
        try { await removePalletCreationIntent(creationScope, pendingReception.idempotencyKey); setPendingReception(null); setUncertain(false); }
        catch (storageError) { setError(readError(storageError)); setUncertain(true); }
      } else setUncertain(true);
    }
    finally { setSubmitting(false); }
  }

  async function suggest(): Promise<void> {
    if (!canCreate || locked) return;
    setError(null); setMessage(null); setSuggestions([]);
    const validation = validateComposition(form);
    if (validation) { setError(validation); return; }
    const requestId = ++suggestionRequest.current;
    setSuggesting(true);
    try {
      const response = await suggestPutawayLocations({ ...scope, grossWeightKg: form.grossWeightKg, heightMm: Number(form.heightMm), palletSupportId: form.palletSupportId,
        storageCategoryId: form.storageCategoryId || null, items: form.items.map(compositionItemRequest), limit: 5 });
      if (suggestionRequest.current === requestId) { setSuggestions(response.recommendations); setMessage(response.message); }
    } catch (failure) { if (suggestionRequest.current === requestId) setError(readError(failure)); }
    finally { if (suggestionRequest.current === requestId) setSuggesting(false); }
  }

  // Je rejette les propositions d'un ancien brouillon si la composition a changé pendant le calcul.
  function updateComposition(next: PalletComposition): void {
    suggestionRequest.current += 1;
    setForm(next); setSuggestions([]); setCreated(null); setError(null); setMessage(null); setSuggesting(false);
  }

  function applySuggestion(suggestion: PutawaySuggestion): void {
    // L'adresse complète distingue deux racks de même allée dans des sites différents.
    const suggestedRackCode = suggestion.locationCode.replace(/-N\d+-P\d+$/u, "");
    if (!racks.some((candidate) => candidate.rackCode === suggestedRackCode)) { setError("Le rack proposé n'est plus disponible. Rechargez les racks."); return; }
    setRackCode(suggestedRackCode); setLevel(suggestion.level); setDepth(suggestion.depth); setError(null);
    setSuggestions([]); setMessage(null);
    window.requestAnimationFrame(() => revealFieldResult(inputRef.current?.querySelector(".creation-submit") ?? null));
  }

  return <section className="workspace creation-workspace" aria-labelledby="add-pallet-title">
    {/* Le bandeau de l'application affiche déjà ce titre. Le formulaire garde son propre repère accessible. */}
    <h2 id="add-pallet-title" className="creation-reading-title">Ajouter une palette</h2>
    {!canCreate&&<p className="ui-message info">La création de palettes n’est pas autorisée pour votre rôle.</p>}
    <div className="content-grid creation-layout" data-created={!!created}>
      <form className="creation-form" ref={inputRef} hidden={!!created} noValidate onSubmit={(event) => void submit(event)}>
        <fieldset className="ui-form-fieldset" disabled={locked||!canCreate}>
        {draft.saved && !pendingReception && <div className="ui-message info" role="status">
          <p>Un brouillon non envoyé est conservé pour cet opérateur. Sa reprise ne déclenche aucune réception.</p>
          <button type="button" onClick={draft.resume}>Reprendre le brouillon</button>
          <button type="button" onClick={() => void draft.discard()}>Supprimer ce brouillon non envoyé</button>
        </div>}
        {draft.notice && <p className="ui-help" role="status">{draft.notice}</p>}
        <PalletCompositionFields value={form} supportLabel={supportLabel || undefined} onSupportLabelChange={setSupportLabel}
          disabled={locked||!canCreate||Boolean(draft.saved)} onChange={updateComposition} validationMessage={error} />
        <div className="creation-traits">
          <PalletCharacteristicSelector id="add-pallet-characteristics" label="Caractéristiques de la palette" selectedIds={characteristicIds} disabled={locked||!canCreate} onChange={setCharacteristicIds} />
        </div>
        <section className="form-section creation-location" aria-labelledby="location-section-title">
          <h3 id="location-section-title">Emplacement</h3>
          <p className="ui-help">Demandez une proposition ou choisissez le rack, le niveau et la profondeur.
            {hasEntry && " P01 est la position côté allée."}</p>
          <OperationScopeFields value={scope} sites={sites} disabled={locked} onChange={next => {
            suggestionRequest.current += 1; setScope(next); setRackCode(""); setSuggestions([]); setSuggesting(false);
          }} />
          {rackError && <p className="ui-message error" role="alert">{rackError} <button className="secondary-button" type="button" onClick={() => setRackRevision((value) => value + 1)}>Recharger les racks</button></p>}
          {rackLoading && <p role="status" className="ui-help">Chargement des racks…</p>}
          {!rackLoading && racks.length === 0 && !rackError && <p className="ui-message info">Aucun rack configuré. Un administrateur peut créer les sites, zones et racks de votre entreprise.</p>}
          <button aria-label="Proposition rangement auto palette" className="secondary-button creation-suggest" type="button" disabled={isSuggesting || isSubmitting} onClick={() => void suggest()}>
            <LocateFixed size={18} aria-hidden="true" />{isSuggesting ? "Recherche en cours…" : "Proposer un emplacement"}
          </button>
          {suggestions.map((suggestion) => <article key={suggestion.locationCode} className="putaway-suggestion">
            <div><strong>{suggestion.locationCode}</strong><p>{suggestion.reason}</p>
              {suggestion.warnings.map((warning) => <p className="ui-message warning" key={warning}>{warning}</p>)}
            </div>
            <div className="putaway-suggestion-card-actions">
              <button type="button" className="secondary-button" onClick={() => applySuggestion(suggestion)}>Choisir</button>
              <button type="button" className="secondary-button" aria-label={`Visualiser emplacement ${suggestion.locationCode} dans la carte 3D`} onClick={() => setPreview({ locationCode: suggestion.locationCode })}>Visualiser emplacement</button>
            </div>
          </article>)}
          <div className="field-grid creation-rack-fields">
            <label className="field"><span>Rack</span><select aria-label="Rack" value={rackCode} disabled={isSubmitting} onChange={(event) => { setRackCode(event.target.value); setLevel(1); setDepth(1); }}><option value="">Choisir un rack</option>{availableRacks.map((candidate) => <option key={candidate.id} value={candidate.rackCode}>{candidate.rackCode}</option>)}</select></label>
            <label className="field"><span>Niveau</span><select aria-label="Niveau" value={level} disabled={!rack || isSubmitting} onChange={(event) => setLevel(Number(event.target.value))}>{Array.from({ length: rack?.levels ?? 0 }, (_, index) => index + 1).map((value) => <option key={value} value={value}>{rack?.firstLevelOnGround && value === 1 ? "Sol (N1)" : `N${value}`}</option>)}</select></label>
            <label className="field"><span>Profondeur</span><select aria-label="Profondeur" value={depth} disabled={!rack || isSubmitting} onChange={(event) => setDepth(Number(event.target.value))}>{Array.from({ length: rack?.depths ?? 0 }, (_, index) => index + 1).map((value) => <option key={value} value={value}>P{String(value).padStart(2, "0")}</option>)}</select></label>
          </div>
          <div className="creation-location-preview">
            <output className="location-output" aria-label="Code emplacement genere"><MapPin size={17} aria-hidden="true" />{locationCode || "Choisissez un rack"}</output>
            <button className="secondary-button" type="button" disabled={!locationCode} onClick={() => setPreview({ locationCode })}><Layers3 size={17} aria-hidden="true" />Visualiser le rack</button>
          </div>
        </section>
        </fieldset>
        {isUncertain && pendingReception && <div className="ui-message info" role="status">
          <p>Résultat de réception incertain. Ne créez pas une deuxième palette : reprenez cette même réception.</p>
          <p>Destination demandée <strong>{pendingReception.locationCode}</strong></p>
          <ul>{pendingReception.items.map((item, index) => <li key={index}>Ligne {index + 1} · quantité {item.quantity}{item.lotNumber ? ` · lot ${item.lotNumber}` : ""}</li>)}</ul>
          <details><summary>Référence pour l’assistance</summary><code>{pendingReception.idempotencyKey}</code></details>
          <button type="button" disabled={isSubmitting||!canCreate} onClick={() => void recoverReception()}>Récupérer ou réessayer la même réception</button>
        </div>}
        {error && <FieldResult className="form-message error" error>{error}</FieldResult>}
        {message && !created && <p className="form-message success" role="status">{message}</p>}
        <div className="ui-form-actions creation-submit">
          <section aria-label="Vérification avant ajout" className="creation-check">
            <h3>Avant d’enregistrer</h3>
            <p>{supportLabel || (form.palletSupportId ? "Support sélectionné" : "Support à choisir")}
              {" · "}{measurement(form.grossWeightKg, "kg brut") || "Poids à saisir"} · {measurement(form.heightMm, "mm") || "Hauteur à saisir"}</p>
            <ul>{form.items.map((item, index) => <li key={index}>
              <strong>{item.productLabel || `Produit ${index + 1} à choisir`}</strong>
              {" · "}{measurement(item.quantity, item.unitLabel) || "Quantité à saisir"}
              {item.lotNumber && ` · lot ${item.lotNumber}`}{item.dlc && ` · date limite ${item.dlc.split("-").reverse().join("/")}`}
            </li>)}</ul>
            <p>Destination <strong>{locationCode || "à choisir"}</strong></p>
          </section>
          <button className="primary-button" type="submit" disabled={locked||!canCreate}>{isSubmitting ? "Ajout en cours…" : "Ajouter la palette"}<ArrowRight size={17} aria-hidden="true" /></button>
        </div>
      </form>
      <aside ref={reviewRef} className="summary-panel ui-panel pallet-preview-panel creation-preview" aria-label="Apercu palette">
        {created && message && <p role="status" className="ui-message success">{message}</p>}
        {isUncertain && pendingReception
          ? <div className="ui-message warning"><strong>Réception à vérifier</strong><p>Reprenez la demande en attente pour {pendingReception.locationCode} avant de commencer une nouvelle palette.</p></div>
          : <PalletPreview supportLabel={supportLabel} created={created} locationCode={locationCode} form={form} />}
        {created && !pendingReception && !isUncertain && !isSubmitting && (canFirstLabel ?
          <ReceptionLabelActions key={created.pallet.code} palletCode={created.pallet.code} placement="RACK"
            onProtectionChange={setLabelProtection} onNext={() => startNext()} onRepeat={() => startNext(true)}
            {...(capabilities?.canMovePallet && onMovePallet ? { onMove: onMovePallet } : {})} /> :
          <button type="button" className="primary-button" onClick={() => startNext()}>Palette suivante</button>)}
      </aside>
    </div>
    <RackMapPreviewDialog target={preview} onClose={closePreview} draftSummary={`${form.items.length} ligne(s) — ${form.grossWeightKg || "-"} kg brut`} />
  </section>;
}

/** Une valeur absente reste distincte d'un zéro. Je change uniquement le
 * séparateur décimal affiché, sans arrondir ni modifier les champs saisis. */
function measurement(value: string | number | null, unit: string): string {
  return value == null || value === "" ? "" : `${String(value).replace(".", ",")} ${unit}`;
}

/** Je ne présente une palette comme créée qu'après confirmation. Avant cela,
 * chaque ligne conserve son unité et les masses partielles restent signalées. */
function PalletPreview({ created, locationCode, form, supportLabel }: {
  supportLabel: string;
  created: CreatePalletResponse | null;
  locationCode: string;
  form: PalletComposition;
}): ReactElement {
  const pallet = created?.pallet;
  const gross = measurement(pallet ? pallet.grossWeightKg : form.grossWeightKg, "kg");
  const height = measurement(pallet ? pallet.heightMm : form.heightMm, "mm");
  const known = knownNetWeight(form.items);
  const partial = !pallet && known !== null && form.items.some(item => !item.netWeightKg);
  const net = measurement(pallet ? pallet.netWeightKg : known, "kg");
  const destination = pallet ? pallet.currentLocationCode : locationCode;
  const entries = pallet ? pallet.items.map(item => ({
    name: item.productName, quantity: item.quantity, unit: item.unitLabel,
    lot: item.batchLotNumber, date: item.dlc?.slice(0, 10),
  })) : form.items.map(item => ({
    name: item.productLabel, quantity: item.quantity, unit: item.unitLabel,
    lot: item.lotNumber, date: item.dlc,
  }));
  const empty = !pallet && !entries.some(item => item.name || item.quantity || item.lot || item.date);
  return <>
    <header className="creation-preview-header">
      <span className="creation-preview-icon">{pallet ? <CircleCheck size={24} aria-hidden="true" /> : <Box size={24} aria-hidden="true" />}</span>
      <div>
        <p className="summary-kicker">{pallet ? "Palette créée" : "Aperçu"}</p>
        <h2>{pallet ? pallet.code : "Nouvelle palette"}</h2>
      </div>
    </header>
    <dl className="creation-details">
      {!pallet && <div><dt><Barcode aria-hidden="true" />Code palette</dt><dd>Attribué à la création</dd></div>}
      <div><dt><Scale aria-hidden="true" />Poids brut</dt><dd>{gross || "À saisir"}</dd></div>
      <div><dt><Ruler aria-hidden="true" />Hauteur chargée</dt><dd>{height || "À saisir"}</dd></div>
      <div><dt><Boxes aria-hidden="true" />Masse nette connue</dt><dd>{net || "Non renseignée"}{partial && " (partielle)"}</dd></div>
      <div><dt><Layers3 aria-hidden="true" />Support</dt><dd>{pallet ? pallet.palletSupportLabel : supportLabel || "À choisir"}</dd></div>
      <div className="creation-destination"><dt><MapPin aria-hidden="true" />Emplacement</dt>
        <dd>{destination || "À choisir"}</dd>
      </div>
    </dl>
    <section className="creation-contents" aria-label="Contenu de la palette">
      <h3>Contenu</h3>
      {empty ? <p className="creation-empty"><PackageOpen size={25} aria-hidden="true" />Sélectionnez un produit pour le voir apparaître ici.</p>
        : <ol>{entries.map((item, index) => <li key={index}>
          <strong>{item.name || `Produit à choisir, ligne ${index + 1}`}</strong>
          <span>{item.quantity && item.unit ? measurement(item.quantity, item.unit) : "Quantité à préciser"}</span>
          {item.lot && <small>Lot {item.lot}</small>}{item.date && <small>Date limite {item.date}</small>}
        </li>)}</ol>}
    </section>
  </>;
}

function readError(error: unknown): string { return error instanceof Error ? error.message : "Impossible : l'API est indisponible."; }
