/**
 * Je limite les tests Windows aux sources du lanceur. Les copies temporaires du
 * backend preparees pour le paquet gardent leurs propres tests dans leur projet.
 */
import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["src/**/*.spec.ts"],
  },
});
