import { defineConfig, mergeConfig } from "vitest/config";
import base from "./vitest.config.ts";
// The tests, setup files and limits are those of vitest.config.ts; this file only adds coverage (#702).

export default mergeConfig(
  base,
  defineConfig({
    test: {
      // The CLI regression suites exercise plan and apply end to end; their coverage counts for this package.
      include: ["tests/server/agent-setup.test.ts", "tests/server/agent-setup-golden.test.ts"],
      coverage: {
        enabled: true,
        reportOnFailure: true,
        provider: "v8",
        reporter: ["text", "json-summary"],
        include: ["packages/agent-setup/src/**/*.ts"],
        exclude: ["tests/agent-setup/**/*.test.ts"],
        thresholds: {
          statements: 90,
          branches: 80,
          functions: 90,
          lines: 90,
        },
      },
    },
  }),
);
