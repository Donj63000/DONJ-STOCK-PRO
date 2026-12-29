/**
 * Je vérifie que la présentation progressive ne perd jamais une saisie de composition.
 * Une erreur dans un détail replié doit découvrir et focaliser le champ, sans changer la validation métier.
 */
import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PalletCompositionFields } from "./PalletCompositionFields";
import { emptyComposition, emptyCompositionLine, type PalletComposition } from "./palletComposition";

vi.mock("./CatalogueEntrySelector", () => ({ CatalogueEntrySelector: ({label}: {label:string}) => <label>{label}<select aria-label={label}><option value="">Choisir</option></select></label> }));
vi.mock("./ProductSelector", () => ({ ProductSelector: ({label}: {label:string}) => <label>{label}<select aria-label={label}><option value="">Choisir</option></select></label> }));
let root: Root;
let container: HTMLDivElement;
function CompositionForm({initial=emptyComposition(), error=null}: {initial?:PalletComposition;error?:string|null}) {
  const [value,setValue]=useState(initial);
  return <form><PalletCompositionFields value={value} onChange={setValue} validationMessage={error}/></form>;
}
beforeEach(() => {
  (globalThis as typeof globalThis & {IS_REACT_ACT_ENVIRONMENT?:boolean}).IS_REACT_ACT_ENVIRONMENT=true;
  container=document.createElement("div");document.body.append(container);root=createRoot(container);
});
afterEach(async()=>{await act(async()=>{root.unmount();await Promise.resolve();});container.remove();});
async function render(initial=emptyComposition(),error:string|null=null) {await act(async()=>{root.render(<CompositionForm initial={initial} error={error}/>);await Promise.resolve();});}
async function setField(label:string,value:string) {
  const input=container.querySelector<HTMLInputElement>(`[aria-label="${label}"]`)!;
  await act(async()=>{Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,"value")?.set?.call(input,value);input.dispatchEvent(new Event("input",{bubbles:true}));await Promise.resolve();});
}
describe("composition progressive accessible",()=>{
  it("garde le produit et la quantité visibles tandis que les détails facultatifs commencent repliés",async()=>{
    await render();
    const details=container.querySelector("details")!;
    expect(details.open).toBe(false);
    expect(details.contains(container.querySelector('[aria-label="Quantite ligne 1"]'))).toBe(false);
    expect(details.contains(container.querySelector('[aria-label="Produit ligne 1"]'))).toBe(false);
    expect(details.contains(container.querySelector('[aria-label="Poids net ligne 1"]'))).toBe(true);
  });
  it("conserve lot, date et masse lors du repli et de la réouverture",async()=>{
    await render();
    const details=container.querySelector("details")!;
    await act(async()=>{details.open=true;details.dispatchEvent(new Event("toggle"));await Promise.resolve();});
    await setField("Numero de lot ligne 1","LOT-42");await setField("DLC ligne 1","2027-04-12");await setField("Poids net ligne 1","6.125");
    await act(async()=>{details.open=false;details.dispatchEvent(new Event("toggle"));await Promise.resolve();});
    expect(details.open).toBe(false);
    await act(async()=>{details.open=true;details.dispatchEvent(new Event("toggle"));await Promise.resolve();});
    expect(container.querySelector<HTMLInputElement>('[aria-label="Numero de lot ligne 1"]')?.value).toBe("LOT-42");
    expect(container.querySelector<HTMLInputElement>('[aria-label="DLC ligne 1"]')?.value).toBe("2027-04-12");
    expect(container.querySelector<HTMLInputElement>('[aria-label="Poids net ligne 1"]')?.value).toBe("6.125");
  });
  it("déplie et focalise un champ refusé par la validation native",async()=>{
    await render();const input=container.querySelector<HTMLInputElement>('[aria-label="Poids net ligne 1"]')!;
    await act(async()=>{input.dispatchEvent(new Event("invalid",{bubbles:false,cancelable:true}));await Promise.resolve();});
    expect(container.querySelector("details")?.open).toBe(true);expect(document.activeElement).toBe(input);
  });
  it("découvre seulement la ligne indiquée par une erreur métier et respecte ses unités",async()=>{
    const initial={...emptyComposition(),items:[{...emptyCompositionLine(),unitLabel:"pièces",quantity:"12"},{...emptyCompositionLine(),unitLabel:"m",quantity:"3.125"}]};
    await render(initial,"Impossible : la masse nette de la ligne 2 doit etre positive si elle est renseignee.");
    expect([...container.querySelectorAll("details")].map(details=>details.open)).toEqual([false,true]);
    expect(document.activeElement).toBe(container.querySelector('[aria-label="Poids net ligne 2"]'));
    expect(container.textContent).toContain("Quantité (pièces)");expect(container.textContent).toContain("Quantité (m)");
    expect(container.querySelector('[aria-label="Masse nette connue"]')?.textContent).toContain("Non renseignée");
  });
});
