// Preloaded into the background child, which vi.mock cannot reach: the built core module gets the test's row limit.
import { registerHooks } from "node:module";
import process from "node:process";

const limit = Number(process.env.WI_TEST_PROJECT_ROW_LIMIT);

registerHooks({
  load(url, context, nextLoad) {
    const loaded = nextLoad(url, context);
    if (!url.endsWith("/packages/core/dist/index.js")) return loaded;
    const source = String(loaded.source);
    const lowered = source.replace("MAX_PROJECT_DATA_ROWS = 200_000", `MAX_PROJECT_DATA_ROWS = ${limit}`);
    if (lowered === source) throw new Error("The built core module does not declare the row limit.");
    return { ...loaded, source: lowered };
  },
});
