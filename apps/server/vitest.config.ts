import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";
import { PROCESS_TIMEOUT_MS } from "../../tests/helpers/process-limit.ts";
import { isolatedEnvironmentSetup } from "../../tests/helpers/isolated-environment-setup.ts";
import { databaseTemplateGlobalSetup, databaseTemplateSetup } from "../../tests/helpers/database-template-setup.ts";
import { sqliteNoFlushSetup } from "../../tests/helpers/sqlite-no-flush-setup.ts";
import { ciTestReport } from "../../tests/helpers/ci-test-report.ts";

const sqliteTimingSetup = fileURLToPath(new URL("../../tests/helpers/sqlite-timing-setup.ts", import.meta.url));
// Fails a test in which product code prepares a statement naming an index outside NAMED_READ_INDEXES.
const namedIndexGuardSetup = fileURLToPath(new URL("../../tests/helpers/named-index-guard.ts", import.meta.url));

export const serverAliases = {
  "@work-intelligence/shared/database-path": fileURLToPath(
    new URL("../../packages/shared/src/database-path.ts", import.meta.url),
  ),
  "@work-intelligence/shared/sqlite-side-files": fileURLToPath(
    new URL("../../packages/shared/src/sqlite-side-files.ts", import.meta.url),
  ),
  "@work-intelligence/shared/database-location": fileURLToPath(
    new URL("../../packages/shared/src/database-location.ts", import.meta.url),
  ),
  "@work-intelligence/shared/file-identity": fileURLToPath(
    new URL("../../packages/shared/src/file-identity.ts", import.meta.url),
  ),
  "@work-intelligence/shared/language-error": fileURLToPath(
    new URL("../../packages/shared/src/language-error.ts", import.meta.url),
  ),
  "@work-intelligence/shared/app-version": fileURLToPath(
    new URL("../../packages/shared/src/app-version.ts", import.meta.url),
  ),
  "@work-intelligence/shared/agent-observations": fileURLToPath(
    new URL("../../packages/shared/src/agent-observations.ts", import.meta.url),
  ),
  "@work-intelligence/shared/mcp-runtime": fileURLToPath(
    new URL("../../packages/shared/src/mcp-runtime.ts", import.meta.url),
  ),
  "@work-intelligence/shared/sqlite-version": fileURLToPath(
    new URL("../../packages/shared/src/sqlite-version.ts", import.meta.url),
  ),
  "@work-intelligence/shared/instance-proof": fileURLToPath(
    new URL("../../packages/shared/src/instance-proof.ts", import.meta.url),
  ),
  "@work-intelligence/shared/loopback-port": fileURLToPath(
    new URL("../../packages/shared/src/loopback-port.ts", import.meta.url),
  ),
  "@work-intelligence/shared/port-failure": fileURLToPath(
    new URL("../../packages/shared/src/port-failure.ts", import.meta.url),
  ),
  "@work-intelligence/shared/agent-usage": fileURLToPath(
    new URL("../../packages/shared/src/agent-usage/index.ts", import.meta.url),
  ),
  "@work-intelligence/shared/windows-system-tool": fileURLToPath(
    new URL("../../packages/shared/src/windows-system-tool.ts", import.meta.url),
  ),
  "@work-intelligence/shared/storage-risk-node": fileURLToPath(
    new URL("../../packages/shared/src/storage-risk-node.ts", import.meta.url),
  ),
  "@work-intelligence/agent-setup": fileURLToPath(new URL("../../packages/agent-setup/src/index.ts", import.meta.url)),
  "@work-intelligence/core/day-boundaries": fileURLToPath(
    new URL("../../packages/core/src/day-boundaries.ts", import.meta.url),
  ),
  "@work-intelligence/core/fold-for-search": fileURLToPath(
    new URL("../../packages/core/src/fold-for-search.ts", import.meta.url),
  ),
  "@work-intelligence/core/instant": fileURLToPath(new URL("../../packages/core/src/instant.ts", import.meta.url)),
  "@work-intelligence/core/whole-characters": fileURLToPath(
    new URL("../../packages/core/src/whole-characters.ts", import.meta.url),
  ),
  "@work-intelligence/core": fileURLToPath(new URL("../../packages/core/src/index.ts", import.meta.url)),
  "@work-intelligence/schema/git-facts": fileURLToPath(
    new URL("../../packages/schema/src/git-facts.ts", import.meta.url),
  ),
  "@work-intelligence/schema": fileURLToPath(new URL("../../packages/schema/src/index.ts", import.meta.url)),
  "@work-intelligence/shared": fileURLToPath(new URL("../../packages/shared/src/index.ts", import.meta.url)),
  "@work-intelligence/storage": fileURLToPath(new URL("../../packages/storage/src/index.ts", import.meta.url)),
  zod: fileURLToPath(new URL("./node_modules/zod", import.meta.url)),
};

// On Windows CI runners a fresh file can be briefly locked and SQLite waits up to its 5 s busy_timeout, so the
// default 5 s test timeout fails there.
// The timeout only detects a hung test; speed is asserted by work counts and the Ubuntu performance gates. Windows
// runners take about twice as long for the same files, so the hang limit there is 60 s. Never below the limit of a child
// process a test waits for (PROCESS_TIMEOUT_MS), so that limit is the one that fires and names the command (RT9-M1).
export const serverTestTimeout = Math.max(process.platform === "win32" ? 60_000 : 20_000, PROCESS_TIMEOUT_MS);

export default defineConfig({
  resolve: { alias: serverAliases },
  test: {
    ...ciTestReport(),
    setupFiles: [
      sqliteTimingSetup,
      sqliteNoFlushSetup,
      databaseTemplateSetup,
      namedIndexGuardSetup,
      isolatedEnvironmentSetup,
    ],
    globalSetup: [databaseTemplateGlobalSetup],
    include: ["tests/server/**/*.test.ts"],
    testTimeout: serverTestTimeout,
  },
});
