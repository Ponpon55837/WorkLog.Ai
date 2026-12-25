import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

const at = (path: string): string => fileURLToPath(new URL(path, import.meta.url));

export default defineConfig({
  root: at("../../.."),
  resolve: {
    alias: {
      // A wrong version under test lives in its own copy of the package; see mutants.mjs.
      "@work-intelligence/agent-setup": at(
        `../../../packages/${process.env.SETUP_OWNER_PACKAGE ?? "agent-setup"}/src/index.ts`,
      ),
    },
  },
  test: {
    setupFiles: [at("../../../tests/helpers/skip-fsync.ts")],
    include: ["docs/experiments/w2-setup-owner/*.test.ts"],
    testTimeout: 110_000,
  },
});
