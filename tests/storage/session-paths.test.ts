// The path projection (#659), case by case: `session_paths` and `path_stats` under the product's writers and under rows
// only an older build or a hand could have written.
import { rmSync } from "node:fs";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { seedRandomUuids } from "../../packages/storage/bench/lib/work-baseline.mjs";
import { backupDatabase, restoreDatabase } from "../../packages/storage/src/backup.js";
import { databaseName } from "../../packages/shared/src/database-path.js";
import { initializeWorkIntelligenceDatabase } from "../../packages/storage/src/database-initialization.js";
import { redactDatabase } from "../../packages/storage/src/database-redaction.js";
import { projectionStanding, resetProjection } from "../../packages/storage/src/projector/projector.js";
import { FileEntries } from "../../packages/storage/src/query/graph-files.js";
import { vmStepsAvailable } from "../../packages/storage/src/query/read-probe.js";
import { SESSION_PATHS } from "../../packages/storage/src/projector/session-paths.js";
import { observeReads } from "../helpers/observe-reads.js";
import { checkPaths, closeStore, openStore, settle, slice, type Opened } from "../helpers/session-paths-world.js";
import { pathTables, pathTruth } from "../helpers/session-paths-truth.js";
import { all, run } from "../helpers/projector-toy.js";

const opened: Opened[] = [];
const directories: string[] = [];
afterEach(() => {
  for (const each of opened.splice(0)) closeStore(each);
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true });
});

/** A store with tracked projects and the projection built over nothing. */
function world(...names: string[]) {
  const made = openStore();
  opened.push(made);
  const { store, db, directory } = made;
  const projects = (names.length ? names : ["one"]).map((name) => {
    const root = join(directory, name);
    rmSync(root, { recursive: true, force: true });
    const project = store.addProject(name, root);
    store.updateProject(project.id, { status: "tracked" });
    return { id: project.id, name, root };
  });
  let serial = 0;
  const finalize = (files: string[], { day = 1, status = "passed" as "passed" | "failed", project = 0 } = {}) => {
    const result = store.finalizeSession({
      projectRoot: projects[project]!.root,
      idempotencyKey: `k${(serial += 1)}`,
      title: "Synthetic",
      summary: "Synthetic.",
      changedFiles: files,
      completedAt: `2026-01-0${day}T00:00:00.000Z`,
      verification: { status },
    });
    if (result.outcome !== "finalized") throw new Error(result.outcome);
    return result.session.id;
  };
  const write = (id: string, column: string, value: string | null | Uint8Array): void =>
    run(db, `UPDATE sessions SET ${column} = ? WHERE id = ?`, value, id);
  const files = (id: string, paths: readonly unknown[]): void => write(id, "changed_files_json", JSON.stringify(paths));
  const renames = (id: string, items: readonly unknown[]): void =>
    write(id, "changed_file_changes_json", JSON.stringify(items));
  const settled = (): void => {
    settle(db, SESSION_PATHS);
    checkPaths(db);
  };
  const stats = () =>
    all(db, "SELECT path_key AS key, session_count AS n, last_changed_at AS last FROM path_stats ORDER BY path_key");
  const rows = (id: string) =>
    all(
      db,
      `SELECT path_exact AS path, counted, key_head AS head FROM session_paths
       WHERE session_walk_seq = (SELECT walk_seq FROM sessions WHERE id = ?) ORDER BY path_exact`,
      id,
    );
  const skips = () => all(db, "SELECT entity_id AS id, reason, project_id AS project FROM projection_skips");
  settled();
  return { ...made, projects, finalize, write, files, renames, settled, stats, rows, skips };
}

const day = (n: number): number => Date.parse(`2026-01-0${n}T00:00:00.000Z`);
const names = (count: number, prefix = "f"): string[] => Array.from({ length: count }, (_, i) => `${prefix}${i}.ts`);

describe("a file most Sessions spell one way", () => {
  const SESSIONS = 150;
  const COMMON = "src/lib/hot.ts";
  /**
   * The ids are the same on every run. The tag of a spelling is 5 bits of a hash over the project's id too, so of the
   * random ids one in 32 gives two spellings one tag, and each row of the other one then takes 2 steps more.
   */
  let randomIds: () => void;
  beforeEach(() => {
    randomIds = seedRandomUuids();
  });
  afterEach(() => randomIds());

  /** The VM steps of the largest statement `act` runs over `session_paths`. */
  function largestRead(db: DatabaseSync, act: () => unknown): number {
    const { reads } = observeReads(db, act);
    const steps = reads.filter(({ sql }) => sql.includes("session_paths")).map(({ vmSteps }) => vmSteps!);
    expect(steps.length).toBeGreaterThan(0);
    return Math.max(...steps);
  }

  it.runIf(vmStepsAvailable()).each([
    { name: "a name that is not its path", other: "src//lib/hot.ts", perSession: 0 },
    { name: "another case", other: "src/lib/Hot.ts", perSession: 0 },
    // Passing over a row of another spelling is a step of the index alone: its row is not read.
    {
      name: "the lower case of a name with a capital",
      other: "src/lib/cold.ts",
      common: "src/lib/Cold.ts",
      perSession: 6,
    },
  ])("finds $name without reading the others' rows", ({ other, common = COMMON, perSession }) => {
    const w = world();
    for (let at = 0; at < SESSIONS; at += 1) w.finalize([common]);
    const id = w.finalize(["x.ts"]);
    w.settled();
    const fixed = 200;
    for (const files of [[other], [common], [other], []]) {
      w.files(id, files);
      expect(largestRead(w.db, () => slice(w.db, SESSION_PATHS, "changes"))).toBeLessThan(
        fixed + perSession * SESSIONS,
      );
      w.settled();
    }
    const count = (name: string, enough: number) => new FileEntries(w.db).count(w.projects[0]!.id, name, enough);
    w.files(id, [other]);
    w.settled();
    for (const [name, entries] of [
      [other, 1],
      [common, SESSIONS],
      [`./${common}`, 0],
      [common.toUpperCase(), 0],
    ] as const) {
      expect(count(name, SESSIONS + 1), name).toBe(entries);
    }
    expect(largestRead(w.db, () => count(other, 1))).toBeLessThan(fixed + perSession * SESSIONS);
  });

  it.runIf(vmStepsAvailable())("passes the rows of the old spelling once after a rename in case only", () => {
    const w = world();
    for (let at = 0; at < SESSIONS; at += 1) w.finalize(["src/lib/Cold.ts"]);
    w.settled();
    const reads = [2, 3, 4].map((day) => {
      w.finalize(["src/lib/cold.ts"], { day });
      const steps = largestRead(w.db, () => slice(w.db, SESSION_PATHS, "changes"));
      w.settled();
      return steps;
    });
    expect(reads[0]).toBeGreaterThan(3 * SESSIONS);
    expect(Math.max(...reads.slice(1))).toBeLessThan(200);
  });
});

describe("a Session that moves to another project", () => {
  it("leaves what a build from nothing makes, on both sides", () => {
    const w = world("one", "two");
    const files = ["src/a.ts", "src//b.ts", "SRC/a.ts"];
    const id = w.finalize(files);
    w.finalize(["src/a.ts"], { project: 0 });
    w.finalize(["src/b.ts"], { project: 1 });
    w.settled();
    for (const { id: project } of [w.projects[1]!, w.projects[0]!]) {
      w.write(id, "project_id", project);
      w.settled();
      const moved = all(w.db, "SELECT * FROM session_paths ORDER BY id");
      const sets = all(w.db, "SELECT * FROM session_path_sets ORDER BY session_id");
      resetProjection(w.db, SESSION_PATHS);
      w.settled();
      expect(all(w.db, "SELECT * FROM session_paths ORDER BY id")).toEqual(moved);
      expect(all(w.db, "SELECT * FROM session_path_sets ORDER BY session_id")).toEqual(sets);
    }
  });
});

describe("path_stats", () => {
  it("returns to what it was when a Session goes from 5 files to 60 and back", () => {
    const w = world();
    w.finalize(["f0.ts"]);
    const id = w.finalize(names(5), { day: 2 });
    w.settled();
    const before = w.stats();
    w.files(id, names(60));
    w.settled();
    expect(w.stats()).toEqual([{ key: "f0.ts", n: 1, last: day(1) }]);
    w.files(id, names(5));
    w.settled();
    expect(w.stats()).toEqual(before);
  });

  it.each([
    { name: "the only newest Session of a key", other: 1 },
    { name: "one of two Sessions that are newest at the same instant", other: 2 },
  ])("reads the newest time again after losing $name", ({ other }) => {
    const w = world();
    w.finalize(["a.ts"], { day: other });
    const newest = w.finalize(["a.ts"], { day: 2 });
    w.settled();
    w.store.setSessionVoid({ sessionId: newest, voided: true, reason: "x" });
    w.settled();
    expect(w.stats()).toEqual([{ key: "a.ts", n: 1, last: day(other) }]);
  });

  it("counts a Session once for two spellings of one key, with one head", () => {
    const w = world();
    const id = w.finalize(["x.ts"]);
    w.files(id, ["src/A.ts", "src/a.ts"]);
    w.settled();
    expect(w.rows(id)).toEqual([
      { path: "src/A.ts", counted: 1, head: 1 },
      { path: "src/a.ts", counted: 0, head: 0 },
    ]);
    expect(w.stats()).toEqual([{ key: "src/a.ts", n: 1, last: day(1) }]);
  });

  it("gives the old name of a rename a row and no count", () => {
    const w = world();
    const id = w.finalize(["new.ts"]);
    w.renames(id, [{ path: "new.ts", previousPath: "old.ts", status: "renamed" }]);
    w.settled();
    expect(w.rows(id)).toEqual([
      { path: "new.ts", counted: 1, head: 1 },
      { path: "old.ts", counted: 0, head: 1 },
    ]);
    expect(w.stats()).toEqual([{ key: "new.ts", n: 1, last: day(1) }]);
  });

  it.each([
    { status: "renamed", head: "a.ts" },
    { status: "modified", head: "A.ts" },
  ])("puts the old end last among a key's spellings only for a rename: $status", ({ status, head }) => {
    const w = world();
    const id = w.finalize([]);
    // Two spellings reach Windows only by an import: its own writes keep one.
    w.files(id, ["A.ts", "a.ts"]);
    w.renames(id, [{ path: "a.ts", previousPath: "A.ts", status }]);
    w.settled();
    expect(
      w
        .rows(id)
        .filter((row) => row.head === 1)
        .map((row) => row.path),
    ).toEqual([head]);
  });
});

describe("what the rule writes", () => {
  /** Counts the rows each later statement writes in the two tables. */
  function watched() {
    const w = world();
    const id = w.finalize(names(20));
    w.finalize(["f0.ts"], { day: 3 });
    w.settled();
    w.db.exec("CREATE TEMP TABLE written (name TEXT, op TEXT)");
    for (const table of ["session_paths", "path_stats"]) {
      for (const op of ["INSERT", "UPDATE", "DELETE"]) {
        w.db.exec(`CREATE TEMP TRIGGER written_${table}_${op} AFTER ${op} ON main.${table}
          BEGIN INSERT INTO written VALUES ('${table}', '${op}'); END`);
      }
    }
    const writes = () => {
      slice(w.db, SESSION_PATHS, "changes");
      const found = all(w.db, "SELECT name, op, COUNT(*) AS n FROM written GROUP BY name, op ORDER BY name, op");
      w.db.exec("DELETE FROM written");
      checkPaths(w.db);
      return found;
    };
    return { ...w, id, writes };
  }

  it("is nothing for a new title", () => {
    const w = watched();
    w.store.updateSessionTitle({ sessionId: w.id, title: "Another" });
    expect(w.writes()).toEqual([]);
  });

  it("is each row once and only the keys whose newest time moves for a new completion time", () => {
    const w = watched();
    w.store.updateSessionMetadata({ sessionId: w.id, completedAt: "2026-01-02T00:00:00.000Z" });
    // f0.ts keeps the newer Session's time, so 19 of the 20 keys are written.
    expect(w.writes()).toEqual([
      { name: "path_stats", op: "UPDATE", n: 19 },
      { name: "session_paths", op: "DELETE", n: 20 },
      { name: "session_paths", op: "INSERT", n: 20 },
    ]);
  });

  it("is one key taken and one added when the last of 20 names changes", () => {
    const w = watched();
    // f9.ts is the last of the 20 in byte order. A name in the middle also moves the rows after it by one place.
    w.files(w.id, [...names(20).filter((name) => name !== "f9.ts"), "g.ts"]);
    expect(w.writes()).toEqual([
      { name: "path_stats", op: "DELETE", n: 1 },
      { name: "path_stats", op: "INSERT", n: 1 },
      { name: "session_paths", op: "DELETE", n: 1 },
      { name: "session_paths", op: "INSERT", n: 1 },
    ]);
  });

  it("is every row but only two keys when a name comes before the others", () => {
    const w = watched();
    w.files(w.id, ["a.ts", ...names(20).filter((name) => name !== "f9.ts")]);
    expect(w.writes()).toEqual([
      { name: "path_stats", op: "DELETE", n: 1 },
      { name: "path_stats", op: "INSERT", n: 1 },
      { name: "session_paths", op: "DELETE", n: 20 },
      { name: "session_paths", op: "INSERT", n: 20 },
    ]);
  });
});

describe("the limit of 2,000 paths", () => {
  it("keeps 2,000 rows and none of 2,001", () => {
    const w = world();
    const id = w.finalize(["a.ts"]);
    w.files(id, names(2_000));
    w.settled();
    expect(w.rows(id)).toHaveLength(2_000);
    w.files(id, names(2_001));
    w.settled();
    expect(w.rows(id)).toEqual([]);
    expect(w.skips()).toEqual([{ id, reason: "oversized", project: w.projects[0]!.id }]);
  });

  it("counts the paths that only the rename list holds", () => {
    const w = world();
    const id = w.finalize(["a.ts"]);
    w.renames(
      id,
      names(1_000, "new").map((path, i) => ({ path, previousPath: `old${i}`, status: "renamed" })),
    );
    w.settled();
    expect(w.rows(id)).toEqual([]);
    expect(w.skips()).toEqual([{ id, reason: "oversized", project: w.projects[0]!.id }]);
  });

  it("marks only the project of the Session, and no answer once it is voided", () => {
    const w = world("one", "two");
    w.finalize(["a.ts"]);
    const big = w.finalize(["a.ts"], { project: 1 });
    w.files(big, names(2_001));
    w.settled();
    expect(w.skips().map((skip) => skip.project)).toEqual([w.projects[1]!.id]);
    w.store.setSessionVoid({ sessionId: big, voided: true, reason: "x" });
    w.settled();
    expect(w.skips().map(({ id }) => id)).toEqual([big]);
    const projects = w.projects.map(({ id }) => id);
    expect(projectionStanding(w.db, { projection: SESSION_PATHS }, projects)).toMatchObject({ skipped: false });
  });
});

describe("the byte limits of the JSON columns", () => {
  it("reads verification_json up to 1 MiB and not one more", () => {
    const w = world();
    const id = w.finalize(["kept.ts"]);
    const sized = (bytes: number) => `{"status":"failed"}${" ".repeat(bytes - 19)}`;
    w.write(id, "verification_json", sized(1024 * 1024));
    w.settled();
    expect(pathTables(w.db).rows.map((row) => row.verification_status)).toEqual(["failed"]);
    w.write(id, "verification_json", sized(1024 * 1024 + 1));
    w.settled();
    expect(w.rows(id)).toEqual([]);
    expect(w.skips().map((skip) => skip.reason)).toEqual(["oversized"]);
  });

  it.each([
    { column: "changed_files_json" as const, limit: 2_000 * 6_003 + 2, open: '["', close: '"]' },
    { column: "changed_file_changes_json" as const, limit: 2_000 * 12_070 + 2, open: '[{"path":"', close: '"}]' },
  ])("reads $column up to $limit bytes and not one more", ({ column, limit, open, close }) => {
    const w = world();
    const id = w.finalize(["kept.ts"]);
    const sized = (bytes: number) => `${open}${"x".repeat(bytes - open.length - close.length)}${close}`;
    w.write(id, column, sized(limit));
    w.settled();
    expect(w.skips()).toEqual([]);
    expect(w.rows(id)).toHaveLength(column === "changed_files_json" ? 1 : 2);
    w.write(id, column, sized(limit + 1));
    w.settled();
    expect(w.rows(id)).toEqual([]);
    expect(w.skips().map((skip) => skip.reason)).toEqual(["oversized"]);
  });
});

describe("what cannot be read", () => {
  const LONG = JSON.stringify("x".repeat(1024 * 1024));
  const CASES: ReadonlyArray<{
    column: "changed_files_json" | "changed_file_changes_json" | "verification_json";
    value: string | Uint8Array;
    reasons: readonly string[];
    paths: readonly string[];
    status?: string;
  }> = [
    { column: "changed_files_json", value: "[", reasons: ["invalid_json"], paths: [] },
    { column: "changed_files_json", value: "null", reasons: ["json_null"], paths: [] },
    { column: "changed_files_json", value: "{}", reasons: ["invalid_json"], paths: [] },
    { column: "changed_files_json", value: new Uint8Array([91, 93]), reasons: ["invalid_json"], paths: [] },
    { column: "changed_files_json", value: '[7,"a.ts"]', reasons: ["invalid_path"], paths: ["a.ts"] },
    { column: "changed_files_json", value: '["","a.ts"]', reasons: ["invalid_path"], paths: ["a.ts"] },
    { column: "changed_files_json", value: '["b\\u0000","a.ts"]', reasons: ["invalid_path"], paths: ["a.ts"] },
    { column: "changed_files_json", value: '["a\\ud800"]', reasons: [], paths: ["a\ufffd"] },
    {
      column: "changed_file_changes_json",
      value: '[{"path":"b.ts","previousPath":null},{"path":"c.ts","previousPath":""}]',
      reasons: ["invalid_path"],
      paths: ["b.ts", "kept.ts"],
    },
    {
      column: "changed_file_changes_json",
      value: '[null,{"path":"b.ts"}]',
      reasons: ["invalid_json"],
      paths: ["kept.ts"],
    },
    { column: "verification_json", value: "[", reasons: ["invalid_json"], paths: ["kept.ts"] },
    { column: "verification_json", value: "null", reasons: [], paths: ["kept.ts"] },
    { column: "verification_json", value: "{}", reasons: ["invalid_json"], paths: ["kept.ts"] },
    { column: "verification_json", value: '{"status":5}', reasons: ["invalid_json"], paths: ["kept.ts"] },
    { column: "verification_json", value: '{"status":"other"}', reasons: ["invalid_json"], paths: ["kept.ts"] },
    {
      column: "verification_json",
      value: '{"status":"failed"}',
      reasons: [],
      paths: ["kept.ts"],
      status: "failed",
    },
    { column: "verification_json", value: LONG, reasons: ["oversized"], paths: [] },
    {
      column: "verification_json",
      value: '{"status":"passed","gaps":["One."]}',
      reasons: [],
      paths: ["kept.ts"],
      status: "passed",
    },
  ];

  it.each(CASES)("$column = $value", ({ column, value, reasons, paths, status = "not_supplied" }) => {
    const w = world();
    const other = w.finalize(["other.ts"]);
    const id = w.finalize(["kept.ts"]);
    w.write(id, column, value);
    w.settled();
    expect(w.rows(id).map((row) => row.path)).toEqual(paths);
    expect(w.skips().map((skip) => skip.reason)).toEqual(reasons);
    expect(w.rows(other)).toHaveLength(1);
    if (column === "verification_json" && paths.length) {
      const held = pathTables(w.db).rows.filter((row) => row.session_id === id);
      expect(held.map((row) => row.verification_status)).toEqual([status]);
    }
  });

  it("reads bytes that are not UTF-8 as the replacement character", () => {
    const w = world();
    const id = w.finalize(["a.ts"]);
    run(w.db, "UPDATE sessions SET changed_files_json = CAST(X'5B22FF61222C22FE61225D' AS TEXT) WHERE id = ?", id);
    w.settled();
    expect(w.rows(id).map((row) => row.path)).toEqual(["\ufffda"]);
  });

  it("gives a completion time that is no stored instant no rows", () => {
    const w = world();
    const id = w.finalize(["a.ts"]);
    const { sql } = all<{ sql: string }>(
      w.db,
      "SELECT sql FROM sqlite_master WHERE name = 'trg_instant_sessions_update'",
    )[0]!;
    w.db.exec("DROP TRIGGER trg_instant_sessions_update");
    w.write(id, "completed_at", "2026-01-01T00:00:00Z");
    w.db.exec(sql);
    w.settled();
    expect(w.rows(id)).toEqual([]);
    expect(w.skips().map((skip) => skip.reason)).toEqual(["invalid_instant"]);
  });
});

describe("product writers", () => {
  const ENTRIES: ReadonlyArray<{ name: string; act(w: ReturnType<typeof world>, id: string): unknown }> = [
    { name: "void", act: (w, id) => w.store.setSessionVoid({ sessionId: id, voided: true, reason: "x" }) },
    {
      name: "restore",
      act: (w, id) => {
        w.store.setSessionVoid({ sessionId: id, voided: true, reason: "x" });
        w.settled();
        w.store.setSessionVoid({ sessionId: id, voided: false, reason: "x" });
      },
    },
  ];

  it.each(ENTRIES)("$name: the tables are a rebuild from the facts", ({ act }) => {
    const w = world();
    const id = w.finalize(["a.ts", "b.ts"], { day: 2 });
    w.finalize(["a.ts"]);
    w.settled();
    act(w, id);
    w.settled();
    expect(pathTables(w.db).rows.length).toBeGreaterThan(0);
  });

  const DELETIONS: ReadonlyArray<{ name: string; remove(w: ReturnType<typeof world>, id: string): unknown }> = [
    { name: "a Session", remove: (w, id) => w.store.deleteSession(id) },
    { name: "a project", remove: (w) => w.store.deleteProject(w.projects[0]!.id, "one") },
  ];

  /** Two projects; a voided Session of the first, which is the only one that may be deleted. */
  function doomed() {
    const w = world("one", "two");
    const id = w.finalize(["a.ts"], { day: 2 });
    w.finalize(["a.ts"]);
    w.finalize(["a.ts"], { project: 1 });
    w.settled();
    w.store.setSessionVoid({ sessionId: id, voided: true, reason: "x" });
    return { ...w, id };
  }

  it.each(DELETIONS)("deleting $name leaves the facts' rows before any slice runs", ({ remove }) => {
    const w = doomed();
    w.store.setSessionVoid({ sessionId: w.id, voided: false, reason: "x" });
    w.settled();
    w.store.setSessionVoid({ sessionId: w.id, voided: true, reason: "x" });
    remove(w, w.id);
    expect(pathTables(w.db)).toEqual(pathTruth(w.db));
  });

  it("a deletion resets a projection stored at a lower version", () => {
    const w = doomed();
    run(w.db, "UPDATE projection_state SET version = 0");
    w.store.deleteSession(w.id);
    expect(pathTables(w.db)).toEqual({ rows: [], stats: [], files: [], skips: [] });
    expect(all(w.db, "SELECT * FROM projection_state")).toEqual([]);
    w.settled();
  });

  it("a deletion is refused whole by a projection stored at a higher version", () => {
    const w = doomed();
    run(w.db, "UPDATE projection_state SET version = ?", SESSION_PATHS.version + 1);
    const before = pathTables(w.db);
    expect(() => w.store.deleteSession(w.id)).toThrow(expect.objectContaining({ code: "session_delete_failed" }));
    expect(all(w.db, "SELECT 1 FROM sessions WHERE id = ?", w.id)).toHaveLength(1);
    expect(pathTables(w.db)).toEqual(before);
  });

  it("an export carries none of its tables", () => {
    const w = world();
    w.finalize(["a.ts"]);
    w.settled();
    const bundle = JSON.stringify(w.store.exportProjectData({ projectIds: [w.projects[0]!.id] }));
    expect(bundle).toContain("changed_files_json");
    expect(bundle).not.toMatch(/path_exact|path_stats|graph_file_totals|session_paths/);
  });
});

describe("redaction and restore", () => {
  /** A closed database with rows in both tables, stored at a version above this build's. */
  function newer() {
    const w = world();
    w.finalize(["a.ts"]);
    w.settled();
    run(w.db, "UPDATE projection_state SET version = ?", SESSION_PATHS.version + 1);
    // The test reopens the file itself.
    opened.pop()!.store.close();
    directories.push(w.directory);
    const path = join(w.directory, "w.sqlite");
    const backups = join(w.directory, "backups");
    const inside = <T>(work: (store: Opened) => T): T => {
      const again = openStore(w.directory);
      try {
        return work(again);
      } finally {
        again.store.close();
      }
    };
    return { path, backups, inside };
  }
  const empty = ({ db }: Opened): void => {
    expect(pathTables(db)).toEqual({ rows: [], stats: [], files: [], skips: [] });
    expect(all(db, "SELECT * FROM projection_state")).toEqual([]);
  };

  it("db:redact --apply empties every table whatever version stored them", () => {
    const made = newer();
    redactDatabase({ databasePath: made.path, apply: true, backup: { directory: made.backups } });
    made.inside(empty);
  });

  it("a restore empties every table whatever version stored them", () => {
    const made = newer();
    const source = made.inside(({ db }) => backupDatabase(db, made.path, { directory: made.backups })).created;
    restoreDatabase({
      source: join(made.backups, source.fileName),
      databasePath: made.path,
      upgradeAllowedAt: databaseName(made.path),
      initializeStaging: (db) => initializeWorkIntelligenceDatabase(db, ":memory:"),
    });
    made.inside(empty);
  });
});

describe("kept counts that lack what the rows lose", () => {
  /** What damages a count from outside, and a Session whose void then takes more from it than it holds. */
  const DAMAGES: ReadonlyArray<{ name: string; sql: string }> = [
    { name: "a project's file totals gone", sql: "DELETE FROM graph_file_totals" },
    { name: "a project's files too few", sql: "UPDATE graph_file_totals SET files = 0" },
    { name: "a project's entries too few", sql: "UPDATE graph_file_totals SET edges = 1" },
    { name: "a path's counts gone", sql: "DELETE FROM path_stats WHERE path_key = 'a.ts'" },
    { name: "a path's Sessions too few", sql: "UPDATE path_stats SET session_count = 0 WHERE path_key = 'a.ts'" },
    { name: "a path's failures too few", sql: "UPDATE path_stats SET failed_count = 0 WHERE path_key = 'a.ts'" },
    { name: "a path's Sessions too many", sql: "UPDATE path_stats SET session_count = 9 WHERE path_key = 'a.ts'" },
  ];
  const READERS: ReadonlyArray<{ name: string; read(w: ReturnType<typeof world>): unknown }> = [
    {
      name: "the graph",
      read: ({ store, projects: [one] }) =>
        store.getGraphPath({ from: `file:${one!.id}:a.ts`, to: `project:${one!.id}` }),
    },
    { name: "the hotspots", read: ({ store }) => store.getHotspots({}) },
    {
      name: "a file's history",
      read: ({ store, projects: [one] }) => store.getFileHistory({ projectRoot: one!.root, paths: ["a.ts"] }),
    },
  ];

  /** One failed Session lists `a.ts`; the counts are damaged, then the Session is voided. */
  function damaged(sql: string) {
    const w = world();
    const id = w.finalize(["a.ts"], { status: "failed" });
    w.finalize(["b.ts"]);
    w.settled();
    expect(w.db.prepare(sql).run().changes).toBe(1);
    w.store.setSessionVoid({ sessionId: id, voided: true, reason: "x" });
    return { ...w, id };
  }

  describe.each(DAMAGES)("$name", ({ sql }) => {
    it.each(READERS)("$name is told `rebuilding`, and the next slices build it", ({ read }) => {
      const w = damaged(sql);
      expect(read(w)).toMatchObject({ completeness: { state: "pending", reason: "rebuilding" } });
      expect(pathTables(w.db)).toEqual({ rows: [], stats: [], files: [], skips: [] });
      w.settled();
      expect(read(w)).toMatchObject({ completeness: { state: "complete" } });
    });

    it("a permanent deletion succeeds and leaves the projection to be built", () => {
      const w = damaged(sql);
      w.store.deleteSession(w.id);
      expect(all(w.db, "SELECT 1 FROM sessions WHERE id = ?", w.id)).toEqual([]);
      expect(pathTables(w.db)).toEqual({ rows: [], stats: [], files: [], skips: [] });
      expect(all(w.db, "SELECT * FROM projection_state WHERE name = 'session_paths'")).toEqual([]);
      w.settled();
    });
  });

  it("the graph's totals are exact while the projection is to be built again", () => {
    const w = damaged(DAMAGES[0]!.sql);
    expect(w.store.getGraph({})).toMatchObject({ totalNodesByKind: { session: 1, file: 1 } });
  });

  it("fail a slice of the first build, which stays as it was", () => {
    const w = world();
    for (let day = 1; day < 4; day += 1) w.finalize(["a.ts"], { day });
    w.settled();
    resetProjection(w.db, SESSION_PATHS);
    slice(w.db, SESSION_PATHS, "walk", 2);
    run(w.db, "DELETE FROM graph_file_totals");
    // A change queued during the build takes the row of a Session already walked.
    const [walked] = all<{ id: string }>(
      w.db,
      "SELECT id FROM sessions WHERE walk_seq = (SELECT MIN(session_walk_seq) FROM session_paths)",
    );
    w.files(walked!.id, []);
    const before = pathTables(w.db);
    expect(() => slice(w.db, SESSION_PATHS, "changes")).toThrow(
      "graph_file_totals does not hold what session_paths lost.",
    );
    expect(pathTables(w.db)).toEqual(before);
    expect(projectionStanding(w.db, { projection: SESSION_PATHS })).toMatchObject({ building: true });
  });

  it("any other error fails the slice, and a deletion, whole", () => {
    // A reset inserts nothing, so it would go through.
    const w = damaged(DAMAGES[0]!.sql);
    run(w.db, "CREATE TRIGGER planted BEFORE INSERT ON graph_file_totals BEGIN SELECT RAISE(ABORT, 'planted'); END");
    const before = pathTables(w.db);
    expect(() => slice(w.db, SESSION_PATHS, "changes")).toThrow("planted");
    expect(() => w.store.deleteSession(w.id)).toThrow(expect.objectContaining({ code: "session_delete_failed" }));
    expect(pathTables(w.db)).toEqual(before);
  });
});
