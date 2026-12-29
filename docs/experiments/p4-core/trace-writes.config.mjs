/* global URL */
// P4_TRACE_FILE=<檔案> pnpm exec vitest run --root . --config docs/experiments/p4-core/trace-writes.config.mjs <測試檔…>
import { fileURLToPath } from "node:url";
import storage from "../../../packages/storage/vitest.config.ts";

const setup = fileURLToPath(new URL("trace-writes.setup.mjs", import.meta.url));
export default {
  ...storage,
  test: { ...storage.test, setupFiles: [setup, ...storage.test.setupFiles], testTimeout: 60_000 },
};
