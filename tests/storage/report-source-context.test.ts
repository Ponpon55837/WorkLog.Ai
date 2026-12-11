import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { ReportSynthesisContextQuery } from "../../packages/core/src/index.js";
import { saveReportSummaryInputSchema } from "../../packages/schema/src/index.js";
import { withReadProbe } from "../../packages/storage/src/query/read-probe.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { useSequentialIds } from "../helpers/sequential-ids.js";

// A deep page and a shallow one compare equal: both are away from the sources' end (useSequentialIds).
useSequentialIds();

function fixtureSaveInput(requestId: string, sourceSessionIds: string[]) {
  return {
    requestId,
    title: "Fictional large period",
    executiveSummary: "Synthetic delivery with all reviewed sources.",
    themes: [],
    highlights: [],
    verification: [],
    risks: [],
    decisions: [],
    nextSteps: [],
    sourceSessionIds,
    generatedByAgent: "fixture",
    promptVersion: "report-synthesis-v4",
  };
}
const resources: Array<{ root: string; store: WorkIntelligenceStore }> = [];
function fixture() {
  const root = mkdtempSync(join(tmpdir(), "wi-report-sources-"));
  const store = new WorkIntelligenceStore(":memory:");
  resources.push({ root, store });
  const project = store.addProject("Fictional source scope", root);
  store.updateProject(project.id, { status: "tracked" });
  const db = (store as unknown as { db: Parameters<typeof withReadProbe>[0] }).db;
  function source(index: number) {
    const result = store.finalizeSession({
      projectRoot: root,
      idempotencyKey: `source-${index}`,
      title: `Fictional source ${index}`,
      summary: "Verified synthetic work.",
      changedFiles: ["fixture.ts"],
      completedAt: new Date(Date.UTC(2026, 8, 10, 1, 0, index)).toISOString(),
      verification: { status: "passed" },
    });
    if (result.outcome !== "finalized") throw new Error("Missing source");
    return result.session.id;
  }
  function request() {
    const result = store.createReportSynthesisRequest({ period: "week", date: "2026-09-10", projectId: project.id });
    if (result.outcome !== "report_synthesis_request") throw new Error("Missing request");
    return result.request;
  }
  function context(id: string, options: Omit<ReportSynthesisContextQuery, "requestId"> = {}) {
    const result = store.getReportSynthesisContext({ requestId: id, ...options });
    if (result.outcome !== "report_context") throw new Error(`Missing context: ${result.outcome}`);
    return result;
  }
  /** Every page of a request, reading the next one after `between` ran. */
  function walk(id: string, options: Omit<ReportSynthesisContextQuery, "requestId" | "cursor">, between = () => {}) {
    const pages = [context(id, options)];
    for (;;) {
      const { completeness } = pages.at(-1)!;
      if (completeness.state !== "partial" || !("nextCursor" in completeness)) return pages;
      between();
      pages.push(context(id, { ...options, cursor: completeness.nextCursor }));
    }
  }
  return { store, db, root, project, source, request, context, walk };
}
afterEach(() => {
  for (const { root, store } of resources.splice(0)) {
    store.close();
    rmSync(root, { recursive: true, force: true });
  }
});
describe("fixed report source pages", () => {
  it("retains older sources after 205 newer Sessions displace the latest window and snapshots all 208 new sources", () => {
    const { store, source, request, context, walk } = fixture();
    const old = Array.from({ length: 3 }, (_, i) => source(i));
    const original = request();
    for (let i = 3; i < 208; i++) source(i);
    const retained = context(original.id);
    expect(retained.sessions.map((session) => session.id)).toEqual(original.sourceSessionIds);
    expect(new Set(original.sourceSessionIds)).toEqual(new Set(old));
    expect(retained.coverage).toMatchObject({
      requestedSessions: 3,
      eligibleSessions: 3,
      unavailableSessions: 0,
      currentPeriodSessions: 208,
    });
    expect(retained.completeness).toEqual({ state: "complete" });
    expect(retained.report?.completeness).toMatchObject({
      state: "partial",
      unresumable: { window: "report.sessions" },
    });
    expect(retained.evidence.every((item) => old.includes(item.sessionId))).toBe(true);
    const all = request();
    expect(all.sourceSessionIds).toHaveLength(208);
    const pages = walk(all.id, { limit: 100 });
    expect(pages.flatMap((page) => page.sessions.map((session) => session.id))).toEqual(all.sourceSessionIds);
    expect(pages.map((page) => page.sessions.length)).toEqual([100, 100, 8]);
    expect(pages.map((page) => page.completeness.state)).toEqual(["partial", "partial", "complete"]);
    // The block and the coverage belong to the first page.
    expect(pages.slice(1).some((page) => "report" in page || "coverage" in page)).toBe(false);
    const saved = fixtureSaveInput(all.id, all.sourceSessionIds);
    expect(saveReportSummaryInputSchema.safeParse(saved).success).toBe(true);
    expect(store.saveReportSummary(saved).outcome).toBe("report_summary_saved");
  });

  it("carries each source's evidence with it and passes over sources that are no longer eligible", () => {
    const { store, source, request, context, project } = fixture();
    const ids = Array.from({ length: 4 }, (_, i) => source(i));
    for (const id of ids) store.attachEvidence({ sessionId: id, kind: "test", reference: `ref-${id}`, summary: "s" });
    const original = request();
    const first = context(original.id, { limit: 2 });
    const pageIds = new Set(first.sessions.map((session) => session.id));
    expect(new Set(first.evidence.map((item) => item.sessionId))).toEqual(pageIds);
    expect(first.evidence.filter((item) => item.kind === "attached").map((item) => item.evidenceId)).toHaveLength(2);
    store.setSessionVoid({ sessionId: ids[0]!, voided: true, reason: "Fictional invalidation" });
    const filtered = context(original.id);
    expect(filtered.coverage).toMatchObject({ requestedSessions: 4, eligibleSessions: 3, unavailableSessions: 1 });
    expect(filtered.sessions.map((session) => session.id)).not.toContain(ids[0]);
    expect(() => store.saveReportSummary(fixtureSaveInput(original.id, ids))).toThrow(/nonvoided/);
    store.updateProject(project.id, { status: "paused" });
    expect(store.getReportSynthesisContext({ requestId: original.id }).outcome).toBe("skipped");
  });

  // Keyset on the saved position: a source voided between two reads moves no other source across the page boundary.
  // With OFFSET, the source after the boundary would slide onto the page already read and never be listed.
  it("lists every source that stays eligible exactly once when sources are voided between pages", () => {
    const { store, source, request, walk } = fixture();
    const ids = Array.from({ length: 30 }, (_, i) => source(i));
    const created = request();
    const voided: string[] = [];
    const pages = walk(created.id, { limit: 4 }, () => {
      // Void the first source of the page just read, so every later position moves up by one under OFFSET.
      const target = created.sourceSessionIds.find((id) => !voided.includes(id));
      if (!target) return;
      store.setSessionVoid({ sessionId: target, voided: true, reason: "Fictional invalidation" });
      voided.push(target);
    });
    const listed = pages.flatMap((page) => page.sessions.map((session) => session.id));
    expect(new Set(listed).size).toBe(listed.length);
    const stayed = created.sourceSessionIds.filter((id) => !voided.includes(id));
    for (const id of stayed) expect(listed).toContain(id);
    expect(ids).toHaveLength(30);
  });

  it("refuses a cursor of another request", () => {
    const { source, request, context, store } = fixture();
    for (let i = 0; i < 5; i++) source(i);
    const first = request();
    const page = context(first.id, { limit: 2 });
    const cursor =
      page.completeness.state === "partial" && "nextCursor" in page.completeness ? page.completeness.nextCursor : "";
    const other = store.createReportSynthesisRequest({ period: "week", date: "2026-09-10", idempotencyKey: "other" });
    if (other.outcome !== "report_synthesis_request") throw new Error(other.outcome);
    expect(store.getReportSynthesisContext({ requestId: other.request.id, cursor })).toMatchObject({
      outcome: "invalid_cursor",
      reason: "other_query",
    });
  });

  // A cursor page reads its own sources only: no report block, no coverage count, and nothing before its position.
  it("reads a deep page at the cost of a shallow one", () => {
    const { source, request, context, db } = fixture();
    for (let i = 0; i < 240; i++) source(i);
    const created = request();
    const cursorAt = (depth: number) => {
      let cursor: string | undefined;
      for (let page = 0; page < depth; page++) {
        const { completeness } = context(created.id, { limit: 10, ...(cursor ? { cursor } : {}) });
        if (completeness.state !== "partial" || !("nextCursor" in completeness)) throw new Error("Ended early");
        cursor = completeness.nextCursor;
      }
      return cursor!;
    };
    const measure = (depth: number) => {
      const cursor = cursorAt(depth);
      return withReadProbe(db, () => context(created.id, { limit: 10, cursor })).totals;
    };
    const shallow = measure(1);
    const deep = measure(20);
    expect(deep.rows).toBe(shallow.rows);
    expect(deep.aggregatedRows).toBe(0);
    if (shallow.vmSteps !== undefined && deep.vmSteps !== undefined) expect(deep.vmSteps).toBe(shallow.vmSteps);
  });
});
