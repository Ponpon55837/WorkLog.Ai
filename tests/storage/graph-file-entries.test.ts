// How many entries of a project's lists name a file (#659): exact below what the caller needs, and equal to a count row
// by row. And how many rows the file has, which the path search weighs its two ends by: as many as it reads, and as cheap
// to tell for a file of many Sessions as for one of few.
import assert from "node:assert/strict";
import type { DatabaseSync } from "node:sqlite";
import { describe, expect, it, vi } from "vitest";
import { pathExact, pathKey } from "../../packages/core/src/index.js";
import { withReadProbe, vmStepsAvailable } from "../../packages/storage/src/query/read-probe.js";
import {
  FileEntries,
  graphFileTotals,
  type RowsOfFile,
  sessionsOfFile,
} from "../../packages/storage/src/query/graph-files.js";
import { entriesOf } from "../../packages/storage/src/projector/graph-file-counts.js";
import { preparedOnce } from "../../packages/storage/src/prepared-statements.js";
import { pathHash, SESSION_PATHS } from "../../packages/storage/src/projector/session-paths.js";
import { runReadTransaction } from "../../packages/storage/src/sqlite-transaction.js";
import { spellingTag } from "../../packages/storage/src/session-path-rows.js";
import { all } from "../helpers/projector-toy.js";
import { mulberry32 } from "../helpers/graph-world.js";
import { at, copyRows, type Fixture, fixture } from "../helpers/repro-fixture.js";
import { runReadHistories, settle } from "../helpers/session-paths-world.js";

// What a history reaches hangs on the order of its IDs, so they come from its seed as well.
vi.mock("node:crypto", async (original) => (await import("../helpers/seeded-ids.js")).seededIds(await original()));

const HISTORIES = Number(process.env.HISTORIES ?? 30);
const FIRST_SEED = Number(process.env.FIRST_SEED ?? 1_000);
/** Past the largest count of this file. */
const ALL = 1_000_000;

/** By project and name, read row by row: a row stands for its spelling, or for the names it keeps. */
function countedByRow(db: DatabaseSync): Map<string, Map<string, number>> {
  const projects = new Map<string, Map<string, number>>();
  const rows = all<{ id: string; path_exact: string; stored_as: string | null }>(
    db,
    `SELECT p.id, sp.path_exact, sp.stored_as FROM session_paths sp JOIN projects p ON p.walk_seq = sp.project
     WHERE sp.changed = 1`,
  );
  for (const { id, path_exact, stored_as } of rows) {
    const names = projects.get(id) ?? new Map<string, number>();
    projects.set(id, names);
    for (const name of stored_as === null ? [path_exact] : (JSON.parse(stored_as) as string[]))
      names.set(name, (names.get(name) ?? 0) + 1);
  }
  return projects;
}

/** Every name of any project is asked of each: `enough` or more is all that is said of a count that large. */
function compare(db: DatabaseSync, enoughs: readonly number[]): number {
  const counted = countedByRow(db);
  const entries = new FileEntries(db);
  const names = new Set([...counted.values()].flatMap((held) => [...held.keys()]));
  let compared = 0;
  for (const { id } of all<{ id: string }>(db, "SELECT id FROM projects")) {
    for (const name of names) {
      const truth = counted.get(id)?.get(name) ?? 0;
      for (const enough of enoughs) {
        const said = entries.count(id, name, enough);
        assert.equal(Math.min(said, enough), Math.min(truth, enough), JSON.stringify({ name, enough, truth, said }));
        compared += 1;
      }
    }
  }
  return compared;
}

const sumOf = (file: RowsOfFile) => [...file.parts()].reduce((sum, rows) => sum + rows, 0);

/** Every name any row was written for, asked of each project: what a file weighs is what reading it returns. */
function compareWeights(db: DatabaseSync): number {
  const entries = new FileEntries(db);
  const names = new Set(
    all<{ path_exact: string; stored_as: string | null }>(
      db,
      "SELECT path_exact, stored_as FROM session_paths",
    ).flatMap(({ path_exact, stored_as }) => [
      path_exact,
      ...(stored_as === null ? [] : (JSON.parse(stored_as) as string[])),
    ]),
  );
  let compared = 0;
  for (const { id } of all<{ id: string }>(db, "SELECT id FROM projects")) {
    for (const name of names) {
      const read = [...sessionsOfFile(db, entries.file(id, name)!, false)].length;
      for (const enough of [1, 40, ALL]) {
        const weight = sumOf(entries.rows(preparedOnce(db), id, name, enough)!);
        assert.equal(weight, read, JSON.stringify({ name, enough }));
        // Asking first whether a row names the file leaves none out of the count, and counts none twice.
        const asked = entries.rows(preparedOnce(db), id, name, enough)!;
        assert.equal(asked.isNamed(), entries.count(id, name, 1) > 0, JSON.stringify({ name, enough }));
        assert.equal(sumOf(asked), read, JSON.stringify({ name, enough }));
        compared += 1;
      }
    }
  }
  return compared;
}

interface Listed {
  readonly files: readonly string[];
  readonly renamed?: readonly [from: string, to: string];
  readonly day?: number;
  readonly voided?: boolean;
}

/** Sessions of a project: one through the product, the others copied from it as rows. */
function addSessions(f: Fixture, owner: { id: string; root: string }, key: string, sessions: readonly Listed[]): void {
  const first = f.finalize(owner, key, { completedAt: at(1), files: ["first.ts"] });
  const add = copyRows(f.db, "sessions", f.db.prepare("SELECT * FROM sessions WHERE id = ?").get(first) as never);
  f.db.exec("BEGIN");
  for (const [index, { files, renamed, day = 2, voided }] of sessions.entries()) {
    const id = `${key}-${String(index).padStart(5, "0")}`;
    add({
      id,
      idempotency_key: id,
      external_session_id: null,
      completed_at: at(day),
      voided_at: voided ? at(9) : null,
      changed_files_json: JSON.stringify(files),
      changed_file_changes_json: JSON.stringify(
        renamed ? [{ status: "renamed", previousPath: renamed[0], path: renamed[1] }] : [],
      ),
    });
  }
  f.db.exec("COMMIT");
  settle(f.db, SESSION_PATHS);
}

const times = <T>(count: number, each: T): T[] => Array.from({ length: count }, () => each);
const BROAD = Array.from({ length: 25 }, (_, index) => `wide/${index}.ts`);

/** The VM steps of an exact count, and of the same count row by row: Session 0 is none, and leaves none out. */
function stepsOf(f: Fixture, projectId: string, name: string, enough: number): { kept: number; byRow: number } {
  const steps = (read: () => unknown) => withReadProbe(f.db, read).totals.vmSteps!;
  const exact = pathExact(name)!;
  const project = all<{ n: number }>(f.db, `SELECT walk_seq AS n FROM projects WHERE id = '${projectId}'`)[0]!.n;
  const file = {
    project,
    keyHash: pathHash(projectId, pathKey(exact)),
    tag: spellingTag(pathHash, projectId, exact),
    name,
  };
  return {
    kept: steps(() => entriesOf(preparedOnce(f.db), file, enough)),
    byRow: steps(() => entriesOf(preparedOnce(f.db), file, enough, { besides: 0 })),
  };
}

describe("the entries of a file", () => {
  it.each(["{", "7", "[7]"])(
    "are those of the Session's own list where nobody can read the names a path keeps: %s",
    (text) => {
      const f = fixture();
      const owner = f.project("unread");
      addSessions(f, owner, "spelled", [
        { files: ["src//hot.ts", "src/hot.ts", "./src/hot.ts"] },
        { files: ["src//hot.ts", "src/cold.ts"] },
      ]);
      // Passed over in part, so the totals ask its rows which names they hold.
      f.db.exec(
        "UPDATE sessions SET changed_files_json = '[\"src//hot.ts\",\"src/hot.ts\",7]' WHERE id = 'spelled-00000'",
      );
      settle(f.db, SESSION_PATHS);
      const counted = countedByRow(f.db);
      const totalsNow = () => runReadTransaction(f.db, () => graphFileTotals(f.db, [owner.id]));
      const totals = totalsNow();
      expect([counted.get(owner.id)!.get("src//hot.ts"), totals.unreadable]).toEqual([2, 1]);
      f.db.prepare("UPDATE session_paths SET stored_as = ? WHERE stored_as IS NOT NULL").run(text);
      const entries = new FileEntries(f.db);
      for (const [name, times] of counted.get(owner.id)!)
        expect([name, entries.count(owner.id, name, ALL)]).toEqual([name, times]);
      expect(totalsNow()).toEqual(totals);
    },
  );

  it("equal a count row by row after every step of random histories", { timeout: 600_000 }, () => {
    let compared = 0;
    const counts = runReadHistories({ seed: FIRST_SEED, count: HISTORIES, steps: 60 }, ({ db }) => {
      compared += compare(db, [1, 2, 3, 7, ALL]) + compareWeights(db);
    });
    console.log(JSON.stringify({ histories: HISTORIES, compared, counts }));
    for (const kind of ["void", "restore", "delete session", "imported", "raw files", "raw changes", "raw move"])
      expect(counts[kind], kind).toBeGreaterThan(0);
  });

  it.each([
    { name: "often", odd: 1 },
    // Few enough to be taken off the kept count.
    { name: "seldom", odd: 0.02 },
  ])("equal a count row by row past the search's budget where Sessions $name spell it otherwise", ({ odd }) => {
    const f = fixture();
    const random = mulberry32(6592);
    const owners = [f.project("one"), f.project("two")];
    const pick = <T>(list: readonly T[]): T => list[Math.floor(random() * list.length)]!;
    const spell = (list: readonly string[]) => (random() < odd ? pick(list) : list[0]!);
    const spellings = [
      "src/hot.ts",
      "src/hot.ts",
      "src/hot.ts",
      "src/Hot.ts",
      "SRC/hot.ts",
      "src//hot.ts",
      "./src/hot.ts",
    ];
    const others = ["src/warm.ts", "src/warm.ts", "src/Warm.ts", "src/cold.ts"];
    for (const [index, owner] of owners.entries()) {
      const sessions = Array.from({ length: 2_600 - index * 900 }, (): Listed => {
        const files = [
          spell(spellings),
          ...(random() < 0.6 ? [spell(others)] : []),
          ...(random() < 0.1 ? [spell(spellings)] : []),
        ];
        return {
          files: random() < 0.15 ? [...files, ...BROAD] : files,
          ...(random() < 0.1 ? { renamed: ["src/hot.ts", spell(["src/new.ts", "src/Hot.ts"])] as const } : {}),
          day: 2 + Math.floor(random() * 6),
          voided: random() < 0.1,
        };
      });
      addSessions(f, owner, `mixed${index}`, sessions);
    }
    const counted = countedByRow(f.db).get(owners[0]!.id)!;
    expect(counted.get("src/hot.ts")).toBeGreaterThan(1_000);
    expect(counted.get("src/warm.ts")).toBeGreaterThan(600);
    compare(f.db, [1, 2, 16, 64, 500, 1_001, 1_500, 4_004, ALL]);
    compareWeights(f.db);
  });

  it.runIf(vmStepsAvailable()).each([
    { name: "every Session spells it so", rare: [] },
    {
      name: "some do not",
      rare: [
        { files: ["src/Hot.ts"] },
        { files: ["src//hot.ts"] },
        { files: ["src/hot.ts", ...BROAD] },
        { files: ["src/new.ts"], renamed: ["src/hot.ts", "src/new.ts"] as const },
      ],
    },
  ])("take as many steps for 1,200 as for 200 when $name", ({ rare }) => {
    const [few, many] = [200, 1_200].map((count) => {
      const f = fixture();
      const owner = f.project("sizes");
      addSessions(f, owner, "hot", [...times(count, { files: ["src/hot.ts"] }), ...rare]);
      return stepsOf(f, owner.id, "src/hot.ts", ALL).kept;
    });
    expect(many! - few!).toBeLessThan(10);
    expect(many).toBeLessThan(400);
  });

  it.runIf(vmStepsAvailable()).each([
    { name: "a rename in case only", old: { files: ["src/Hot.ts"] } },
    { name: "a spelling that is not its path", old: { files: ["src//hot.ts"] } },
    { name: "broad changes", old: { files: ["src/hot.ts", ...BROAD] } },
    {
      name: "the other end of renames",
      old: { files: ["src/new.ts"], renamed: ["src/hot.ts", "src/new.ts"] as const },
    },
  ])("cost a count row by row and at most a 32nd of its rows more, after 1,300 of $name", ({ old }) => {
    const f = fixture();
    const owner = f.project("odd");
    addSessions(f, owner, "old", times(1_300, old));
    addSessions(f, owner, "new", times(1_300, { files: ["src/hot.ts"], day: 5 }));
    for (const enough of [2, 16, 64, 1_001, 4_004]) {
      const { kept, byRow } = stepsOf(f, owner.id, "src/hot.ts", enough);
      // At most one row to take off for 32 the count row by row reads, and one to see there are more.
      const odd = Math.floor(Math.min(2_600, enough) / 32) + 1;
      expect(kept, String(enough)).toBeLessThan(byRow + 40 * odd + 200);
    }
    compare(f.db, [16, 1_001, ALL]);
  });
});

describe("a path between a file of many Sessions and one of few", () => {
  it.runIf(vmStepsAvailable()).each([
    { name: "src/hot.ts", ends: "file" },
    { name: "src/hot.ts", ends: "project" },
    // More of another spelling than are taken off the kept count: 32 of its rows tell so, 10 for 200 Sessions.
    { name: "src/hot.ts", ends: "file", old: ["src/Hot.ts"], more: 22 * 30 },
    { name: "src/hot.ts", ends: "project", old: ["src/Hot.ts"], more: 22 * 30 },
    // Renames away from the name, which the kept count leaves out.
    { name: "src/hot.ts", ends: "file", old: ["src/new.ts"], renamed: ["src/hot.ts", "src/new.ts"] as const },
    { name: "src/hot.ts", ends: "project", old: ["src/new.ts"], renamed: ["src/hot.ts", "src/new.ts"] as const },
    // Sessions of many files, which the kept count leaves out.
    { name: "src/hot.ts", ends: "file", old: ["src/hot.ts", ...BROAD] },
    { name: "src/hot.ts", ends: "project", old: ["src/hot.ts", ...BROAD] },
    // Its key is another text, so its Sessions are counted row by row.
    { name: "README.md", ends: "file" },
    { name: "README.md", ends: "project" },
  ])(
    "takes as many steps for 1,200 Sessions of $name as for 200, to a $ends",
    ({ name, ends, old, renamed, more = 0 }) => {
      const steps = [200, 1_200].map((count) => {
        const f = fixture();
        const [owner, other] = [f.project("sizes"), f.project("other")];
        const before = old === undefined ? [] : times(count / 2, { files: old, ...(renamed && { renamed }) });
        const both = { files: [name, "src/rare.ts"], day: 5 };
        addSessions(f, owner, "hot", [...before, ...times(count, { files: [name], day: 3 }), both]);
        const to = ends === "file" ? `file:${owner.id}:src/rare.ts` : `project:${other.id}`;
        const from = `file:${owner.id}:${name}`;
        return [
          { from, to },
          { from: to, to: from },
        ].map((query) => {
          const { value, totals } = withReadProbe(f.db, () => f.store.getGraphPath(query));
          expect(value).toMatchObject({ found: ends === "file", completeness: { state: "complete" } });
          return totals.vmSteps!;
        });
      });
      for (const [few, many] of [0, 1].map((way) => steps.map((each) => each[way]!)))
        expect(many! - few!).toBeLessThan(10 + more);
    },
  );

  const isUpper = { files: ["README.md"] };
  const renamedAway = { files: ["src/new.ts"], renamed: ["src/hot.ts", "src/new.ts"] as const };
  it.runIf(vmStepsAvailable()).each([
    { name: "their own key", asked: "src/hot.ts", renamed: ["src/hot.ts", "src/new.ts"] as const },
    { name: "another text than their key", asked: "README.md", renamed: ["README.md", "src/new.ts"] as const },
    { name: "a longer way to write their key", asked: "./src/hot.ts", renamed: ["src/hot.ts", "src/new.ts"] as const },
  ])("takes as many steps after 2,400 renames away as after 1,200, to a small project, for $name", (names) => {
    const [few, more] = [1_200, 2_400].map((count) => {
      const f = fixture();
      const [owner, other] = [f.project("sizes"), f.project("other")];
      addSessions(f, owner, "before", times(count, { files: ["src/new.ts"], renamed: names.renamed }));
      addSessions(f, owner, "now", times(5, { files: [names.asked], day: 5 }));
      addSessions(f, other, "few", times(19, { files: [] }));
      const [from, to] = [`file:${owner.id}:${names.asked}`, `project:${other.id}`];
      return [
        { from, to },
        { from: to, to: from },
      ].map((query) => {
        const { value, totals } = withReadProbe(f.db, () => f.store.getGraphPath(query));
        // Two projects nothing links: the small one is read whole, which proves it.
        expect(value).toMatchObject({ found: false, completeness: { state: "complete" } });
        return totals.vmSteps!;
      });
    });
    for (const way of [0, 1]) expect(Math.abs(more![way]! - few![way]!)).toBeLessThan(10);
  });

  it.runIf(vmStepsAvailable()).each([
    { name: "two names that are not their keys", many: [isUpper, { files: ["CHANGELOG.md"] }], ends: "CHANGELOG.md" },
    { name: "a name that is not its key and one that is", many: [isUpper, { files: ["src/b.ts"] }], ends: "src/b.ts" },
    { name: "a name that is not its key and its project", many: [isUpper], ends: "project" },
    {
      name: "a name most Sessions renamed away and its project",
      many: [renamedAway],
      from: "src/hot.ts",
      ends: "project",
    },
    { name: "a name in broad changes and its project", many: [{ files: ["README.md", ...BROAD] }], ends: "project" },
  ])("takes as many steps for 2,400 Sessions as for 1,200, between $name", ({ many, from = "README.md", ends }) => {
    const [few, more] = [1_200, 2_400].map((count) => {
      const f = fixture();
      const owner = f.project("sizes");
      for (const [index, listed] of many.entries()) addSessions(f, owner, `many${index}`, times(count, listed));
      addSessions(f, owner, "now", times(5, { files: [from], day: 5 }));
      const query = {
        from: `file:${owner.id}:${from}`,
        to: ends === "project" ? `project:${owner.id}` : `file:${owner.id}:${ends}`,
      };
      return withReadProbe(f.db, () => f.store.getGraphPath(query)).totals;
    });
    expect(Math.abs(more!.vmSteps! - few!.vmSteps!)).toBeLessThan(10);
    const numbers = [...more!.bySql].filter(([sql]) => sql.includes("given_project.walk_seq"));
    expect(numbers.map(([, { executions }]) => executions)).toEqual([1]);
  });

  it("is read from the end fewer Sessions list, though neither fits the budget and neither name is its key", () => {
    const f = fixture();
    const owner = f.project("both-large");
    // Newest first, only the smaller file reaches the shared Sessions within the budget.
    addSessions(f, owner, "large", times(1_300, { files: ["README.md"], day: 6 }));
    addSessions(f, owner, "shared", times(100, { files: ["README.md", "CHANGELOG.md"], day: 4 }));
    addSessions(f, owner, "small", times(1_050, { files: ["CHANGELOG.md"], day: 3 }));
    const [from, to] = [`file:${owner.id}:README.md`, `file:${owner.id}:CHANGELOG.md`];
    for (const ends of [
      { from, to },
      { from: to, to: from },
    ])
      expect(f.store.getGraphPath({ ...ends, includeDerived: true })).toMatchObject({ found: true, steps: [{}] });
  });

  it("is read from the other end when that is the smaller, however many renames hide the Sessions of the file", () => {
    const f = fixture();
    const [owner, other] = [f.project("renamed"), f.project("other")];
    // The renames are the newest of its rows, the 60 broad changes that list it the oldest.
    addSessions(f, owner, "renamed", times(1_100, { ...renamedAway, day: 6 }));
    addSessions(f, owner, "broad", times(60, { files: ["src/hot.ts", ...BROAD] }));
    addSessions(f, other, "few", times(19, { files: [] }));
    const query = { from: `file:${owner.id}:src/hot.ts`, to: `project:${other.id}` };
    expect(f.store.getGraphPath(query)).toMatchObject({ found: false, completeness: { state: "complete" } });
  });
});
