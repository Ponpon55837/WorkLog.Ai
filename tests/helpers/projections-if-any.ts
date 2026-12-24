import type { WorkIntelligenceStore } from "../../packages/storage/src/index.js";

/**
 * `buildProjections` for a test that also runs on an earlier build (`pnpm verify:repros`), which has no projections:
 * there the import fails and nothing is built.
 */
export const buildProjectionsIfAny: (store: WorkIntelligenceStore) => void =
  await import("./build-projections.js").then(
    (module) => module.buildProjections,
    () => () => undefined,
  );
