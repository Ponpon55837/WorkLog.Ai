// The store and the projections of a tree's build, for what seeds and inspects a synthetic database.
import { join } from "node:path";
import { pathToFileURL } from "node:url";

export async function storageOf(tree) {
  const from = (path) => import(pathToFileURL(join(tree, "packages/storage/dist", path)));
  const [{ WorkIntelligenceStore, PROJECTIONS }, { isProjectionCurrent, runProjectionSlice }] = await Promise.all([
    from("index.js"),
    from("projector/projector.js"),
  ]);

  function withStore(database, action) {
    const store = new WorkIntelligenceStore(database);
    try {
      return action(store);
    } finally {
      store.close();
    }
  }

  /** What the sweep of a running App has done after a moment: every index holds every record. */
  function buildIndexes(store) {
    const db = store.databaseHandle;
    for (const projection of PROJECTIONS)
      while (!isProjectionCurrent(db, projection))
        for (const work of ["changes", "walk"]) runProjectionSlice(db, projection, work, { maxEntities: 500 });
  }

  return { withStore, buildIndexes };
}
