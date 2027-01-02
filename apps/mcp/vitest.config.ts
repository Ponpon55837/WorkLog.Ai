import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";
import { isolatedEnvironmentSetup } from "../../tests/helpers/isolated-environment-setup.ts";
import { databaseTemplateGlobalSetup, databaseTemplateSetup } from "../../tests/helpers/database-template-setup.ts";
import { sqliteNoFlushSetup } from "../../tests/helpers/sqlite-no-flush-setup.ts";
import { ciTestReport } from "../../tests/helpers/ci-test-report.ts";

const sqliteTimingSetup = fileURLToPath(new URL("../../tests/helpers/sqlite-timing-setup.ts", import.meta.url));
// Fails a test in which product code prepares a statement naming an index outside NAMED_READ_INDEXES.
const namedIndexGuardSetup = fileURLToPath(new URL("../../tests/helpers/named-index-guard.ts", import.meta.url));

export const mcpAliases = [
  {
    find: "@work-intelligence/core/day-boundaries",
    replacement: fileURLToPath(new URL("../../packages/core/src/day-boundaries.ts", import.meta.url)),
  },
  {
    find: "@work-intelligence/core/fold-for-search",
    replacement: fileURLToPath(new URL("../../packages/core/src/fold-for-search.ts", import.meta.url)),
  },
  {
    find: "@work-intelligence/core/instant",
    replacement: fileURLToPath(new URL("../../packages/core/src/instant.ts", import.meta.url)),
  },
  {
    find: "@work-intelligence/core/whole-characters",
    replacement: fileURLToPath(new URL("../../packages/core/src/whole-characters.ts", import.meta.url)),
  },
  {
    find: "@work-intelligence/core",
    replacement: fileURLToPath(new URL("../../packages/core/src/index.ts", import.meta.url)),
  },
  {
    find: "@work-intelligence/project-policy",
    replacement: fileURLToPath(new URL("../../packages/project-policy/src/index.ts", import.meta.url)),
  },
  {
    find: "@work-intelligence/schema/git-facts",
    replacement: fileURLToPath(new URL("../../packages/schema/src/git-facts.ts", import.meta.url)),
  },
  {
    find: "@work-intelligence/schema",
    replacement: fileURLToPath(new URL("../../packages/schema/src/index.ts", import.meta.url)),
  },
  {
    find: "@work-intelligence/shared/windows-system-tool",
    replacement: fileURLToPath(new URL("../../packages/shared/src/windows-system-tool.ts", import.meta.url)),
  },
  {
    find: "@work-intelligence/shared/mcp-contract-fingerprint",
    replacement: fileURLToPath(new URL("../../packages/shared/src/mcp-contract-fingerprint.ts", import.meta.url)),
  },
  {
    find: "@work-intelligence/shared/database-path",
    replacement: fileURLToPath(new URL("../../packages/shared/src/database-path.ts", import.meta.url)),
  },
  {
    find: "@work-intelligence/shared/database-location",
    replacement: fileURLToPath(new URL("../../packages/shared/src/database-location.ts", import.meta.url)),
  },
  {
    find: "@work-intelligence/shared/file-identity",
    replacement: fileURLToPath(new URL("../../packages/shared/src/file-identity.ts", import.meta.url)),
  },
  {
    find: "@work-intelligence/shared/language-error",
    replacement: fileURLToPath(new URL("../../packages/shared/src/language-error.ts", import.meta.url)),
  },
  {
    find: "@work-intelligence/shared/app-version",
    replacement: fileURLToPath(new URL("../../packages/shared/src/app-version.ts", import.meta.url)),
  },
  {
    find: "@work-intelligence/shared/mcp-runtime",
    replacement: fileURLToPath(new URL("../../packages/shared/src/mcp-runtime.ts", import.meta.url)),
  },
  {
    find: "@work-intelligence/shared/instance-proof",
    replacement: fileURLToPath(new URL("../../packages/shared/src/instance-proof.ts", import.meta.url)),
  },
  {
    find: "@work-intelligence/shared/loopback-port",
    replacement: fileURLToPath(new URL("../../packages/shared/src/loopback-port.ts", import.meta.url)),
  },
  {
    find: "@work-intelligence/shared/sqlite-version",
    replacement: fileURLToPath(new URL("../../packages/shared/src/sqlite-version.ts", import.meta.url)),
  },
  {
    find: "@work-intelligence/shared/sqlite-side-files",
    replacement: fileURLToPath(new URL("../../packages/shared/src/sqlite-side-files.ts", import.meta.url)),
  },
  {
    find: "@work-intelligence/shared/port-failure",
    replacement: fileURLToPath(new URL("../../packages/shared/src/port-failure.ts", import.meta.url)),
  },
  {
    find: "@work-intelligence/shared/agent-observations",
    replacement: fileURLToPath(new URL("../../packages/shared/src/agent-observations.ts", import.meta.url)),
  },
  {
    find: "@work-intelligence/shared/agent-usage",
    replacement: fileURLToPath(new URL("../../packages/shared/src/agent-usage/index.ts", import.meta.url)),
  },
  {
    find: "@work-intelligence/agent-setup",
    replacement: fileURLToPath(new URL("../../packages/agent-setup/src/index.ts", import.meta.url)),
  },
  {
    find: "@work-intelligence/shared",
    replacement: fileURLToPath(new URL("../../packages/shared/src/index.ts", import.meta.url)),
  },
  {
    find: "@work-intelligence/storage/followed-checkout",
    replacement: fileURLToPath(new URL("../../packages/storage/src/followed-checkout.ts", import.meta.url)),
  },
  {
    find: "@work-intelligence/storage/database-open",
    replacement: fileURLToPath(new URL("../../packages/storage/src/database-open.ts", import.meta.url)),
  },
  {
    find: "@work-intelligence/storage",
    replacement: fileURLToPath(new URL("../../packages/storage/src/index.ts", import.meta.url)),
  },
  {
    find: /^@modelcontextprotocol\/sdk\/(.+)$/,
    replacement: `${fileURLToPath(new URL("./node_modules/@modelcontextprotocol/sdk", import.meta.url))}/dist/esm/$1`,
  },
  {
    find: "zod",
    replacement: fileURLToPath(new URL("./node_modules/zod", import.meta.url)),
  },
];

// Windows CI and coverage runs can find a fresh SQLite file briefly locked (5 s busy_timeout), which hits the default 5 s test timeout;
// give these tests the same headroom as the storage and server tests.
// The timeout only detects a hung test; speed is asserted by work counts and the Ubuntu performance gates. Windows
// runners take about twice as long for the same files, so the hang limit there is 60 s.
export const mcpTestTimeout = process.platform === "win32" ? 60_000 : 20_000;

export default defineConfig({
  resolve: { alias: mcpAliases },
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
    include: ["tests/mcp/**/*.test.ts"],
    testTimeout: mcpTestTimeout,
  },
});
