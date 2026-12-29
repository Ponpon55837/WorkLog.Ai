import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { ReportSynthesisContextQuery } from "../../packages/core/src/index.js";
import { saveReportSummaryInputSchema } from "../../packages/schema/src/index.js";
import { withReadProbe } from "../../packages/storage/src/query/read-probe.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { useSequentialIds } from "../helpers/sequential-ids.js";
import { builtBeforeReads } from "../helpers/build-projections.js";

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
  const store = builtBeforeReads(new WorkIntelligenceStore(":memory:"));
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
    const { store, db, project, source, request, context, walk } = fixture();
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
    // The saved list is not the truth: the Sessions of the project completed that week, from the tables.
    expect(pages.flatMap((page) => page.sessions.map((session) => session.id))).toEqual(
      truthSources(db, { from: "2026-09-07T00:00:00.000Z", to: "2026-09-13T23:59:59.999Z" }, project.id),
    );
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
    expect(store.saveReportSummary(fixtureSaveInput(original.id, ids))).toMatchObject({
      outcome: "report_summary_blocks_invalid",
      invalidSources: [{ sessionId: ids[0], problem: "voided" }],
    });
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

/**
 * The truth the pages are held to (card 3b, docs/mcp-tools.md "報告讀取"): the sources of a request are the live,
 * finished Sessions of the tracked projects completed in its period, newest first (completed_at, then arrival), read
 * straight from the tables. Neither the request's saved list nor any read path of the product is used, so a source the
 * product left out of both its list and its pages is still in this one.
 */
function truthSources(
  db: Parameters<typeof withReadProbe>[0],
  period: { from: string; to: string },
  projectId?: string,
) {
  const rows = db
    .prepare(
      `SELECT s.id FROM sessions s JOIN projects p ON p.id = s.project_id
       WHERE p.status = 'tracked' AND s.voided_at IS NULL
         AND COALESCE(json_extract(s.verification_json, '$.status'), '') <> 'in_progress'
         AND s.completed_at >= ? AND s.completed_at <= ? AND (? IS NULL OR s.project_id = ?)
       ORDER BY s.completed_at DESC, s.walk_seq DESC`,
    )
    .all(period.from, period.to, projectId ?? null, projectId ?? null) as Array<{ id: string }>;
  return rows.map((row) => row.id);
}

const extraRoots: string[] = [];
afterEach(() => {
  for (const root of extraRoots.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe("report source pages against the independent truth", () => {
  // 2026-09-07 to 2026-09-13 is the week of 2026-09-10 in UTC (the storage suite runs with TZ=UTC).
  const WEEK = { from: "2026-09-07T00:00:00.000Z", to: "2026-09-13T23:59:59.999Z" };

  /** Two tracked projects and a paused one; a Session in progress, one outside the week, one voided and a tie. */
  function world() {
    const base = fixture();
    const { store } = base;
    const roots = ["alpha", "beta", "gamma"].map((name) => {
      const root = mkdtempSync(join(tmpdir(), `wi-report-truth-${name}-`));
      extraRoots.push(root);
      return root;
    });
    const projects = roots.map((root, index) => {
      const project = store.addProject(`Fictional ${index}`, root);
      store.updateProject(project.id, { status: "tracked" });
      return project;
    });
    const finalize = (project: number, key: string, completedAt: string, status = "passed") => {
      const result = store.finalizeSession({
        projectRoot: roots[project]!,
        idempotencyKey: key,
        title: `Fictional ${key}`,
        summary: "Verified synthetic work.",
        changedFiles: ["fixture.ts"],
        completedAt,
        verification: { status: status as "passed" },
      });
      if (result.outcome !== "finalized") throw new Error(`Missing ${key}`);
      return result.session.id;
    };
    const at = (day: number, second: number) => new Date(Date.UTC(2026, 8, day, 1, 0, second)).toISOString();
    for (let index = 0; index < 37; index += 1) finalize(index % 2, `in-${index}`, at(8 + (index % 4), index));
    finalize(0, "tie-a", at(10, 59));
    finalize(0, "tie-b", at(10, 59));
    finalize(0, "outside", "2026-08-01T01:00:00.000Z");
    finalize(0, "running", at(10, 30), "in_progress");
    finalize(2, "paused", at(10, 31));
    store.updateProject(projects[2]!.id, { status: "paused" });
    const voided = finalize(1, "voided", at(10, 32));
    store.setSessionVoid({ sessionId: voided, voided: true, reason: "Fictional invalidation" });
    return { ...base, projects };
  }

  /** The cases of a read: whole project, every project, and the pages each limit and each answer budget cut. */
  const cases = [
    { name: "one project, 1 per page", scope: 0, options: { limit: 1 } },
    { name: "one project, 7 per page", scope: 0, options: { limit: 7 } },
    { name: "every project, 100 per page", scope: undefined, options: { limit: 100 } },
    { name: "every project, 4 per page", scope: undefined, options: { limit: 4 } },
    {
      name: "every project, a budget of three sources",
      scope: undefined,
      options: {
        budget: { capacity: 3_500, frame: () => 0, weigh: () => 1_000 },
      },
    },
  ] as const;

  it.each(cases)("$name: the pages together are the truth, the last is complete, the block is on the first", (one) => {
    const { store, db, projects, walk } = world();
    const projectId = one.scope === undefined ? undefined : projects[one.scope]!.id;
    const created = store.createReportSynthesisRequest({
      period: "week",
      date: "2026-09-10",
      timeZone: "UTC",
      ...(projectId ? { projectId } : {}),
      idempotencyKey: `truth-${one.name}`,
    });
    if (created.outcome !== "report_synthesis_request") throw new Error(created.outcome);
    const truth = truthSources(db, WEEK, projectId);
    expect(truth.length).toBeGreaterThan(10);
    const pages = walk(created.request.id, one.options as never);
    expect(pages.flatMap((page) => page.sessions.map((session) => session.id))).toEqual(truth);
    expect(pages.slice(0, -1).every((page) => page.completeness.state === "partial")).toBe(true);
    expect(pages.at(-1)!.completeness).toEqual({ state: "complete" });
    // The block and the coverage are on the first page, in the contract's places, and on no other.
    expect(pages[0]!.report).toBeDefined();
    expect(pages[0]!.coverage).toMatchObject({
      requestedSessions: truth.length,
      eligibleSessions: truth.length,
      unavailableSessions: 0,
      currentPeriodSessions: truth.length,
    });
    expect(pages.slice(1).some((page) => "report" in page || "coverage" in page)).toBe(false);
    if ("budget" in one.options) expect(Math.max(...pages.map((page) => page.sessions.length))).toBeLessThanOrEqual(3);
  });

  it("owes the truth after a source is voided: the pages still list every source that stays", () => {
    const { store, db, projects, walk } = world();
    const projectId = projects[0]!.id;
    const created = store.createReportSynthesisRequest({
      period: "week",
      date: "2026-09-10",
      timeZone: "UTC",
      projectId,
      idempotencyKey: "truth-void",
    });
    if (created.outcome !== "report_synthesis_request") throw new Error(created.outcome);
    const before = truthSources(db, WEEK, projectId);
    const target = before[5]!;
    store.setSessionVoid({ sessionId: target, voided: true, reason: "Fictional invalidation" });
    const pages = walk(created.request.id, { limit: 6 });
    expect(pages.flatMap((page) => page.sessions.map((session) => session.id))).toEqual(
      truthSources(db, WEEK, projectId),
    );
  });
});
