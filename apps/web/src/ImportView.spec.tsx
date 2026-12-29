/** Je vérifie l'examen complet, l'invalidation du fichier et la reprise d'un résultat inconnu sans second lot. */
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DataImportJobDto } from "@rack-stock-pro/contracts";
import { ImportView, reportCsv } from "./ImportView";
import * as api from "./importsApi";
vi.mock("./importsApi", () => ({ listDataImports: vi.fn(), getActivationEvidence: vi.fn(), previewDataImport: vi.fn(), commitDataImport: vi.fn(), getDataImport: vi.fn() }));
let root: Root; let container: HTMLDivElement;
function job(): DataImportJobDto { return { id: "job-stable", instanceId: "installation", version: 1, kind: "UNIT", sourceName: "Ancien ERP", fileHash: "a".repeat(64), status: "READY", expiresAt: "2027-01-01", createdAt: "2026-01-01", canCommit: true,
  rows: Array.from({ length: 14 }, (_, index) => ({ line: index + 2, sourceReference: `U-${index}`, values: { sourceReference: `U-${index}`, label: `Unité ${index}` }, status: "READY", errors: [], resultCode: null })), totals: { rows: 14, ready: 14, errors: 0, applied: 0, existing: 0 } }; }
beforeEach(() => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  container = document.createElement("div"); document.body.append(container); root = createRoot(container);
  vi.mocked(api.listDataImports).mockResolvedValue([]); vi.mocked(api.getActivationEvidence).mockResolvedValue({ firstPallet: false, printedLabel: false, verifiedScan: false, confirmedMovement: false, complete: false });
  vi.mocked(api.previewDataImport).mockResolvedValue(job());
});
afterEach(async () => { await act(async () => { root.unmount(); await Promise.resolve(); }); container.remove(); vi.resetAllMocks(); });
async function render(): Promise<void> { await act(async () => { root.render(<ImportView installation={null} />); await Promise.resolve(); }); }
async function fill(label: string, value: string): Promise<void> {
  const field = [...container.querySelectorAll("label")].find(item => item.querySelector("span")?.textContent === label)?.querySelector("input,textarea") as HTMLInputElement | HTMLTextAreaElement;
  await act(async () => { Object.getOwnPropertyDescriptor(field instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype, "value")!.set!.call(field, value); field.dispatchEvent(new Event("input", { bubbles: true })); field.dispatchEvent(new Event("change", { bubbles: true })); await Promise.resolve(); });
}
async function click(text: string): Promise<void> { const button = [...container.querySelectorAll("button")].find(item => item.textContent === text)!; await act(async () => { button.click(); await Promise.resolve(); }); }
async function preview(): Promise<void> { await fill("Système source stable", "Ancien ERP"); await fill("Motif de reprise", "Reprise validée"); await fill("Contenu CSV", "sourceReference;label\nU-1;Pièce"); await act(async () => { container.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })); await Promise.resolve(); }); }
describe("reprise CSV guidée", () => {
  /** Une panne d'historique ne signifie pas que l'ERP n'a jamais été repris. */
  it("affiche l'échec de lecture et retrouve le lot sur demande", async () => {
    vi.mocked(api.listDataImports).mockRejectedValueOnce(new Error("Panne")).mockResolvedValueOnce([job()]);
    await render();
    expect(container.textContent).toContain("Historique indisponible");
    expect(container.textContent).not.toContain("Aucun lot enregistré");
    await click("Relire les lots");
    expect(container.textContent).not.toContain("Historique indisponible");
    expect(container.textContent).toContain("Relire job-stable");
    expect(api.commitDataImport).not.toHaveBeenCalled();
  });

  /** Si le deuxième fichier est trop grand, je ne peux pas confirmer le premier par erreur. */
  it("détache l'ancien rapport à la sélection d'un fichier refusé", async () => {
    await render(); await preview();
    const file = container.querySelector<HTMLInputElement>('input[type="file"]')!;
    Object.defineProperty(file, "files", { value: [{ size: 250_001 }] });
    await act(async () => { file.dispatchEvent(new Event("change", { bubbles: true })); await Promise.resolve(); });
    expect(container.querySelector("tbody")).toBeNull();
    expect(container.querySelector("textarea")?.value).toBe("");
    expect(container.textContent).toContain("250 000 octets");
    expect(api.commitDataImport).not.toHaveBeenCalled();
  });
  /** L'opérateur doit trouver le refus au milieu du lot et pouvoir revenir
   * à la totalité des lignes sans relancer une deuxième demande d'import. */
  it("isole les lignes en erreur sans perdre le reste du rapport", async () => {
    const invalid = job();
    invalid.status = "INVALID"; invalid.canCommit = false;
    invalid.rows[12]!.errors = ["Libellé à vérifier"];
    invalid.rows[12]!.status = "ERROR";
    invalid.totals.errors = 1; invalid.totals.ready = 13;
    vi.mocked(api.previewDataImport).mockResolvedValue(invalid);
    await render(); await preview();
    await click("Voir seulement les erreurs");
    expect(container.querySelectorAll("tbody tr")).toHaveLength(1);
    expect(container.querySelector("tbody")?.textContent).toContain("Libellé à vérifier");
    expect(container.textContent).not.toContain("Confirmer l'import de ce lot");
    await click("Voir toutes les lignes");
    expect(container.querySelectorAll("tbody tr")).toHaveLength(14);
    expect(api.commitDataImport).not.toHaveBeenCalled();
  });
  /** Un second envoi du même fichier ne doit pas faire croire qu'il faut
   * valider deux fois. Une référence d'une autre source reste associable. */
  it("distingue la retransmission et le rapprochement du catalogue", async () => {
    const duplicate = job();
    duplicate.totals.ready = 0;
    duplicate.totals.existing = duplicate.rows.length;
    duplicate.rows.forEach(row => { row.status = "EXISTING"; row.alreadyLinked = true; });
    vi.mocked(api.previewDataImport).mockResolvedValue(duplicate);
    await render(); await preview();
    expect(container.textContent).toContain("Aucune action nécessaire");
    expect(container.textContent).not.toContain("Confirmer l'import");
    vi.mocked(api.previewDataImport).mockResolvedValue({ ...duplicate, rows: duplicate.rows.map(row => ({ ...row, alreadyLinked: false })) });
    await preview();
    expect(container.textContent).toContain("Associer les références");
    expect(api.commitDataImport).not.toHaveBeenCalled();
  });
  it("affiche toutes les lignes, demande un commit explicite et invalide l'ancien aperçu à toute correction", async () => {
    await render(); await preview(); expect(container.querySelectorAll("tbody tr")).toHaveLength(14); expect(container.querySelector("tbody")?.textContent).toContain("Unité 13"); expect(api.commitDataImport).not.toHaveBeenCalled();
    await fill("Contenu CSV", "sourceReference;label\nU-2;Autre unité"); expect(container.querySelector("tbody")).toBeNull();
    expect(api.commitDataImport).not.toHaveBeenCalled(); expect(container.textContent).toContain("Valider votre premier flux");
  });
  it("garde la même preuve après une réponse perdue puis vérifie le résultat sans nouveau POST", async () => {
    vi.mocked(api.commitDataImport).mockRejectedValue(new TypeError("Connexion interrompue"));
    vi.mocked(api.getDataImport).mockResolvedValue({ ...job(), status: "COMPLETED", version: 2, canCommit: false });
    await render(); await preview(); await click("Confirmer l'import de ce lot");
    expect(api.commitDataImport).toHaveBeenCalledWith("job-stable", { expectedVersion: 1, fileHash: "a".repeat(64) });
    expect((container.querySelector("textarea") as HTMLTextAreaElement).disabled).toBe(true);
    await click("Vérifier le résultat de ce lot"); expect(api.getDataImport).toHaveBeenCalledWith("job-stable"); expect(api.commitDataImport).toHaveBeenCalledTimes(1);
    expect(container.textContent).toContain("Le serveur confirme que ce lot est enregistré.");
  });
  it("protège le rapport téléchargé contre une référence interprétée comme formule", () => {
    const report = job(); report.rows[13]!.sourceReference = '=HYPERLINK("externe")';
    const csv = reportCsv(report); expect(csv.split("\r\n")).toHaveLength(15); expect(csv).toContain('"\'=HYPERLINK(""externe"")"');
  });
});
