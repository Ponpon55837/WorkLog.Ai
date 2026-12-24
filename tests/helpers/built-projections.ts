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
