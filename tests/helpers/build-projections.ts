// What the sweep does in an app, at once: builds the product's projections of a store a test opened itself, so that its
// readers have something to read. Later writes are caught up by the reads.
import type { DatabaseSync } from "node:sqlite";
import { PROJECTIONS, type WorkIntelligenceStore } from "../../packages/storage/src/index.js";
import { rebuildProjectionOn } from "../../packages/storage/src/projector/maintenance.js";
import { isProjectionCurrent, runProjectionSlice } from "../../packages/storage/src/projector/projector.js";
import { KNOWLEDGE_APPLIES } from "../../packages/storage/src/projector/knowledge-applies.js";
import { SEARCH } from "../../packages/storage/src/projector/search.js";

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

/** What a search reads of a database opened by hand: built if it is not, then caught up, as the sweep does. */
export function indexSearch(db: DatabaseSync): void {
  for (const projection of [SEARCH, KNOWLEDGE_APPLIES]) {
    while (!isProjectionCurrent(db, projection)) {
      for (const work of ["changes", "walk"] as const) runProjectionSlice(db, projection, work, { maxEntities: 500 });
    }
  }
}

/** The search index cleared and built again from the facts. */
export function rebuildSearch(db: DatabaseSync): void {
  rebuildProjectionOn(db, SEARCH);
}

/**
 * For a test about what a report, hotspot or search answer holds, not about the states of the index: each such read of
 * `store` finds the projections built and caught up, as after a sweep that has had time.
 */
export function builtBeforeReads<Store extends WorkIntelligenceStore>(store: Store): Store {
  const names = [
    "getReport",
    "getReportSources",
    "getHotspots",
    "getFileHistory",
    "recall",
    "search",
    "searchForAgent",
    "getContext",
    "searchKnowledgeForAgent",
    "searchKnowledgeCompactForAgent",
  ] as const;
  for (const name of names) {
    const read = store[name] as (...args: unknown[]) => unknown;
    Object.assign(store, {
      [name]: (...args: unknown[]) => {
        buildProjections(store);
        return read.apply(store, args);
      },
    });
  }
  return store;
}
