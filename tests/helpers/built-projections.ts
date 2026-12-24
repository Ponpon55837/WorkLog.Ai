// What the sweep of a product process does, done at once: every projection the product runs, built and caught up (#659).
import assert from "node:assert/strict";
import type { DatabaseSync } from "node:sqlite";
import type { WorkIntelligenceStore } from "../../packages/storage/src/index.js";
import { PROJECTIONS } from "../../packages/storage/src/projector/projections.js";
import { isProjectionCurrent, runProjectionSlice } from "../../packages/storage/src/projector/projector.js";

export function buildProjections(store: WorkIntelligenceStore): void {
  const { db } = store as unknown as { db: DatabaseSync };
  for (const projection of PROJECTIONS) {
    for (let i = 0; i < 10_000 && !isProjectionCurrent(db, projection); i += 1) {
      runProjectionSlice(db, projection, "changes", { maxEntities: 500 });
      runProjectionSlice(db, projection, "walk", { maxEntities: 500 });
    }
    assert.ok(isProjectionCurrent(db, projection), "the projection never became current");
  }
}

/**
 * For a test about what a report or hotspot answer holds, not about the states of the index: each such read of `store`
 * finds the projections built and caught up, as after a sweep that has had time.
 */
export function builtBeforeReads<Store extends WorkIntelligenceStore>(store: Store): Store {
  const { getReport, getReportSources, getHotspots } = store;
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
  });
}
