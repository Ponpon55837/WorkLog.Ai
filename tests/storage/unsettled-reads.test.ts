// Reads that ask the whole of a cell only of the Sessions an index passed over or is behind on: each must answer as one
// that asks it of every Session, whatever the texts are and wherever the index stands.
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import { decode } from "../../packages/core/src/index.js";
import { CELLS } from "../../packages/storage/src/stored-cells.js";
import { resetProjection } from "../../packages/storage/src/projector/projector.js";
import { SESSION_PATHS } from "../../packages/storage/src/projector/session-paths.js";
import { SESSION_TEXT } from "../../packages/storage/src/projector/session-text.js";
import {
  rowNotInProgressSql,
  rowVerificationSql,
  sessionNotInProgressSql,
} from "../../packages/storage/src/query/session-index-sql.js";
import { vmStepsAvailable, withReadProbe } from "../../packages/storage/src/query/read-probe.js";
import { countUnreadable, sumOfSessions } from "../../packages/storage/src/report-period-reads.js";
import { FILES_UNREADABLE_SQL } from "../../packages/storage/src/report-service.js";
import { receiptRevisionAssignment } from "../../packages/storage/src/session-receipt.js";
import { runImmediateTransaction, runReadTransaction } from "../../packages/storage/src/sqlite-transaction.js";
import { buildProjections } from "../helpers/build-projections.js";
import { DAMAGED_TEXTS } from "../helpers/damaged-texts.js";
import { fixture } from "../helpers/repro-fixture.js";

const VERIFICATIONS = [
  ...DAMAGED_TEXTS,
  ...["passed", "failed", "in_progress", "not_run", "other"].flatMap((status) => [
    JSON.stringify({ status, gaps: [] }),
    JSON.stringify({ status, gaps: ["a gap"] }),
    JSON.stringify({ status, gaps: "none" }),
    JSON.stringify({ status, gaps: [7] }),
    JSON.stringify({ status, summary: 7, gaps: [] }),
    `${JSON.stringify({ status, gaps: [] })}\u0000`,
    JSON.stringify({ status, gaps: [...Array.from({ length: 9 }, () => "a gap"), 7] }),
  ]),
];

const day = (n: number) => `2026-01-${String(n).padStart(2, "0")}`;

/** `n` below `bound`, the same each run. */
function numbers(seed: number): (bound: number) => number {
  let state = seed;
  return (bound) => (state = (state * 48_271) % 2_147_483_647) % bound;
}

describe("a statement that has the row", () => {
  it("finds the same Sessions not in progress as one that reads through the index", () => {
    const db = new DatabaseSync(":memory:");
    db.exec("CREATE TABLE sessions (verification_json TEXT)");
    const add = db.prepare("INSERT INTO sessions VALUES (?)");
    for (const text of VERIFICATIONS) add.run(text);
    const rows = db
      .prepare(
        `SELECT verification_json AS text, ${rowNotInProgressSql("")} AS here, ${sessionNotInProgressSql("")} AS through
         FROM sessions`,
      )
      .all() as Array<{ text: string | null; here: number; through: number }>;
    for (const { text, here, through } of rows) expect([text, here]).toEqual([text, through]);
    // A Session nobody can tell of is not hidden as one in progress.
    expect(rows.filter(({ here }) => here === 0).map(({ text }) => text)).toEqual([
      JSON.stringify({ status: "in_progress", gaps: [] }),
      JSON.stringify({ status: "in_progress", gaps: ["a gap"] }),
    ]);
    db.close();
  });
});

describe("the count of a report's unreadable cells", () => {
  const COUNTS = [FILES_UNREADABLE_SQL, `(${rowVerificationSql("s.verification_json")} = 'unreadable')`];
  it("is that of every Session of the period, settled, behind, rebuilt, paused and voided", () => {
    const { store, db, project, finalize } = fixture();
    const owners = [project("one"), project("two"), project("three")];
    const ids = owners.flatMap((owner, at) =>
      Array.from({ length: 20 }, (_, n) =>
        finalize(owner, `s${at}-${n}`, { completedAt: `${day((n % 27) + 1)}T10:00:00.000Z`, files: [`src/${n}.ts`] }),
      ),
    );
    store.updateProject(owners[2]!.id, { status: "paused" });
    const below = numbers(7);
    const pick = <T>(values: readonly T[]): T => values[below(values.length)]!;
    const damage = (column: string, texts: readonly (string | null)[]) =>
      db.prepare(`UPDATE sessions SET ${column} = ? WHERE id = ?`).run(pick(texts), pick(ids));
    const files = DAMAGED_TEXTS.filter((text) => text !== null);
    let found = 0;
    const check = (label: string) => {
      for (const projectId of [undefined, ...owners.map(({ id }) => id)])
        for (const [from, to] of [
          [1, 31],
          [5, 12],
        ] as const)
          for (const sql of COUNTS) {
            const scope = { range: { start: day(from), end: day(to) }, projectId } as unknown as Parameters<
              typeof countUnreadable
            >[1];
            const [few, every] = runReadTransaction(db, () => [
              countUnreadable(db, scope, sql),
              sumOfSessions(db, scope, sql),
            ]);
            expect(few, `${label} ${projectId} ${from}`).toBe(every);
            found += few;
          }
    };
    buildProjections(store);
    check("no damage");
    expect(found).toBe(0);
    for (let round = 0; round < 12; round += 1) {
      for (let n = 0; n < 5; n += 1) {
        damage("verification_json", VERIFICATIONS);
        damage("changed_files_json", files);
      }
      if (round % 4 === 3) db.prepare("UPDATE sessions SET voided_at = updated_at WHERE id = ?").run(pick(ids));
      check(`round ${round}, behind`);
      if (round === 6) {
        runImmediateTransaction(db, () => resetProjection(db, SESSION_PATHS));
        check("no index");
      }
      buildProjections(store);
      check(`round ${round}, settled`);
    }
    expect(found).toBeGreaterThan(100);
  });

  it("reads no Session where the index passed over none", () => {
    const { store, db, project, finalize } = fixture();
    const owner = project("one");
    finalize(owner, "a", { completedAt: `${day(3)}T10:00:00.000Z`, files: ["src/a.ts"] });
    buildProjections(store);
    const scope = { range: { start: day(1), end: day(31) } } as unknown as Parameters<typeof countUnreadable>[1];
    const { totals } = withReadProbe(db, () =>
      runReadTransaction(db, () => countUnreadable(db, scope, FILES_UNREADABLE_SQL)),
    );
    expect([...totals.bySql.keys()].filter((sql) => /\bsessions\b/.test(sql))).toEqual([]);
  });
});

describe("the Sessions a list by verification cannot place", () => {
  it("are as many where the index tells which as where every Session is read", () => {
    const { store, db, project, finalize } = fixture();
    const owners = [project("one"), project("two")];
    const ids = owners.flatMap((owner, at) =>
      Array.from({ length: 15 }, (_, n) =>
        finalize(owner, `s${at}-${n}`, { completedAt: `${day(n + 1)}T10:00:00.000Z`, files: ["src/a.ts"] }),
      ),
    );
    const below = numbers(13);
    const lists = [undefined, ...owners.map(({ id }) => id)].flatMap((projectId) =>
      [{ verification: "passed" }, { inProgress: "only" }, { verification: "failed", agentClients: ["codex"] }].map(
        (filter) => ({ ...filter, ...(projectId ? { projectId } : { trackedOnly: true }) }),
      ),
    );
    const unplaced = () =>
      lists.map((filter) => {
        const result = store.listSessionsPage({ ...filter, page: 1, pageSize: 5 } as never);
        if (result.outcome !== "sessions") throw new Error(result.outcome);
        return result.unreadableSessions?.verification ?? 0;
      });
    let found = 0;
    for (let round = 0; round < 12; round += 1) {
      for (let n = 0; n < 4; n += 1)
        db.prepare("UPDATE sessions SET verification_json = ? WHERE id = ?").run(
          VERIFICATIONS[below(VERIFICATIONS.length)]!,
          ids[below(ids.length)]!,
        );
      if (round === 5) store.updateProject(owners[1]!.id, { status: "paused" });
      const behind = unplaced();
      buildProjections(store);
      const settled = unplaced();
      runImmediateTransaction(db, () => resetProjection(db, SESSION_PATHS));
      const untold = unplaced();
      expect([behind, settled], `round ${round}`).toEqual([untold, untold]);
      found += settled.reduce((sum, count) => sum + count, 0);
      buildProjections(store);
    }
    expect(found).toBeGreaterThan(50);
  });
});

describe("the Sessions whose text a search could not read", () => {
  it("are counted from those the index passed over, however many others there are", () => {
    const { store, db, project, finalize } = fixture();
    const owner = project("one");
    const add = (from: number, to: number) => {
      for (let n = from; n < to; n += 1)
        finalize(owner, `s${n}`, { completedAt: `${day((n % 27) + 1)}T10:00:00.000Z`, files: [`src/${n}.ts`] });
      buildProjections(store);
    };
    const list = () =>
      withReadProbe(db, () => store.listSessionsPage({ projectId: owner.id, query: "quokka", page: 1, pageSize: 5 }));
    add(0, 20);
    db.exec(
      "UPDATE sessions SET work_summary_json = '{\"outcomes\":[\"quokka' WHERE title IN ('Session s1', 'Session s2')",
    );
    buildProjections(store);
    const few = list();
    expect(few.value).toMatchObject({ items: [], unreadableSessions: { searchedText: 2 } });
    add(20, 80);
    const many = list();
    expect(many.value).toEqual(few.value);
    // Rows read and dropped are in the steps alone, which older Node has not.
    if (vmStepsAvailable()) expect(many.totals.vmSteps).toBeLessThan(few.totals.vmSteps! * 1.1);
  });

  it("are those the Session itself marks: one entry nobody can read hides a word as the whole list does", () => {
    const { store, db, project, finalize } = fixture();
    const owner = project("one");
    finalize(owner, "a", { completedAt: `${day(3)}T10:00:00.000Z`, files: ["src/a.ts"] });
    db.exec(`UPDATE sessions SET changed_files_json = '["src/a.ts", 7]'`);
    const list = (query: string) => store.listSessionsPage({ projectId: owner.id, query, page: 1, pageSize: 5 });
    const check = () => {
      expect(list("quokka")).toMatchObject({ items: [], unreadableSessions: { searchedText: 1 } });
      const [found] = list("src/a.ts").items;
      expect(found).toMatchObject({ title: "Session a", unreadable: ["changedFiles"] });
      expect(list("src/a.ts").unreadableSessions).toBeUndefined();
    };
    check();
    buildProjections(store);
    check();
  });
});

it("a receipt counts as changed where nobody can read which files the Session had", () => {
  const { db, project, finalize } = fixture();
  const id = finalize(project("one"), "a", { completedAt: `${day(3)}T10:00:00.000Z`, files: ["src/a.ts", "src/b.ts"] });
  const moves = (before: string, after: string) => {
    db.prepare("UPDATE sessions SET changed_files_json = ?, receipt_revision = 0 WHERE id = ?").run(before, id);
    const assignment = receiptRevisionAssignment("1", "completed_at", {
      json: "?",
      confirmed: "changed_files_confirmed",
    });
    db.prepare(`UPDATE sessions SET ${assignment} WHERE id = ?`).run(after, id);
    return db.prepare("SELECT receipt_revision <> 0 AS moved FROM sessions WHERE id = ?").get(id)!.moved === 1;
  };
  const files = '["src/a.ts","src/b.ts"]';
  expect(moves(files, '["src/b.ts","src/a.ts"]')).toBe(false);
  expect(moves(files, '["src/a.ts"]')).toBe(true);
  for (const text of ['["src/a.ts"', '["src/a.ts","src/b.ts",7]'])
    expect([text, moves(text, files)]).toEqual([text, true]);
  expect(moves('["src/a.ts"', '["src/b.ts"')).toBe(true);
});

describe("the totals of a file's history", () => {
  it("are the same where the indexes tell whose cells to read whole as where they tell nothing", () => {
    const { store, db, project, finalize } = fixture();
    const owner = project("one");
    const ids = Array.from({ length: 30 }, (_, n) =>
      finalize(owner, `s${n}`, {
        completedAt: `2026-01-02T10:${String(n).padStart(2, "0")}:00.000Z`,
        files: ["src/a.ts"],
      }),
    );
    const summaries = [
      ...DAMAGED_TEXTS.filter((text) => text !== null),
      ...['"one"', "[7]", '["one"]', "[]"].flatMap((decisions) => [
        `{"decisions":${decisions}}`,
        `{"decisions":${decisions},"scope":7}`,
        `{"decisions":${decisions}}\u0000`,
      ]),
    ];
    const below = numbers(11);
    const totals = () => {
      const result = store.getFileHistory({ projectRoot: owner.root, paths: ["src/a.ts"] });
      if (result.outcome !== "file_history") throw new Error(result.outcome);
      return result.files[0]!.totals;
    };
    buildProjections(store);
    let unread = 0;
    for (let round = 0; round < 12; round += 1) {
      for (let n = 0; n < 4; n += 1) {
        db.prepare("UPDATE sessions SET work_summary_json = ? WHERE id = ?").run(
          summaries[below(summaries.length)]!,
          ids[below(ids.length)]!,
        );
        db.prepare("UPDATE sessions SET verification_json = ? WHERE id = ?").run(
          VERIFICATIONS[below(VERIFICATIONS.length)]!,
          ids[below(ids.length)]!,
        );
      }
      const behind = totals();
      buildProjections(store);
      const settled = totals();
      runImmediateTransaction(db, () => resetProjection(db, SESSION_TEXT));
      const untold = totals();
      expect([behind, settled], `round ${round}`).toEqual([untold, untold]);
      const read = (
        db.prepare("SELECT work_summary_json AS text FROM sessions").all() as Array<{ text: string | null }>
      ).map(({ text }) => decode(CELLS.sessions.work_summary_json, text));
      const truth = read.filter(({ kind }) => kind === "unreadable").length;
      expect(settled.unreadableSessions?.workSummary ?? 0, `round ${round}`).toBe(truth);
      const deciding = read.filter((cell) => cell.kind === "value" && (cell.value.decisions ?? []).length > 0);
      expect(settled.withDecisions, `round ${round}`).toBe(deciding.length);
      unread += truth;
      buildProjections(store);
    }
    expect(unread).toBeGreaterThan(20);
  });
});
