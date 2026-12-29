/** Je fais confirmer le code externe et l'objet interne avant de créer une association ; scanner ne déplace jamais le stock. */
import { useEffect, useRef, useState, type FormEvent } from "react";
import type { ExternalCodeAliasDto, RegisterExternalCodeRequest } from "@rack-stock-pro/contracts";
import { parseExternalCode } from "@rack-stock-pro/domain";
import { apiRequest } from "./apiClient";
import { OperationScopeFields, useOperationSites } from "./operationScope";
import { useNavigationProtectionReporter } from "./uiCapabilities";

export function ExternalCodesView() {
  const sites = useOperationSites();
  const [scope, setScope] = useState<{ siteId?: string; zoneId?: string }>({});
  const [code, setCode] = useState(""), [target, setTarget] = useState("");
  const [kind, setKind] = useState<ExternalCodeAliasDto["targetKind"]>("PALLET"), [reason, setReason] = useState("");
  const [items, setItems] = useState<ExternalCodeAliasDto[]>([]), [page, setPage] = useState(1), [total, setTotal] = useState(0), [refresh, setRefresh] = useState(0);
  const [message, setMessage] = useState(""), [busy, setBusy] = useState(false);
  const intention = useRef<{ body: RegisterExternalCodeRequest; text: string } | null>(null);
  const report = useNavigationProtectionReporter();
  const parsed = parseExternalCode(code);
  useEffect(() => { let active = true; apiRequest<{ items: ExternalCodeAliasDto[]; total: number }>(`/external-codes?page=${page}`).then(value => { if (active) { setItems(value.items); setTotal(value.total); } }).catch(error => { if (active) setMessage(error instanceof Error ? error.message : "Impossible : les associations sont indisponibles."); }); return () => { active = false; }; }, [page, refresh]);
  useEffect(() => { report({ pending: busy, uncertain: false }); return () => report(null); }, [busy, report]);
  async function register(event: FormEvent) {
    event.preventDefault(); if (busy) return;
    const content = { scannedCode: code, ...(scope.siteId ? { siteId: scope.siteId } : {}), targetKind: kind, targetCode: target, reason };
    const text = JSON.stringify(content);
    if (!intention.current || intention.current.text !== text) intention.current = { body: { ...content, idempotencyKey: crypto.randomUUID() }, text };
    setBusy(true); setMessage("");
    try {
      const result = await apiRequest<ExternalCodeAliasDto>("/external-codes", { method: "POST", body: JSON.stringify(intention.current.body) });
      setMessage(`Code ${result.code} associé à ${result.targetCode}. Aucun mouvement n'a été effectué.`); intention.current = null; setRefresh(value => value + 1);
    } catch (error) { setMessage(error instanceof Error ? error.message : "Impossible : vérifiez la liste puis réessayez la même demande."); }
    finally { setBusy(false); }
  }
  async function archive(id: string) {
    if (busy || reason.trim().length < 3) return;
    setBusy(true);
    try { await apiRequest(`/external-codes/${id}/archive`, { method: "POST", body: JSON.stringify({ reason }) }); setRefresh(value => value + 1); setMessage("Association archivée. L'identité interne et le stock sont conservés."); }
    catch (error) { setMessage(error instanceof Error ? error.message : "Impossible : l'archivage a échoué."); }
    finally { setBusy(false); }
  }
  return <section className="panel" aria-label="Codes externes"><h2>Associer les codes de votre entreprise</h2>
    <p>Un SSCC identifie une palette ; un GTIN identifie un produit. Le périmètre GS1 accepté comporte un seul AI 00 ou 01 avec une clé de contrôle valide. Les anciens champs SSCC restent des références historiques à rapprocher explicitement.</p>
    <form onSubmit={event => void register(event)}><fieldset disabled={busy}><legend>Confirmer une association</legend>
      <label>Code externe scanné ou saisi<input required value={code} maxLength={128} onChange={event => setCode(event.target.value)} /></label>
      <p>{parsed.code ? `Reconnu : ${parsed.code.kind} · ${parsed.code.value}` : "Format non reconnu ou clé GS1 incorrecte."}</p>
      <OperationScopeFields sites={sites} value={scope} onChange={setScope} allowAll />
      <p>Sans site, l'association appartient à toute l'installation. Un site nomme le périmètre du code client ; il ne déplace pas son objet.</p>
      <label>Type d'objet<select value={kind} onChange={event => setKind(event.target.value as ExternalCodeAliasDto["targetKind"])}><option value="PALLET">Palette</option><option value="PRODUCT">Produit</option><option value="LOCATION">Emplacement ou quai</option><option value="RACK">Rack</option></select></label>
      <label>Code interne ou référence produit<input required value={target} maxLength={120} onChange={event => setTarget(event.target.value)} /></label>
      <label>Motif de l'association ou de l'archivage<textarea required value={reason} minLength={3} maxLength={500} onChange={event => setReason(event.target.value)} /></label>
      <button type="submit" disabled={!parsed.code || !target.trim() || reason.trim().length < 3}>Confirmer l'association</button>
    </fieldset></form>
    {message && <p role="status">{message}</p>}
    <ul>{items.map(item => <li key={item.id}>{item.codeKind} · {item.code} → {item.targetKind} {item.targetCode} · {item.siteId ? `Site ${sites.find(site => site.id === item.siteId)?.name ?? item.siteId}` : "Installation"} · {item.archivedAt ? "Archivé" : "Actif"}
      <button type="button" disabled={busy || Boolean(item.archivedAt) || reason.trim().length < 3} onClick={() => void archive(item.id)}>Archiver l'association {item.code}</button>
    </li>)}</ul>
    <button type="button" disabled={page <= 1 || busy} onClick={() => setPage(value => value - 1)}>Page précédente</button><span>Page {page}</span><button type="button" disabled={page * 50 >= total || busy} onClick={() => setPage(value => value + 1)}>Page suivante</button>
  </section>;
}
