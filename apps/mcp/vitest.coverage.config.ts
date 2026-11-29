import { defineConfig } from "vitest/config";
import { mcpAliases, mcpTestTimeout } from "./vitest.config.ts";
import { isolatedEnvironmentSetup } from "../../tests/helpers/isolated-environment-setup.ts";
import { sqliteNoFlushSetup } from "../../tests/helpers/sqlite-no-flush-setup.ts";

export default defineConfig({
  resolve: { alias: mcpAliases },
  test: {
    setupFiles: [sqliteNoFlushSetup, isolatedEnvironmentSetup],
    include: ["tests/mcp/**/*.test.ts"],
    testTimeout: mcpTestTimeout,
    coverage: {
      enabled: true,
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
});
