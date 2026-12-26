import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";
import { mcpAliases } from "../../apps/mcp/vitest.config.ts";
import { storageTestTimeout } from "../../packages/storage/vitest.config.ts";
import { isolatedEnvironmentSetup } from "../helpers/isolated-environment-setup.ts";
import { sqliteNoFlushSetup } from "../helpers/sqlite-no-flush-setup.ts";

// Run: pnpm exec vitest run --root . --config tests/issue-census-core/vitest.config.ts
// CENSUS_RED=1 runs the acceptance tests of open issues as ordinary tests, so each prints its failure.
export default defineConfig({
  resolve: { alias: mcpAliases },
  test: {
    setupFiles: [
      sqliteNoFlushSetup,
      fileURLToPath(new URL("../helpers/named-index-guard.ts", import.meta.url)),
      isolatedEnvironmentSetup,
    ],
    include: ["tests/issue-census-core/**/*.test.ts"],
    testTimeout: storageTestTimeout,
    env: { TZ: "UTC" },
  },
});
