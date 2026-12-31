import { afterAll, beforeAll } from "vitest";
import { PROJECTIONS } from "../../packages/storage/src/index.js";
import { rebuildProjectionOn } from "../../packages/storage/src/projector/maintenance.js";
import { PROJECTION_WORK, runProjectionSlice } from "../../packages/storage/src/projector/projector.js";
import { DamagedWorlds } from "../helpers/damaged-cell.js";
import { seeded, tryOnEveryColumn } from "../helpers/damaged-cell-lifecycle.js";
import { rowsOf } from "../helpers/row-changes.js";

let worlds: DamagedWorlds;
beforeAll(() => {
  worlds = new DamagedWorlds();
});
afterAll(() => worlds.close());
const open = seeded(() => worlds);

/** What of a new Session the background has to bring where a reader finds it. */
const FOUND = `SELECT (SELECT COUNT(*) FROM session_paths WHERE path_exact = 'src/later.ts') AS paths,
  (SELECT COUNT(*) FROM projection_state WHERE last_revision < (SELECT MAX(revision) FROM record_changes)) AS behind`;

tryOnEveryColumn("rebuilds the index and the statistics", {
  open,
  run: ({ db }) => {
    for (const projection of PROJECTIONS) rebuildProjectionOn(db, projection);
    return rowsOf(db);
  },
});

/** Finalizes a later Session and runs the background until it has nothing left to do, or fails to. */
function bringLater({ w, db }: ReturnType<typeof open>): ReturnType<typeof rowsOf> {
  w.user.finalizeSession({
    projectRoot: w.root,
    idempotencyKey: "later",
    title: "Later",
    summary: "A quokka came.",
    changedFiles: ["src/later.ts"],
  });
  const failures = new Set<string>();
  for (let round = 0; round < 6; round += 1)
    for (const projection of PROJECTIONS)
      for (const work of PROJECTION_WORK)
        try {
          runProjectionSlice(db, projection, work, { maxEntities: 500 });
        } catch (error) {
          failures.add(`${projection.name} ${work}: ${String(error)}`); // The background tries the others and comes back.
        }
  const { paths, behind } = db.prepare(FOUND).get()!;
  const results = w.store.search("quokka");
  const found = Array.isArray(results) ? results.length : 0;
  if (paths !== 1 || behind !== 0 || found !== 1)
    throw new Error(`paths ${paths}, behind ${behind}, found ${found}; ${[...failures].join("; ")}`);
  return rowsOf(db);
}

const openOwing = () => {
  const opened = open();
  opened.db.exec("UPDATE projection_state SET owed_segments = '[1]' WHERE name = 'search'");
  return opened;
};

tryOnEveryColumn("brings a later Session to its readers in the background", { open: openOwing, run: bringLater });

tryOnEveryColumn("brings a later Session to its readers after another was voided", {
  open: openOwing,
  run: (opened) => {
    opened.w.user.setSessionVoid({ sessionId: opened.w.ids.first!, voided: true, reason: "Wrong." });
    return bringLater(opened);
  },
});
