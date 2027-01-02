import { defineConfig, mergeConfig } from "vitest/config";
import base from "./vitest.config.ts";
// The tests, setup files and limits are those of vitest.config.ts; this file only adds coverage (#702).

/** The only sources coverage leaves out, each with why (tests/scripts/coverage-file-keys.test.ts). */
export const unmeasured: Readonly<Record<string, string>> = {
  "apps/web/src/main.ts": "Starts the app into the page when imported; every E2E test runs it.",
  "apps/web/src/port-handoff-boot.ts": "Reads the page's address when imported; its logic is utils/port-handoff.ts.",
  "apps/web/src/router.ts": "Builds a browser history when imported; the E2E tests walk its routes.",
};
/** Tests that run every file of a folder at once tell nothing about a new one; `test:coverage` runs them uncounted. */
export const sweeps = ["tests/web/stores/query-observers.test.ts"];

export default mergeConfig(
  base,
  defineConfig({
    test: {
      exclude: sweeps,
      coverage: {
        enabled: true,
        reportOnFailure: true,
        provider: "v8",
        reporter: ["text", "json-summary"],
        include: ["apps/web/src/**/*.ts"],
        exclude: ["tests/web/**/*.test.ts", ...Object.keys(unmeasured)],
        thresholds: {
          statements: 80,
          branches: 65,
          functions: 82,
          lines: 85,
          // No test runs a file ⟺ it has statements or functions and none of them ran: a new one turns the check red.
          perFile: { statements: 1, functions: 1 },
          "apps/web/src/api/**/*.ts": {
            statements: 95,
            branches: 80,
            functions: 95,
            lines: 95,
          },
          "apps/web/src/composables/**/*.ts": {
            statements: 80,
            branches: 65,
            functions: 82,
            lines: 85,
          },
          "apps/web/src/stores/**/*.ts": {
            statements: 75,
            branches: 55,
            functions: 70,
            lines: 80,
          },
          "apps/web/src/utils/**/*.ts": {
            statements: 90,
            branches: 90,
            functions: 95,
            lines: 90,
          },
        },
      },
    },
  }),
);
