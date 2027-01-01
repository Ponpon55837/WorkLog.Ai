import { mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { WorkIntelligenceStore } from "../../packages/storage/src/index.js";
import { runProjectionSlice } from "../../packages/storage/src/projector/projector.js";
import { SEARCH } from "../../packages/storage/src/projector/search.js";
import { SESSION_TEXT } from "../../packages/storage/src/projector/session-text.js";
import { buildProjections } from "../helpers/build-projections.js";
import { expectProjectionsMatchFacts } from "../helpers/projection-truth.js";
import { all } from "../helpers/projector-toy.js";
import { makeTemporaryDirectory } from "../helpers/temporary-directory.js";

/*
 * A full-text projection whose build an older version left part-way (#659). What that version wrote is in its own form,
 * so this build walks again from the first owner: going on from the position keeps the old rows, and taking the walk as
 * finished leaves the later owners out.
 */

const SESSIONS = 9;

let made: { store: WorkIntelligenceStore; directory: string } | undefined;
afterEach(() => {
  made?.store.close();
  if (made) rmSync(made.directory, { recursive: true, force: true });
  made = undefined;
});

function fixture() {
  const directory = makeTemporaryDirectory("wi-older-format-");
  const store = new WorkIntelligenceStore(join(directory, "work-intelligence.sqlite"));
  made = { store, directory };
  const root = join(directory, "root");
  mkdirSync(root);
  store.updateProject(store.addProject("Orchard", root).id, { status: "tracked" });
  for (let index = 0; index < SESSIONS; index += 1) {
    const saved = store.finalizeSession({
      projectRoot: root,
      idempotencyKey: `s${index}`,
      title: `Older form ${index}`,
      summary: "Synthetic alpha 查詢 text.",
      changedFiles: [`src/file-${index}.ts`],
    });
    if (saved.outcome !== "finalized") throw new Error(saved.outcome);
  }
  return store.databaseHandle;
}

describe("a full-text projection an older version left part-way", () => {
  it.each([SEARCH, SESSION_TEXT])("$name is walked again from the start by this version", (projection) => {
    const db = fixture();
    const standing = () => ({
      state: all(db, `SELECT version FROM projection_state WHERE name = '${projection.name}'`),
      walk: all<{ position: string | null }>(
        db,
        `SELECT position FROM projection_walks WHERE name = '${projection.name}'`,
      ),
    });
    const older = { ...projection, version: projection.version - 1 };
    runProjectionSlice(db, older, "walk", { maxEntities: 4 });
    const stopped = standing();
    expect(stopped).toMatchObject({ state: [{ version: older.version }], walk: [{ position: expect.any(String) }] });
    // The rows so far are now not what this build would derive, and nothing in the queue tells of it.
    db.exec("UPDATE sessions SET title = 'Newer form ' || walk_seq; DELETE FROM record_changes");

    runProjectionSlice(db, projection, "walk", { maxEntities: 1 });
    const begun = standing();
    expect(begun.state).toEqual([{ version: projection.version }]);
    expect(begun.walk).toHaveLength(1);
    expect(begun.walk[0]!.position).not.toBe(stopped.walk[0]!.position);

    buildProjections(made!.store);
    expectProjectionsMatchFacts(db);
  });
});
