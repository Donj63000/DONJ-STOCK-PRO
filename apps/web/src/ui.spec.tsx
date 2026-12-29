/**
 * Je vérifie les garanties accessibles des composants communs avant de les partager entre écrans.
 * Un bouton secondaire ne doit pas envoyer un formulaire, et une page inconnue ne doit pas être proposée.
 */
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { UiButton, UiDialog, UiMessage, UiPagination } from "./ui";

let container: HTMLDivElement;
let root: Root;
beforeEach(() => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  container = document.createElement("div"); document.body.append(container); root = createRoot(container);
});
afterEach(() => { act(() => root.unmount()); container.remove(); vi.restoreAllMocks(); });

describe("Composants visuels communs", () => {
  /** Je préserve la différence entre une action locale et l'envoi volontaire du formulaire. */
  it("ne soumet pas un formulaire avec un bouton secondaire", () => {
    const submit = vi.fn();
    act(() => root.render(<form onSubmit={event => { event.preventDefault(); submit(); }}><UiButton>Voir le détail</UiButton></form>));
    act(() => container.querySelector("button")?.click());
    expect(submit).not.toHaveBeenCalled();
    expect(container.querySelector("button")?.type).toBe("button");
  });

  /** Je rends l'erreur annoncée immédiatement et le succès annoncé sans interrompre la lecture. */
  it("annonce les erreurs et les succès avec leur bonne priorité", () => {
    act(() => root.render(<><UiMessage tone="error">Emplacement occupé</UiMessage><UiMessage tone="success">Mouvement enregistré</UiMessage></>));
    expect(container.querySelector('[role="alert"]')?.textContent).toBe("Emplacement occupé");
    expect(container.querySelector('[role="status"]')?.textContent).toBe("Mouvement enregistré");
  });

  /** Je ne propose aucune page supplémentaire lorsque le total serveur est atteint. */
  it("limite la pagination au total et bloque pendant le chargement", () => {
    act(() => root.render(<UiPagination page={2} pageSize={20} total={40} onPrevious={vi.fn()} onNext={vi.fn()} />));
    expect(container.querySelectorAll("button")[0]?.disabled).toBe(false);
    expect(container.querySelectorAll("button")[1]?.disabled).toBe(true);
    act(() => root.render(<UiPagination page={2} pageSize={20} total={41} pending onPrevious={vi.fn()} onNext={vi.fn()} />));
    expect([...container.querySelectorAll("button")].every(button => button.disabled)).toBe(true);
  });

  /** Je refuse Escape pendant une opération puis je rends le focus après la fermeture autorisée. */
  it("protège la fermeture et restaure le focus d'origine", () => {
    const trigger = document.createElement("button"); document.body.append(trigger); trigger.focus();
    const close = vi.fn();
    act(() => root.render(<UiDialog open title="Vérifier le déplacement" closeDisabled onClose={close}>Palette A</UiDialog>));
    act(() => { container.querySelector("dialog")?.dispatchEvent(new Event("cancel", { bubbles: true, cancelable: true })); });
    expect(close).not.toHaveBeenCalled();
    act(() => root.render(<UiDialog open title="Vérifier le déplacement" onClose={close}>Palette A</UiDialog>));
    act(() => { container.querySelector("dialog")?.dispatchEvent(new Event("cancel", { bubbles: true, cancelable: true })); });
    expect(close).toHaveBeenCalledOnce();
    act(() => root.render(<UiDialog open={false} title="Vérifier le déplacement" onClose={close}>Palette A</UiDialog>));
    expect(document.activeElement).toBe(trigger); trigger.remove();
  });

  /** Je boucle sur les commandes visibles, sans laisser le tabulateur quitter le dialogue métier. */
  it("ramène le tabulateur aux deux extrémités du dialogue", () => {
    act(() => root.render(<UiDialog open title="Menu" onClose={vi.fn()}><UiButton>Dernière action</UiButton></UiDialog>));
    const buttons = [...container.querySelectorAll("button")];
    for (const button of buttons) vi.spyOn(button, "getClientRects").mockReturnValue({ length: 1 } as DOMRectList);
    const first = buttons[0], last = buttons.at(-1);
    last?.focus();
    act(() => { last?.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab", bubbles: true, cancelable: true })); });
    expect(document.activeElement).toBe(first);
    act(() => { first?.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab", shiftKey: true, bubbles: true, cancelable: true })); });
    expect(document.activeElement).toBe(last);
  });
});
