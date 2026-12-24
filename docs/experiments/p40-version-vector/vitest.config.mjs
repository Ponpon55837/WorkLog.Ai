// The repository's own storage tests, unchanged, with the recorder around every import they make (`run-writes.mjs`).
import { fileURLToPath, URL } from "node:url";
import { defineConfig, mergeConfig } from "vitest/config";
import storage from "../../../packages/storage/vitest.config.ts";

export default mergeConfig(
  storage,
  defineConfig({ test: { setupFiles: [fileURLToPath(new URL("./recorder-setup.mjs", import.meta.url))] } }),
);
