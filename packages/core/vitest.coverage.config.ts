import { defineConfig } from "vitest/config";
import { isolatedEnvironmentSetup } from "../../tests/helpers/isolated-environment-setup.ts";
import { ciTestReport } from "../../tests/helpers/ci-test-report.ts";

export default defineConfig({
  test: {
    ...ciTestReport(),
    expect: { requireAssertions: true },
    setupFiles: [isolatedEnvironmentSetup],
    include: ["tests/core/**/*.test.ts"],
    coverage: {
      enabled: true,
      reportOnFailure: true,
      provider: "v8",
      reporter: ["text", "json-summary"],
      include: ["packages/core/src/**/*.ts"],
      exclude: ["tests/core/**/*.test.ts"],
      thresholds: {
        statements: 100,
        branches: 100,
        functions: 100,
        lines: 100,
      },
    },
  },
});
