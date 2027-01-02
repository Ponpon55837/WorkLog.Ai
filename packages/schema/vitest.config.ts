import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";
import { isolatedEnvironmentSetup } from "../../tests/helpers/isolated-environment-setup.ts";
import { ciTestReport } from "../../tests/helpers/ci-test-report.ts";

export default defineConfig({
  // The tests build schemas of their own; `instanceof` in the walker needs them to come from this package's Zod.
  resolve: { alias: { zod: fileURLToPath(new URL("./node_modules/zod", import.meta.url)) } },
  test: {
    ...ciTestReport(),
    expect: { requireAssertions: true },
    setupFiles: [isolatedEnvironmentSetup],
    include: ["tests/schema/**/*.test.ts"],
  },
});
