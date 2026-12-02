import { describe, expect, it } from "vitest";
import { withReadProbe } from "../../packages/storage/src/query/read-probe.js";
import { at, fixture, seedKnowledge, type Fixture } from "../helpers/repro-fixture.js";

/**
 * Page reads that must stop at their LIMIT: the read probe counts the rows a sort before the LIMIT read
 * (`sortedRows`), so zero means the index ordered the page. Each read runs on a fresh database and again after
 * ANALYZE, because the planner may pick another index once it has statistics.
 */
function sortedRowsOf(f: Fixture, read: () => unknown): number[] {
  const fresh = withReadProbe(f.db, read).totals.sortedRows;
  f.db.exec("ANALYZE");
  const analyzed = withReadProbe(f.db, read).totals.sortedRows;
  return [fresh, analyzed];
}

describe("page reads in index order", () => {
  it("reads the existing-Knowledge titles of a candidate request newest first and counts the rest on the index", () => {
    const f = fixture();
    const { owner } = seedKnowledge(f, 400, false);
    const request = f.store.requestKnowledgeCandidates(owner.root);
    if (request.outcome !== "knowledge_candidate_request") throw new Error("Expected a candidate request.");
    const read = () => f.store.getKnowledgeCandidateContext({ requestId: request.request.id });
    expect(sortedRowsOf(f, read)).toEqual([0, 0]);
    const context = read();
    if (context.outcome !== "knowledge_candidate_context") throw new Error("Expected a context.");
    // 401 active titles, 300 read; the character cap may leave out more of those read.
    expect(context.existingKnowledgeOmitted).toBeGreaterThanOrEqual(101);
    expect(context.existingKnowledge.active?.gotcha?.slice(0, 2)).toEqual(["Template rule", "Window rule 399"]);
    const list = () => f.store.searchKnowledge({ projectId: owner.id, page: 1, pageSize: 20 });
    expect(sortedRowsOf(f, list)).toEqual([0, 0]);
  });

  it("walks one project's Sessions for its outstanding items, and the select-all IDs in ID order", () => {
    const f = fixture();
    const owner = f.project("outstanding");
    const other = f.project("other");
    for (let index = 0; index < 30; index += 1) {
      f.finalize(owner, `o-${index}`, {
        completedAt: at(index),
        files: ["src/a.ts"],
        nextSteps: [`Step ${index}a`, `Step ${index}b`],
      });
      f.finalize(other, `x-${index}`, {
        completedAt: at(index, 1),
        files: ["src/b.ts"],
        nextSteps: [`Other ${index}`],
      });
    }
    const page = () => f.store.listOutstandingItems({ projectId: owner.id, status: "pending", page: 1, pageSize: 5 });
    expect(sortedRowsOf(f, page)).toEqual([0, 0]);
    const listed = page();
    if (listed.outcome !== "outstanding_items") throw new Error("Expected items.");
    expect(listed.items.map((item) => item.text)).toEqual(["Step 29a", "Step 29b", "Step 28a", "Step 28b", "Step 27a"]);
    const ids = () => f.store.listOutstandingItemIds({ projectId: owner.id, limit: 5 });
    expect(sortedRowsOf(f, ids)).toEqual([0, 0]);
    // Across projects no index orders the items by their Session, so that page still sorts its matches (Phase 3).
    const across = () => f.store.listOutstandingItems({ status: "pending", page: 1, pageSize: 5 });
    expect(withReadProbe(f.db, across).totals.sortedRows).toBe(90 - 5);
  });
});
