import { describe, expect, it } from "vitest";
import {
  AGENT_ANSWER_CHARACTERS,
  KEYSET_CURSOR_SHAPES,
  itemWeight,
  listFrameLength,
  type ListFrame,
  type OutstandingItem,
  type OutstandingItemWalkResult,
} from "../../packages/core/src/index.js";
import { budgetViolation } from "../../packages/storage/src/query/read-budget.js";
import { withReadProbe } from "../../packages/storage/src/query/read-probe.js";
import { at, copyRows, fixture, type Fixture } from "../helpers/repro-fixture.js";

type Walked = Extract<OutstandingItemWalkResult, { outcome: "outstanding_items" }>;
type Store = Fixture["store"];

/** The answer budget the MCP uses, weighing the item as storage returns it. */
const ANSWER = {
  capacity: AGENT_ANSWER_CHARACTERS,
  frame: (frame: ListFrame) => listFrameLength("outstanding_items", KEYSET_CURSOR_SHAPES.outstandingIds, frame),
  weigh: (item: OutstandingItem) => itemWeight(item),
};

/** The text shape of the advisor's probe: mostly 80 to 320 characters, one item in 40 at the 4,000-character limit. */
function probeText(index: number): string {
  return `Step ${index} `.padEnd(index % 40 === 0 ? 4_000 : 80 + ((index * 37) % 240), "x");
}

/** One project with `count` pending items over `sessions` source Sessions; items share their copy's `created_at`. */
function seed(count: number, options: { sessions?: number; text?: (index: number) => string; f?: Fixture } = {}) {
  const f = options.f ?? fixture();
  const owner = f.project(`walk-${count}-${Math.random().toString(36).slice(2, 8)}`);
  const sessionIds = Array.from({ length: options.sessions ?? 1 }, (_, index) =>
    f.finalize(owner, `${owner.id}-s${index}`, {
      completedAt: at(1 + index),
      files: ["src/a.ts"],
      nextSteps: index === 0 ? ["Step 0"] : [],
    }),
  );
  const template = f.db.prepare("SELECT * FROM outstanding_items WHERE project_id = ?").get(owner.id) as Record<
    string,
    unknown
  >;
  const add = copyRows(f.db, "outstanding_items", template);
  let serial = 0;
  const insert = (sessionIndex: number) => {
    serial += 1;
    const id = `${owner.id.slice(0, 8)}-0000-4000-8000-${String(serial).padStart(12, "0")}`;
    add({
      id,
      source_session_id: sessionIds[sessionIndex % sessionIds.length],
      position: serial,
      text: (options.text ?? ((index: number) => `Step ${index}`))(serial),
      status: "pending",
    });
    return id;
  };
  for (let index = 1; index < count; index += 1) insert(index);
  return { f, owner, sessionIds, insert };
}

function pageOf(result: OutstandingItemWalkResult): Walked {
  if (result.outcome !== "outstanding_items") throw new Error(`Unexpected outcome ${result.outcome}.`);
  return result;
}

function nextCursor(page: Walked): string | undefined {
  return page.completeness.state === "partial" && "nextCursor" in page.completeness
    ? page.completeness.nextCursor
    : undefined;
}

/** Reads the whole walk, calling `between` after each page; returns the pages. */
function walk(store: Store, input: Record<string, unknown>, between?: (page: Walked, index: number) => void): Walked[] {
  const pages: Walked[] = [];
  let cursor: string | undefined;
  for (let index = 0; index < 10_000; index += 1) {
    const page = pageOf(store.walkOutstandingItems({ ...input, ...(cursor ? { cursor } : {}) }));
    pages.push(page);
    between?.(page, index);
    cursor = nextCursor(page);
    if (!cursor) return pages;
  }
  throw new Error("The walk did not end.");
}

/** The serialized answer of a page as the budget measures it: the page with its frame. */
function answerLength(page: Walked): number {
  return JSON.stringify({
    outcome: page.outcome,
    ...(page.project ? { project: page.project } : {}),
    items: page.items,
    completeness: page.completeness,
    ...(page.total === undefined ? {} : { total: page.total }),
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

describe("outstanding items' walk (keyset, pages cut by the answer budget)", () => {
  // Acceptance 1: page numbers saw 61 of 121 here (N / (1 + c) with c = 1).
  it("lists all 121 items when the reader closes every item it reads before the next page", () => {
    const { f, owner } = seed(121, { text: probeText });
    const seen: string[] = [];
    walk(f.store, { projectId: owner.id, budget: ANSWER }, (page) => {
      for (const item of page.items) {
        seen.push(item.id);
        f.store.updateOutstandingItemStatus(item.id, "completed", "web");
      }
    });
    expect(seen).toHaveLength(121);
    expect(new Set(seen).size).toBe(121);
  });

  // Acceptance 2: inserts, deletes, closes, reopens and rewritten Session times between pages.
  it.each([1, 101, 201])(
    "lists every item pending throughout exactly once over 100 random interleavings from %i on",
    (first) => {
      const f = fixture();
      let failures = 0;
      for (let run = first; run < first + 100; run += 1) {
        const next = random(run);
        const { owner, sessionIds, insert } = seed(60, { sessions: 6, f });
        const ids = () =>
          (
            f.db.prepare("SELECT id, status FROM outstanding_items WHERE project_id = ?").all(owner.id) as Array<{
              id: string;
              status: string;
            }>
          ).filter((row) => row.status === "pending");
        const initial = new Set(ids().map((row) => row.id));
        const touched = new Set<string>();
        const seen: string[] = [];
        walk(f.store, { projectId: owner.id, limit: 7 }, (page) => {
          seen.push(...page.items.map((item) => item.id));
          for (let step = 0; step < 3; step += 1) {
            const pending = ids();
            const pick = pending[Math.floor(next() * pending.length)]?.id;
            const action = Math.floor(next() * 5);
            if (action === 0) insert(Math.floor(next() * sessionIds.length));
            else if (action === 1 && pick) {
              touched.add(pick);
              f.db.prepare("DELETE FROM outstanding_items WHERE id = ?").run(pick);
            } else if (action === 2 && pick) {
              touched.add(pick);
              f.store.updateOutstandingItemStatus(pick, "completed", "web");
            } else if (action === 3) {
              const closed = f.db
                .prepare("SELECT id FROM outstanding_items WHERE project_id = ? AND status <> 'pending' LIMIT 1")
                .get(owner.id) as { id: string } | undefined;
              if (closed) {
                touched.add(closed.id);
                f.store.updateOutstandingItemStatus(closed.id, "pending", "web");
              }
            } else {
              // A Session finalized again moves its completion time; a walk key must not depend on it.
              const session = sessionIds[Math.floor(next() * sessionIds.length)]!;
              f.db
                .prepare("UPDATE sessions SET completed_at = ? WHERE id = ?")
                .run(at(1 + Math.floor(next() * 30), Math.floor(next() * 24)), session);
            }
          }
        });
        const throughout = [...initial].filter((id) => !touched.has(id));
        const missed = throughout.filter((id) => !seen.includes(id));
        const repeated = seen.length - new Set(seen).size;
        if (missed.length > 0 || repeated > 0) failures += 1;
      }
      expect(failures).toBe(0);
    },
  );

  // Acceptance 3, and the last page is complete, not partial (a source that ended has no look-ahead row).
  it("reads 121 items in at most four answers, each within the budget, none empty, the last complete", () => {
    const { f, owner } = seed(121, { text: probeText });
    const pages = walk(f.store, { projectId: owner.id, budget: ANSWER });
    expect(pages.length).toBeLessThanOrEqual(4);
    expect(pages.flatMap((page) => page.items)).toHaveLength(121);
    for (const page of pages) {
      expect(page.items.length).toBeGreaterThan(0);
      expect(answerLength(page)).toBeLessThanOrEqual(AGENT_ANSWER_CHARACTERS);
    }
    for (const page of pages.slice(0, -1)) expect(page.completeness).toMatchObject({ reason: "response_budget" });
    expect(pages.at(-1)!.completeness).toEqual({ state: "complete" });
    // The page is the longest prefix: F + its weights fit, and the next item would not have.
    for (const [index, page] of pages.slice(0, -1).entries()) {
      const used = ANSWER.frame(page) + page.items.reduce((sum, item) => sum + itemWeight(item), 0);
      expect(used).toBeLessThanOrEqual(AGENT_ANSWER_CHARACTERS);
      expect(used + itemWeight(pages[index + 1]!.items[0]!)).toBeGreaterThan(AGENT_ANSWER_CHARACTERS);
    }
  });

  it("ends a walk whose items fill exactly one page with a complete page, not a page of one item after it", () => {
    const { f, owner } = seed(3);
    const first = pageOf(f.store.walkOutstandingItems({ projectId: owner.id, limit: 3 }));
    expect(first.items).toHaveLength(3);
    expect(first.completeness).toEqual({ state: "complete" });
  });

  // Acceptance 4.
  it("returns an item larger than the budget alone, and the next page moves past it", () => {
    const { f, owner } = seed(3, { text: () => "x".repeat(4_000) });
    const tiny = { capacity: 100, frame: () => 0, weigh: (item: OutstandingItem) => itemWeight(item) };
    const pages = walk(f.store, { projectId: owner.id, budget: tiny });
    expect(pages.map((page) => page.items.length)).toEqual([1, 1, 1]);
    expect(new Set(pages.map((page) => page.items[0]!.id)).size).toBe(3);
  });

  // Acceptance 5: the budget path on a second page, with 4,000-character items among the rows.
  it("keeps a budget page inside the outstanding.walk read budget at 40 and 400 items with long items", () => {
    for (const count of [40, 400]) {
      const { f, owner } = seed(count, { text: probeText });
      const first = pageOf(f.store.walkOutstandingItems({ projectId: owner.id, budget: ANSWER }));
      const cursor = nextCursor(first);
      expect(cursor, `${count}`).toBeDefined();
      const { value, totals } = withReadProbe(f.db, () =>
        pageOf(f.store.walkOutstandingItems({ projectId: owner.id, budget: ANSWER, cursor })),
      );
      expect(budgetViolation("outstanding.walk", value.items.length, totals), `${count}`).toBeUndefined();
    }
  });

  // Acceptance 6 (storage half; the MCP refuses `page`).
  it("refuses a cursor of another filter, another project or another database", () => {
    const { f, owner } = seed(12);
    const other = seed(12, { f });
    const cursor = nextCursor(pageOf(f.store.walkOutstandingItems({ projectId: owner.id, limit: 5 })))!;
    const outcome = (store: Store, input: Record<string, unknown>) =>
      store.walkOutstandingItems({ ...input, cursor }).outcome;
    expect(outcome(f.store, { projectId: owner.id, status: "completed" })).toBe("invalid_cursor");
    expect(outcome(f.store, { projectId: other.owner.id })).toBe("invalid_cursor");
    expect(outcome(f.store, {})).toBe("invalid_cursor");
    const elsewhere = seed(12);
    expect(outcome(elsewhere.f.store, { projectId: owner.id })).not.toBe("outstanding_items");
    expect(outcome(f.store, { projectId: owner.id })).toBe("outstanding_items");
  });

  // Acceptance 7.
  it("counts the total on the first page only; a cursor page runs no COUNT(*)", () => {
    const { f, owner } = seed(30);
    const first = withReadProbe(f.db, () => pageOf(f.store.walkOutstandingItems({ projectId: owner.id, limit: 10 })));
    expect(first.value.total).toBe(30);
    expect([...first.totals.bySql.keys()].some((sql) => /^SELECT COUNT\(\*\) AS count/.test(sql))).toBe(true);
    const later = withReadProbe(f.db, () =>
      pageOf(f.store.walkOutstandingItems({ projectId: owner.id, limit: 10, cursor: nextCursor(first.value) })),
    );
    expect(later.value.total).toBeUndefined();
    expect([...later.totals.bySql.keys()].some((sql) => /^SELECT COUNT\(\*\) AS count/.test(sql))).toBe(false);
    expect(later.totals.aggregatedRows).toBe(0);
  });

  // Acceptance 8.
  it("merges the projects of a read across them lazily, in walk order, reading one head row per project", () => {
    const f = fixture();
    const projects = Array.from({ length: 4 }, () => seed(1, { f }));
    // Interleaved arrivals across the four projects.
    for (let round = 0; round < 30; round += 1) for (const project of projects) project.insert(0);
    const order = (
      f.db.prepare("SELECT id FROM outstanding_items WHERE status = 'pending' ORDER BY walk_seq").all() as Array<{
        id: string;
      }>
    ).map((row) => row.id);
    const pages = walk(f.store, { limit: 10 });
    expect(pages.flatMap((page) => page.items.map((item) => item.id))).toEqual(order);
    expect(pages[0]!.total).toBe(order.length);
    const { value, totals } = withReadProbe(f.db, () =>
      pageOf(f.store.walkOutstandingItems({ limit: 10, cursor: nextCursor(pages[0]!) })),
    );
    expect(value.items).toHaveLength(10);
    expect(budgetViolation("outstanding.walk", value.items.length, totals, projects.length)).toBeUndefined();
  });

  it("names a scoped read's project once and keeps the IDs projection on the same walk and cursor", () => {
    const { f, owner } = seed(12);
    const first = pageOf(f.store.walkOutstandingItems({ projectId: owner.id, limit: 5 }));
    expect(first.project).toEqual({ id: owner.id, name: expect.any(String) });
    const ids = f.store.listOutstandingItemIds({ projectId: owner.id, limit: 5 });
    if (ids.outcome !== "outstanding_item_ids") throw new Error(ids.outcome);
    expect(ids.itemIds).toEqual(first.items.map((item) => item.id));
    const across = pageOf(f.store.walkOutstandingItems({ limit: 5 }));
    expect(across.project).toBeUndefined();
  });
});
