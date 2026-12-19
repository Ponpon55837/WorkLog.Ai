import { defineConfig } from "vitest/config";
import { fileURLToPath } from "node:url";
import base, { storageAliases } from "../../packages/storage/vitest.config.ts";

// Run from the repository root: pnpm exec vitest run --config tests/adv675/vitest.config.ts
export default defineConfig({
  root: fileURLToPath(new URL("../..", import.meta.url)),
  resolve: { alias: storageAliases },
  test: { ...(base as { test: object }).test, include: ["tests/adv675/**/*.test.ts"] },
});
