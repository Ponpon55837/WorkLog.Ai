import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { seedReportPresentation } from "../helpers/report-presentation-fixture.js";
import { capture, expectBoundedPlan, inBothStatStates } from "../helpers/query-plan.js";

const resources: Array<{ root: string; store: WorkIntelligenceStore }> = [];

function seeded(revisions: number) {
  const root = mkdtempSync(join(tmpdir(), "wi-presentation-history-"));
  const store = new WorkIntelligenceStore(join(root, "fixture.sqlite"));
  resources.push({ root, store });
  const { summary } = seedReportPresentation(store, root);
  // Revisions are written directly: each Web save writes one, and only the count matters here.
  const insert = store.databaseHandle.prepare(
    `INSERT INTO report_presentations (id, summary_id, revision, state_json, actor, created_at)
     VALUES (?, ?, ?, '{"pinned":[],"hidden":[],"overrides":[]}', 'web', ?)`,
  );
  for (let revision = 1; revision <= revisions; revision += 1)
    insert.run(`rp-${revision}`, summary.id, revision, new Date(Date.UTC(2026, 8, 10, 0, 0, revision)).toISOString());
  return { store, summaryId: summary.id };
}

afterEach(() => {
  const current = resources.splice(0);
  for (const { store } of current) store.close();
  for (const { root } of current) rmSync(root, { recursive: true, force: true });
});

describe("report presentation history cursor (report.presentationHistory)", () => {
  it("keeps the newest 20 on the presentation and walks every older revision once by cursor", () => {
    const { store, summaryId } = seeded(57);
    const first = store.getReportPresentation(summaryId);
    expect(first.revision).toBe(57);
    expect(first.history.items.map((item) => item.revision)).toEqual(
      Array.from({ length: 20 }, (_, index) => 57 - index),
    );
    expect(first.history.completeness).toMatchObject({ state: "partial", reason: "page_limit" });

    const revisions = first.history.items.map((item) => item.revision);
    let completeness = first.history.completeness;
    let pages = 0;
    while (completeness.state === "partial" && "nextCursor" in completeness) {
      const page = store.listReportPresentationHistory({ summaryId, cursor: completeness.nextCursor, limit: 15 });
      if (page.outcome !== "report_presentation_history") throw new Error("Expected a history page");
      revisions.push(...page.items.map((item) => item.revision));
      completeness = page.completeness;
      pages += 1;
    }
    expect(revisions).toEqual(Array.from({ length: 57 }, (_, index) => 57 - index));
    expect(pages).toBe(3);
  });

  it("answers complete at 20 revisions and refuses a cursor of another report", () => {
    const { store, summaryId } = seeded(20);
    expect(store.getReportPresentation(summaryId).history.completeness).toEqual({ state: "complete" });
    const other = seeded(30);
    const cut = other.store.getReportPresentation(other.summaryId).history.completeness;
    if (cut.state !== "partial" || !("nextCursor" in cut)) throw new Error("Expected a cursor");
    expect(store.listReportPresentationHistory({ summaryId, cursor: cut.nextCursor })).toMatchObject({
      outcome: "invalid_cursor",
    });
    expect(store.listReportPresentationHistory({ summaryId, cursor: "bad" })).toMatchObject({
      outcome: "invalid_cursor",
    });
  });

  it("reads a page through the (summary_id, revision) key without sorting, with and without statistics", () => {
    const { store, summaryId } = seeded(60);
    const first = store.getReportPresentation(summaryId).history.completeness;
    if (first.state !== "partial" || !("nextCursor" in first)) throw new Error("Expected a cursor");
    inBothStatStates(store.databaseHandle, (state) => {
      const calls = capture(store.databaseHandle, /FROM report_presentations\s+WHERE summary_id = \?/, () => {
        store.listReportPresentationHistory({ summaryId, cursor: first.nextCursor });
      });
      expect(calls, state).toHaveLength(1);
      const index = /^sqlite_autoindex_report_presentations_\d$/;
      expectBoundedPlan(store.databaseHandle, calls[0]!, { index, columns: ["summary_id", "revision"] }, state);
    });
  });
});
