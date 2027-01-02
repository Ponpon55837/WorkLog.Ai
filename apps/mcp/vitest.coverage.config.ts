import { defineConfig, mergeConfig } from "vitest/config";
import base from "./vitest.config.ts";
// The tests, setup files and limits are those of vitest.config.ts; this file only adds coverage (#702).

export default mergeConfig(
  base,
  defineConfig({
    test: {
      coverage: {
        enabled: true,
        reportOnFailure: true,
        provider: "v8",
        reporter: ["text", "json-summary"],
        include: ["apps/mcp/src/**/*.ts"],
        exclude: ["tests/mcp/**/*.test.ts"],
        thresholds: {
          statements: 47,
          branches: 42,
          functions: 40,
          lines: 47,
        },
      },
    },
  }),
);
