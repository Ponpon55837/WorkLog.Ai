// relatedPending ranks every pending item in scope (#659): its two callers, its scope, its marks and what it reads.
import type { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import type { ScanCompleteness } from "../../packages/core/src/index.js";
import { MAX_STORED_CHANGED_FILES_JSON_BYTES } from "../../packages/storage/src/applies-to-match.js";
import type { OutstandingItemFocus, RelatedPendingItem } from "../../packages/storage/src/outstanding-item-service.js";
import { vmStepsAvailable, withReadProbe } from "../../packages/storage/src/query/read-probe.js";
import { capture, explain } from "../helpers/query-plan.js";
import { at, copyRows, fixture, type Fixture } from "../helpers/repro-fixture.js";

/** Two more than the 2,000 newest items that were once the only ones ranked. */
const MANY = 2_002;
const SEEDED = { timeout: 120_000 };

type Answer = { items: RelatedPendingItem[]; total: number; completeness: ScanCompleteness };
type Owner = ReturnType<Fixture["project"]>;

function relatedPending(f: Fixture, input: OutstandingItemFocus): Answer {
  return (
    f.store as unknown as { outstandingItems: { relatedPending(input: OutstandingItemFocus): Answer } }
  ).outstandingItems.relatedPending(input);
}

/** Adds `count` pending items `text` to a new Session of `owner`. */
function addItems(f: Fixture, owner: Owner, key: string, count: number, text: string, day = 10) {
  const source = f.finalize(owner, key, { completedAt: at(day), files: [], nextSteps: [text] });
  const template = f.db.prepare("SELECT * FROM outstanding_items WHERE source_session_id = ?").get(source) as Record<
    string,
    unknown
  >;
  const add = copyRows(f.db, "outstanding_items", template);
  f.db.exec("BEGIN");
  for (let item = 1; item < count; item += 1) add({ id: `${key}-${item}`, position: item });
  f.db.exec("COMMIT");
  return source;
}

function itemIds(f: Fixture, source: string): string[] {
  return (
    f.db.prepare("SELECT id FROM outstanding_items WHERE source_session_id = ?").all(source) as Array<{ id: string }>
  ).map((row) => row.id);
}

/** The best answer is the oldest item; every newer one shares one word with the question. */
function oldestIsBest() {
  const f = fixture();
  const owner = f.project("alpha");
  f.finalize(owner, "oldest", { completedAt: at(0), files: [], nextSteps: ["Check the lease renewal clock"] });
  addItems(f, owner, "newer", MANY - 1, "Tidy the lease drawer");
  return { f, owner };
}

describe("related pending items of more than 2,000", () => {
  it("lead a finalize receipt with the oldest item when it fits best, and count every match", SEEDED, () => {
    const { f, owner } = oldestIsBest();
    const result = f.store.finalizeSession({
      projectRoot: owner.root,
      idempotencyKey: "closing",
      title: "Lease renewal clock",
      summary: "Worked on it.",
      completedAt: at(20),
      changedFiles: [],
      verification: { status: "passed" },
    });
    if (result.outcome !== "finalized") throw new Error("Expected a finalized Session.");
    expect(result.relatedOutstandingItems).toMatchObject({ total: MANY, completeness: { state: "complete" } });
    expect(result.relatedOutstandingItems!.items[0]!.text).toBe("Check the lease renewal clock");
  });

  it.each([true, false])("lead a start-of-work context the same way (project given: %s)", SEEDED, (given) => {
    const { f, owner } = oldestIsBest();
    const context = f.store.getContext(given ? owner.root : undefined, { task: "lease renewal clock" });
    if (context.outcome !== "context") throw new Error("Expected context.");
    const list = context.relevant!.outstandingItems!;
    // The context leaves a complete list's completeness out.
    expect([list.total, list.completeness]).toEqual([MANY, undefined]);
    expect(list.items[0]!.text).toBe("Check the lease renewal clock");
  });

  it.each([1, 3])("leave out of the total what is out of scope (%i projects)", SEEDED, (projects) => {
    const f = fixture();
    const owners = Array.from({ length: projects }, (_, index) => f.project(`p-${index}`));
    for (const [index, owner] of owners.entries()) addItems(f, owner, `source-${index}`, 700, "Renew the lease");
    const excludeSourceSessionId = addItems(f, owners[0]!, "own", 3, "Renew the lease", 20);
    const excluded = addItems(f, owners[0]!, "listed", 3, "Renew the lease", 20);
    const voided = addItems(f, owners[0]!, "voided", 3, "Renew the lease", 20);
    f.db.prepare("UPDATE sessions SET voided_at = completed_at WHERE id = ?").run(voided);
    const paused = f.project("paused");
    addItems(f, paused, "paused", 3, "Renew the lease", 20);
    f.store.updateProject(paused.id, { status: "paused" });
    const scope = { task: "lease", excludeSourceSessionId, excludeItemIds: itemIds(f, excluded) };
    expect(relatedPending(f, scope).total).toBe(700 * projects);
    expect(relatedPending(f, { ...scope, projectId: owners[0]!.id }).total).toBe(700);
    expect(relatedPending(f, { ...scope, projectId: paused.id }).total).toBe(0);
  });
});

describe("the marks of related pending items", () => {
  it("count at most three items that only name an issue of a next step", () => {
    const f = fixture();
    const owner = f.project("steps");
    addItems(f, owner, "source", 5, "#12");
    expect(relatedPending(f, { projectId: owner.id, nextSteps: ["Close #12"] })).toMatchObject({
      total: 3,
      items: [0, 1, 2].map((position) => ({ position, possibleDuplicateOf: 0 })),
    });
  });

  it.each([
    ["#0571", "Closed #571"],
    ["#570-#572", "Closed #571"],
    ["/pull/571", "Closed #0571"],
    ["release 1.7.36", "Released v1.7.36"],
    ["release v1.7.36", "Released 1.7.36"],
  ])("read the numbers, not their spelling: %s after %s", (step, identifierText) => {
    const f = fixture();
    const owner = f.project("ids");
    f.finalize(owner, "source", {
      completedAt: at(10),
      files: [],
      nextSteps: [`Verify ${step}`, "Verify #999 and 9.9.9"],
    });
    const answer = relatedPending(f, { projectId: owner.id, identifierText });
    expect(answer.items.map((item) => [item.text, item.possiblyDone])).toEqual([[`Verify ${step}`, true]]);
  });
});

describe("a source Session with too long a list of changed files", () => {
  it("keeps its items, ranked without paths, and is counted once", () => {
    const f = fixture();
    const owner = f.project("files");
    const long = addItems(f, owner, "long", 3, "Renew the lease");
    addItems(f, owner, "short", 1, "Renew the lease");
    f.db
      .prepare("UPDATE sessions SET changed_files_json = ? WHERE id = ?")
      .run(JSON.stringify(["src/lease.ts", "x".repeat(MAX_STORED_CHANGED_FILES_JSON_BYTES)]), long);
    const input = { projectId: owner.id, task: "lease", paths: ["src/lease.ts"] };
    expect(relatedPending(f, input)).toMatchObject({
      total: 4,
      completeness: {
        state: "partial",
        reason: "work_budget",
        unresumable: {
          window: "outstanding.changedFiles",
          examined: 1,
          limit: MAX_STORED_CHANGED_FILES_JSON_BYTES,
        },
      },
    });
    expect(relatedPending(f, { ...input, excludeItemIds: itemIds(f, long) }).completeness).toEqual({
      state: "complete",
    });
    expect(relatedPending(f, { ...input, paths: [] }).completeness).toEqual({ state: "complete" });
  });
});

describe("a source Session whose list of changed files nobody can read", () => {
  const SKIPPED = { state: "pending", projection: "session_paths", reason: "skipped" };
  const PATHS = ["src/lease.ts"];

  it.each([["7"], ["{}"], ["["], ["[7]"], ['["src/lease.ts"'], ['["src/other.ts",null]']])(
    "may leave out an item, and the answer says so: %s",
    (text) => {
      const f = fixture();
      const owner = f.project("files");
      const source = f.finalize(owner, "a", { completedAt: at(10), files: PATHS, nextSteps: ["Tidy the drawer"] });
      const input = { projectId: owner.id, task: "zebra", paths: PATHS };
      expect(relatedPending(f, input)).toMatchObject({ total: 1, completeness: { state: "complete" } });
      f.db.prepare("UPDATE sessions SET changed_files_json = ? WHERE id = ?").run(text, source);
      expect(relatedPending(f, input)).toMatchObject({ total: 0, completeness: SKIPPED });
      expect(relatedPending(f, { ...input, paths: [] }).completeness).toEqual({ state: "complete" });
      const excludeItemIds = itemIds(f, source);
      expect(relatedPending(f, { ...input, excludeItemIds }).completeness).toEqual({ state: "complete" });
      f.db.prepare("UPDATE sessions SET changed_files_json = '[]' WHERE id = ?").run(source);
      expect(relatedPending(f, input)).toMatchObject({ total: 0, completeness: { state: "complete" } });
    },
  );
});

describe("what related pending items read", () => {
  const input = { task: "lease renewal", paths: ["src/lease.ts"] };

  it.each([true, false])(
    "each item and each source Session once, through their indexes (project given: %s)",
    (given) => {
      const f = fixture();
      const owner = f.project("alpha");
      for (let index = 0; index < 4; index += 1) addItems(f, owner, `source-${index}`, 25, "Renew the lease");
      const scope = { ...input, ...(given ? { projectId: owner.id } : {}) };
      const calls = capture(f.db, /open_sessions o/, () => relatedPending(f, scope));
      expect(calls).toHaveLength(2);
      const [sources, items] = calls.map((call) => explain(f.db as DatabaseSync, call));
      const live = /SEARCH o USING (?:COVERING )?INDEX idx_open_sessions_order \(kind=\? AND project_id=\?\)/;
      expect(sources).toMatch(live);
      expect(sources).toMatch(/SEARCH s USING INDEX sqlite_autoindex_sessions_1 \(id=\?\)/);
      expect(items).toMatch(live);
      expect(items).toMatch(
        /SEARCH i USING INDEX idx_outstanding_items_project_status \(project_id=\? AND status=\? AND source_session_id=\?\)/,
      );
      expect(items).not.toContain("TEMP B-TREE");
      const rows = calls.map((call) => f.db.prepare(call.sql).all(...(call.parameters as never[])).length);
      expect(rows).toEqual([4, 100]);
    },
  );

  it.runIf(vmStepsAvailable())("costs the same steps per item at 20,000 items as at 2,000", SEEDED, () => {
    const [small, large] = [2_000, 20_000].map((count) => {
      const f = fixture();
      const owner = f.project("alpha");
      addItems(f, owner, "source", count, "Renew the lease");
      const { totals } = withReadProbe(f.db, () => relatedPending(f, { ...input, projectId: owner.id }));
      return totals.vmSteps! / count;
    });
    expect(large).toBeLessThanOrEqual(1.05 * small!);
  });
});
