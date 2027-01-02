// The file history read over the path tables (#659): what each state of the tables may answer, which path an input means,
// what a cursor belongs to, and what a read costs.
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import {
  MAX_CHANGED_PATH_LENGTH,
  type Completeness,
  type FileHistoryPageResult,
  type FileHistoryQuery,
  type FileHistoryResult,
  type ProjectDataExport,
} from "../../packages/core/src/index.js";
import { resetProjection } from "../../packages/storage/src/projector/projector.js";
import { SESSION_PATHS } from "../../packages/storage/src/projector/session-paths.js";
import { SESSION_TEXT } from "../../packages/storage/src/projector/session-text.js";
import { vmStepsAvailable, withReadProbe } from "../../packages/storage/src/query/read-probe.js";
import { runImmediateTransaction } from "../../packages/storage/src/sqlite-transaction.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { LATEST_SCHEMA_VERSION } from "../../packages/storage/src/schema-migrations.js";
import { buildProjections } from "../helpers/build-projections.js";
import { world, type World } from "../helpers/file-history-world.js";
import { all, run } from "../helpers/projector-toy.js";
import { settle } from "../helpers/session-paths-world.js";
import { everyProject } from "../helpers/every-project.js";

const worlds: World[] = [];
afterEach(() => {
  for (const each of worlds.splice(0)) each.close();
});

function setup() {
  const w = world();
  worlds.push(w);
  const p = w.addProject("p1");
  let serial = 0;
  const finalize = (
    files: string[],
    more: { at?: number; status?: "passed" | "failed" | "not_run"; project?: typeof p; from?: string } = {},
  ): string => {
    serial += 1;
    const result = w.store.finalizeSession({
      projectRoot: (more.project ?? p).root,
      idempotencyKey: `s${serial}`,
      title: `Session ${serial}`,
      summary: "Synthetic.",
      completedAt: new Date(Date.UTC(2026, 0, more.at ?? serial, 12)).toISOString(),
      changedFiles: files,
      changedFileChanges:
        more.from === undefined ? [] : [{ path: files[0]!, previousPath: more.from, status: "renamed" as const }],
      verification: { status: more.status ?? "passed" },
    });
    if (result.outcome !== "finalized") throw new Error("Expected finalize");
    return result.session.id;
  };
  const read = (paths: string[], extra: Partial<FileHistoryQuery> = {}): FileHistoryResult => {
    const result = w.read({ projectRoot: p.root, paths, ...extra });
    if (result.outcome !== "file_history") throw new Error(`Expected file_history, got ${result.outcome}`);
    return result;
  };
  const page = (paths: string[], cursor: string, extra: Partial<FileHistoryQuery> = {}): FileHistoryPageResult => {
    const result = w.read({ projectRoot: p.root, paths, cursor, ...extra });
    if (result.outcome !== "file_history_page") throw new Error(`Expected file_history_page, got ${result.outcome}`);
    return result;
  };
  const void_ = (id: string) => w.store.setSessionVoid({ sessionId: id, voided: true, reason: "x" });
  return { w, p, finalize, read, page, void: void_ };
}

const ids = (file: FileHistoryResult["files"][number] | undefined) => file!.recent.items.map((item) => item.id);
const cursorOf = (completeness: Completeness): string => {
  if (completeness.state === "complete" || !("nextCursor" in completeness)) throw new Error("Expected a cursor");
  return completeness.nextCursor!;
};
const pending = (reason: string) => ({ state: "pending", projection: "session_paths", reason });

/** The statements `run` prepares that read a path table. */
function pathStatements(db: DatabaseSync, run_: () => unknown): string[] {
  const own = db.prepare.bind(db);
  const seen: string[] = [];
  db.prepare = ((sql: string) => {
    if (/\bsession_paths\b|\bpath_stats\b/.test(sql)) seen.push(sql);
    return own(sql);
  }) as DatabaseSync["prepare"];
  try {
    run_();
  } finally {
    delete (db as { prepare?: unknown }).prepare;
  }
  return seen;
}

describe("file history over the path tables: what each state may answer", () => {
  const unreadable: Array<[string, (db: DatabaseSync) => void, string]> = [
    ["no state row", (db) => run(db, "DELETE FROM projection_state"), "rebuilding"],
    ["a lower stored version", (db) => run(db, "UPDATE projection_state SET version = version - 1"), "rebuilding"],
    ["a higher stored version", (db) => run(db, "UPDATE projection_state SET version = version + 1"), "newer_version"],
    [
      "a build under way",
      (db) => run(db, "INSERT INTO projection_walks VALUES ('session_paths', '', '', NULL)"),
      "rebuilding",
    ],
  ];
  it.each(unreadable)("state: %s runs no statement on the path tables", (_name, make, reason) => {
    const t = setup();
    t.finalize(["a.ts"]);
    t.finalize(["a.ts"]);
    t.w.settle();
    const cursor = cursorOf(t.read(["a.ts"], { limit: 1 }).files[0]!.recent.completeness);
    make(t.w.db);
    let first: FileHistoryResult | undefined;
    let next: FileHistoryPageResult | undefined;
    const seen = pathStatements(t.w.db, () => {
      first = t.read(["a.ts"]);
      next = t.page(["a.ts"], cursor);
    });
    expect(seen).toEqual([]);
    expect(first).toMatchObject({ files: [], completeness: pending(reason) });
    expect(next).toMatchObject({ items: [], completeness: { ...pending(reason), nextCursor: cursor } });
    expect(t.w.read({ projectRoot: t.p.root, paths: ["a.ts"], cursor: "bad" })).toMatchObject({
      outcome: "invalid_cursor",
    });
  });

  it("state: behind lists no voided Session and says pending, with the cursor it still has", () => {
    const t = setup();
    const older = t.finalize(["a.ts"]);
    const newer = t.finalize(["a.ts"]);
    t.finalize(["a.ts"]);
    t.w.settle();
    t.void(newer);
    const file = t.read(["a.ts"], { limit: 2 }).files[0]!;
    expect(ids(file)).not.toContain(newer);
    expect(file.recent.completeness).toMatchObject({ ...pending("behind"), nextCursor: expect.any(String) });
    expect(t.page(["a.ts"], cursorOf(file.recent.completeness), { limit: 2 }).items.map((each) => each.id)).toEqual([
      older,
    ]);
    expect(t.read(["a.ts"]).completeness).toEqual(pending("behind"));
  });

  it("state: a skipped Session of this project or of none says pending, one of another project does not", () => {
    const t = setup();
    const other = t.w.addProject("other");
    t.finalize(["a.ts"]);
    const bad = t.finalize(["a.ts"], { project: other });
    run(t.w.db, "UPDATE sessions SET changed_files_json = '[' WHERE id = ?", bad);
    t.w.settle();
    expect(t.read(["a.ts"]).completeness).toEqual({ state: "complete" });
    run(t.w.db, "UPDATE projection_skips SET project_id = NULL");
    expect(t.read(["a.ts"]).completeness).toEqual(pending("skipped"));
    run(t.w.db, "UPDATE projection_skips SET project_id = ?", t.p.id);
    expect(t.read(["a.ts"])).toMatchObject({ completeness: pending("skipped"), files: [{ totals: { sessions: 1 } }] });
  });
});

describe("file history over the path tables: the one try to catch up", () => {
  const store = () => {
    const t = setup();
    const read = () => t.w.store.getFileHistory({ projectRoot: t.p.root, paths: ["a.ts"] }) as FileHistoryResult;
    return { ...t, read };
  };

  it("catch-up: a read right after a write is complete", () => {
    const t = store();
    t.finalize(["a.ts"]);
    expect(t.read()).toMatchObject({ completeness: { state: "complete" }, files: [{ totals: { sessions: 1 } }] });
  });

  it("catch-up: never waits for another writer, and says behind", () => {
    const t = store();
    t.finalize(["a.ts"]);
    const other = new DatabaseSync((t.w.db.prepare("PRAGMA database_list").get() as { file: string }).file);
    other.exec("BEGIN IMMEDIATE");
    try {
      const started = performance.now();
      expect(t.read()).toMatchObject({ completeness: pending("behind") });
      expect(performance.now() - started).toBeLessThan(2_000);
    } finally {
      other.exec("ROLLBACK");
      other.close();
    }
  });

  it("catch-up: inside a transaction it throws, where no snapshot could show what it did", () => {
    const t = store();
    t.finalize(["a.ts"]);
    t.w.db.exec("BEGIN");
    try {
      expect(t.read).toThrow("A projection is caught up before the transaction that reads it.");
    } finally {
      t.w.db.exec("ROLLBACK");
    }
  });

  it("catch-up: a read-only store writes nothing and says behind", () => {
    const t = store();
    const file = (t.w.db.prepare("PRAGMA database_list").get() as { file: string }).file;
    t.finalize(["a.ts"]);
    const reader = new WorkIntelligenceStore(file, { mode: "read-only", expectedSchemaVersion: LATEST_SCHEMA_VERSION });
    try {
      const read = reader.getFileHistory({ projectRoot: t.p.root, paths: ["a.ts"] });
      expect(read).toMatchObject({ completeness: pending("behind") });
    } finally {
      reader.close();
    }
  });

  it("catch-up: does not begin a build", () => {
    const t = store();
    t.finalize(["a.ts"]);
    runImmediateTransaction(t.w.db, () => resetProjection(t.w.db, SESSION_PATHS));
    expect(t.read().completeness).toEqual(pending("rebuilding"));
    expect(all(t.w.db, "SELECT * FROM projection_state")).toEqual([]);
  });
});

describe("file history over the path tables: which path an input means", () => {
  it("candidates: the path as written first, then without its line or project name", () => {
    const t = setup();
    const literal = t.finalize(["a.ts:12"]);
    const plain = t.finalize(["a.ts"]);
    const b = t.finalize(["b.ts"]);
    t.w.settle();
    const answer = (path: string, extra: Partial<FileHistoryQuery> = {}) => t.read([path], extra).files[0]!;
    expect(ids(answer("a.ts:12"))).toEqual([literal]);
    expect(answer("a.ts:12").resolved).toBeUndefined();
    expect(ids(answer("a.ts:13"))).toEqual([plain]);
    expect(answer("a.ts:13").resolved).toBe("a.ts");
    expect(ids(answer("b.ts#L4"))).toEqual([b]);
    expect(ids(answer("p1/b.ts:3"))).toEqual([b]);
    expect(ids(answer(" b.ts "))).toEqual([b]);
    expect(answer("B.ts")).toMatchObject({ path: "B.ts", totals: { sessions: 1 } });
    expect(answer("B.ts").resolved).toBeUndefined();
    expect(ids(answer("b.ts:12", { match: "exact" }))).toEqual([]);
    expect(ids(answer("B.ts", { match: "exact" }))).toEqual([]);
    expect(ids(answer(`${t.p.root}/b.ts`))).toEqual([b]);
  });

  it("candidates: a line suffix is dropped whole and never takes a folder with it", () => {
    const { w, p, finalize, read } = setup();
    const plain = finalize(["a"]);
    const nested = finalize(["a#l1/b.ts"]);
    const line = finalize(["src/c.ts"]);
    w.settle();
    expect(ids(read(["a#l1/b.ts:3"]).files[0])).toEqual([nested]);
    expect(ids(read(["a#L1-L4"]).files[0])).toEqual([plain]);
    expect(ids(read(["src/c.ts:12:3"]).files[0])).toEqual([line]);
    expect(ids(read([`${p.name.toUpperCase()}/src/c.ts`]).files[0])).toEqual([line]);
  });

  it("budget: what is dropped is counted, a shortened page goes on, and the mark itself is within the budget", () => {
    const { w, p, read, page } = setup();
    const name = `src/${'"'.repeat(480)}.ts`;
    const written = Array.from({ length: 14 }, (_, index) => {
      const result = w.store.finalizeSession({
        projectRoot: p.root,
        idempotencyKey: `b${index}`,
        title: '"\\'.repeat(50) + index,
        summary: "Synthetic.",
        completedAt: new Date(Date.UTC(2026, 0, index + 1)).toISOString(),
        changedFiles: [name],
        changedFileChanges: [{ path: name, previousPath: `old/${'"'.repeat(55)}${index}`, status: "renamed" }],
        verification: { status: "failed" },
      });
      if (result.outcome !== "finalized") throw new Error("Expected finalize");
      return result.session.id;
    }).reverse();
    w.settle();
    const first = read([name], { limit: 10 });
    const file = first.files[0]!;
    expect(first.budgetTrimmed).toBe(true);
    expect(JSON.stringify(first).length).toBeLessThanOrEqual(4_000);
    expect(file.recent.items.length).toBeLessThan(10);
    expect(file.omitted).toEqual({
      older: 14 - file.recent.items.length,
      attention: 14 - file.recent.items.length - file.attention.length,
    });
    const seen = ids(file);
    let completeness = file.recent.completeness;
    let shortened = 0;
    while (completeness.state !== "complete") {
      const next = page([name], cursorOf(completeness), { limit: 10 });
      if (next.budgetTrimmed && next.items.length < 10) shortened += 1;
      seen.push(...next.items.map((item) => item.id));
      completeness = next.completeness;
    }
    expect(shortened).toBeGreaterThan(0);
    expect(seen).toEqual(written);
  });

  it("totals: the first and last dates are in order, and 20 files are no broad change yet", () => {
    const { w, finalize, read } = setup();
    const files = (count: number) => ["src/a.ts", ...Array.from({ length: count - 1 }, (_, n) => `src/f${n}.ts`)];
    finalize(files(20), { at: 1 });
    finalize(files(21), { at: 5 });
    w.settle();
    expect(read(["src/a.ts"]).files[0]!.totals).toMatchObject({
      firstAt: "2026-01-01T12:00:00.000Z",
      lastAt: "2026-01-05T12:00:00.000Z",
      broadChanges: 1,
    });
  });

  it("candidates: an empty input or the root itself names no file, and one path is answered once", () => {
    const t = setup();
    t.finalize(["a.ts"]);
    t.w.settle();
    for (const path of ["   ", "./", t.p.root]) {
      expect(t.w.read({ projectRoot: t.p.root, paths: [path] })).toMatchObject({ outcome: "not_a_file" });
    }
    expect(t.read(["a.ts", "A.ts", "a.ts:3"]).files).toHaveLength(1);
    expect(t.read(["a.ts", "A.ts"], { match: "exact" }).files).toHaveLength(2);
  });

  it("candidates: a stored name that ends in a line, asked with the project's name", () => {
    const t = setup();
    const id = t.finalize(["notes:12"]);
    t.w.settle();
    expect(ids(t.read(["p1/notes:12"]).files[0])).toEqual([id]);
  });

  it("knowledge: appliesTo is still matched by the normalized key, not by the path that was answered", () => {
    const t = setup();
    const rule = (key: string, appliesTo: string) =>
      t.w.store.recordKnowledge(
        {
          projectRoot: t.p.root,
          idempotencyKey: key,
          kind: "gotcha",
          title: key,
          body: "A rule.",
          appliesTo: [appliesTo],
        },
        "agent",
      );
    rule("decomposed", "src/cafe\u0301.ts");
    rule("plain", "src/a.ts");
    t.w.settle();
    const titles = (path: string) => t.read([path]).knowledge.map((each) => each.title);
    expect(titles("src/cafe\u0301.ts")).toEqual(["decomposed"]);
    expect(titles("src/a.ts:12")).toEqual(["plain"]);
  });

  it("cursor: the path it was made for goes on, whatever appears or leaves between the pages", () => {
    const t = setup();
    const made = [1, 2, 3].map(() => t.finalize(["a.ts"]));
    t.w.settle();
    const first = t.read(["a.ts:12"], { limit: 1 }).files[0]!;
    const literal = t.finalize(["a.ts:12"]);
    t.w.settle();
    const next = t.page(["a.ts:12"], cursorOf(first.recent.completeness), { limit: 1 });
    expect([next.resolved, next.items.map((each) => each.id)]).toEqual(["a.ts", [made[1]]]);
    // And the other way round: the literal rows a list was opened on leave.
    const two = t.finalize(["a.ts:12"], { at: 1 });
    t.w.settle();
    const opened = t.read(["a.ts:12"], { limit: 1 }).files[0]!;
    t.void(literal);
    t.void(two);
    t.w.settle();
    expect(t.page(["a.ts:12"], cursorOf(opened.recent.completeness), { limit: 1 })).toMatchObject({
      items: [],
      completeness: { state: "complete" },
    });
  });

  it("cursor: belongs to its mode, path and project, and a version 1 cursor to none", () => {
    const t = setup();
    const other = t.w.addProject("other");
    for (const project of [t.p, other]) for (let i = 0; i < 3; i += 1) t.finalize(["a.ts", "b.ts"], { project });
    t.w.settle();
    const cursor = cursorOf(t.read(["a.ts"], { limit: 1 }).files[0]!.recent.completeness);
    const answer = (projectRoot: string, path: string, match: "key" | "exact", value = cursor) =>
      t.w.read({ projectRoot, paths: [path], match, limit: 1, cursor: value });
    expect(answer(t.p.root, "a.ts", "key").outcome).toBe("file_history_page");
    expect(answer(t.p.root, "a.ts", "exact").outcome).toBe("invalid_cursor");
    expect(answer(t.p.root, "b.ts", "key").outcome).toBe("invalid_cursor");
    expect(answer(other.root, "a.ts", "key").outcome).toBe("invalid_cursor");
    // The same position as version 1 wrote it.
    const payload = JSON.parse(Buffer.from(cursor, "base64url").toString()) as unknown[];
    payload[2] = 1;
    const old = Buffer.from(JSON.stringify(payload)).toString("base64url");
    expect(answer(t.p.root, "a.ts", "key", old)).toEqual({ outcome: "invalid_cursor", reason: "other_version" });
  });

  it("cursor: one taken before a rebuild goes on after it", () => {
    const t = setup();
    const made = [1, 2].map(() => t.finalize(["a.ts"]));
    t.w.settle();
    const cursor = cursorOf(t.read(["a.ts"], { limit: 1 }).files[0]!.recent.completeness);
    runImmediateTransaction(t.w.db, () => resetProjection(t.w.db, SESSION_PATHS));
    const during = t.page(["a.ts"], cursor);
    t.w.settle();
    expect(t.page(["a.ts"], cursorOf(during.completeness)).items.map((each) => each.id)).toEqual([made[0]]);
  });
});

describe("file history over the path tables: cost", () => {
  /** `count` Sessions of one path, written as rows so that the path tables are built once. */
  function seeded(count: number) {
    const t = setup();
    const id = t.finalize(["a.ts"], { status: "failed" });
    const columns = all<{ name: string }>(t.w.db, "PRAGMA table_info(sessions)")
      .map((each) => each.name)
      .filter((name) => !["walk_seq", "change_seq", "content_seq", "vv"].includes(name));
    const own: Record<string, string> = {
      id: "'c' || n",
      idempotency_key: "'c' || n",
      completed_at: "strftime('%Y-%m-%dT%H:%M:%fZ', '2025-01-01', '+' || n || ' minutes')",
      verification_json: `CASE WHEN n < 10 THEN verification_json ELSE '{"status":"passed"}' END`,
    };
    run(
      t.w.db,
      `INSERT INTO sessions (${columns.join(", ")})
       WITH RECURSIVE more(n) AS (SELECT 1 UNION ALL SELECT n + 1 FROM more WHERE n < ${count - 1})
       SELECT ${columns.map((name) => own[name] ?? name).join(", ")} FROM more, sessions WHERE id = ?`,
      id,
    );
    t.w.settle();
    // As the sweep leaves it: which Sessions the text index passed over tells whose work summary must be read whole.
    settle(t.w.db, SESSION_TEXT, 5_000);
    return t;
  }

  const stepsOf = (totals: ReturnType<typeof withReadProbe>["totals"], part: (sql: string) => boolean) =>
    [...totals.bySql].filter(([sql]) => part(sql)).reduce((sum, [, each]) => sum + (each.vmSteps ?? 0), 0);
  const isTotals = (sql: string) => sql.includes("GROUP BY sp.status");
  const isDetail = (sql: string) => sql.includes("UNION ALL") && !sql.includes("IN (");

  it.skipIf(!vmStepsAvailable())(
    "cost: a page's rows are the same steps at 1,000 and 20,000 Sessions, and only the first read counts",
    { timeout: 120_000 },
    () => {
      const measured = [1_000, 20_000].map((count) => {
        const t = seeded(count);
        const first = withReadProbe(t.w.db, () => t.read(["a.ts"]));
        const cursor = cursorOf(first.value.files[0]!.recent.completeness);
        const next = withReadProbe(t.w.db, () => t.page(["a.ts"], cursor));
        expect([...next.totals.bySql.keys()].filter(isTotals)).toEqual([]);
        expect(first.value.files[0]!.totals.sessions).toBe(count);
        const open = all(t.w.db, "SELECT 1 FROM outstanding_items WHERE status = 'pending'").length;
        expect(stepsOf(first.totals, isTotals)).toBeLessThanOrEqual(80 * count + 3 * open + 500);
        expect(stepsOf(first.totals, isTotals)).toBeGreaterThan(count);
        return [stepsOf(first.totals, isDetail), stepsOf(next.totals, isDetail), stepsOf(first.totals, isTotals)];
      });
      const [small, large] = measured as [number[], number[]];
      console.log(`file history steps at 1,000 and 20,000 [detail, continuation, totals]: ${JSON.stringify(measured)}`);
      expect(small[0]).toBeGreaterThan(0);
      expect(small[1]).toBeGreaterThan(0);
      expect(large.slice(0, 2)).toEqual(small.slice(0, 2));
    },
  );
});

describe("file history over the path tables: hints and spellings in a bounded answer", () => {
  it("hint: a rename list above the bound is told as omitted and not read", () => {
    const t = setup();
    const id = t.finalize(["a.ts"]);
    const long = Array.from({ length: 300 }, (_, i) => ({ path: `${"x".repeat(900)}${i}`, status: "modified" }));
    run(t.w.db, "UPDATE sessions SET changed_file_changes_json = ? WHERE id = ?", JSON.stringify(long), id);
    t.w.settle();
    expect(t.read(["a.ts"]).files[0]!.recent.items[0]!.renamedFrom).toEqual({ omitted: true });
  });

  it("hint: a long one is whole while the answer has room and omitted in the shortest text", () => {
    const t = setup();
    const from = `src/${"deep-".repeat(180)}/old.ts`;
    const rename = (id: string) =>
      run(
        t.w.db,
        "UPDATE sessions SET changed_file_changes_json = ? WHERE id = ?",
        JSON.stringify([{ path: "a.ts", previousPath: from, status: "renamed" }]),
        id,
      );
    rename(t.finalize(["a.ts"]));
    t.w.settle();
    expect(t.read(["a.ts"]).files[0]!.recent.items[0]!.renamedFrom).toEqual({
      previousPaths: [from],
      uncertain: false,
      cursor: expect.any(String),
    });
    for (let i = 0; i < 4; i += 1) rename(t.finalize(["a.ts"]));
    t.w.settle();
    const answer = t.read(["a.ts"]);
    expect(JSON.stringify(answer).length).toBeLessThanOrEqual(4_000);
    expect(answer.budgetTrimmed).toBe(true);
    expect(answer.files[0]!.recent.items[0]!.renamedFrom).toEqual({ omitted: true });
  });

  const renamedFrom = (file: FileHistoryResult["files"][number]) =>
    file.recent.items.map((item) => item.renamedFrom).find((hint) => hint) as {
      previousPaths: string[];
      cursor: string;
    };

  it("rename cursor: reads the file's earlier Sessions first, however often the old name was used since", () => {
    const t = setup();
    const before = [1, 2, 3].map((at) => t.finalize(["old.ts"], { at }));
    t.finalize(["new.ts"], { at: 4, from: "old.ts" });
    for (let at = 5; at < 17; at += 1) t.finalize(["old.ts"], { at });
    t.w.settle();
    const { previousPaths, cursor } = renamedFrom(t.read(["new.ts"]).files[0]!);
    // By the path alone, the newest ten are all of the file that took the name over.
    for (const id of before) expect(ids(t.read(previousPaths, { limit: 10 }).files[0])).not.toContain(id);
    const page = t.page(previousPaths, cursor, { limit: 10 });
    expect(page.items.map((item) => item.id)).toEqual([...before].reverse());
    expect(page.completeness).toEqual({ state: "complete" });
  });

  it("rename cursor: Sessions of one instant are split by the order they were recorded in", () => {
    const t = setup();
    const at = 1;
    const before = [1, 2].map(() => t.finalize(["old.ts"], { at }));
    const renaming = t.finalize(["new.ts"], { at, from: "old.ts" });
    t.finalize(["old.ts"], { at });
    t.w.settle();
    const { previousPaths, cursor } = renamedFrom(t.read(["new.ts"]).files[0]!);
    const earlier = () => t.page(previousPaths, cursor).items.map((item) => item.id);
    expect(earlier()).toEqual([...before].reverse());
    // It is a place in the list, not a row: voiding the renaming Session moves nothing.
    t.void(renaming);
    t.w.settle();
    expect(t.read(["new.ts"]).files[0]!.recent.items).toEqual([]);
    expect(earlier()).toEqual([...before].reverse());
  });

  it("rename cursor: belongs to the old path, the match and the project it was given for", () => {
    const t = setup();
    const other = t.w.addProject("p2");
    for (const project of [t.p, other]) {
      t.finalize(["old.ts"], { project });
      t.finalize(["new.ts"], { project, from: "old.ts" });
    }
    t.w.settle();
    const { cursor } = renamedFrom(t.read(["new.ts"]).files[0]!);
    const query = { projectRoot: t.p.root, paths: ["old.ts"], cursor };
    expect(t.w.read(query).outcome).toBe("file_history_page");
    for (const change of [{ paths: ["new.ts"] }, { match: "exact" as const }, { projectRoot: other.root }]) {
      expect(t.w.read({ ...query, ...change })).toEqual({ outcome: "invalid_cursor", reason: "other_query" });
    }
  });

  it("rename cursor: none with two sources or in a chain of one Session", () => {
    const t = setup();
    const changes = (id: string, list: Array<[string, string]>) =>
      run(
        t.w.db,
        "UPDATE sessions SET changed_file_changes_json = ? WHERE id = ?",
        JSON.stringify(list.map(([previousPath, path]) => ({ path, previousPath, status: "renamed" }))),
        id,
      );
    changes(t.finalize(["two.ts"]), [
      ["a.ts", "two.ts"],
      ["b.ts", "two.ts"],
    ]);
    changes(t.finalize(["end.ts"]), [
      ["c.ts", "end.ts"],
      ["d.ts", "c.ts"],
    ]);
    t.w.settle();
    for (const [path, previousPaths] of [
      ["two.ts", ["a.ts", "b.ts"]],
      ["end.ts", ["c.ts"]],
    ] as const) {
      expect(renamedFrom(t.read([path]).files[0]!)).toEqual({ previousPaths, uncertain: true });
    }
  });

  it("spellings: the most used five, then only that there are more", () => {
    const t = setup();
    for (const path of ["aa.ts", "aA.ts", "Aa.ts", "AA.ts", "aa.Ts", "aa.tS", "aa.TS"]) t.finalize([path]);
    t.finalize(["aa.ts"]);
    t.w.settle();
    const file = t.read(["aa.ts"]).files[0]!;
    expect([file.totals.sessions, file.spellings!.length, file.moreSpellings]).toEqual([8, 5, true]);
    expect(file.spellings![0]).toEqual({ path: "aa.ts", sessions: 2 });
    const exact = t.read(["aa.ts"], { match: "exact" }).files[0]!;
    expect([exact.totals.sessions, exact.spellings, exact.moreSpellings]).toEqual([2, file.spellings, true]);
  });

  it("spellings: a Session's second spelling of a key is listed, though it is no member row", () => {
    const t = setup();
    const id = t.finalize([]);
    // Two spellings reach Windows only by an import: its own writes keep one.
    run(t.w.db, "UPDATE sessions SET changed_files_json = ? WHERE id = ?", '["docs/README.md","docs/readme.md"]', id);
    t.w.settle();
    expect(t.read(["docs/readme.md"]).files[0]).toMatchObject({
      totals: { sessions: 1 },
      spellings: [
        { path: "docs/README.md", sessions: 1 },
        { path: "docs/readme.md", sessions: 1 },
      ],
    });
  });

  it("spellings: long ones leave the answer within its budget", () => {
    const t = setup();
    const long = "d".repeat(990);
    for (const name of ["aa.ts", "aA.ts", "Aa.ts", "AA.ts", "aa.Ts"]) t.finalize([`${long}/${name}`]);
    t.w.settle();
    const answer = t.read([`${"d".repeat(450)}`]);
    expect(answer.files[0]!.totals.sessions).toBe(0);
    for (const match of ["key", "exact"] as const) {
      const full = t.read([`${long}/aa.ts`], { match });
      expect(full.files[0]!.moreSpellings).toBe(true);
      expect(JSON.stringify(full).length).toBeLessThanOrEqual(4_000);
    }
  });
});

describe("file history over the path tables: the longest path a write takes (#592)", () => {
  const longest = (name: string): string => {
    const folder = `${"deep-folder/".repeat(82)}`;
    return `${folder}${"n".repeat(MAX_CHANGED_PATH_LENGTH - folder.length - name.length)}${name}`;
  };
  const lower = longest("lamp.ts");
  const upper = longest("LAMP.ts");

  /** Every Session of the path, over as many pages as the answer's budget makes of them. */
  function allIds(t: ReturnType<typeof setup>, match: "key" | "exact"): string[] {
    const first = t.read([lower], { match }).files[0]!.recent;
    const found = first.items.map((item) => item.id!);
    let { completeness } = first;
    while (completeness.state !== "complete") {
      const next = t.page([lower], cursorOf(completeness), { match });
      found.push(...next.items.map((item) => item.id!));
      completeness = next.completeness;
    }
    return found;
  }

  it("finds it by key and by spelling, each answer in its own scope", () => {
    const t = setup();
    expect([lower.length, upper.length]).toEqual([1_000, 1_000]);
    const [first, second] = [t.finalize([lower]), t.finalize([lower], { status: "failed" })];
    const other = t.finalize([upper]);
    t.finalize([lower], { project: t.w.addProject("other") });
    t.void(t.finalize([lower]));
    t.w.settle();
    const byKey = t.read([lower]).files[0]!;
    expect(allIds(t, "key")).toEqual([other, second, first]);
    expect(byKey.totals).toMatchObject({ sessions: 3, verification: { passed: 2, failed: 1 } });
    expect(byKey.spellings).toEqual([
      { path: lower, sessions: 2 },
      { path: upper, sessions: 1 },
    ]);
    const bySpelling = t.read([lower], { match: "exact" }).files[0]!;
    expect(allIds(t, "exact")).toEqual([second, first]);
    expect(bySpelling.totals).toMatchObject({ sessions: 2, verification: { passed: 1, failed: 1 } });
    for (const written of [`./${lower}`, lower.replaceAll("/", "\\")]) {
      expect(t.read([written], { match: "exact" }).files[0]!.totals.sessions, written.slice(0, 20)).toBe(2);
    }
  });

  it("keeps its cursor to the match mode it was made in", () => {
    const t = setup();
    const made = [1, 2].map(() => t.finalize([lower]));
    t.w.settle();
    for (const [mode, another] of [
      ["key", "exact"],
      ["exact", "key"],
    ] as const) {
      const cursor = cursorOf(t.read([lower], { limit: 1, match: mode }).files[0]!.recent.completeness);
      expect(t.page([lower], cursor, { match: mode }).items.map((each) => each.id)).toEqual([made[0]]);
      expect(t.w.read({ projectRoot: t.p.root, paths: [lower], match: another, cursor })).toMatchObject({
        outcome: "invalid_cursor",
      });
    }
  });

  it("keeps three of them, with other spellings of each, within the answer's budget", () => {
    const t = setup();
    const paths = ["a.ts", "b.ts", "c.ts"].map(longest);
    for (const path of paths) {
      for (const spelling of [path, path.toUpperCase(), path.replace("deep", "Deep")]) {
        t.finalize([spelling], { status: "failed" });
      }
    }
    t.w.settle();
    for (const match of ["key", "exact"] as const) {
      const written = paths.map((path) => path.replaceAll("/", "\\"));
      const answer = t.read(written, { match });
      expect(answer.files.map((file) => file.totals.sessions)).toEqual(match === "key" ? [3, 3, 3] : [1, 1, 1]);
      expect(JSON.stringify(answer).length, match).toBeLessThanOrEqual(10_000);
      expect(JSON.stringify(t.read([written[0]!], { match })).length, match).toBeLessThanOrEqual(4_000);
    }
  });

  it("finds one an import brought", () => {
    const from = setup();
    from.finalize([lower]);
    const bundle = JSON.parse(
      JSON.stringify(from.w.store.exportProjectData(everyProject(from.w.store))),
    ) as ProjectDataExport;
    const to = world();
    worlds.push(to);
    to.store.importProjectData({ bundle, strategy: "newer-wins" });
    to.store.updateProject(from.p.id, { status: "tracked" });
    to.settle();
    for (const match of ["key", "exact"] as const) {
      expect(to.read({ projectRoot: from.p.root, paths: [lower], match }), match).toMatchObject({
        outcome: "file_history",
        files: [{ totals: { sessions: 1 } }],
      });
    }
  });
});

describe("file history over the path tables: the product store", () => {
  it("cursor: the store's own read builds nothing by itself and answers once the sweep has built", () => {
    const t = setup();
    t.finalize(["a.ts"]);
    buildProjections(t.w.store);
    expect(t.w.store.getFileHistory({ projectRoot: t.p.root, paths: ["a.ts"] })).toMatchObject({
      completeness: { state: "complete" },
    });
  });
});
