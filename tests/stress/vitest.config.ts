import { defineConfig } from "vitest/config";
import { sqliteTimingSetup, storageAliases } from "../../packages/storage/vitest.config.ts";
import { isolatedEnvironmentSetup } from "../helpers/isolated-environment-setup.ts";
import { ciTestReport } from "../helpers/ci-test-report.ts";

// Own config so the multi-process stress suite never runs inside `pnpm test`; the suite sets its own larger per-test time box.
export default defineConfig({
  resolve: { alias: storageAliases },
  test: {
    ...ciTestReport(),
    expect: { requireAssertions: true },
    setupFiles: [sqliteTimingSetup, isolatedEnvironmentSetup],
    include: ["tests/stress/**/*.test.ts"],
    testTimeout: 600_000,
    hookTimeout: 120_000,
    env: { TZ: "UTC" },
  },
});
