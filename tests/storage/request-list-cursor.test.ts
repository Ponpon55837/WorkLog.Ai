import { rmSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import {
  AGENT_ANSWER_CHARACTERS,
  KEYSET_CURSOR_SHAPES,
  itemWeight,
  listFrameLength,
  type Completeness,
} from "../../packages/core/src/index.js";
import { initializeWorkIntelligenceDatabase } from "../../packages/storage/src/database-initialization.js";
import { applySchemaMigrations } from "../../packages/storage/src/schema-migrations.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { at, fixture, type Fixture } from "../helpers/repro-fixture.js";
import { undoMigrationsAfter } from "../helpers/schema-migration-fixture.js";
import { expectStampInvariant } from "../helpers/stamp-invariant.js";
import { copyOf17Database } from "../helpers/time-hash-fixture.js";
import { insertProject } from "../helpers/project-rows.js";

type Store = Fixture["store"];
type Table = "report_synthesis_requests" | "metadata_backfill_requests";
type Status = "completed" | "cancelled" | "failed";
interface Listed {
  outcome: string;
  items: Array<{ id: string; sourceSessionCount: number }>;
  completeness: Completeness;
}

/** Each request table: how a row is inserted as an import or the Web writes one, and how its list is read. */
const TABLES: Record<
  Table,
  {
    outcome: string;
    shape: (typeof KEYSET_CURSOR_SHAPES)["synthesisRequests" | "backfillRequests"];
    insert: (db: DatabaseSync, projectId: string | null, id: string, requestedAt: string, status: Status) => void;
    list: (store: Store, input: Record<string, unknown>) => unknown;
  }
> = {
  report_synthesis_requests: {
    outcome: "report_synthesis_requests",
    shape: KEYSET_CURSOR_SHAPES.synthesisRequests,
    insert: (db, projectId, id, requestedAt, status) =>
      db
        .prepare(
          `INSERT INTO report_synthesis_requests (id, idempotency_key, scope_type, project_id, period, range_from,
             range_to, status, requested_at, source_session_ids_json)
           VALUES (?, ?, ?, ?, 'day', '2026-01-01', '2026-01-01', ?, ?, '["s-1","s-2"]')`,
        )
        .run(id, `key-${id}`, projectId ? "project" : "all", projectId, status, requestedAt),
    list: (store, input) => store.listReportSynthesisRequestsByCursor(input),
  },
  metadata_backfill_requests: {
    outcome: "metadata_backfill_requests",
    shape: KEYSET_CURSOR_SHAPES.backfillRequests,
    insert: (db, projectId, id, requestedAt, status) =>
      db
        .prepare(
          `INSERT INTO metadata_backfill_requests (id, idempotency_key, scope_type, project_id, status, requested_at,
             source_session_ids_json)
           VALUES (?, ?, ?, ?, ?, ?, '["s-1","s-2"]')`,
        )
        .run(id, `key-${id}`, projectId ? "project" : "all", projectId, status, requestedAt),
    list: (store, input) => store.listMetadataBackfillRequestsByCursor(input),
  },
};

const closers: Array<() => void> = [];
const directories: string[] = [];

afterEach(() => {
  for (const close of closers.splice(0)) close();
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true });
});

/** The answer budget the MCP uses: B, the list's frame, and each request as the Agent reads it. */
function answerOf(table: Table) {
  return {
    capacity: AGENT_ANSWER_CHARACTERS,
    frame: () => listFrameLength(TABLES[table].outcome, TABLES[table].shape),
    weigh: (request: { sourceSessionCount: number }) => itemWeight(request),
  };
}

function pageOf(table: Table, result: unknown): Listed {
  const page = result as Listed;
  if (page.outcome !== TABLES[table].outcome) throw new Error(`Unexpected outcome ${page.outcome}.`);
  return page;
}

function nextCursor(page: Listed): string | undefined {
  return page.completeness.state === "partial" && "nextCursor" in page.completeness
    ? page.completeness.nextCursor
    : undefined;
}

function readAll(table: Table, store: Store, input: Record<string, unknown>, between?: (page: Listed) => void) {
  const pages: Listed[] = [];
  let cursor = input.cursor as string | undefined;
  for (let index = 0; index < 10_000; index += 1) {
    const page = pageOf(table, TABLES[table].list(store, { ...input, ...(cursor ? { cursor } : {}) }));
    pages.push(page);
    between?.(page);
    cursor = nextCursor(page);
    if (!cursor) return pages;
  }
  throw new Error("The list did not end.");
}

const idsOf = (pages: Listed[]) => pages.flatMap((page) => page.items.map((request) => request.id));

function sqlOrder(db: DatabaseSync, table: Table, projectId: string): string[] {
  return (
    db
      .prepare(`SELECT id FROM ${table} WHERE project_id = ? ORDER BY requested_at DESC, walk_seq DESC`)
      .all(projectId) as Array<{ id: string }>
  ).map((row) => row.id);
}

function walkSeqs(db: DatabaseSync, table: Table): Map<string, number> {
  return new Map(
    (db.prepare(`SELECT id, walk_seq FROM ${table}`).all() as Array<{ id: string; walk_seq: number }>).map((row) => [
      row.id,
      row.walk_seq,
    ]),
  );
}

/** `count` requests of one project at coarse times (ties on purpose), IDs not in time order. */
function seed(f: Fixture, table: Table, count: number, name = `requests-${Math.random().toString(36).slice(2, 8)}`) {
  const owner = f.project(name);
  let serial = 0;
  const add = (hour: number, status: Status = "completed") => {
    serial += 1;
    const id = `${owner.id.slice(0, 8)}-${String((serial * 7919) % 100_000).padStart(5, "0")}-${serial}`;
    TABLES[table].insert(f.db, owner.id, id, at(1, hour), status);
    return id;
  };
  for (let index = 0; index < count; index += 1) add(index % 5, index % 3 === 0 ? "cancelled" : "completed");
  return { owner, add };
}

function random(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state * 1_664_525 + 1_013_904_223) >>> 0;
    return state / 2 ** 32;
  };
}

describe("migration 65: report synthesis and metadata backfill requests carry walk_seq", () => {
  it("numbers the existing requests of both tables in (requested_at, id) order and stamps every later insert", () => {
    const db = new DatabaseSync(":memory:");
    closers.push(() => db.close());
    initializeWorkIntelligenceDatabase(db, ":memory:");
    undoMigrationsAfter(db, 64);
    const at0 = "2026-01-01T00:00:00.000Z";
    const project = { id: "project-1", name: "One", root_path: "/one", status: "tracked" };
    insertProject(db, { ...project, created_at: at0, updated_at: at0 }, "as-written");
    // Out of time order, with ties on requested_at, so neither the rowid nor the ID gives the order alone.
    const rows = [
      ["c", at(2)],
      ["a", at(3)],
      ["d", at(2)],
      ["b", at(2)],
      ["e", at(1)],
    ] as const;
    for (const table of Object.keys(TABLES) as Table[])
      for (const [id, time] of rows) TABLES[table].insert(db, "project-1", id, time, "completed");

    applySchemaMigrations(db, { timeHashes: null });

    for (const table of Object.keys(TABLES) as Table[]) {
      const numbered = db.prepare(`SELECT id, walk_seq FROM ${table} ORDER BY walk_seq`).all() as Array<{
        id: string;
        walk_seq: number;
      }>;
      expect(
        numbered.map((row) => row.id),
        table,
      ).toEqual(["e", "b", "c", "d", "a"]);
      expect(new Set(numbered.map((row) => row.walk_seq)).size).toBe(5);
      expect(db.prepare(`SELECT name FROM sqlite_master WHERE name = 'ux_${table}_walk_seq'`).get()).toBeDefined();
      TABLES[table].insert(db, "project-1", "f", at(0), "completed");
      const counter = (db.prepare("SELECT data_revision FROM change_revisions").get() as { data_revision: number })
        .data_revision;
      expect(walkSeqs(db, table).get("f")).toBe(counter);
      expect(() => db.prepare(`UPDATE ${table} SET walk_seq = 1 WHERE id = 'f'`).run()).toThrow(
        /walk_seq is assigned once/,
      );
    }
    expectStampInvariant(db, "after migration 65");
    const index = (name: string) =>
      (db.prepare("SELECT sql FROM sqlite_master WHERE name = ?").get(name) as { sql: string } | undefined)?.sql;
    expect(index("idx_report_synthesis_requests_list")).toMatch(
      /\(project_id, status, requested_at DESC, walk_seq DESC\)$/,
    );
    expect(index("idx_metadata_backfill_requests_scope")).toMatch(
      /\(project_id, status, requested_at DESC, walk_seq DESC\)$/,
    );
    // The stale-request recovery still seeks the synthesis table by status.
    expect(index("idx_report_synthesis_requests_status")).toMatch(/\(status, requested_at DESC\)$/);
  });

  it("upgrades a schema-46 file, numbering its requests by their own values, and lists them by cursor", () => {
    const { directory, databasePath } = copyOf17Database();
    directories.push(directory);
    const old = new DatabaseSync(databasePath);
    const project = old.prepare("SELECT id FROM projects WHERE status = 'tracked' LIMIT 1").get() as { id: string };
    for (const table of Object.keys(TABLES) as Table[])
      for (const [id, time] of [
        ["r-2", at(2)],
        ["r-1", at(2)],
        ["r-0", at(1)],
        ["r-3", at(3)],
      ] as const)
        TABLES[table].insert(old, project.id, `${table}-${id}`, time, "completed");
    old.close();

    const store = new WorkIntelligenceStore(databasePath);
    closers.push(() => store.close());
    const db = (store as unknown as { db: DatabaseSync }).db;
    expectStampInvariant(db, "after the schema-46 upgrade");
    for (const table of Object.keys(TABLES) as Table[]) {
      const ours = (id: string) => id.startsWith(table);
      const numbered = (db.prepare(`SELECT id FROM ${table} ORDER BY walk_seq`).all() as Array<{ id: string }>).map(
        (row) => row.id,
      );
      expect(numbered.filter(ours), table).toEqual(["r-0", "r-1", "r-2", "r-3"].map((id) => `${table}-${id}`));
      const listed = idsOf(readAll(table, store, { projectId: project.id, limit: 2 })).filter(ours);
      expect(listed, table).toEqual(["r-3", "r-2", "r-1", "r-0"].map((id) => `${table}-${id}`));
    }
  });
});

for (const table of Object.keys(TABLES) as Table[]) {
  describe(`${table}: keyset list (pages cut by the answer budget)`, () => {
    it("lists the requests newest first in the SQL order of (requested_at, walk_seq), each once", () => {
      const f = fixture();
      const { owner } = seed(f, table, 23);
      const pages = readAll(table, f.store, { projectId: owner.id, limit: 4 });
      expect(idsOf(pages)).toEqual(sqlOrder(f.db, table, owner.id));
      expect(pages.at(-1)!.completeness).toEqual({ state: "complete" });
    });

    // Card 4: a default read of 101 requests says that more follow, and the 101st is then read.
    it("answers 101 requests with partial and a cursor, and the cursor reads the 101st", () => {
      const f = fixture();
      const { owner } = seed(f, table, 101);
      const first = pageOf(table, TABLES[table].list(f.store, { projectId: owner.id, limit: 100 }));
      expect(first.items).toHaveLength(100);
      expect(first.completeness).toMatchObject({ state: "partial", reason: "page_limit" });
      const second = pageOf(table, TABLES[table].list(f.store, { projectId: owner.id, cursor: nextCursor(first) }));
      expect(second.items.map((request) => request.id)).toEqual([sqlOrder(f.db, table, owner.id)[100]]);
      expect(second.completeness).toEqual({ state: "complete" });
    });

    // Card 1 acceptance 2: inserts, deletes and status changes between pages.
    it("lists every request that stays in its filter exactly once over 300 random interleavings", () => {
      const f = fixture();
      let failures = 0;
      for (let run = 0; run < 300; run += 1) {
        const next = random(run + 1);
        const { owner, add } = seed(f, table, 30);
        const other = run % 2 === 0 ? seed(f, table, 10) : undefined;
        const status = run % 3 === 0 ? "completed" : undefined;
        const projects = other ? [owner.id, other.owner.id] : [owner.id];
        const matching = () =>
          (
            f.db
              .prepare(
                `SELECT id FROM ${table} WHERE project_id IN (SELECT value FROM json_each(?))
                 ${status ? "AND status = ?" : ""}`,
              )
              .all(JSON.stringify(projects), ...(status ? [status] : [])) as Array<{ id: string }>
          ).map((row) => row.id);
        const initial = new Set(matching());
        const touched = new Set<string>();
        const seen: string[] = [];
        readAll(
          table,
          f.store,
          { ...(other ? {} : { projectId: owner.id }), ...(status ? { status } : {}), limit: 4 },
          (page) => {
            seen.push(...page.items.map((request) => request.id));
            for (let step = 0; step < 3; step += 1) {
              const rows = f.db.prepare(`SELECT id, status FROM ${table} WHERE project_id = ?`).all(owner.id) as Array<{
                id: string;
                status: string;
              }>;
              const pick = rows[Math.floor(next() * rows.length)];
              const action = Math.floor(next() * 4);
              if (action === 0) add(Math.floor(next() * 5), next() < 0.5 ? "completed" : "cancelled");
              else if (action === 1 && pick) {
                touched.add(pick.id);
                f.db.prepare(`DELETE FROM ${table} WHERE id = ?`).run(pick.id);
              } else if (action === 2 && pick) {
                // A status change leaves the key where it was; it moves the request out of (or into) a status filter.
                if (status) touched.add(pick.id);
                f.db
                  .prepare(`UPDATE ${table} SET status = ? WHERE id = ?`)
                  .run(pick.status === "completed" ? "cancelled" : "completed", pick.id);
              } else if (pick) {
                f.db
                  .prepare(`UPDATE ${table} SET completed_at = ? WHERE id = ?`)
                  .run(at(2 + Math.floor(next() * 5)), pick.id);
              }
            }
          },
        );
        const throughout = [...initial].filter((id) => !touched.has(id));
        const missed = throughout.filter((id) => !seen.includes(id));
        const repeated = seen.length - new Set(seen).size;
        if (missed.length > 0 || repeated > 0) failures += 1;
        for (const project of projects) f.store.updateProject(project, { status: "paused" });
      }
      expect(failures).toBe(0);
    });

    // Card 1 acceptance 3.
    it("cuts every page to the longest prefix within the budget, none empty, the last complete", () => {
      const f = fixture();
      const { owner } = seed(f, table, 500, `budget-${"x".repeat(150)}`);
      const answer = answerOf(table);
      const pages = readAll(table, f.store, { budget: answer });
      expect(pages.length).toBeGreaterThan(1);
      expect(idsOf(pages)).toEqual(sqlOrder(f.db, table, owner.id));
      for (const page of pages) {
        expect(page.items.length).toBeGreaterThan(0);
        const sent = JSON.stringify({
          outcome: page.outcome,
          items: page.items,
          completeness: page.completeness,
        });
        expect(sent.length).toBeLessThanOrEqual(AGENT_ANSWER_CHARACTERS);
      }
      for (const page of pages.slice(0, -1)) expect(page.completeness).toMatchObject({ reason: "response_budget" });
      expect(pages.at(-1)!.completeness).toEqual({ state: "complete" });
      for (const [index, page] of pages.slice(0, -1).entries()) {
        const used = answer.frame() + page.items.reduce((sum, request) => sum + answer.weigh(request), 0);
        expect(used).toBeLessThanOrEqual(AGENT_ANSWER_CHARACTERS);
        expect(used + answer.weigh(pages[index + 1]!.items[0]!)).toBeGreaterThan(AGENT_ANSWER_CHARACTERS);
      }
    });

    it("refuses a cursor of another status, another project, all projects or another database", () => {
      const f = fixture();
      const { owner } = seed(f, table, 12);
      const other = seed(f, table, 12);
      const cursor = nextCursor(pageOf(table, TABLES[table].list(f.store, { projectId: owner.id, limit: 5 })))!;
      const outcome = (store: Store, input: Record<string, unknown>) =>
        (TABLES[table].list(store, { ...input, cursor }) as { outcome: string }).outcome;
      expect(outcome(f.store, { projectId: owner.id, status: "completed" })).toBe("invalid_cursor");
      expect(outcome(f.store, { projectId: other.owner.id })).toBe("invalid_cursor");
      expect(outcome(f.store, {})).toBe("invalid_cursor");
      expect(outcome(f.store, { projectId: owner.id, scopeType: "project" })).toBe("invalid_cursor");
      expect(outcome(fixture().store, { projectId: owner.id })).not.toBe(TABLES[table].outcome);
      expect(outcome(f.store, { projectId: owner.id })).toBe(TABLES[table].outcome);
    });

    it("merges the tracked projects and the requests of no project lazily in key order", () => {
      const f = fixture();
      const projects = Array.from({ length: 4 }, (_, index) => seed(f, table, 6, `merged-${index}`));
      for (let index = 0; index < 5; index += 1)
        TABLES[table].insert(f.db, null, `all-${index}`, at(1, index), "completed");
      const paused = seed(f, table, 3, "merged-paused");
      f.store.updateProject(paused.owner.id, { status: "paused" });
      const listed = idsOf(readAll(table, f.store, { limit: 5 }));
      const expected = (
        f.db
          .prepare(
            `SELECT id FROM ${table} WHERE project_id IS NULL OR project_id IN (SELECT value FROM json_each(?))
             ORDER BY requested_at DESC, walk_seq DESC`,
          )
          .all(JSON.stringify(projects.map((project) => project.owner.id))) as Array<{ id: string }>
      ).map((row) => row.id);
      expect(listed).toEqual(expected);
      expect(listed).toHaveLength(29);
    });

    it("shows a project's context the five newest open requests of that project and of no project", () => {
      const f = fixture();
      const owner = f.project(`open-${table}`);
      const other = f.project(`open-other-${table}`);
      const statuses = ["pending", "processing", "completed", "failed", "cancelled"];
      // An open report request carries its calendar (migration 56): take one the service wrote.
      f.store.createReportSynthesisRequest({ period: "day", date: "2026-01-02", timeZone: "UTC", idempotencyKey: "c" });
      const calendar = f.db
        .prepare("SELECT calendar_json, calendar_key FROM report_synthesis_requests WHERE idempotency_key = 'c'")
        .get() as { calendar_json: string; calendar_key: string };
      f.db.exec("DELETE FROM report_synthesis_requests");
      // The block is bounded however many rows are open; the index allows one a scope, so it is dropped here.
      f.db.exec("DROP INDEX idx_metadata_backfill_requests_open");
      for (let index = 0; index < 12; index += 1) {
        const projectId = [owner.id, null, other.id][index % 3]!;
        const id = `open-${index}`;
        TABLES[table].insert(f.db, projectId, id, at(1, index), "completed");
        f.db
          .prepare(
            table === "report_synthesis_requests"
              ? "UPDATE report_synthesis_requests SET status = ?, calendar_json = ?, calendar_key = ? WHERE id = ?"
              : "UPDATE metadata_backfill_requests SET status = ? WHERE id = ?",
          )
          .run(
            statuses[index % 5]!,
            ...(table === "report_synthesis_requests" ? [calendar.calendar_json, calendar.calendar_key] : []),
            id,
          );
      }
      const expected = (
        f.db
          .prepare(
            `SELECT id FROM ${table} WHERE (project_id = ? OR project_id IS NULL)
               AND status IN ('pending', 'processing') ORDER BY requested_at DESC, walk_seq DESC LIMIT 5`,
          )
          .all(owner.id) as Array<{ id: string }>
      ).map((row) => row.id);
      const context = f.store.getContext(owner.root);
      if (context.outcome !== "context") throw new Error(context.outcome);
      const block =
        table === "report_synthesis_requests"
          ? context.pendingRequests.reportSynthesis
          : context.pendingRequests.metadataBackfill;
      expect(block.map((request) => request.id)).toEqual(expected);
      expect(expected.length).toBeGreaterThan(0);
    });

    it("reads one request by its ID, and nothing for an ID of another table or project", () => {
      const f = fixture();
      const { owner } = seed(f, table, 6);
      const other = seed(f, table, 2);
      const id = sqlOrder(f.db, table, owner.id)[3]!;
      expect(idsOf(readAll(table, f.store, { requestId: id }))).toEqual([id]);
      expect(idsOf(readAll(table, f.store, { requestId: id, projectId: other.owner.id }))).toEqual([]);
      expect(idsOf(readAll(table, f.store, { requestId: "missing" }))).toEqual([]);
    });

    // VACUUM may renumber the rowid of a table without an INTEGER PRIMARY KEY, where walk_seq keeps its value.
    it("continues a cursor across a VACUUM and a rowid renumbering, missing and repeating nothing", () => {
      const f = fixture({ onDisk: true });
      const owner = f.project("vacuum");
      const ids = Array.from({ length: 12 }, (_, index) => `vacuum-${String(index).padStart(2, "0")}`);
      for (const id of ids) TABLES[table].insert(f.db, owner.id, id, at(1), "completed");
      const first = pageOf(table, TABLES[table].list(f.store, { projectId: owner.id, limit: 5 }));
      for (const id of ids.slice(0, 3)) f.db.prepare(`DELETE FROM ${table} WHERE id = ?`).run(id);
      f.db.exec("VACUUM");
      f.db.exec(`UPDATE ${table} SET rowid = rowid - 3`);
      const rest = readAll(table, f.store, { projectId: owner.id, limit: 5, cursor: nextCursor(first) });
      expect([...first.items.map((request) => request.id), ...idsOf(rest)]).toEqual(ids.slice(3).reverse());
    });

    it("leaves walk_seq out of an export, renumbers an import as it arrives and lists it by cursor", () => {
      const source = fixture();
      const { owner } = seed(source, table, 9);
      const bundle = source.store.exportProjectData({ type: "all" });
      const exported = (bundle.tables as Record<string, Array<Record<string, unknown>>>)[table]!;
      expect(exported).toHaveLength(9);
      for (const row of exported) expect(row).not.toHaveProperty("walk_seq");

      const target = fixture();
      seed(target, table, 40);
      expect(target.store.importProjectData({ bundle }).outcome).toBe("project_data_imported");
      const sourceSeqs = walkSeqs(source.db, table);
      const targetSeqs = walkSeqs(target.db, table);
      for (const id of sourceSeqs.keys()) expect(targetSeqs.get(id)).not.toBe(sourceSeqs.get(id));
      expect(new Set(targetSeqs.values()).size).toBe(targetSeqs.size);
      expectStampInvariant(target.db, "after the import");
      target.store.updateProject(owner.id, { status: "tracked" });
      const pages = readAll(table, target.store, { projectId: owner.id, limit: 4 });
      expect(idsOf(pages)).toEqual(sqlOrder(target.db, table, owner.id));
      expect(idsOf(pages)).toHaveLength(9);
    });

    it("keeps the rest listable and never reuses a value after a project is deleted", () => {
      const f = fixture({ onDisk: true });
      const keep = seed(f, table, 8, "keep");
      const gone = seed(f, table, 8, "gone");
      const first = pageOf(table, TABLES[table].list(f.store, { projectId: keep.owner.id, limit: 3 }));
      const highest = Math.max(...walkSeqs(f.db, table).values());
      expect(f.store.deleteProject(gone.owner.id, "Repro gone").outcome).toBe("project_deleted");
      expect(f.db.prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE project_id = ?`).get(gone.owner.id)).toEqual({
        n: 0,
      });
      const rest = readAll(table, f.store, { projectId: keep.owner.id, limit: 3, cursor: nextCursor(first) });
      const seen = [...first.items.map((request) => request.id), ...idsOf(rest)];
      expect(seen).toEqual(sqlOrder(f.db, table, keep.owner.id));
      const added = keep.add(4);
      expect(walkSeqs(f.db, table).get(added)).toBeGreaterThan(highest);
      expectStampInvariant(f.db, "after the deletion");
    });
  });
}
