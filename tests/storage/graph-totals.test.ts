// The graph's totals while the path projection has passed over Sessions (#659): what the Sessions' own lists give,
// reading no other Session's list.
import { describe, expect, it } from "vitest";
import { graphFileTotals } from "../../packages/storage/src/query/graph-files.js";
import { withReadProbe } from "../../packages/storage/src/query/read-probe.js";
import { SESSION_PATHS } from "../../packages/storage/src/projector/session-paths.js";
import { totalsOfFacts } from "../helpers/graph-totals-truth.js";
import { all } from "../helpers/projector-toy.js";
import { at, fixture } from "../helpers/repro-fixture.js";
import { settle } from "../helpers/session-paths-world.js";

const SHARED = "src/shared.ts";
const many = Array.from({ length: 2_001 }, (_, index) => `many/${index}.ts`);

/** Per reason a Session's list can be passed over for: the list. A trigger refuses the time `invalid_instant` is for. */
const PASSED_OVER: Record<string, string> = {
  invalid_json: "[",
  json_null: "null",
  // Its rows are kept without the entries that are no path; those it lists twice are kept twice.
  invalid_path: JSON.stringify([SHARED, `./${SHARED}`, SHARED, "", 7, null, 7, "a\0b.ts", "\ud800.ts", ["x"]]),
  oversized: JSON.stringify([SHARED, SHARED, "only-here.ts", ...many]),
};

/** Three Sessions, `passed` of them passed over for `reason`; the first two share a project. */
function world(reason: string, passed: number) {
  const f = fixture();
  const [one, two] = [f.project("one"), f.project("two")];
  const ids = [one, one, two].map((owner, index) =>
    f.finalize(owner, `s${index}`, { completedAt: at(index), files: [SHARED, `src/${index}.ts`] }),
  );
  // The old end of a rename has a row of its own, and no list names it.
  const renamed = JSON.stringify([{ status: "renamed", path: SHARED, previousPath: "src/old.ts" }]);
  const rewrite = f.db.prepare(
    "UPDATE sessions SET changed_files_json = ?, changed_file_changes_json = ? WHERE id = ?",
  );
  for (const id of ids.slice(0, passed)) rewrite.run(PASSED_OVER[reason]!, renamed, id);
  settle(f.db, SESSION_PATHS);
  return { ...f, projects: [one.id, two.id] };
}

describe("the graph's totals past the Sessions the path projection skipped", () => {
  for (const reason of Object.keys(PASSED_OVER)) {
    it.each([0, 1, 2, 3])(`equal the lists with %i of 3 Sessions skipped for ${reason}`, (passed) => {
      const { store, db } = world(reason, passed);
      const skips = all(db, "SELECT DISTINCT entity_id, reason FROM projection_skips WHERE name = 'session_paths'");
      expect(skips.map((skip) => skip.reason)).toEqual(Array.from({ length: passed }, () => reason));
      const { totalNodes, totalEdges, totalNodesByKind } = store.getGraph({}) as ReturnType<typeof totalsOfFacts>;
      expect({ totalNodes, totalEdges, totalNodesByKind }).toEqual(totalsOfFacts(db));
    });
  }

  it.each(["invalid_json", "json_null", "invalid_path"])("say how many Sessions have a list of %s", (reason) => {
    for (const passed of [0, 2]) {
      const { store } = world(reason, passed);
      const { unreadableSessions } = store.getGraph({}) as ReturnType<typeof store.getGraph> & {
        unreadableSessions?: unknown;
      };
      expect(unreadableSessions).toEqual(passed > 0 ? { changedFiles: passed } : undefined);
    }
  });

  it("read the lists of the skipped Sessions of the projects asked about, and no other", () => {
    const { db, projects } = world("invalid_path", 3);
    const read = (asked: string[]) => {
      db.exec("BEGIN");
      const { totals } = withReadProbe(db, () => graphFileTotals(db, asked));
      db.exec("COMMIT");
      return [...totals.bySql]
        .filter(([sql]) => sql.includes("changed_files_json"))
        .map(([sql, { rows }]) => ({ throughSkips: sql.includes("sqlite_autoindex_sessions_1"), rows }));
    };
    expect(read(projects)).toEqual([{ throughSkips: true, rows: 3 }]);
    expect(read(projects.slice(1))).toEqual([{ throughSkips: true, rows: 1 }]);
  });
});
