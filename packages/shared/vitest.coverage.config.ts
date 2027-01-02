import { defineConfig } from "vitest/config";
import { isolatedEnvironmentSetup } from "../../tests/helpers/isolated-environment-setup.ts";
import { ciTestReport } from "../../tests/helpers/ci-test-report.ts";

export default defineConfig({
  test: {
    ...ciTestReport(),
    expect: { requireAssertions: true },
    setupFiles: [isolatedEnvironmentSetup],
    include: ["tests/shared/**/*.test.ts"],
    env: { TZ: "UTC" },
    coverage: {
      enabled: true,
      reportOnFailure: true,
      provider: "v8",
      reporter: ["text", "json-summary"],
      include: ["packages/shared/src/**/*.ts"],
      exclude: ["tests/shared/**/*.test.ts"],
      thresholds: {
        statements: 90,
        branches: 80,
        functions: 100,
        lines: 90,
      },
    },
  },
});
