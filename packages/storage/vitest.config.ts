import { defineConfig } from "vitest/config";
import { fileURLToPath } from "node:url";
import { PROCESS_TIMEOUT_MS } from "../../tests/helpers/process-limit.ts";
import { isolatedEnvironmentSetup } from "../../tests/helpers/isolated-environment-setup.ts";
import { databaseTemplateGlobalSetup, databaseTemplateSetup } from "../../tests/helpers/database-template-setup.ts";
import { sqliteNoFlushSetup } from "../../tests/helpers/sqlite-no-flush-setup.ts";
import { ciTestReport } from "../../tests/helpers/ci-test-report.ts";

export const sqliteTimingSetup = fileURLToPath(new URL("../../tests/helpers/sqlite-timing-setup.ts", import.meta.url));
// Fails a test in which product code prepares a statement naming an index outside NAMED_READ_INDEXES.
const namedIndexGuardSetup = fileURLToPath(new URL("../../tests/helpers/named-index-guard.ts", import.meta.url));

export const storageAliases = {
  "@work-intelligence/core/day-boundaries": fileURLToPath(new URL("../core/src/day-boundaries.ts", import.meta.url)),
  "@work-intelligence/core/fold-for-search": fileURLToPath(new URL("../core/src/fold-for-search.ts", import.meta.url)),
  "@work-intelligence/core/instant": fileURLToPath(new URL("../core/src/instant.ts", import.meta.url)),
  "@work-intelligence/core/whole-characters": fileURLToPath(
    new URL("../core/src/whole-characters.ts", import.meta.url),
  ),
  "@work-intelligence/core": fileURLToPath(new URL("../core/src/index.ts", import.meta.url)),
  "@work-intelligence/project-policy": fileURLToPath(new URL("../project-policy/src/index.ts", import.meta.url)),
  "@work-intelligence/schema/git-facts": fileURLToPath(new URL("../schema/src/git-facts.ts", import.meta.url)),
  "@work-intelligence/schema": fileURLToPath(new URL("../schema/src/index.ts", import.meta.url)),
  "@work-intelligence/shared/mcp-runtime": fileURLToPath(new URL("../shared/src/mcp-runtime.ts", import.meta.url)),
  "@work-intelligence/shared/sqlite-version": fileURLToPath(
    new URL("../shared/src/sqlite-version.ts", import.meta.url),
  ),
  "@work-intelligence/shared/database-path": fileURLToPath(new URL("../shared/src/database-path.ts", import.meta.url)),
  "@work-intelligence/shared/sqlite-side-files": fileURLToPath(
    new URL("../shared/src/sqlite-side-files.ts", import.meta.url),
  ),
  "@work-intelligence/shared/database-location": fileURLToPath(
    new URL("../shared/src/database-location.ts", import.meta.url),
  ),
  "@work-intelligence/shared/file-identity": fileURLToPath(new URL("../shared/src/file-identity.ts", import.meta.url)),
  "@work-intelligence/shared/language-error": fileURLToPath(
    new URL("../shared/src/language-error.ts", import.meta.url),
  ),
  "@work-intelligence/shared/app-version": fileURLToPath(new URL("../shared/src/app-version.ts", import.meta.url)),
  "@work-intelligence/shared/windows-system-tool": fileURLToPath(
    new URL("../shared/src/windows-system-tool.ts", import.meta.url),
  ),
  "@work-intelligence/shared": fileURLToPath(new URL("../shared/src/index.ts", import.meta.url)),
};

// Several storage tests open real SQLite files in WAL mode. On Windows CI runners a freshly created
// database file can be briefly locked (e.g. by antivirus scanning), and SQLite then legitimately
// waits up to its 5 s busy_timeout. The default 5 s test timeout would fail exactly at that point,
// so storage tests get more headroom.
// The timeout only detects a hung test; speed is asserted by work counts and the Ubuntu performance gates. Windows
// runners take about twice as long for the same files, so the hang limit there is 60 s. Never below the limit of a child
// process a test waits for (PROCESS_TIMEOUT_MS), so that limit is the one that fires and names the command (RT9-M1).
export const storageTestTimeout = Math.max(process.platform === "win32" ? 60_000 : 20_000, PROCESS_TIMEOUT_MS);

export default defineConfig({
  resolve: { alias: storageAliases },
  test: {
    ...ciTestReport(),
    expect: { requireAssertions: true },
    setupFiles: [
      sqliteTimingSetup,
      sqliteNoFlushSetup,
      databaseTemplateSetup,
      namedIndexGuardSetup,
      isolatedEnvironmentSetup,
    ],
    globalSetup: [databaseTemplateGlobalSetup],
    include: ["tests/storage/**/*.test.ts", "tests/redesign/fixed/**/*.test.ts"],
    testTimeout: storageTestTimeout,
    // Calendar dates follow the host time zone; pin it so date fixtures behave the same on every machine.
    env: { TZ: "UTC" },
  },
});
