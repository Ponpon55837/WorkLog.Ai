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
