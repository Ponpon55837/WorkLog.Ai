// The all-time hotspots merge each project's ranked index range (#659): the order is SQLite's own over every row, ties
// included, and what is read is each project's first path and a page of next ones, whatever a project holds.
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { SESSION_PATHS } from "../../packages/storage/src/projector/session-paths.js";
import { runImmediateTransaction } from "../../packages/storage/src/sqlite-transaction.js";
import { vmStepsAvailable } from "../../packages/storage/src/query/read-probe.js";
import { all } from "../helpers/projector-toy.js";
import { observeReads } from "../helpers/observe-reads.js";
import { capture, planFacts } from "../helpers/query-plan.js";
import { closeStore, openStore, settle, type Opened } from "../helpers/session-paths-world.js";

const open: Opened[] = [];
afterEach(() => {
  for (const opened of open.splice(0)) closeStore(opened);
});

function world(projectCount: number) {
  const opened = openStore();
  open.push(opened);
  const projects = Array.from({ length: projectCount }, (_, index) => {
    const root = join(opened.directory, `p${index}`);
    mkdirSync(root);
    const { id } = opened.store.addProject(`p${index}`, root);
    opened.store.updateProject(id, { status: "tracked" });
    return { id, root };
  });
  settle(opened.db, SESSION_PATHS);
  const ranked = (limit: number) => {
    const answer = opened.store.getHotspots({ limit });
    if (answer.outcome !== "hotspots") throw new Error(answer.outcome);
    return answer.items.map((item) => ({ projectId: item.projectId, path: item.path }));
  };
  return { ...opened, projects, ranked };
}

/** Rows of `path_stats` as they are, so that keys the product folds into one (case, NFC and NFD) can stand side by side. */
function putStats({ db }: Opened, rows: ReadonlyArray<readonly [string, string, number, number, number]>): void {
  const insert = db.prepare(
    `INSERT INTO path_stats (project, path_key, session_count, failed_count, not_run_count, last_changed_at)
     VALUES ((SELECT walk_seq FROM projects WHERE id = ?), ?, ?, ?, 0, ?)`,
  );
  runImmediateTransaction(db, () => {
    for (const [project, key, sessions, failed, at] of rows) insert.run(project, key, sessions, failed, at);
  });
}

/** Every row sorted by SQLite itself: BINARY text order, which is the order of UTF-8 bytes. */
const sortedBySqlite = ({ db }: Opened) =>
  all<{ projectId: string; path: string }>(
    db,
    `SELECT p.id AS projectId, path_key AS path FROM path_stats JOIN projects p ON p.walk_seq = project
     ORDER BY session_count DESC, failed_count DESC, last_changed_at DESC, path_key, p.id`,
  );

/** UTF-16 order would put the emoji, a surrogate pair, before U+FF5E and U+FFFD. */
const KEYS = ["Z.ts", "a.ts", "A.ts", "caf\u00e9.ts", "cafe\u0301.ts", "\uff5e.ts", "\ufffd.ts", "\u{1f600}.ts", "a"];

describe("the all-time hotspots' merge", () => {
  it("orders equal counts as SQLite does: supplementary planes, case, and composed and decomposed letters", () => {
    const made = world(2);
    putStats(
      made,
      made.projects.flatMap(({ id }) => KEYS.map((key) => [id, key, 2, 1, 1_000] as const)),
    );
    const expected = sortedBySqlite(made);
    expect(expected.filter((row) => row.projectId === made.projects[0]!.id).map((row) => row.path)).toEqual([
      "A.ts",
      "Z.ts",
      "a",
      "a.ts",
      "cafe\u0301.ts",
      "caf\u00e9.ts",
      "\uff5e.ts",
      "\ufffd.ts",
      "\u{1f600}.ts",
    ]);
    for (const limit of [1, 2, 7, 17, 18, 50]) expect(made.ranked(limit)).toEqual(expected.slice(0, limit));
  });

  it("is the first rows of a full sort for random counts with many ties", () => {
    let state = 659;
    const next = (n: number) => (state = (state * 48_271) % 2_147_483_647) % n;
    for (let round = 0; round < 60; round += 1) {
      const made = world(1 + next(5));
      const rows = made.projects.flatMap(({ id }) =>
        KEYS.filter(() => next(3) > 0).map((key) => [id, key, 1 + next(3), next(2), next(2)] as const),
      );
      putStats(made, rows);
      const expected = sortedBySqlite(made);
      for (const limit of [1, 1 + next(20), 50]) expect(made.ranked(limit)).toEqual(expected.slice(0, limit));
      closeStore(open.pop()!);
    }
  });

  it("names both reads of path_stats and sorts nothing whole", () => {
    const made = world(2);
    const [merge] = capture(made.db, /WITH RECURSIVE merged/, () => made.ranked(5));
    const plan = planFacts(made.db, merge!);
    // `m` is the one row the recursion has taken from its queue.
    expect(plan.unbounded).toEqual(["SCAN m"]);
    const byKey = plan.ranges.filter(({ table }) => table === "s");
    expect(byKey).toHaveLength(2);
    for (const range of byKey) expect(range.columns).toEqual(["project", "path_key"]);
    expect(plan.ranges.filter(({ table }) => table === "n").map(({ index }) => index)).toEqual(
      Array.from({ length: 3 }, () => "idx_path_stats_rank"),
    );
  });

  it.skipIf(!vmStepsAvailable())(
    "costs the same steps with 50 and 5,000 paths in a project, beside a count of them",
    () => {
      const stepsAt = (paths: number) => {
        const made = world(3);
        const at = (index: number) => 1_000 + (index % 7);
        putStats(
          made,
          made.projects.flatMap(({ id }) =>
            Array.from({ length: paths }, (_, i) => [id, `k${i}`, 1 + (i % 9), i % 2, at(i)] as const),
          ),
        );
        const { reads } = observeReads(made.db, () => made.ranked(20));
        const counts = reads.filter(({ sql }) => sql.startsWith("SELECT COUNT("));
        const total = reads.reduce((sum, { vmSteps }) => sum + vmSteps!, 0);
        const counting = counts.reduce((sum, { vmSteps }) => sum + vmSteps!, 0);
        expect(counts).toHaveLength(1);
        return { ranking: total - counting, counting };
      };
      const [few, many] = [stepsAt(50), stepsAt(5_000)];
      expect(many.ranking).toBeLessThan(1.05 * few.ranking);
      // One index entry a path: 3 steps each, over the three projects.
      expect(many.counting - few.counting).toBeLessThanOrEqual(3 * 3 * (5_000 - 50));
    },
  );
});
