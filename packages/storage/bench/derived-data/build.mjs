import { mkdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { performance } from "node:perf_hooks";
import { pathToFileURL } from "node:url";

/** A built checkout's storage package: what the comparisons of this folder open, project and read a database with. */
export async function loadBuild(/** @type {string} */ root) {
  const dist = join(resolve(root), "packages", "storage", "dist");
  const load = (/** @type {string} */ file) => import(pathToFileURL(join(dist, file)).href);
  const { WorkIntelligenceStore, PROJECTIONS } = await load("index.js");
  const { isProjectionCurrent, runProjectionSlice, resetProjection } = await load("projector/projector.js");
  const { runImmediateTransaction } = await load("sqlite-transaction.js");
  const { withReadProbe } = await load("query/read-probe.js");
  return {
    Store: WorkIntelligenceStore,
    projections: PROJECTIONS,
    isProjectionCurrent,
    runProjectionSlice,
    withReadProbe,
    reset: (/** @type {any} */ db, /** @type {any} */ projection) =>
      runImmediateTransaction(db, () => resetProjection(db, projection)),
  };
}

/** @typedef {Awaited<ReturnType<typeof loadBuild>>} Build */

/** Opens a store whose backups stay beside the file, in `directory`. */
export function openStore(/** @type {Build} */ build, /** @type {string} */ directory, /** @type {string} */ file) {
  mkdirSync(directory, { recursive: true });
  return new build.Store(join(directory, file), { backup: { directory: join(directory, "backups"), keep: 1 } });
}

/** Brings one projection up to date in slices, as the sweep does; `onSlice` gets each slice's ms. */
export function settle(
  /** @type {Build} */ build,
  /** @type {any} */ db,
  /** @type {any} */ projection,
  /** @type {{ maxEntities?: number, budgetMs?: number, onSlice?: (ms: number) => void }} */ { onSlice, ...slice } = {},
) {
  while (!build.isProjectionCurrent(db, projection)) {
    for (const work of ["changes", "walk"]) {
      const started = performance.now();
      build.runProjectionSlice(db, projection, work, { maxEntities: 500, ...slice });
      onSlice?.(performance.now() - started);
    }
  }
}
