import { copyFileSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import {
  AGENT_ANSWER_CHARACTERS,
  KEYSET_CURSOR_SHAPES,
  itemWeight,
  listFrameLength,
  type ListFrame,
  type OutstandingCleanupRequest,
  type OutstandingCleanupRequestCursorResult,
} from "../../packages/core/src/index.js";
import { initializeWorkIntelligenceDatabase } from "../../packages/storage/src/database-initialization.js";
import { budgetViolation } from "../../packages/storage/src/query/read-budget.js";
import { withReadProbe } from "../../packages/storage/src/query/read-probe.js";
import { applySchemaMigrations } from "../../packages/storage/src/schema-migrations.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { at, fixture, type Fixture } from "../helpers/repro-fixture.js";
import { undoMigrationsAfter } from "../helpers/schema-migration-fixture.js";
import { expectStampInvariant } from "../helpers/stamp-invariant.js";

type Listed = Extract<OutstandingCleanupRequestCursorResult, { outcome: "outstanding_cleanup_requests" }>;
type Store = Fixture["store"];

/** The answer budget the MCP uses, weighing the request as storage returns it. */
const ANSWER = {
  capacity: AGENT_ANSWER_CHARACTERS,
  frame: (frame: ListFrame) =>
    listFrameLength("outstanding_cleanup_requests", KEYSET_CURSOR_SHAPES.cleanupRequests, frame),
  weigh: (request: OutstandingCleanupRequest) => itemWeight(request),
};

const SAMPLE = join(import.meta.dirname, "../fixtures/upgrade/schema-46.sqlite");
const directories: string[] = [];
const closers: Array<() => void> = [];

afterEach(() => {
  for (const close of closers.splice(0)) close();
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true });
});

/** A request row as an import or the Web writes one; its `walk_seq` is the database's. */
function insertRequest(
  db: DatabaseSync,
  projectId: string,
  id: string,
  requestedAt: string,
  status: "completed" | "cancelled" | "pending" = "completed",
): void {
  db.prepare(
    `INSERT INTO outstanding_cleanup_requests (id, project_id, idempotency_key, status, requested_at, item_count)
     VALUES (?, ?, ?, ?, ?, 0)`,
  ).run(id, projectId, `key-${id}`, status, requestedAt);
}

/** `count` requests of one project at coarse times (ties on purpose), IDs not in time order. */
function seed(f: Fixture, count: number, name = `cleanup-${Math.random().toString(36).slice(2, 8)}`) {
  const owner = f.project(name);
  let serial = 0;
  const add = (hour: number, status: "completed" | "cancelled" = "completed") => {
    serial += 1;
    const id = `${owner.id.slice(0, 8)}-${String((serial * 7919) % 100_000).padStart(5, "0")}-${serial}`;
    insertRequest(f.db, owner.id, id, at(1, hour), status);
    return id;
  };
  for (let index = 0; index < count; index += 1) add(index % 5, index % 3 === 0 ? "cancelled" : "completed");
  return { owner, add };
}

function pageOf(result: OutstandingCleanupRequestCursorResult): Listed {
  if (result.outcome !== "outstanding_cleanup_requests") throw new Error(`Unexpected outcome ${result.outcome}.`);
  return result;
}

function nextCursor(page: Listed): string | undefined {
  return page.completeness.state === "partial" && "nextCursor" in page.completeness
    ? page.completeness.nextCursor
    : undefined;
}

/** Reads the whole list, calling `between` after each page; returns the pages. */
function readAll(store: Store, input: Record<string, unknown>, between?: (page: Listed) => void): Listed[] {
  const pages: Listed[] = [];
  let cursor: string | undefined;
  for (let index = 0; index < 10_000; index += 1) {
    const page = pageOf(store.listOutstandingCleanupRequestsForAgent({ ...input, ...(cursor ? { cursor } : {}) }));
    pages.push(page);
    between?.(page);
    cursor = nextCursor(page);
    if (!cursor) return pages;
  }
  throw new Error("The list did not end.");
}

/** The list's order as SQL states it, for comparison. */
function sqlOrder(db: DatabaseSync, projectId: string): string[] {
  return (
    db
      .prepare(
        "SELECT id FROM outstanding_cleanup_requests WHERE project_id = ? ORDER BY requested_at DESC, walk_seq DESC",
      )
      .all(projectId) as Array<{ id: string }>
  ).map((row) => row.id);
}

function walkSeqs(db: DatabaseSync): Map<string, number> {
  return new Map(
    (
      db.prepare("SELECT id, walk_seq FROM outstanding_cleanup_requests").all() as Array<{
        id: string;
        walk_seq: number;
      }>
    ).map((row) => [row.id, row.walk_seq]),
  );
}

function answerLength(page: Listed): number {
  return JSON.stringify({
    outcome: page.outcome,
    ...(page.project ? { project: page.project } : {}),
    items: page.items,
    completeness: page.completeness,
  }).length;
}

/** A small deterministic generator, so a failing interleaving can be replayed by its seed. */
function random(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state * 1_664_525 + 1_013_904_223) >>> 0;
    return state / 2 ** 32;
  };
}

describe("migration 64: cleanup requests carry walk_seq", () => {
  it("numbers the existing requests in (requested_at, id) order above the counter, and stamps every later insert", () => {
    const db = new DatabaseSync(":memory:");
    closers.push(() => db.close());
    initializeWorkIntelligenceDatabase(db, ":memory:");
    undoMigrationsAfter(db, 63);
    db.exec(`INSERT INTO projects (id, name, root_path, status, created_at, updated_at)
      VALUES ('project-1', 'One', '/one', 'tracked', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z')`);
    // Inserted out of time order, with ties on requested_at, so neither the rowid nor the ID gives the order alone.
    const rows = [
      ["c", at(2)],
      ["a", at(3)],
      ["d", at(2)],
      ["b", at(2)],
      ["e", at(1)],
    ] as const;
    for (const [id, time] of rows) insertRequest(db, "project-1", id, time);
    const before = (db.prepare("SELECT data_revision FROM change_revisions").get() as { data_revision: number })
      .data_revision;

    applySchemaMigrations(db, { timeHashes: null });

    const numbered = db
      .prepare("SELECT id, walk_seq FROM outstanding_cleanup_requests ORDER BY walk_seq")
      .all() as Array<{ id: string; walk_seq: number }>;
    expect(numbered.map((row) => row.id)).toEqual(["e", "b", "c", "d", "a"]);
    expect(numbered.map((row) => row.walk_seq)).toEqual([1, 2, 3, 4, 5].map((step) => before + step));
    expectStampInvariant(db, "after migration 64");
    expect(
      db.prepare("SELECT sql FROM sqlite_master WHERE name = 'idx_outstanding_cleanup_requests_date'").get(),
    ).toEqual({
      sql: expect.stringMatching(/\(project_id, requested_at DESC, walk_seq DESC\)$/),
    });
    expect(
      db.prepare("SELECT name FROM sqlite_master WHERE name = 'ux_outstanding_cleanup_requests_walk_seq'").get(),
    ).toBeDefined();
    // A later insert takes the counter's next value; a given or changed walk_seq is refused.
    insertRequest(db, "project-1", "f", at(0));
    const counter = (db.prepare("SELECT data_revision FROM change_revisions").get() as { data_revision: number })
      .data_revision;
    expect(walkSeqs(db).get("f")).toBe(counter);
    expect(() => db.prepare("UPDATE outstanding_cleanup_requests SET walk_seq = 1 WHERE id = 'f'").run()).toThrow(
      /walk_seq is assigned once/,
    );
    expect(() =>
      db
        .prepare(
          `INSERT INTO outstanding_cleanup_requests (id, project_id, idempotency_key, status, requested_at, item_count, walk_seq)
           VALUES ('g', 'project-1', 'key-g', 'completed', ?, 0, 99)`,
        )
        .run(at(0)),
    ).toThrow(/assigned by the database/);
  });

  it("upgrades a schema-46 file with an open request and its snapshot, numbering its requests by their own values", () => {
    const directory = mkdtempSync(join(tmpdir(), "work-intelligence-cleanup-46-"));
    directories.push(directory);
    mkdirSync(join(directory, "data"));
    const path = join(directory, "data", "work-intelligence.sqlite");
    copyFileSync(SAMPLE, path);
    const old = new DatabaseSync(path);
    const item = old
      .prepare(
        "SELECT id, project_id, source_session_id, text, updated_at FROM outstanding_items WHERE status = 'pending' LIMIT 1",
      )
      .get() as { id: string; project_id: string; source_session_id: string; text: string; updated_at: string };
    for (const [id, time] of [
      ["r-2", at(2)],
      ["r-1", at(2)],
      ["r-0", at(1)],
    ] as const)
      insertRequest(old, item.project_id, id, time);
    insertRequest(old, item.project_id, "r-open", at(3), "pending");
    // The sample's roots are POSIX paths, which Windows does not take as absolute: the project gets a root of this OS.
    old.prepare("UPDATE projects SET root_path = ? WHERE id = ?").run(directory, item.project_id);
    old
      .prepare(
        `INSERT INTO outstanding_cleanup_request_items (id, request_id, project_id, item_id, source_session_id, position,
           text, item_updated_at, source_updated_at, source_fingerprint, source_completed_at)
         VALUES ('snapshot-1', 'r-open', ?, ?, ?, 0, ?, ?, ?, 'fingerprint-as-stored', ?)`,
      )
      .run(
        item.project_id,
        item.id,
        item.source_session_id,
        item.text,
        item.updated_at,
        item.updated_at,
        item.updated_at,
      );
    old.close();

    const store = new WorkIntelligenceStore(path);
    closers.push(() => store.close());
    const db = (store as unknown as { db: DatabaseSync }).db;
    expect(
      (db.prepare("SELECT id FROM outstanding_cleanup_requests ORDER BY walk_seq").all() as Array<{ id: string }>).map(
        (row) => row.id,
      ),
    ).toEqual(["r-0", "r-1", "r-2", "r-open"]);
    expectStampInvariant(db, "after the schema-46 upgrade");
    // Migration 57 ran before the column existed and read the open snapshot by the request's ID alone.
    expect(db.prepare("SELECT source_fingerprint FROM outstanding_cleanup_request_items").get()).toEqual({
      source_fingerprint: "fingerprint-as-stored",
    });
    const pages = readAll(store, { projectId: item.project_id, limit: 2 });
    expect(pages.flatMap((page) => page.items.map((request) => request.id))).toEqual(["r-open", "r-2", "r-1", "r-0"]);
  });
});

describe("cleanup requests' keyset list (pages cut by the answer budget)", () => {
  it("numbers a request the Web or an Agent creates with the counter at its insert", () => {
    const f = fixture();
    const owner = f.project("created");
    f.finalize(owner, "created-s", { completedAt: at(1), files: ["src/a.ts"], nextSteps: ["Step"] });
    const result = f.store.createOutstandingCleanupRequest({ projectId: owner.id, idempotencyKey: "created-1" });
    if (result.outcome !== "outstanding_cleanup_request_created") throw new Error(result.outcome);
    const seq = walkSeqs(f.db).get(result.request.id)!;
    const counter = (f.db.prepare("SELECT data_revision FROM change_revisions").get() as { data_revision: number })
      .data_revision;
    expect(seq).toBeGreaterThan(0);
    expect(seq).toBeLessThanOrEqual(counter);
    expectStampInvariant(f.db, "after a created request");
  });

  it("lists the requests newest first in the SQL order of (requested_at, walk_seq), each once", () => {
    const f = fixture();
    const { owner } = seed(f, 23);
    const pages = readAll(f.store, { projectId: owner.id, limit: 4 });
    expect(pages.flatMap((page) => page.items.map((request) => request.id))).toEqual(sqlOrder(f.db, owner.id));
    expect(pages.at(-1)!.completeness).toEqual({ state: "complete" });
    expect(pages[0]!.project).toEqual({ id: owner.id, name: "Repro " + owner.root.split(/[\\/]/).at(-1) });
  });

  // Card 1 acceptance 2: inserts, deletes, status changes and completion times between pages.
  it("lists every request that stays in its filter exactly once over 300 random interleavings", () => {
    const f = fixture();
    let failures = 0;
    for (let run = 0; run < 300; run += 1) {
      const next = random(run + 1);
      const { owner, add } = seed(f, 30);
      const other = run % 2 === 0 ? seed(f, 10) : undefined;
      const status = run % 3 === 0 ? "completed" : undefined;
      const projects = other ? [owner.id, other.owner.id] : [owner.id];
      const matching = () =>
        (
          f.db
            .prepare(
              `SELECT id FROM outstanding_cleanup_requests WHERE project_id IN (SELECT value FROM json_each(?))
               ${status ? "AND status = ?" : ""}`,
            )
            .all(JSON.stringify(projects), ...(status ? [status] : [])) as Array<{ id: string }>
        ).map((row) => row.id);
      const initial = new Set(matching());
      const touched = new Set<string>();
      const seen: string[] = [];
      readAll(
        f.store,
        { ...(other ? {} : { projectId: owner.id }), ...(status ? { status } : {}), limit: 4 },
        (page) => {
          seen.push(...page.items.map((request) => request.id));
          for (let step = 0; step < 3; step += 1) {
            const rows = f.db
              .prepare("SELECT id, status FROM outstanding_cleanup_requests WHERE project_id = ?")
              .all(owner.id) as Array<{ id: string; status: string }>;
            const pick = rows[Math.floor(next() * rows.length)];
            const action = Math.floor(next() * 4);
            if (action === 0) add(Math.floor(next() * 5), next() < 0.5 ? "completed" : "cancelled");
            else if (action === 1 && pick) {
              touched.add(pick.id);
              f.db.prepare("DELETE FROM outstanding_cleanup_requests WHERE id = ?").run(pick.id);
            } else if (action === 2 && pick) {
              // A status change leaves the key where it was; it moves the request out of (or into) a status filter only.
              if (status) touched.add(pick.id);
              f.db
                .prepare("UPDATE outstanding_cleanup_requests SET status = ? WHERE id = ?")
                .run(pick.status === "completed" ? "cancelled" : "completed", pick.id);
            } else if (pick) {
              f.db
                .prepare("UPDATE outstanding_cleanup_requests SET completed_at = ? WHERE id = ?")
                .run(at(2 + Math.floor(next() * 5)), pick.id);
            }
          }
        },
      );
      const throughout = [...initial].filter((id) => !touched.has(id));
      const missed = throughout.filter((id) => !seen.includes(id));
      const repeated = seen.length - new Set(seen).size;
      if (missed.length > 0 || repeated > 0) failures += 1;
      // A later run across the tracked projects reads its own two.
      for (const project of projects) f.store.updateProject(project, { status: "paused" });
    }
    expect(failures).toBe(0);
  });

  // Card 1 acceptance 3.
  it("cuts every page to the longest prefix within the budget, none empty, the last complete", () => {
    const f = fixture();
    const { owner } = seed(f, 500, `budget-${"x".repeat(150)}`);
    const pages = readAll(f.store, { budget: ANSWER });
    expect(pages.length).toBeGreaterThan(1);
    expect(pages.flatMap((page) => page.items)).toHaveLength(500);
    for (const page of pages) {
      expect(page.items.length).toBeGreaterThan(0);
      expect(answerLength(page)).toBeLessThanOrEqual(AGENT_ANSWER_CHARACTERS);
    }
    for (const page of pages.slice(0, -1)) expect(page.completeness).toMatchObject({ reason: "response_budget" });
    expect(pages.at(-1)!.completeness).toEqual({ state: "complete" });
    for (const [index, page] of pages.slice(0, -1).entries()) {
      const used = ANSWER.frame(page) + page.items.reduce((sum, request) => sum + itemWeight(request), 0);
      expect(used).toBeLessThanOrEqual(AGENT_ANSWER_CHARACTERS);
      expect(used + itemWeight(pages[index + 1]!.items[0]!)).toBeGreaterThan(AGENT_ANSWER_CHARACTERS);
    }
    expect(owner.id).toBeDefined();
  });

  it("keeps a cursor page inside the cleanup.requests read budget at 40 and 400 requests", () => {
    for (const count of [40, 400]) {
      const f = fixture();
      const { owner } = seed(f, count);
      // `limit` ends the page before the budget does: ten requests, the budget path still on.
      const first = pageOf(
        f.store.listOutstandingCleanupRequestsForAgent({ projectId: owner.id, limit: 10, budget: ANSWER }),
      );
      const cursor = nextCursor(first);
      expect(cursor, `${count}`).toBeDefined();
      const { value, totals } = withReadProbe(f.db, () =>
        pageOf(
          f.store.listOutstandingCleanupRequestsForAgent({ projectId: owner.id, limit: 10, budget: ANSWER, cursor }),
        ),
      );
      expect(value.items.length, `${count}`).toBe(10);
      expect(budgetViolation("cleanup.requests", value.items.length, totals), `${count}`).toBeUndefined();
      expect(totals.aggregatedRows, `${count}`).toBeLessThan(40);
    }
  });

  it("refuses a cursor of another status, another project, all projects or another database", () => {
    const f = fixture();
    const { owner } = seed(f, 12);
    const other = seed(f, 12);
    const cursor = nextCursor(
      pageOf(f.store.listOutstandingCleanupRequestsForAgent({ projectId: owner.id, limit: 5 })),
    )!;
    const outcome = (store: Store, input: Record<string, unknown>) =>
      store.listOutstandingCleanupRequestsForAgent({ ...input, cursor }).outcome;
    expect(outcome(f.store, { projectId: owner.id, status: "completed" })).toBe("invalid_cursor");
    expect(outcome(f.store, { projectId: other.owner.id })).toBe("invalid_cursor");
    expect(outcome(f.store, {})).toBe("invalid_cursor");
    const elsewhere = fixture();
    expect(outcome(elsewhere.store, { projectId: owner.id })).not.toBe("outstanding_cleanup_requests");
    expect(outcome(f.store, { projectId: owner.id })).toBe("outstanding_cleanup_requests");
    // A root names the same read as its project's ID.
    expect(outcome(f.store, { projectRoot: owner.root })).toBe("outstanding_cleanup_requests");
  });

  it("merges the tracked projects lazily in key order, reading one head row per project", () => {
    const f = fixture();
    const projects = Array.from({ length: 4 }, (_, index) => seed(f, 6, `merged-${index}`));
    const pages = readAll(f.store, { limit: 5 });
    const listed = pages.flatMap((page) => page.items.map((request) => request.id));
    const expected = (
      f.db
        .prepare(
          `SELECT id FROM outstanding_cleanup_requests WHERE project_id IN (SELECT value FROM json_each(?))
           ORDER BY requested_at DESC, walk_seq DESC`,
        )
        .all(JSON.stringify(projects.map((project) => project.owner.id))) as Array<{ id: string }>
    ).map((row) => row.id);
    expect(listed).toEqual(expected);
  });

  // The rowid is no key: SQLite documents that VACUUM may change the rowid of a table without an INTEGER PRIMARY KEY
  // (the copy an older VACUUM made, and the 12-step table rebuild, close the gaps), where `walk_seq` keeps its value.
  // The SQLite bundled with Node 24 and 26 keeps the rowids in an in-place VACUUM, so the test runs the VACUUM and then
  // renumbers the rowids in their order, as that copy does.
  it("continues a cursor across a VACUUM and a rowid renumbering, missing and repeating nothing", () => {
    const f = fixture({ onDisk: true });
    const owner = f.project("vacuum");
    const ids = Array.from({ length: 12 }, (_, index) => `vacuum-${String(index).padStart(2, "0")}`);
    for (const id of ids) insertRequest(f.db, owner.id, id, at(1));
    const first = pageOf(f.store.listOutstandingCleanupRequestsForAgent({ projectId: owner.id, limit: 5 }));
    // The three oldest requests go; the rowids of the rest then close that gap, each moving down by three.
    for (const id of ids.slice(0, 3)) f.db.prepare("DELETE FROM outstanding_cleanup_requests WHERE id = ?").run(id);
    f.db.exec("VACUUM");
    const rowids = () =>
      (
        f.db.prepare("SELECT rowid AS r FROM outstanding_cleanup_requests ORDER BY rowid").all() as Array<{ r: number }>
      ).map((row) => row.r);
    const before = rowids();
    f.db.exec(`UPDATE outstanding_cleanup_requests SET rowid = rowid - 3`);
    expect(rowids()).toEqual(before.map((rowid) => rowid - 3));
    const rest = readAll(f.store, { projectId: owner.id, limit: 5, cursor: nextCursor(first) });
    const seen = [...first.items, ...rest.flatMap((page) => page.items)].map((request) => request.id);
    expect(seen).toEqual(ids.slice(3).reverse());
  });
});

describe("cleanup requests across export, import and deletion", () => {
  it("leaves walk_seq out of an export, renumbers an import as it arrives and lists it by cursor", () => {
    const source = fixture();
    const { owner } = seed(source, 9);
    const bundle = source.store.exportProjectData({ type: "all" });
    expect(bundle.tables.outstanding_cleanup_requests).toHaveLength(9);
    for (const row of bundle.tables.outstanding_cleanup_requests) expect(row).not.toHaveProperty("walk_seq");

    const target = fixture();
    // The target's counter is far from the source's, so a value carried over would show.
    seed(target, 40);
    const result = target.store.importProjectData({ bundle });
    expect(result.outcome).toBe("project_data_imported");
    const sourceSeqs = walkSeqs(source.db);
    const targetSeqs = walkSeqs(target.db);
    const imported = [...sourceSeqs.keys()];
    for (const id of imported) expect(targetSeqs.get(id)).not.toBe(sourceSeqs.get(id));
    expect(new Set(targetSeqs.values()).size).toBe(targetSeqs.size);
    expectStampInvariant(target.db, "after the import");
    // An imported project arrives paused; it is read once recording resumes.
    target.store.updateProject(owner.id, { status: "tracked" });
    const pages = readAll(target.store, { projectId: owner.id, limit: 4 });
    expect(pages.flatMap((page) => page.items.map((request) => request.id))).toEqual(sqlOrder(target.db, owner.id));
    expect(pages.flatMap((page) => page.items)).toHaveLength(9);
  });

  it("keeps the rest listable and never reuses a value after a project or a Session is deleted", () => {
    const f = fixture({ onDisk: true });
    const keep = seed(f, 8, "keep");
    const gone = seed(f, 8, "gone");
    const session = f.finalize(keep.owner, "keep-s", { completedAt: at(1), files: ["src/a.ts"], nextSteps: ["Step"] });
    const created = f.store.createOutstandingCleanupRequest({ projectId: keep.owner.id, idempotencyKey: "keep-open" });
    if (created.outcome !== "outstanding_cleanup_request_created") throw new Error(created.outcome);
    const first = pageOf(f.store.listOutstandingCleanupRequestsForAgent({ projectId: keep.owner.id, limit: 3 }));
    const highest = Math.max(...walkSeqs(f.db).values());

    expect(f.store.deleteProject(gone.owner.id, "Repro gone").outcome).toBe("project_deleted");
    expect(f.store.setSessionVoid({ sessionId: session, voided: true, reason: "Recorded as a test." })).toMatchObject({
      outcome: "session_void_updated",
    });
    expect(f.store.deleteSession(session).outcome).toBe("session_deleted");
    expect(
      f.db.prepare("SELECT COUNT(*) AS n FROM outstanding_cleanup_requests WHERE project_id = ?").get(gone.owner.id),
    ).toEqual({ n: 0 });

    const rest = readAll(f.store, { projectId: keep.owner.id, limit: 3, cursor: nextCursor(first) });
    const seen = [...first.items, ...rest.flatMap((page) => page.items)].map((request) => request.id);
    expect(seen).toEqual(sqlOrder(f.db, keep.owner.id).filter((id) => seen.includes(id)));
    expect(new Set(seen).size).toBe(seen.length);
    const added = keep.add(4);
    expect(walkSeqs(f.db).get(added)).toBeGreaterThan(highest);
    expectStampInvariant(f.db, "after the deletions");
  });
});
