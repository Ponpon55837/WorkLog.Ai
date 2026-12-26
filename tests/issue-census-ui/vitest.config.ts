import { defineConfig } from "vitest/config";
import { mcpAliases } from "../../apps/mcp/vitest.config.ts";
import { isolatedEnvironmentSetup } from "../helpers/isolated-environment-setup.ts";

// A census of open issues: it states what each issue asks, so a test of an open one is red. It runs only by name:
// pnpm exec vitest run --root . --config tests/issue-census-ui/vitest.config.ts
export default defineConfig({
  resolve: { alias: mcpAliases },
  test: {
    setupFiles: [isolatedEnvironmentSetup],
    include: ["tests/issue-census-ui/**/*.test.ts"],
    testTimeout: 60_000,
    env: { TZ: "UTC" },
  },
});
