import { defineConfig } from "vitest/config";
import { PROCESS_TIMEOUT_MS } from "../helpers/process-limit.ts";
import { isolatedEnvironmentSetup } from "../helpers/isolated-environment-setup.ts";
import { ciTestReport } from "../helpers/ci-test-report.ts";

// Own config: no vitest project includes tests/scripts. Run with `pnpm test:scripts` (CI runs it on every OS).
// A test budget is never shorter than the limit of the child process it waits for (RT9-M1): the same constant, so the
// error that fires first is the one that names the command.
export default defineConfig({
  test: {
    ...ciTestReport(),
    expect: { requireAssertions: true },
    setupFiles: [isolatedEnvironmentSetup],
    include: ["tests/scripts/**/*.test.ts"],
    testTimeout: PROCESS_TIMEOUT_MS,
    env: { TZ: "UTC" },
  },
});
