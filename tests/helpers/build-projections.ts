// What the sweep does in an app, at once: builds the product's projections of a store a test opened itself, so that its
// readers have something to read. Later writes are caught up by the reads.
import { PROJECTIONS, type WorkIntelligenceStore } from "../../packages/storage/src/index.js";
import { isProjectionCurrent, runProjectionSlice } from "../../packages/storage/src/projector/projector.js";

export function buildProjections(store: WorkIntelligenceStore): void {
  const db = store.databaseHandle;
  for (const projection of PROJECTIONS) {
    while (!isProjectionCurrent(db, projection)) {
      for (const work of ["changes", "walk"] as const) {
        runProjectionSlice(db, projection, work, { maxEntities: 500 });
      }
    }
  }
}

/**
 * For a test about what a report or hotspot answer holds, not about the states of the index: each such read of `store`
 * finds the projections built and caught up, as after a sweep that has had time.
 */
export function builtBeforeReads<Store extends WorkIntelligenceStore>(store: Store): Store {
  const { getReport, getReportSources, getHotspots, getFileHistory } = store;
  const built =
    <Arguments extends unknown[], Result>(read: (...args: Arguments) => Result) =>
    (...args: Arguments): Result => {
      buildProjections(store);
      return read.apply(store, args);
    };
  return Object.assign(store, {
    getReport: built(getReport),
    getReportSources: built(getReportSources),
    getHotspots: built(getHotspots),
    getFileHistory: built(getFileHistory),
  });
}
