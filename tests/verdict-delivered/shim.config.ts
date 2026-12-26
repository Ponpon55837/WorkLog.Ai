import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";
import { mcpAliases } from "../../apps/mcp/vitest.config.ts";
import { storageTestTimeout } from "../../packages/storage/vitest.config.ts";
import { isolatedEnvironmentSetup } from "../helpers/isolated-environment-setup.ts";
import { sqliteNoFlushSetup } from "../helpers/sqlite-no-flush-setup.ts";
import { mutant } from "./mutants.ts";

// SEEN_SHIM=1 runs existing tests with the required `seen` filled in.
export default defineConfig({
  plugins: mutant(process.env.MUTANT),
  resolve: { alias: mcpAliases },
  test: {
    setupFiles: [
      sqliteNoFlushSetup,
      fileURLToPath(new URL("../helpers/named-index-guard.ts", import.meta.url)),
      isolatedEnvironmentSetup,
      ...(process.env.SEEN_SHIM ? [fileURLToPath(new URL("./seen-shim.ts", import.meta.url))] : []),
    ],
    include: ["tests/**/*.test.ts"],
    testTimeout: storageTestTimeout,
    env: { TZ: "UTC" },
  },
});
