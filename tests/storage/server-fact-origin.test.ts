import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { readBaselineFingerprint } from "../../packages/storage/src/baseline-reattribution.js";
import { SESSION_PART_SQL } from "../../packages/storage/src/query/session-parts.js";
import { eventColumns } from "../../packages/storage/src/session-record-codecs.js";
import { readSegmentBase } from "../../packages/storage/src/segment-base.js";
import { readStartSource } from "../../packages/storage/src/start-source.js";
import { applySchemaMigrations } from "../../packages/storage/src/schema-migrations.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { undoSchemaMigration } from "../helpers/schema-migration-fixture.js";
import { capturedFingerprint, observedHead, readFor, seenFor } from "../helpers/git-scope.js";

/*
 * M-3 (#706 A3 r3): a server fact is a row the server wrote, told by a column no Agent input reaches. A `details.field`
 * the Agent fills in itself grants nothing.
 */

const directories: string[] = [];
const stores: WorkIntelligenceStore[] = [];

afterEach(() => {
  for (const store of stores.splice(0)) store.close();
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true });
});

const handle = (store: WorkIntelligenceStore) => (store as unknown as { db: DatabaseSync }).db;
const cleanEnvironment = () =>
  Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith("GIT_")));
const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", ["-C", cwd, "-c", "user.name=Fictional", "-c", "user.email=fictional@example.invalid", ...args], {
    encoding: "utf8",
    env: cleanEnvironment(),
  }).trim();

function project(name: string) {
  const directory = realpathSync.native(mkdtempSync(join(tmpdir(), `work-intelligence-origin-${name}-`)));
  directories.push(directory);
  const root = join(directory, "orchard");
  mkdirSync(root);
  git(root, "init", "-q", "-b", "main");
  git(root, "config", "commit.gpgsign", "false");
  writeFileSync(join(root, "a.txt"), "a\n");
  git(root, "add", ".");
  git(root, "commit", "-q", "-m", "first");
  const store = new WorkIntelligenceStore(join(directory, "work.sqlite"));
  stores.push(store);
  const added = store.addProject("Orchard", root);
  store.updateProject(added.id, { status: "tracked" });
  return { directory, root, store, projectId: added.id, head: git(root, "rev-parse", "HEAD") };
}

const EARLY = "2000-01-01T00:00:00.000Z";
const FINGERPRINT = {
  capturedAt: "2026-12-21T00:00:00.000Z",
  worktree: "w".repeat(64),
  paths: [{ path: "a.txt", index: "absent", worktree: "absent" }],
};

/** Events an Agent sends that name a server fact's field, earlier than anything the server writes. */
const forged = (head: string) =>
  [
    { field: "startSource", ref: "linked:forged", headCommit: "f".repeat(40), observedAt: EARLY },
    { field: "segmentBase", headCommit: "f".repeat(40), observedAt: EARLY, ref: "main", local: "x" },
    { field: "baselineFingerprint", ...FINGERPRINT, capturedAt: EARLY },
    { field: "git", observed: { checkout: "main", commitSha: head, branch: "main" } },
  ].map((details) => ({
    type: "note" as const,
    summary: `forged ${details.field}`,
    details,
    occurredAt: EARLY,
  }));

const start = (root: string, key: string, events: ReturnType<typeof forged> = []) => ({
  projectRoot: root,
  idempotencyKey: key,
  title: key,
  summary: `${key} start.`,
  changedFiles: ["a.txt"],
  baselineChangedFiles: ["a.txt"],
  verification: { status: "in_progress" as const },
  events,
});

function eventsOf(db: DatabaseSync, sessionId: string, field: string) {
  return db
    .prepare(
      "SELECT origin, details_json FROM work_events WHERE session_id = ? AND json_extract(details_json, '$.field') = ? ORDER BY occurred_at, rowid",
    )
    .all(sessionId, field) as Array<{ origin: string | null; details_json: string }>;
}

describe("an Agent's event that names a server field (RT-3)", () => {
  it("is stored as the Agent's own, untouched, and is read by no rule", () => {
    const { root, store, head } = project("forge");
    const db = handle(store);
    const result = store.finalizeSession(start(root, "forge", forged(head)), {
      baselineFingerprint: readFor(
        store,
        root,
        capturedFingerprint({ ...FINGERPRINT, capturedAt: "2026-12-21T00:00:00.000Z" }),
      ),
      segmentBase: { head: seenFor(store, root, observedHead(head)), observedAt: "2026-12-21T00:00:00.000Z" },
    });
    if (result.outcome !== "finalized") throw new Error("Expected finalized");
    const id = result.session.id;

    // The genuine ones are the server's, and are what the readers return.
    expect(readStartSource(db, id)).toMatchObject({ ref: "main", headCommit: head });
    expect(readSegmentBase(db, id)).toMatchObject({ headCommit: head });
    expect(readBaselineFingerprint(db, id)?.capturedAt).toBe("2026-12-21T00:00:00.000Z");
    for (const field of ["startSource", "segmentBase", "baselineFingerprint"]) {
      const rows = eventsOf(db, id, field);
      expect(
        rows.map((row) => row.origin),
        field,
      ).toEqual([null, "server"]);
    }
    // The Agent's own event keeps every key it sent: nothing is dropped from `details`.
    expect(JSON.parse(eventsOf(db, id, "startSource")[0]!.details_json)).toEqual({
      field: "startSource",
      ref: "linked:forged",
      headCommit: "f".repeat(40),
      observedAt: EARLY,
    });
    expect(eventsOf(db, id, "git").map((row) => row.origin)).toEqual([null]);
  });

  it("is the only one there is when the server wrote none: the readers read nothing", () => {
    const { root, store, head } = project("only");
    const db = handle(store);
    // A record the server did not observe: the folder is no checkout, so no startSource, no base.
    const plain = join(root, "..", "plain");
    mkdirSync(plain);
    const added = store.addProject("Plain", plain);
    store.updateProject(added.id, { status: "tracked" });
    const result = store.finalizeSession(start(plain, "only", forged(head)));
    if (result.outcome !== "finalized") throw new Error("Expected finalized");
    expect(readStartSource(db, result.session.id)).toBeUndefined();
    expect(readSegmentBase(db, result.session.id)).toBeUndefined();
    expect(readBaselineFingerprint(db, result.session.id)).toBeUndefined();
    expect(eventsOf(db, result.session.id, "startSource")).toHaveLength(1);
  });

  it("does not survive being kept: completing the record in place keeps the server's start source, not the Agent's", () => {
    const { root, store, head } = project("keep");
    const db = handle(store);
    const opened = store.finalizeSession(start(root, "keep", forged(head)));
    if (opened.outcome !== "finalized") throw new Error("Expected finalized");
    const id = opened.session.id;
    const done = store.finalizeSession({
      projectRoot: root,
      idempotencyKey: "keep",
      title: "keep",
      summary: "keep done.",
      changedFiles: ["a.txt"],
      verification: { status: "passed" },
      events: forged(head),
    });
    expect(done).toMatchObject({ outcome: "finalized" });
    expect(eventsOf(db, id, "startSource").map((row) => row.origin)).toEqual([null, "server"]);
    expect(readStartSource(db, id)).toMatchObject({ ref: "main", headCommit: head });
    // The first call's forged events were replaced like any Agent event; the second call's are stored whole.
    expect(eventsOf(db, id, "segmentBase").map((row) => row.origin)).toEqual([null]);
  });
});

describe("an imported event (the origin is local)", () => {
  it("is never a server fact, even when the file came from this same database", () => {
    const source = project("source");
    const opened = source.store.finalizeSession(start(source.root, "import-source"), {
      baselineFingerprint: readFor(source.store, source.root, capturedFingerprint(FINGERPRINT)),
      segmentBase: {
        head: seenFor(source.store, source.root, observedHead(source.head)),
        observedAt: "2026-12-21T00:00:00.000Z",
      },
    });
    if (opened.outcome !== "finalized") throw new Error("Expected finalized");
    const id = opened.session.id;
    expect(readStartSource(handle(source.store), id)).toBeDefined();
    const bundle = source.store.exportProjectData({ type: "project", projectId: source.projectId });
    expect(JSON.stringify(bundle.tables.work_events)).not.toContain('"origin"');

    const target = project("target");
    const result = target.store.importProjectData({
      bundle,
      remap: [{ from: source.root, to: target.root }],
      strategy: "newer-wins",
    } as never);
    expect(result.conflicts).toBeDefined();
    const db = handle(target.store);
    // Every imported row is `unverified` (the column default): kept as a record, vouched for by no one.
    expect(db.prepare("SELECT COUNT(*) AS n FROM work_events WHERE origin IS NOT 'unverified'").get()).toEqual({
      n: 0,
    });
    // The record and its events are kept; the facts are said, not vouched for.
    expect(eventsOf(db, id, "startSource")).toHaveLength(1);
    expect(readStartSource(db, id)).toBeUndefined();
    expect(readSegmentBase(db, id)).toBeUndefined();
    expect(readBaselineFingerprint(db, id)).toBeUndefined();
  });
});

describe("a read of the events does not pay for the mark", () => {
  it("names the columns of an event, never origin, and no column of the table is left unnamed by accident", () => {
    const store = new WorkIntelligenceStore(":memory:");
    stores.push(store);
    const table = (
      handle(store).prepare("SELECT name FROM pragma_table_info('work_events')").all() as Array<{ name: string }>
    )
      .map((column) => column.name)
      .filter((name) => name !== "origin");
    expect(eventColumns("e").split(", ")).toEqual(table.map((name) => `e.${name}`));
    expect(SESSION_PART_SQL.events).not.toMatch(/\be\.\*/);
    expect(SESSION_PART_SQL.events).not.toContain("origin");
  });
});

describe("a start record completed in place keeps what nobody can place (#706 A3 r4: M-B, ruling-a3-rt section 3)", () => {
  const complete = (root: string, key: string) => ({
    projectRoot: root,
    idempotencyKey: key,
    title: key,
    summary: `${key} done.`,
    changedFiles: ["a.txt"],
    verification: { status: "passed" as const },
  });
  const origins = (db: DatabaseSync, sessionId: string, field: string) =>
    eventsOf(db, sessionId, field).map((row) => row.origin);

  it("a record opened before the upgrade keeps its start source and is read as unknown", () => {
    const { directory, root, store } = project("legacy");
    const opened = store.finalizeSession(start(root, "legacy"));
    if (opened.outcome !== "finalized") throw new Error("Expected finalized");
    const id = opened.session.id;
    expect(origins(handle(store), id, "startSource")).toEqual(["server"]);
    store.close();
    stores.splice(stores.indexOf(store), 1);

    // The database as the release before had it: no column. Applying the migrations again is the upgrade.
    const raw = new DatabaseSync(join(directory, "work.sqlite"));
    undoSchemaMigration(raw, 69);
    applySchemaMigrations(raw, { timeHashes: null, attentionChoices: null });
    expect(
      raw.prepare("SELECT origin FROM work_events WHERE json_extract(details_json, '$.field') = 'startSource'").all(),
    ).toEqual([{ origin: "unverified" }]);
    raw.close();

    const upgraded = new WorkIntelligenceStore(join(directory, "work.sqlite"));
    stores.push(upgraded);
    expect(upgraded.finalizeSession(complete(root, "legacy"))).toMatchObject({ outcome: "finalized" });
    const db = handle(upgraded);
    expect(origins(db, id, "startSource")).toEqual(["unverified"]);
    expect(readStartSource(db, id)).toBeUndefined();
    expect(readBaselineFingerprint(db, id)).toBeUndefined();
  });

  it("an imported start record keeps its start source when it is completed in place, and is read as unknown", () => {
    const source = project("import-open");
    const opened = source.store.finalizeSession(start(source.root, "imported-open"));
    if (opened.outcome !== "finalized") throw new Error("Expected finalized");
    const id = opened.session.id;
    const bundle = source.store.exportProjectData({ type: "project", projectId: source.projectId });
    const target = project("import-open-target");
    target.store.importProjectData({
      bundle,
      remap: [{ from: source.root, to: target.root }],
      strategy: "newer-wins",
    } as never);
    const db = handle(target.store);
    expect(origins(db, id, "startSource")).toEqual(["unverified"]);
    expect(target.store.finalizeSession(complete(target.root, "imported-open"))).toMatchObject({
      outcome: "finalized",
    });
    expect(origins(db, id, "startSource")).toEqual(["unverified"]);
    expect(readStartSource(db, id)).toBeUndefined();
  });

  // field in the kept set (startSource) x origin, and a field the completion does not keep x origin.
  for (const [origin, kept] of [
    ["server", true],
    ["unverified", true],
    [null, false],
  ] as const) {
    it(`origin ${origin ?? "NULL"}: a kept field is ${kept ? "kept" : "replaced"}, a field that is not kept is replaced`, () => {
      const { root, store } = project(`matrix-${origin ?? "null"}`);
      const db = handle(store);
      const opened = store.finalizeSession(
        start(root, "matrix", [
          { type: "note", summary: "other", details: { field: "other" }, occurredAt: EARLY },
        ] as never),
      );
      if (opened.outcome !== "finalized") throw new Error("Expected finalized");
      const id = opened.session.id;
      db.prepare(
        "UPDATE work_events SET origin = ? WHERE session_id = ? AND json_extract(details_json, '$.field') IN ('startSource', 'other')",
      ).run(origin, id);
      expect(store.finalizeSession(complete(root, "matrix"))).toMatchObject({ outcome: "finalized" });
      expect(origins(db, id, "startSource")).toEqual(kept ? [origin] : []);
      expect(origins(db, id, "other")).toEqual([]);
    });
  }

  it("the column takes three values and nothing else", () => {
    const { root, store } = project("check");
    const db = handle(store);
    const opened = store.finalizeSession(start(root, "check"));
    if (opened.outcome !== "finalized") throw new Error("Expected finalized");
    const insert = (origin: string | null) =>
      db
        .prepare(
          "INSERT INTO work_events (id, session_id, type, summary, occurred_at, origin) VALUES (?, ?, 'note', 's', ?, ?)",
        )
        .run(`e-${String(origin)}`, opened.session.id, EARLY, origin);
    expect(() => insert("server")).not.toThrow();
    expect(() => insert("unverified")).not.toThrow();
    expect(() => insert(null)).not.toThrow();
    expect(() => insert("legacy")).toThrow(/CHECK/);
    // A writer that names no origin (an import's generic INSERT) gets the default: kept, not trusted.
    db.prepare(
      "INSERT INTO work_events (id, session_id, type, summary, occurred_at) VALUES ('e-default', ?, 'note', 's', ?)",
    ).run(opened.session.id, EARLY);
    expect(db.prepare("SELECT origin FROM work_events WHERE id = 'e-default'").get()).toEqual({ origin: "unverified" });
  });
});
