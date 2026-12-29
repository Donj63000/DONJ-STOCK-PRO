/** Je vérifie les demandes réellement construites par l'éditeur : seuls les défauts enregistrés définissent la géométrie générale. */
import { describe, expect, it } from "vitest";
import type { RackCsvImportResponse, RackEditorDetails } from "@rack-stock-pro/contracts";
import { rackSimulationHint, formatAttestation, initialRackForm, buildCreateRequest, buildFormFromRack, buildUpdateRequest, buildRackPreviewMapLocations, buildRackPreview, estimateRackDuplicationPitchMm, buildRackCsvReport } from "./RackEditorView";

function rack(): RackEditorDetails {
  return { version: 1, id: "1", rackCode: "SITE-ZONE-A1-01", siteCode: "SITE", zoneCode: "ZONE", aisle: "A1", bay: 1,
    status: "AVAILABLE", accessMode: "SINGLE_SIDE_LIFO", storageCategoryId: null, storageCategoryLabel: null,
    firstLevelOnGround: false, maxWeightKg: "5000", levels: 2, depths: 3, totalLocations: 6, activePalletCount: 0,
    archivedAt: null, createdAt: "2026-01-01T00:00:00Z", updatedAt: "2026-01-01T00:00:00Z",
    geometryConfigurationRequired: false,
    geometryDefaults: { levels: 2, depths: 3, locationWidthMm: 1000, locationDepthMm: 1100, locationHeightMm: 1500,
      locationMaxWeightKg: "700", xOriginMm: -2000, yOriginMm: 0, zOriginMm: 0, xStepMm: -1200, yStepMm: 0, zStepMm: 1700 },
    locations: [{ id: "l1", code: "SITE-ZONE-A1-01-N1-P01", version: 1, localStatus: "AVAILABLE", status: "AVAILABLE", level: 1, depth: 1,
      isGroundLevel: false, widthMm: 800, depthMm: 900, heightMm: 1300, maxWeightKg: "300", xMm: -2050, yMm: 50, zMm: 0,
      palletCode: null, geometryOverride: true, overrideReason: "Exception de position" }] };
}

/** La simulation ne vaut ni attestation des mesures, ni autorisation de ranger. */
it("distingue enregistrement possible et accès bloqué, et garde le compte hors du libellé", () => {
  const issues = [{ code: "RACK_MEASUREMENTS_UNCONFIRMED", severity: "warning" as const, message: "Vérifier" }];
  expect(rackSimulationHint({ canApply: true, issues })).toContain("rangement reste bloqué");
  expect(rackSimulationHint({ canApply: false, issues })).toContain("Configuration refusée");
  expect(rackSimulationHint({ canApply: true, issues: [] })).toContain("aucune modification");
  const text = formatAttestation({ attestedAt: "2026-03-04T12:00:00Z", attestedBy: "compte-technique", source: "Relevé de la zone A" });
  expect(text).toContain("mars 2026");
  expect(text).toContain("Relevé de la zone A");
  expect(text).not.toContain("compte-technique");
});


/** Une erreur après la douzième ligne reste téléchargeable et son texte n'est jamais une formule active. */
it("télécharge le rapport de racks entier avec la ligne 15 et les cellules externes protégées", () => {
  const response: RackCsvImportResponse = { dryRun: true, applied: false, canCommit: false, summary: { rows: 14, validRows: 13, invalidRows: 1, created: 13, updated: 0, restored: 0 },
    rows: Array.from({ length: 14 }, (_, index) => ({ rowNumber: index + 2, rackCode: `SITE-ZONE-A1-${index}`, action: null, valid: index !== 13, locationCount: 0, errors: index === 13 ? ["  =Texte externe"] : [] })) };
  const csv = buildRackCsvReport(response); expect(csv.split("\r\n")).toHaveLength(15); expect(csv).toContain('"15"'); expect(csv).toContain("'  =Texte externe");
});

describe("défauts canoniques de l'éditeur", () => {
  /** Le dessin indicatif d'un brouillon ne fournit ni adresse à scanner,
   * ni capacité implicite. Les résultats suivent les seules valeurs saisies. */
  it("affiche les adresses et le nombre de places seulement après saisie", () => {
    expect(buildRackPreview(initialRackForm)).toMatchObject({
      rackCode: "", locationCount: 0, firstLocationCode: "", lastLocationCode: "", hasMeasurements: false,
    });
    const form = { ...initialRackForm, levels: "2", depths: "4" };
    expect(buildRackPreview(form)).toMatchObject({ locationCount: 8, firstLocationCode: "", lastLocationCode: "" });
    const address = { ...form, siteCode: "DEPOT", zoneCode: "SUD", aisle: "a1", bay: "2" };
    expect(buildRackPreview(address)).toMatchObject({
      rackCode: "DEPOT-SUD-A1-02", firstLocationCode: "DEPOT-SUD-A1-02-N1-P01", lastLocationCode: "DEPOT-SUD-A1-02-N2-P04",
    });
    expect(buildRackPreview({ ...address, depths: "31" })).toMatchObject({ locationCount: 0, firstLocationCode: "" });
    expect(buildRackPreview({ ...address, bay: "0" }).rackCode).toBe("");
  });

  it("démarre sans mesure, capacité ou mécanique d'exemple et exige un choix de mécanique", () => {
    for (const field of ["levels","depths","locationWidthMm","locationDepthMm","locationHeightMm","locationMaxWeightKg","maxWeightKg","accessMode"] as const) expect(initialRackForm[field]).toBe("");
    expect(() => buildCreateRequest(initialRackForm)).toThrow(/mécanique/u);
  });

  it("ne réutilise aucune attestation à l'ouverture ou à la copie et transmet seulement une confirmation explicite", () => {
    const details = { ...rack(), measurementAttestation: { source:"Ancien relevé",attestedAt:"2026-01-01",attestedBy:"9" } };
    const form = buildFormFromRack(details);
    expect(form.measurementsConfirmed).toBe("false");
    expect(form.measurementSource).toBe("");
    expect(buildCreateRequest(form).measurementAttestation).toBeUndefined();
    expect(buildUpdateRequest({...form,measurementSource:"Relevé terrain du jour",measurementsConfirmed:"true"},details).measurementAttestation).toEqual({source:"Relevé terrain du jour"});
    expect(() => buildUpdateRequest({...form,measurementsConfirmed:"true"},details)).toThrow(/source/u);
  });
  it("affiche le défaut enregistré et conserve l'exception de N1/P01 dans l'aperçu", () => {
    const details = rack(); const form = buildFormFromRack(details);
    expect(form.locationWidthMm).toBe("1000"); expect(form.locationMaxWeightKg).toBe("700");
    expect(form.xOriginMm).toBe("-2000"); expect(form.xStepMm).toBe("-1200");
    const preview = buildRackPreviewMapLocations(form, buildRackPreview(form), details);
    expect(preview[0]?.widthMm).toBe(800); expect(preview[0]?.xMm).toBe(-2050);
    expect(estimateRackDuplicationPitchMm(details)).toBe(3600);
  });

  it.each(["status", "storageCategoryId", "maxWeightKg"] as const)("ne renvoie aucune géométrie pour un changement de %s", field => {
    const details = rack(); const form = buildFormFromRack(details);
    const value = field === "status" ? "BLOCKED" : field === "maxWeightKg" ? "4000" : "9";
    expect(buildUpdateRequest({ ...form, [field]: value }, details)).toEqual({ [field]: value, expectedVersion: 1, reason: "Modification rack" });
  });

  it("n'envoie que le paramètre géométrique changé lorsque la configuration est connue", () => {
    const details = rack(); const form = buildFormFromRack(details);
    expect(buildUpdateRequest({ ...form, locationHeightMm: "1450" }, details)).toEqual({ locationHeightMm: 1450, expectedVersion: 1, reason: "Modification rack" });
  });

  it("garde les cases historiques lorsque les défauts sont inconnus et refuse une configuration incomplète", () => {
    const details = { ...rack(), geometryDefaults: null, geometryConfigurationRequired: true };
    const form = buildFormFromRack(details);
    expect(form.locationWidthMm).toBe(""); expect(form.xOriginMm).toBe("");
    expect(buildUpdateRequest({ ...form, status: "BLOCKED" }, details)).toEqual({ status: "BLOCKED", expectedVersion: 1, reason: "Modification rack" });
    expect(buildRackPreviewMapLocations(form, buildRackPreview(form), details)).toHaveLength(1);
    expect(() => buildUpdateRequest({ ...form, depths: "4" }, details)).toThrow(/configuration/u);
    expect(() => estimateRackDuplicationPitchMm(details)).toThrow(/configuration/u);
  });
});
