// What the sweep of a product process does, done at once before a measurement: every projection of the measured build,
// built and caught up (#659). A build without projections has nothing to do.
import { existsSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

export async function buildProjections(buildRoot, db) {
  const directory = join(buildRoot, "packages", "storage", "dist", "projector");
  if (!existsSync(join(directory, "projections.js"))) return;
  const load = (name) => import(pathToFileURL(join(directory, name)).href);
  const { PROJECTIONS } = await load("projections.js");
  const { isProjectionCurrent, runProjectionSlice } = await load("projector.js");
  for (const projection of PROJECTIONS) {
    while (!isProjectionCurrent(db, projection)) {
      const units = ["changes", "walk"].map(
        (work) => runProjectionSlice(db, projection, work, { maxEntities: 500 }).units,
      );
      if (units.every((count) => count === 0) && !isProjectionCurrent(db, projection))
        throw new Error(`The ${projection.name} projection cannot become current.`);
    }
  }
}
