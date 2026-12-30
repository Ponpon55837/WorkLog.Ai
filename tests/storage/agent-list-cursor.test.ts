import { describe, expect, it } from "vitest";
import type { Completeness } from "../../packages/core/src/index.js";
import { withReadProbe } from "../../packages/storage/src/query/read-probe.js";
import { at, copyRows, fixture, type Fixture } from "../helpers/repro-fixture.js";
import { useSequentialIds } from "../helpers/sequential-ids.js";

// Pages compared at two history sizes read the newest rows alike (useSequentialIds).
useSequentialIds();

type Store = Fixture["store"];
type Page = { items: Array<{ id: string }>; completeness: Completeness };

function nextCursor(page: Page): string | undefined {
  return page.completeness.state === "partial" && "nextCursor" in page.completeness
    ? page.completeness.nextCursor
    : undefined;
}

function pageOf<T extends { outcome: string }>(result: T, outcome: string): Extract<T, Page> {
  if (result.outcome !== outcome) throw new Error(`Unexpected outcome ${result.outcome}.`);
  return result as Extract<T, Page>;
}

/** Reads a list to its end, calling `between` after each page; returns the pages. */
function readAll(read: (cursor: string | undefined) => Page, between?: (page: Page) => void): Page[] {
  const pages: Page[] = [];
  let cursor: string | undefined;
  for (let index = 0; index < 10_000; index += 1) {
    const page = read(cursor);
    pages.push(page);
    between?.(page);
    cursor = nextCursor(page);
    if (!cursor) return pages;
  }
  throw new Error("The list did not end.");
}

/** A small deterministic generator, so a failing interleaving can be replayed by its seed. */
function random(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state * 1_664_525 + 1_013_904_223) >>> 0;
    return state / 2 ** 32;
  };
}

/** Times on a coarse grid (hours of three days), so many rows tie on the time and only the unique tail orders them. */
const coarse = (next: () => number) => at(1 + Math.floor(next() * 3), Math.floor(next() * 24));

let serial = 0;
const uniqueId = (prefix: string) => {
  serial += 1;
  return `${prefix}-0000-4000-8000-${String(serial).padStart(12, "0")}`;
};

/** One tracked project with `count` finalized Sessions copied from one template, completed on the coarse grid. */
function seedSessions(f: Fixture, count: number, next: () => number) {
  const owner = f.project(`sessions-${Math.random().toString(36).slice(2, 8)}`);
  f.finalize(owner, `${owner.id}-template`, { completedAt: at(1), files: ["src/a.ts"] });
  const template = f.db.prepare("SELECT * FROM sessions WHERE project_id = ?").get(owner.id) as Record<string, unknown>;
  const add = copyRows(f.db, "sessions", template);
  const insert = () => {
    const id = uniqueId("sess");
    add({ id, idempotency_key: id, external_session_id: null, completed_at: coarse(next) });
  };
  for (let index = 1; index < count; index += 1) insert();
  return { owner, insert };
}

/** One tracked project with `count` active Knowledge records copied from one template, edited on the coarse grid. */
function seedKnowledge(f: Fixture, count: number, next: () => number, body = (index: number) => `Rule body ${index}.`) {
  const owner = f.project(`knowledge-${Math.random().toString(36).slice(2, 8)}`);
  const recorded = f.store.recordKnowledge(
    {
      projectRoot: owner.root,
      idempotencyKey: `${owner.id}-template`,
      kind: "gotcha",
      title: "Template rule",
      body: body(0),
    },
    "agent",
  );
  if (recorded.outcome !== "knowledge_recorded") throw new Error(recorded.outcome);
  const template = f.db.prepare("SELECT * FROM knowledge WHERE project_id = ?").get(owner.id) as Record<
    string,
    unknown
  >;
  const add = copyRows(f.db, "knowledge", template);
  let index = 0;
  const insert = () => {
    index += 1;
    const id = uniqueId("know");
    const stamp = coarse(next);
    add({
      id,
      idempotency_key: id,
      title: `Window rule ${index}`,
      body: body(index),
      created_at: stamp,
      updated_at: stamp,
    });
  };
  f.db.exec("BEGIN");
  for (let made = 1; made < count; made += 1) insert();
  f.db.exec("COMMIT");
  return { owner, insert };
}

/**
 * Reads a display list across random writes between pages and checks the rows whose key did not move: each listed
 * exactly once. A row whose time was rewritten, or that left the list and came back, may be listed twice or not at all.
 */
function interleave(
  runs: number,
  setup: (
    f: Fixture,
    next: () => number,
  ) => {
    eligible: () => string[];
    read: (cursor: string | undefined) => Page;
    write: (next: () => number, touched: Set<string>) => void;
  },
): number {
  const f = fixture();
  let failures = 0;
  for (let run = 0; run < runs; run += 1) {
    const next = random(run + 1);
    const list = setup(f, next);
    const initial = new Set(list.eligible());
    const touched = new Set<string>();
    const seen: string[] = [];
    readAll(list.read, (page) => {
      seen.push(...page.items.map((item) => item.id));
      for (let step = 0; step < 3; step += 1) list.write(next, touched);
    });
    const kept = [...initial].filter((id) => !touched.has(id));
    const missed = kept.filter((id) => !seen.includes(id));
    const repeated = kept.filter((id) => seen.indexOf(id) !== seen.lastIndexOf(id));
    if (missed.length > 0 || repeated.length > 0) failures += 1;
  }
  return failures;
}

function pick(f: Fixture, sql: string, parameters: unknown[], next: () => number): string | undefined {
  const rows = f.db.prepare(sql).all(...(parameters as never[])) as Array<{ id: string }>;
  return rows[Math.floor(next() * rows.length)]?.id;
}

describe("the Agent's Session list by cursor (keyset on completed_at, walk_seq)", () => {
  // Card 1 acceptance 2, display version: inserts, voids, restores and rewritten completion times between pages.
  it("lists every Session that kept its place exactly once over 300 random interleavings", () => {
    const failures = interleave(300, (f, next) => {
      const { owner, insert } = seedSessions(f, 30, next);
      const live = "SELECT id FROM sessions WHERE project_id = ? AND voided_at IS NULL";
      return {
        eligible: () => (f.db.prepare(live).all(owner.id) as Array<{ id: string }>).map((row) => row.id),
        read: (cursor) =>
          pageOf(
            f.store.listSessionsForAgent({ projectId: owner.id, limit: 5, ...(cursor ? { cursor } : {}) }),
            "sessions",
          ),
        write: (random, touched) => {
          const action = Math.floor(random() * 4);
          if (action === 0) return insert();
          const id = pick(f, action === 2 ? live.replace("IS NULL", "IS NOT NULL") : live, [owner.id], random);
          if (!id) return;
          touched.add(id);
          if (action === 1) f.db.prepare("UPDATE sessions SET voided_at = ? WHERE id = ?").run(at(5), id);
          else if (action === 2) f.db.prepare("UPDATE sessions SET voided_at = NULL WHERE id = ?").run(id);
          else f.db.prepare("UPDATE sessions SET completed_at = ? WHERE id = ?").run(coarse(random), id);
        },
      };
    });
    expect(failures).toBe(0);
  });

  // Card 1 acceptance 6: a cursor belongs to its query, its scope and its database.
  it("refuses a cursor of another query, another project or another database", () => {
    const f = fixture();
    const next = random(7);
    const { owner } = seedSessions(f, 12, next);
    const other = seedSessions(f, 12, next);
    const first = pageOf(f.store.listSessionsForAgent({ projectId: owner.id, limit: 5 }), "sessions");
    const cursor = nextCursor(first)!;
    const outcome = (store: Store, input: Record<string, unknown>) =>
      store.listSessionsForAgent({ ...input, limit: 5, cursor }).outcome;
    expect(outcome(f.store, { projectId: owner.id, q: "summary" })).toBe("invalid_cursor");
    expect(outcome(f.store, { projectId: owner.id, voided: "include" })).toBe("invalid_cursor");
    expect(outcome(f.store, { projectId: other.owner.id })).toBe("invalid_cursor");
    expect(outcome(f.store, {})).toBe("invalid_cursor");
    const elsewhere = fixture();
    seedSessions(elsewhere, 3, next);
    expect(outcome(elsewhere.store, { projectId: owner.id })).not.toBe("sessions");
    expect(outcome(f.store, { projectId: owner.id })).toBe("sessions");
    expect(first).toMatchObject({ project: { id: owner.id, name: expect.any(String) } });
  });
});

describe("the Agent's Knowledge list by cursor (keyset on updated_at, walk_seq)", () => {
  // Card 1 acceptance 2, display version: inserts, archives, restores and edits between pages.
  it("lists every record that kept its place exactly once over 300 random interleavings", () => {
    const failures = interleave(300, (f, next) => {
      const { owner, insert } = seedKnowledge(f, 30, next);
      const active = "SELECT id FROM knowledge WHERE project_id = ? AND status = 'active'";
      return {
        eligible: () => (f.db.prepare(active).all(owner.id) as Array<{ id: string }>).map((row) => row.id),
        read: (cursor) =>
          pageOf(
            f.store.searchKnowledgeCompactForAgent({ projectId: owner.id, limit: 5, ...(cursor ? { cursor } : {}) }),
            "knowledge",
          ),
        write: (random, touched) => {
          const action = Math.floor(random() * 4);
          if (action === 0) return insert();
          const id = pick(f, action === 2 ? active.replace("'active'", "'archived'") : active, [owner.id], random);
          if (!id) return;
          touched.add(id);
          if (action === 1) f.db.prepare("UPDATE knowledge SET status = 'archived' WHERE id = ?").run(id);
          else if (action === 2) f.db.prepare("UPDATE knowledge SET status = 'active' WHERE id = ?").run(id);
          else f.db.prepare("UPDATE knowledge SET updated_at = ? WHERE id = ?").run(coarse(random), id);
        },
      };
    });
    expect(failures).toBe(0);
  });

  // Card 1 acceptance 6, and card 2: the query's words and the status are part of the cursor's filter.
  it("refuses a cursor of another query, status, kind, project or database", () => {
    const f = fixture();
    const next = random(11);
    const { owner } = seedKnowledge(f, 12, next);
    const other = seedKnowledge(f, 12, next);
    const first = pageOf(f.store.searchKnowledgeForAgent({ projectId: owner.id, q: "rule", limit: 5 }), "knowledge");
    const cursor = nextCursor(first)!;
    expect(cursor).toBeDefined();
    const outcome = (store: Store, input: Record<string, unknown>) =>
      store.searchKnowledgeForAgent({ ...input, limit: 5, cursor }).outcome;
    expect(outcome(f.store, { projectId: owner.id, q: "window" })).toBe("invalid_cursor");
    expect(outcome(f.store, { projectId: owner.id })).toBe("invalid_cursor");
    expect(outcome(f.store, { projectId: owner.id, q: "rule", status: "archived" })).toBe("invalid_cursor");
    expect(outcome(f.store, { projectId: owner.id, q: "rule", kind: "decision" })).toBe("invalid_cursor");
    expect(outcome(f.store, { projectId: other.owner.id, q: "rule" })).toBe("invalid_cursor");
    const elsewhere = fixture();
    seedKnowledge(elsewhere, 3, next);
    expect(outcome(elsewhere.store, { projectId: owner.id, q: "rule" })).not.toBe("knowledge");
    // The same words spelled with other spacing are the same query.
    expect(outcome(f.store, { projectId: owner.id, q: "  rule " })).toBe("knowledge");
  });

  // Card 2: a query's page stops when it is full instead of first collecting every matching ID.
  it("reads a query's first page without collecting its matches: rows read do not grow with them", () => {
    const measure = (count: number) => {
      const f = fixture();
      const { owner } = seedKnowledge(f, count, random(count));
      const { value, totals } = withReadProbe(f.db, () =>
        pageOf(
          f.store.searchKnowledgeCompactForAgent({ projectId: owner.id, q: "window rule", limit: 5 }),
          "knowledge",
        ),
      );
      expect(value.items).toHaveLength(5);
      expect(value.completeness).toMatchObject({ state: "partial", reason: "page_limit" });
      // The first page's exact total is a COUNT of every match, run once; the page beside it stays as it is held here.
      const counts = [...totals.bySql].filter(([sql]) => /^SELECT COUNT\(\*\) AS count\b/.test(sql));
      expect(counts.map(([, work]) => work.executions)).toEqual([1]);
      const [[, total]] = counts as [(typeof counts)[number]];
      return {
        rows: totals.rows - total.rows,
        vmSteps: totals.vmSteps === undefined ? undefined : totals.vmSteps - total.vmSteps!,
      };
    };
    const small = measure(100);
    const large = measure(400);
    // The page, its look-ahead row and the scope's fixed reads; collecting the IDs read every match (99 and 399).
    expect(large.rows).toBe(small.rows);
    expect(large.rows).toBeLessThan(20);
    if (small.vmSteps !== undefined && large.vmSteps !== undefined) expect(large.vmSteps).toBe(small.vmSteps);
  });

  // Next-fit prefix paging reads the page and the one row that did not fit, never `limit` rows to trim afterwards.
  it("stops reading at the row that does not fit the budget instead of reading limit rows", () => {
    const f = fixture();
    const knowledge = seedKnowledge(f, 100, random(5)).owner;
    const sessions = seedSessions(f, 100, random(6)).owner;
    const budget = { capacity: 300, frame: () => 0, weigh: () => 100 };
    const knowledgePage = withReadProbe(f.db, () =>
      pageOf(
        f.store.searchKnowledgeCompactForAgent({ projectId: knowledge.id, q: "window rule", limit: 255, budget }),
        "knowledge",
      ),
    );
    const sessionPage = withReadProbe(f.db, () =>
      f.store.listSessionsForAgent({ projectId: sessions.id, limit: 131, budget }),
    );
    for (const { value, totals } of [knowledgePage, sessionPage]) {
      if (value.outcome !== "knowledge" && value.outcome !== "sessions") throw new Error(value.outcome);
      expect(value.items).toHaveLength(3);
      expect(value.completeness).toMatchObject({ state: "partial", reason: "response_budget" });
      expect(totals.rows).toBeLessThan(20);
    }
  });

  it("merges the tracked projects of a read across them in key order", () => {
    const f = fixture();
    const next = random(3);
    seedKnowledge(f, 15, next);
    seedKnowledge(f, 15, next);
    const order = (
      f.db
        .prepare("SELECT id FROM knowledge WHERE status = 'active' ORDER BY updated_at DESC, walk_seq DESC")
        .all() as Array<{
        id: string;
      }>
    ).map((row) => row.id);
    const pages = readAll((cursor) =>
      pageOf(f.store.searchKnowledgeCompactForAgent({ limit: 7, ...(cursor ? { cursor } : {}) }), "knowledge"),
    );
    expect(pages.flatMap((page) => page.items.map((item) => item.id))).toEqual(order);
  });
});
