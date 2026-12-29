/**
 * Commentaire pedagogique :
 * Ce fichier concerne les contrats API partages entre backend et frontend.
 * Ce test explique le scenario verifie, le risque evite et la garantie attendue.
 * Je commente ce code pour qu un non-dev comprenne quel comportement est protege par le test.
 * Les commentaires expliquent l intention metier sans changer le comportement du code.
 */
import { describe, expect, it } from "vitest";
import { createHealthResponse } from "./health";

describe("createHealthResponse", () => {
  it("cree une reponse de sante stable", () => {
    const response = createHealthResponse("test-service");

    expect(response).toMatchObject({
      service: "test-service",
      status: "ok",
    });
    expect(new Date(response.timestamp).toString()).not.toBe("Invalid Date");
  });
});
