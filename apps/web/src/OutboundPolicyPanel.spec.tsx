/** Je vérifie ce que voit le responsable avant de donner son accord.
 * Le surplus et l'accompagnement hors commande ne se compensent jamais. */
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it } from "vitest";
import type { OutboundPreview } from "@rack-stock-pro/contracts";
import { DepartureReview, readConsent } from "./OutboundPolicyPanel";

it("demande un accord distinct et conserve la limite exacte au millième", async () => {
  const panel = document.createElement("form");
  const root = createRoot(panel);
  const a = {productId:"a",unitId:"1",productReference:"A",unitLabel:"cartons"};
  const preview: OutboundPreview = {
    policy:{ version:4, surplus:"TOLERANCE", unrequested:"MANAGER", tolerances:[{...a,quantity:"2"}] },
    balance:[{...a,ordered:"18",selected:"20",delta:"2",unrequested:false},
      {...a,productId:"b",productReference:"B",ordered:"0",selected:"3",delta:"3",unrequested:true}],
  };
  async function show(data: OutboundPreview) {
    await act(async () => { root.render(<DepartureReview key={data.policy.version} orderId="1" version={3} disabled={false} title="Confirmer" existing={data}/>); await Promise.resolve(); });
  }
  try {
    await show(preview);
    expect(panel.textContent).toContain("Surplus +2 cartons");
    expect(panel.textContent).toContain("Hors commande");
    expect(panel.querySelector("button")?.disabled).toBe(false);
    expect(panel.checkValidity()).toBe(false);
    panel.querySelector<HTMLInputElement>('[name="unrequestedReason"]')!.value="Accord pour B";
    expect(panel.checkValidity()).toBe(true);
    expect(readConsent(panel)).toEqual({policyVersion:4,surplusReason:null,unrequestedReason:"Accord pour B"});
    await show({...preview,policy:{...preview.policy,version:5},balance:[{...preview.balance[0]!,delta:"2.001",selected:"20.001"}]});
    expect(panel.querySelector("button")?.disabled).toBe(true);
    expect(panel.textContent).toContain("Surplus refusé pour A");
    await show({...preview,policy:{...preview.policy,version:6,unrequested:"FORBID"}});
    expect(panel.querySelector("button")?.disabled).toBe(true);
    expect(panel.textContent).toContain("hors commande sont interdits");
  } finally { await act(async () => { root.unmount(); await Promise.resolve(); }); }
});
