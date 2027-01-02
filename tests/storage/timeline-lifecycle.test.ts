// A timeline read leaves nothing behind on its connection, however the page ends: the read transaction is over, every
// statement it opened is closed, another connection can write and truncate the WAL, the reader sees that write, and the
// writer saw no write from the read. Through the full entry `getTimeline`, on a WAL database file with two connections.
import { mkdirSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { Completeness, TimelineQuery, TimelineResult } from "../../packages/core/src/index.js";
import { LATEST_SCHEMA_VERSION } from "../../packages/storage/src/schema-migrations.js";
import { databaseUnavailableReason } from "../../packages/storage/src/sqlite-errors.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { copyRows } from "../helpers/repro-fixture.js";
import { makeTemporaryDirectory } from "../helpers/temporary-directory.js";

// These rules are about a spent meter, whatever the constant: at 1 the meter is the page's own limit, so small worlds
// reach it. link-candidate-limit.test.ts runs the real constant.
vi.mock("../../packages/storage/src/query/link-candidates.js", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  LINK_CANDIDATE_METER: 1,
}));

type Injection = {
  prepare?: (sql: string) => boolean;
  execute?: (sql: string) => boolean;
  rowOf?: { sql: RegExp; at: number };
};

const RANGE = { from: "2031-03-01", to: "2031-03-31", timeZone: "UTC" } as const;
const minute = (index: number) => new Date(Date.UTC(2031, 2, 2) + index * 60_000).toISOString();
const ANCHOR_STATEMENTS = /page_anchors/;
const ANCHORED_READ = /CROSS JOIN session_links l\b/;
const DAY_BUCKETS = /FROM json_each\(\?\) day/;

const directory = makeTemporaryDirectory("work-intelligence-timeline-lifecycle-");
const path = join(directory, "timeline.sqlite");
let store: WorkIntelligenceStore;
let reader: DatabaseSync;
let writer: DatabaseSync;
let injection: Injection = {};
const open = new Set<object>();
let anchorExecutions = 0;
let hub = "";

function nextOf(completeness: Completeness): string | undefined {
  return completeness.state === "partial" && "nextCursor" in completeness ? completeness.nextCursor : undefined;
}

function timelineOf(result: TimelineResult) {
  if (result.outcome !== "timeline") throw new Error(`Expected a timeline: ${result.outcome}`);
  return result;
}

/** Wraps the store's statements: every iterator is tracked until it ends or is closed, and failures can be injected. */
function instrument(db: DatabaseSync): void {
  const prepare = db.prepare.bind(db);
  db.prepare = ((sql: string) => {
    if (injection.prepare?.(sql)) throw new Error("injected prepare failure");
    const statement = prepare(sql);
    const counted = ANCHOR_STATEMENTS.test(sql);
    for (const method of ["run", "get", "all"] as const) {
      const original = statement[method].bind(statement) as (...values: never[]) => unknown;
      (statement as unknown as Record<string, unknown>)[method] = (...values: never[]) => {
        if (counted) anchorExecutions += 1;
        if (injection.execute?.(sql)) throw new Error("injected execution failure");
        return original(...values);
      };
    }
    const iterate = statement.iterate.bind(statement) as (...values: never[]) => Iterator<unknown>;
    statement.iterate = ((...values: never[]) => {
      if (counted) anchorExecutions += 1;
      const inner = iterate(...values);
      const entry = {};
      open.add(entry);
      let pulled = 0;
      return {
        next() {
          pulled += 1;
          const rowOf = injection.rowOf;
          if (rowOf && rowOf.sql.test(sql) && pulled === rowOf.at) throw new Error("injected row failure");
          const result = inner.next();
          if (result.done) open.delete(entry);
          return result;
        },
        return(value?: unknown) {
          open.delete(entry);
          return inner.return?.(value) ?? { done: true, value: undefined };
        },
        [Symbol.iterator]() {
          return this;
        },
      };
    }) as never;
    return statement;
  }) as typeof db.prepare;
}

function dataVersion(db: DatabaseSync): number {
  return (db.prepare("PRAGMA data_version").get() as { data_version: number }).data_version;
}

/**
 * Runs `read` and asserts the six lifecycle facts after it returned or threw, then that the same query read again with
 * nothing injected equals a clean read of it. Returns what `read` returned or threw.
 */
function settled(read: () => TimelineResult, again: TimelineQuery): { value?: TimelineResult; error?: unknown } {
  const readerBefore = dataVersion(reader);
  const writerBefore = dataVersion(writer);
  open.clear();
  anchorExecutions = 0;
  let outcome: { value?: TimelineResult; error?: unknown };
  try {
    outcome = { value: read() };
  } catch (error) {
    outcome = { error };
  }
  const anchors = anchorExecutions;
  injection = {};
  expect(reader.isTransaction).toBe(false);
  expect(open.size).toBe(0);
  // The read wrote nothing the writer can see.
  expect(dataVersion(writer)).toBe(writerBefore);
  writer.prepare("INSERT INTO lifecycle_probe (x) VALUES (1)").run();
  const checkpoint = writer.prepare("PRAGMA wal_checkpoint(TRUNCATE)").get() as { busy: number };
  expect(checkpoint.busy).toBe(0);
  expect(statSync(`${path}-wal`).size).toBe(0);
  expect(dataVersion(reader)).toBeGreaterThan(readerBefore);
  const repeat = store.getTimeline({ ...RANGE, ...again });
  expect(repeat).toEqual(clean(again));
  anchorExecutions = anchors;
  return outcome;
}

/** The query read on a connection of its own, with nothing instrumented. */
function clean(query: TimelineQuery): TimelineResult {
  const other = new WorkIntelligenceStore(path, { mode: "existing", expectedSchemaVersion: LATEST_SCHEMA_VERSION });
  try {
    return other.getTimeline({ ...RANGE, ...query });
  } finally {
    other.close();
  }
}

beforeAll(() => {
  store = new WorkIntelligenceStore(path);
  const roots = ["main", "other"].map((name) => {
    const root = join(directory, name);
    mkdirSync(root, { recursive: true });
    const project = store.addProject(`Lifecycle ${name}`, root);
    store.updateProject(project.id, { status: "tracked" });
    return { id: project.id, root };
  });
  reader = (store as unknown as { db: DatabaseSync }).db;
  const template = store.finalizeSession({
    projectRoot: roots[0]!.root,
    idempotencyKey: "template",
    title: "Template",
    summary: "Template summary.",
    completedAt: "2030-01-01T00:00:00.000Z",
    workSummary: { outcomes: ["Outcome"], scope: ["src"], decisions: [], verification: [], nextSteps: [] },
    changedFiles: [],
    verification: { status: "passed" },
  });
  if (template.outcome !== "finalized") throw new Error("Could not finalize the template.");
  const knowledge = store.recordKnowledge(
    {
      projectRoot: roots[0]!.root,
      idempotencyKey: "k-template",
      kind: "gotcha",
      title: "Template",
      body: "Template body.",
    },
    "agent",
  );
  if (knowledge.outcome !== "knowledge_recorded") throw new Error("Could not record the template.");
  const addSession = copyRows(
    reader,
    "sessions",
    reader.prepare("SELECT * FROM sessions WHERE id = ?").get(template.session.id) as Record<string, unknown>,
  );
  const addKnowledge = copyRows(
    reader,
    "knowledge",
    reader.prepare("SELECT * FROM knowledge WHERE id = ?").get(knowledge.knowledge.id) as Record<string, unknown>,
  );
  const insertLink = reader.prepare(
    `INSERT INTO session_links (id, session_id, related_session_id, relation, source, created_at)
     VALUES (?, ?, ?, ?, 'web', '2031-03-01T00:00:00.000Z')`,
  );
  let links = 0;
  const link = (from: string, to: string, relation: "related" | "continues") =>
    insertLink.run(`l-${String((links += 1)).padStart(5, "0")}`, from, to, relation);
  const id = (index: number) => `s-${String(index).padStart(3, "0")}`;
  reader.exec("BEGIN");
  for (let index = 0; index < 60; index += 1) {
    const project = roots[index % 3 === 0 ? 1 : 0]!;
    addSession({ id: id(index), idempotency_key: id(index), project_id: project.id, completed_at: minute(index * 5) });
  }
  for (let index = 0; index < 8; index += 1) {
    const key = `k-${index}`;
    addKnowledge({
      id: key,
      idempotency_key: key,
      created_at: minute(index * 37 + 2),
      updated_at: minute(index * 37 + 2),
    });
  }
  // Sessions newer than s-000 point to it: rows under s-000, the oldest, so pages end inside them.
  for (let index = 1; index < 60; index += 1) link(id(index), id(0), index % 2 ? "related" : "continues");
  for (let index = 2; index < 40; index += 2) link(id(1), id(index), "continues");
  // An oldest hub over 40 Sessions completed after the range: candidates a page passes over.
  hub = "hub-000";
  addSession({ id: hub, idempotency_key: hub, project_id: roots[0]!.id, completed_at: minute(-100) });
  for (let index = 0; index < 40; index += 1) {
    const late = `late-${index}`;
    addSession({ id: late, idempotency_key: late, project_id: roots[0]!.id, completed_at: "2031-04-05T00:00:00.000Z" });
    link(late, hub, "related");
  }
  reader.exec("COMMIT");
  writer = new DatabaseSync(path);
  writer.exec("CREATE TABLE lifecycle_probe (x)");
  instrument(reader);
});

afterAll(() => {
  writer.close();
  store.close();
  rmSync(directory, { recursive: true, force: true });
});

/** Every page of a walk of `query`, each read through `settled`, with the anchor-list executions it ran. */
function settledWalk(query: TimelineQuery) {
  const pages: Array<{ page: ReturnType<typeof timelineOf>; anchors: number; cursor?: string }> = [];
  let cursor: string | undefined;
  do {
    const at = cursor;
    const { value } = settled(() => store.getTimeline({ ...RANGE, ...query, cursor: at }), { ...query, cursor: at });
    const page = timelineOf(value!);
    pages.push({ page, anchors: anchorExecutions, ...(at === undefined ? {} : { cursor: at }) });
    cursor = nextOf(page.completeness);
  } while (cursor);
  return pages;
}

/** A cursor of `query` whose page satisfies `match`. */
function cursorWhere(query: TimelineQuery, match: (page: ReturnType<typeof timelineOf>) => boolean): string {
  let cursor: string | undefined;
  for (;;) {
    const page = timelineOf(store.getTimeline({ ...RANGE, ...query, cursor }));
    const next = nextOf(page.completeness);
    if (next === undefined) throw new Error("No page matched.");
    if (match(page)) return next;
    cursor = next;
  }
}

describe("timeline read lifecycle: pages that end normally", () => {
  it("a complete first page: one anchor list (7 executions)", () => {
    const { value } = settled(() => store.getTimeline({ ...RANGE, limit: 500 }), { limit: 500 });
    expect(timelineOf(value!).completeness.state).toBe("complete");
    expect(anchorExecutions).toBe(7);
  });

  it("a first page cut at its limit", () => {
    const { value } = settled(() => store.getTimeline({ ...RANGE, limit: 5 }), { limit: 5 });
    expect(timelineOf(value!).completeness).toMatchObject({ state: "partial", reason: "page_limit" });
    expect(anchorExecutions).toBe(7);
  });

  it("every page of a limit-1 walk: cursors at Knowledge events, at Sessions, inside link rows, look-ahead only", () => {
    const pages = settledWalk({ limit: 1 });
    // A page whose one row is a Session that still has candidates reads only their look-ahead row.
    const counts = new Set(pages.map((entry) => entry.anchors));
    expect([...counts].every((count) => [0, 7, 14].includes(count))).toBe(true);
    expect(counts).toContain(14);
    const afterEvent = pages.findIndex((entry) => entry.page.knowledgeEvents.length === 1);
    expect(afterEvent).toBeGreaterThanOrEqual(0);
    expect([0, 7]).toContain(pages[afterEvent + 1]!.anchors);
    expect(pages.flatMap((entry) => entry.page.links)).toHaveLength(59 + 19);
  });
});

describe("timeline read lifecycle: pages that stop early", () => {
  it("pages that spend their work budget and pages cut at their limit inside a Session's link rows", () => {
    const pages = settledWalk({ limit: 10 });
    const reasons = pages.map(({ page }) => (page.completeness.state === "partial" ? page.completeness.reason : "end"));
    expect(reasons).toContain("work_budget");
    expect(pages.some(({ page, anchors }) => anchors === 14 && page.links.length > 0)).toBe(true);
    expect(pages.flatMap((entry) => entry.page.links)).toHaveLength(59 + 19);
  });
});

describe("timeline read lifecycle: reads that throw", () => {
  it.each([
    ["the anchor list's fill", () => ({ prepare: (sql: string) => /INSERT INTO temp\.page_anchors/.test(sql) })],
    [
      "the third anchored statement's prepare",
      () => {
        let prepared = 0;
        return { prepare: (sql: string) => ANCHORED_READ.test(sql) && ++prepared === 3 };
      },
    ],
    ["the third row of an anchored read, pulled lazily", () => ({ rowOf: { sql: ANCHORED_READ, at: 3 } })],
    ["the first row of an anchored read", () => ({ rowOf: { sql: ANCHORED_READ, at: 1 } })],
    ["the totals after the page", () => ({ execute: (sql: string) => DAY_BUCKETS.test(sql) })],
  ] as const)("rethrows a failure of %s and leaves nothing open", (_, failure: () => Injection) => {
    injection = failure();
    const { error } = settled(() => store.getTimeline({ ...RANGE, limit: 50 }), { limit: 50 });
    expect(String(error)).toMatch(/injected/);
  });

  it("recovers when the first read on a connection fails before its table was ever committed", () => {
    const fresh = new WorkIntelligenceStore(path, { mode: "existing", expectedSchemaVersion: LATEST_SCHEMA_VERSION });
    try {
      const db = (fresh as unknown as { db: DatabaseSync }).db;
      const prepare = db.prepare.bind(db);
      db.prepare = ((sql: string) => {
        if (/INSERT INTO temp\.page_anchors/.test(sql)) throw new Error("injected fill failure");
        return prepare(sql);
      }) as typeof db.prepare;
      expect(() => fresh.getTimeline({ ...RANGE, limit: 50 })).toThrow(/injected/);
      db.prepare = prepare;
      expect(db.isTransaction).toBe(false);
      expect(db.prepare("SELECT name FROM sqlite_temp_master WHERE name = 'page_anchors'").get()).toBeUndefined();
      expect(fresh.getTimeline({ ...RANGE, limit: 50 })).toEqual(clean({ limit: 50 }));
    } finally {
      fresh.close();
    }
  });
});

describe("timeline read on other connection modes", () => {
  it("reads the same pages on a store opened read-only, which still refuses writes", () => {
    const readOnly = new WorkIntelligenceStore(path, {
      mode: "read-only",
      expectedSchemaVersion: LATEST_SCHEMA_VERSION,
    });
    try {
      const atEvent = cursorWhere({ limit: 3 }, (page) => page.knowledgeEvents.length > 0 && page.links.length === 0);
      const atSession = cursorWhere({ limit: 10 }, (page) => page.links.length > 0);
      for (const query of [{ limit: 10 }, { limit: 3, cursor: atEvent }, { limit: 10, cursor: atSession }]) {
        expect(readOnly.getTimeline({ ...RANGE, ...query })).toEqual(clean(query));
      }
      const db = (readOnly as unknown as { db: DatabaseSync }).db;
      expect(() => db.exec("INSERT INTO lifecycle_probe (x) VALUES (2)")).toThrow(/readonly/);
    } finally {
      readOnly.close();
    }
  });

  it("fails as read_only under query_only, which refuses the anchor table, and reads again once it is off", () => {
    const db = new WorkIntelligenceStore(path, { mode: "existing", expectedSchemaVersion: LATEST_SCHEMA_VERSION });
    const connection = (db as unknown as { db: DatabaseSync }).db;
    try {
      connection.exec("PRAGMA query_only = ON");
      let error: unknown;
      try {
        db.getTimeline({ ...RANGE, limit: 10 });
      } catch (thrown) {
        error = thrown;
      }
      expect(databaseUnavailableReason(error)).toBe("read_only");
      expect(connection.isTransaction).toBe(false);
      connection.exec("PRAGMA query_only = OFF");
      expect(db.getTimeline({ ...RANGE, limit: 10 })).toEqual(clean({ limit: 10 }));
    } finally {
      db.close();
    }
  });
});
