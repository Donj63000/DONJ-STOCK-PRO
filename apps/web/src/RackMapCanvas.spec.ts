/**
 * Commentaire pedagogique :
 * Ce fichier concerne l interface utilisateur React utilisee sur PC et mobile.
 * Ce test explique le scenario verifie, le risque evite et la garantie attendue.
 * Je commente ce code car la carte 2D/3D doit rester une projection visuelle, jamais la verite metier.
 * Les commentaires expliquent l intention metier sans changer le comportement du code.
 */
import { describe, expect, it } from "vitest";
import { resolveDoubleClickSelection, resolvePointerClickSelection } from "./RackMapCanvas";

describe("contrat interaction canvas racks 3D", () => {
  it("selectionne un rack au simple clic sans deplacement camera", () => {
    // Scenario : l'utilisateur clique un rack sans faire tourner la camera.
    // Garantie : la 3D change seulement la selection affichee, elle ne modifie jamais le stock.
    expect(resolvePointerClickSelection({ kind: "rack", rackKey: "F-3" }, false)).toEqual({
      type: "selectRack",
      rackKey: "F-3",
    });
  });

  it("selectionne un rack au double-clic", () => {
    expect(resolveDoubleClickSelection({ kind: "rack", rackKey: "F-3" })).toEqual({
      type: "selectRack",
      rackKey: "F-3",
    });
  });

  it("deselectionne tout au clic vide sans deplacement camera", () => {
    expect(resolvePointerClickSelection(null, false)).toEqual({ type: "clearSelection" });
  });

  it("ignore un clic vide quand le pointeur a servi a tourner la camera", () => {
    // Scenario : le pointeur sert a naviguer dans la scene.
    // Garantie : un mouvement de camera ne deselectionne pas par erreur le rack consulte.
    expect(resolvePointerClickSelection(null, true)).toEqual({ type: "none" });
  });

  it("garde la selection emplacement au simple clic palette ou emplacement", () => {
    // Scenario : l'utilisateur clique une palette ou son emplacement dans la scene.
    // Garantie : on remonte l'identifiant visuel au panneau de detail, sans declencher d'action metier.
    expect(resolvePointerClickSelection({ kind: "location", locationId: "loc-f-3", rackKey: "F-3" }, false)).toEqual({
      type: "selectLocation",
      locationId: "loc-f-3",
      rackKey: "F-3",
    });
  });
});
