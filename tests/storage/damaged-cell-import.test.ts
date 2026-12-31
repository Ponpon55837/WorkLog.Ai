import { afterAll, beforeAll } from "vitest";
import type { ProjectDataExport } from "../../packages/core/src/index.js";
import { DamagedWorlds } from "../helpers/damaged-cell.js";
import { LOCAL } from "../helpers/damaged-cell-known.js";
import { exported, seeded, tryOnEveryColumn } from "../helpers/damaged-cell-lifecycle.js";
import { IMPORT_PATHS, importThrough } from "../helpers/import-paths.js";
import { rowsOf } from "../helpers/row-changes.js";

let worlds: DamagedWorlds;
/** The project with one more Session, as another computer exports it. */
let later: ProjectDataExport;
beforeAll(() => {
  worlds = new DamagedWorlds();
  const w = worlds.open();
  w.user.finalizeSession({ projectRoot: w.root, idempotencyKey: "later", title: "Later", summary: "A quokka came." });
  later = exported(w);
});
afterAll(() => worlds.close());
const open = seeded(() => worlds);
for (const path of IMPORT_PATHS) {
  tryOnEveryColumn(
    `takes in a file beside its own bad text (${path})`,
    {
      open,
      run: ({ w, db }) => {
        importThrough(path, w.store, later);
        if (!db.prepare("SELECT 1 FROM sessions WHERE title = 'Later'").get())
          throw new Error("The Session is missing.");
        return rowsOf(db);
      },
    },
    LOCAL,
  );
}
