/** J'affiche au responsable les marchandises qui partiront réellement.
 * Le serveur recalcule ce bilan sous verrou, même en cas de double clic
 * ou de modification de la politique depuis un autre poste. */
import { useEffect, useState, type ReactElement } from "react";
import type { OrderBalanceRow, OutboundPolicy, OutboundPreview } from "@rack-stock-pro/contracts";
import { ProductSelector } from "./ProductSelector";
import { apiRequest } from "./apiClient";
import "./outboundPolicy.css";

type Confirm = (path: `/${string}`, body: Record<string, unknown>, entity: string) => Promise<void>;
type SettingsProps = { policy: OutboundPolicy; disabled: boolean; confirm: Confirm };

/** Les deux choix sont indépendants. Une référence sans seuil explicite
 * conserve une tolérance nulle, même si d'autres produits ont une marge. */
export function OutboundPolicyPanel({ policy, disabled, confirm }: SettingsProps): ReactElement {
  const [surplus, setSurplus] = useState(policy.surplus);
  const [extra, setExtra] = useState(policy.unrequested);
  const [limits, setLimits] = useState(policy.tolerances);
  const [reason, setReason] = useState("");
  const duplicate = new Set(limits.map(item => item.productId)).size !== limits.length;
  return <details className="form-section dispatch-policy">
    <summary>Règles d’expédition de l’entreprise</summary>
    <p>Ces règles s’appliquent à tous les dépôts. Les commandes déjà réservées devront être revérifiées après chaque modification.</p>
    <form onSubmit={event => {
      event.preventDefault();
      if (disabled || (surplus === "TOLERANCE" && (duplicate || limits.some(item => !item.productId)))) return;
      void confirm("/outbound-orders/policy", { expectedVersion: policy.version, surplus, unrequested: extra,
        tolerances: surplus === "TOLERANCE" ? limits.map(({ productId, quantity }) => ({ productId, quantity })) : [], reason }, "policy");
    }}><fieldset disabled={disabled}>
      <legend>Quantités et articles autorisés</legend>
      <label className="field"><span>Quantité supérieure à la demande</span>
        <select value={surplus} onChange={event => setSurplus(event.target.value as OutboundPolicy["surplus"])}>
          <option value="FORBID">Refuser tout surplus</option>
          <option value="TOLERANCE">Accepter une marge par produit</option>
          <option value="MANAGER">Exiger un accord motivé du responsable</option>
        </select>
      </label>
      {surplus === "TOLERANCE" && <>
        <p>Sans marge indiquée, tout surplus est refusé pour le produit.</p>
        {limits.map((item, index) => <div key={index} className="dispatch-limit">
          <ProductSelector label={`Produit de la marge ${index + 1}`} value={item.productId} selectedLabel={item.productReference}
            onChange={(productId, product) => setLimits(values => values.map((value, i) => i !== index ? value :
              { ...value, productId, productReference: product?.reference ?? "", unitLabel: product?.unitLabel ?? "", quantity: "" }))} />
          <label className="field"><span>Marge maximale {item.unitLabel && `en ${item.unitLabel}`}</span>
            <input type="number" step="0.001" min="0.001" required value={item.quantity}
              onChange={event => setLimits(values => values.map((value, i) => i !== index ? value : { ...value, quantity: event.target.value }))} />
          </label>
          <button type="button" onClick={() => setLimits(values => values.filter((_, i) => i !== index))}>Retirer la marge {index + 1}</button>
        </div>)}
        {duplicate && <p role="alert">Choisissez une seule marge par produit.</p>}
        <button type="button" onClick={() => setLimits(values => [...values, { productId: "", productReference: "", unitId: "", unitLabel: "", quantity: "" }])}>Ajouter une marge</button>
      </>}
      <label className="field"><span>Article présent sur la palette et absent de la commande</span>
        <select value={extra} onChange={event => setExtra(event.target.value as OutboundPolicy["unrequested"])}>
          <option value="FORBID">Refuser les articles hors commande</option>
          <option value="MANAGER">Exiger un accord distinct du responsable</option>
        </select>
      </label>
      <label className="field"><span>Motif du changement de règles</span><input required minLength={3} maxLength={240} value={reason} onChange={event => setReason(event.target.value)} /></label>
      <button disabled={surplus === "TOLERANCE" && (duplicate || limits.some(item => !item.productId))}>Enregistrer les règles de l’entreprise</button>
    </fieldset></form>
  </details>;
}

/** L'entier en millièmes évite les erreurs d'arrondi, y compris à la borne
 * de tolérance. Ce calcul ne décide que du message et de l'état du bouton. */
function thousandths(raw: string): bigint {
  const [whole, fraction = ""] = raw.split(".");
  return BigInt(whole ?? "0") * 1000n + BigInt(fraction.padEnd(3, "0"));
}

/** Le bilan de commande comprend les réservations et les départs antérieurs.
 * Une palette choisie sur plusieurs lignes est comptée une seule fois. */
export function OrderBalance({ rows }: { rows: OrderBalanceRow[] }): ReactElement {
  return <div className="dispatch-balance">
    <h4>Ce qui partira au total</h4>
    <p>Départs déjà effectués, réservations en cours et sélection actuelle.</p>
    <ul>{rows.map(row => {
      const delta = row.unrequested ? "Hors commande" : row.delta === "0" ? "Quantité exacte" :
        row.delta.startsWith("-") ? `Manque ${row.delta.slice(1)} ${row.unitLabel}` : `Surplus +${row.delta} ${row.unitLabel}`;
      return <li key={`${row.productId}-${row.unitId}`}>
        <strong>{row.productReference}</strong><span>Demandé {row.ordered} · Prévu {row.selected} {row.unitLabel}</span>
        <strong className={row.delta === "0" ? "balanced" : "different"}>{delta}</strong>
      </li>;
    })}</ul>
  </div>;
}

interface ReviewProps {
  orderId: string; version: number; disabled: boolean;
  existing?: OutboundPreview; plans?: string; title: string;
}

/** Je ne conserve jamais une autorisation lors d'un changement de sélection.
 * La clé React du panneau est liée à la version et aux propositions exactes. */
export function DepartureReview({ orderId, version, disabled, existing, plans, title }: ReviewProps): ReactElement {
  const [preview, setPreview] = useState(existing);
  const [error, setError] = useState("");
  useEffect(() => {
    if (!plans) return;
    let active = true;
    void apiRequest<OutboundPreview>(`/outbound-orders/${orderId}/preview`, {
      method: "POST", body: JSON.stringify({ expectedVersion: version, plans: JSON.parse(plans) as unknown }),
    }).then(data => { if (active) setPreview(data); }).catch(failure => {
      if (active) setError(failure instanceof Error ? failure.message : "Bilan indisponible. Recalculez la sélection.");
    });
    return () => { active = false; };
  }, [orderId, version, plans]);
  if (error) return <p role="alert">{error}</p>;
  if (!preview) return <p role="status">Vérification des quantités et des règles…</p>;
  const { policy, balance } = preview;
  const extra = balance.some(row => row.unrequested);
  const over = balance.filter(row => !row.unrequested && row.delta !== "0" && !row.delta.startsWith("-"));
  const blocked = over.filter(row => {
    if (policy.surplus === "MANAGER") return false;
    const limit = policy.tolerances.find(item => item.productId === row.productId && item.unitId === row.unitId);
    return policy.surplus === "FORBID" || !limit || thousandths(row.delta) > thousandths(limit.quantity);
  });
  return <>
    <OrderBalance rows={balance} />
    <input type="hidden" name="policyVersion" value={policy.version} />
    {!!blocked.length && <p role="alert">Surplus refusé pour {blocked.map(row => row.productReference).join(", ")}. Modifiez la sélection.</p>}
    {!!over.length && policy.surplus === "MANAGER" && <label className="field"><span>Motif de l’accord sur le surplus</span>
      <input name="surplusReason" required minLength={3} maxLength={240} /></label>}
    {extra && (policy.unrequested === "FORBID" ? <p role="alert">Les articles hors commande sont interdits. Choisissez une autre palette.</p> :
      <label className="field"><span>Motif de l’accord sur les articles hors commande</span>
        <input name="unrequestedReason" required minLength={3} maxLength={240} /></label>)}
    <button disabled={disabled || blocked.length > 0 || (extra && policy.unrequested === "FORBID")}>{title}</button>
  </>;
}

/** Les deux motifs proviennent des deux champs explicitement présentés. */
export function readConsent(form: HTMLFormElement) {
  const data = new FormData(form);
  if (!data.has("policyVersion")) return undefined;
  return { policyVersion: Number(data.get("policyVersion")), surplusReason: data.get("surplusReason"), unrequestedReason: data.get("unrequestedReason") };
}
