// Prototype only (advice for #659 phase 4): never part of the product's test run.
import { defineConfig } from "vitest/config";
import storage, { storageAliases } from "../../../packages/storage/vitest.config.ts";

export default defineConfig({
  resolve: { alias: storageAliases },
  test: {
    ...storage.test,
    include: ["tools/prototypes/windows/**/*.test.ts"],
    testTimeout: 600_000,
  },
});
