import { join } from "node:path";
import { pathToFileURL } from "node:url";

/**
 * What the sweep does in an app, at once, for a build's own store: a read of a projection answers from its tables, so a
 * measurement or a comparison builds them first. Its slices end by count and not by time, as the sweep's do: where one
 * ends decides how the full-text segments are cut, and a measured read must meet the same ones on every run. A build
 * with no projections (an older base) gets a no-op.
 */
export async function projectionSettler(buildRoot) {
  const dist = join(buildRoot, "packages", "storage", "dist");
  const { PROJECTIONS } = await import(pathToFileURL(join(dist, "index.js")).href);
  if (!PROJECTIONS) return () => {};
  const { isProjectionCurrent, runProjectionSlice } = await import(
    pathToFileURL(join(dist, "projector", "projector.js")).href
  );
  return (store) => {
    const db = store.databaseHandle;
    for (const projection of PROJECTIONS) {
      while (!isProjectionCurrent(db, projection)) {
        for (const work of ["changes", "walk"]) runProjectionSlice(db, projection, work, { maxEntities: 500 });
      }
    }
  };
}
