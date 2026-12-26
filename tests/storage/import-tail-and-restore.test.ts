import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ProjectDataExport, ProjectDataRow } from "../../packages/core/src/index.js";
import { canonicalizeProjectRoot } from "../../packages/project-policy/src/index.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { overturnAsListed } from "../helpers/agent-review-overturn.js";
import { IMPORT_PATHS, importInputThrough, type ImportPath } from "../helpers/import-paths.js";
import { shareRequests } from "../helpers/shared-request.js";
import { asRead } from "../helpers/submit-as-read.js";

const stores: WorkIntelligenceStore[] = [];
const tempDirs: string[] = [];

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(Date.UTC(2030, 0, 1, 12));
});

afterEach(() => {
  vi.useRealTimers();
  for (const store of stores.splice(0)) store.close();
  for (const directory of tempDirs.splice(0)) rmSync(directory, { recursive: true, force: true });
});

const tick = () => vi.setSystemTime(Date.now() + 60_000);
let keys = 0;

function directory(): string {
  const parent = mkdtempSync(join(tmpdir(), "wi-tail-restore-"));
  tempDirs.push(parent);
  const root = join(parent, "p");
  mkdirSync(root);
  return root;
}

function machine(projectId?: string) {
  const root = directory();
  const store = new WorkIntelligenceStore(":memory:");
  stores.push(store);
  const db = (store as unknown as { db: DatabaseSync }).db;
  if (!projectId) {
    projectId = store.addProject("Tail fixture", root).id;
    store.updateProject(projectId, { status: "tracked" });
  }
  return { store, db, root, projectId };
}

type Machine = ReturnType<typeof machine>;

function record(m: Machine, title: string, supersedesId?: string): string {
  tick();
  const result = m.store.recordKnowledge({
    projectRoot: m.root,
    idempotencyKey: `tail-${(keys += 1)}`,
    kind: "gotcha",
    title,
    body: `${title} body.`,
    ...(supersedesId ? { supersedesId } : {}),
  });
  if (result.outcome !== "knowledge_recorded") throw new Error(`Got ${result.outcome}.`);
  return result.knowledge.id;
}

function update(m: Machine, knowledgeId: string, input: { status?: "active" | "archived"; confirm?: boolean }) {
  tick();
  return m.store.updateKnowledge({ projectRoot: m.root, knowledgeId, ...input });
}

function convention(m: Machine, knowledgeId: string) {
  tick();
  const result = m.store.setKnowledgeConvention({ projectRoot: m.root, knowledgeId, confirmed: true });
  if (result.outcome !== "knowledge_updated") throw new Error(JSON.stringify(result));
}

const fileOf = (from: Machine) =>
  structuredClone(from.store.exportProjectData({ type: "project", projectId: from.projectId }));

const rowsIn = (file: ProjectDataExport, table: keyof ProjectDataExport["tables"]) =>
  file.tables[table] as unknown as ProjectDataRow[];

function inputFor(to: Machine, from: Machine, path: ImportPath, file: ProjectDataExport, expectedPlanDigest?: string) {
  const remap = [{ from: canonicalizeProjectRoot(from.root), to: canonicalizeProjectRoot(to.root) }];
  const input = importInputThrough(path, file, { remap, strategy: "newer-wins" });
  if (expectedPlanDigest === undefined) return input;
  return "bundle" in input
    ? { ...input, expectedPlanDigest }
    : input.withOptions({ remap, strategy: "newer-wins", expectedPlanDigest });
}

function load(to: Machine, from: Machine, path: ImportPath, file: ProjectDataExport = fileOf(from)) {
  tick();
  const result = to.store.importProjectData(inputFor(to, from, path, file));
  to.store.updateProject(to.projectId, { status: "tracked" });
  return result;
}

const knowledge = (m: Machine, id: string) =>
  m.db.prepare("SELECT * FROM knowledge WHERE id = ?").get(id) as unknown as ProjectDataRow;

const marked = (m: Machine, id: string) => knowledge(m, id).convention_confirmed_at !== null;

/**
 * `b` took over an item, `a` confirmed it by hand, and the file says that confirmation was withdrawn while the row
 * still shows it. `b` has neither the report nor its audit row.
 */
function withdrawnInFile(path: ImportPath) {
  const a = machine();
  const id = record(a, "Rule");
  const b = machine(a.projectId);
  load(b, a, path);
  update(a, id, { confirm: true });
  const file = fileOf(a);
  const report = rowsIn(file, "knowledge_feedback").find((row) => row.kind === "manual_confirm")!;
  report.reversed_at = new Date(Date.now() + 1000).toISOString();
  const audit = rowsIn(file, "knowledge_audit").find((row) => row.id === report.id)!;
  return { a, b, id, file, report, audit };
}

describe("the confirmations an import puts back", () => {
  it.each(IMPORT_PATHS)("reads the audit row the file itself brings (%s)", (path) => {
    const { a, b, id, file } = withdrawnInFile(path);
    load(b, a, path, file);
    expect(knowledge(b, id).last_confirmed_at).toBeNull();
  });

  it.each(IMPORT_PATHS)("keeps one another live report supports in the same millisecond (%s)", (path) => {
    const { a, b, id, file, report } = withdrawnInFile(path);
    rowsIn(file, "knowledge_feedback").push({ ...report, id: "same-millisecond", reversed_at: null });
    load(b, a, path, file);
    expect(knowledge(b, id).last_confirmed_at).toBe(report.occurred_at);
  });

  it.each(IMPORT_PATHS)('takes "null" as no earlier content (%s)', (path) => {
    const { a, b, id, file, report, audit } = withdrawnInFile(path);
    audit.before_json = "null";
    tick();
    expect(b.store.previewProjectDataImport(inputFor(b, a, path, file)).writesData).toBe(true);
    load(b, a, path, file);
    expect(knowledge(b, id).last_confirmed_at).toBe(report.occurred_at);
  });

  it.each(IMPORT_PATHS)('leaves a confirmation whose stored audit says "null" when withdrawn (%s)', (path) => {
    const { a, b, id, file, report, audit } = withdrawnInFile(path);
    report.reversed_at = null;
    audit.before_json = "null";
    load(b, a, path, file);
    const service = b.store as unknown as {
      knowledgeService: {
        withdrawConfirmation(projectId: string, knowledgeId: string, since: string): { withdrawn: boolean };
      };
    };
    expect(service.knowledgeService.withdrawConfirmation(b.projectId, id, "").withdrawn).toBe(false);
    expect(knowledge(b, id).last_confirmed_at).toBe(report.occurred_at);
  });
});

describe("the tail of an import", () => {
  it.each(IMPORT_PATHS)("gives no convention place to an added item it archives (%s)", (path) => {
    const a = machine();
    record(a, "Base");
    const b = machine(a.projectId);
    load(b, a, path);
    for (const index of [1, 2, 3, 4]) convention(b, record(b, `Local ${index}`));
    const replaced = record(a, "Replaced");
    convention(a, replaced);
    const replacement = record(a, "Replacement");
    const last = record(a, "Last");
    convention(a, last);
    const file = fileOf(a);
    rowsIn(file, "knowledge").find((row) => row.id === replacement)!.supersedes_id = replaced;

    const result = load(b, a, path, file);

    expect(knowledge(b, replaced).status).toBe("archived");
    expect(marked(b, last)).toBe(true);
    expect(result.conventionsWithdrawn).toBe(1);
  });

  it.each(IMPORT_PATHS)("goes stale when a predecessor the file lacks changes after the preview (%s)", (path) => {
    const a = machine();
    const oldest = record(a, "Oldest");
    const middle = record(a, "Middle", oldest);
    const b = machine(a.projectId);
    load(b, a, path);
    b.db.prepare("UPDATE knowledge SET status = 'active' WHERE id = ?").run(oldest);
    const newest = record(a, "Newest");
    const file = fileOf(a);
    const items = rowsIn(file, "knowledge");
    items.splice(
      items.findIndex((row) => row.id === oldest),
      1,
    );
    items.find((row) => row.id === newest)!.supersedes_id = middle;
    tick();
    const preview = b.store.previewProjectDataImport(inputFor(b, a, path, file));
    b.db
      .prepare("UPDATE knowledge SET body = 'Changed here.', updated_at = '2031-01-01T00:00:00.000Z' WHERE id = ?")
      .run(oldest);
    const state = () => [knowledge(b, oldest), knowledge(b, middle), knowledge(b, newest)];
    const before = state();

    expect(() => b.store.importProjectData(inputFor(b, a, path, file, preview.planDigest))).toThrow(
      "匯入計畫與你看到的預覽不同",
    );
    expect(state()).toEqual(before);
    load(b, a, path, file);
    expect(knowledge(b, oldest).status).toBe("archived");
  });
});

describe("the planner's columns", () => {
  it.each(IMPORT_PATHS)("dates a page cursor from the file's Session by its completion time (%s)", (path) => {
    const a = machine();
    const finalize = (m: Machine) => {
      tick();
      const result = m.store.finalizeSession({
        projectRoot: m.root,
        idempotencyKey: `tail-${(keys += 1)}`,
        title: "Fictional Session",
        summary: "Fictional summary.",
      });
      if (result.outcome !== "finalized") throw new Error(`Got ${result.outcome}.`);
      return result.session.id;
    };
    const earlier = finalize(a);
    tick();
    a.store.requestKnowledgePageUpdate({ projectRoot: a.root, slug: "architecture" });
    const context = a.store.getKnowledgePageContext({ projectRoot: a.root, slug: "architecture" });
    if (context.outcome !== "knowledge_page_context") throw new Error(context.outcome);
    tick();
    a.store.saveKnowledgePage({
      projectRoot: a.root,
      slug: "architecture",
      idempotencyKey: "tail-page",
      reviewToken: context.reviewToken,
      sections: [{ heading: "Notes", content: "Fictional.", sourceSessionIds: [earlier] }],
    });
    const b = machine(a.projectId);
    load(b, a, path);
    const later = finalize(b);
    const cursor = `UPDATE knowledge_pages SET (checked_through_session_id, covered_through_session_id,
      covered_through_completed_at) = (SELECT id, id, completed_at FROM sessions WHERE id = ?)`;
    a.db.prepare(cursor).run(earlier);
    b.db.prepare(cursor).run(later);

    load(b, a, path);

    expect(b.db.prepare("SELECT checked_through_session_id AS id FROM knowledge_pages").get()).toEqual({ id: later });
  });
});

describe("restoring a replaced item", () => {
  it("ignores an active successor of another project", () => {
    const a = machine();
    const x = record(a, "X");
    const y = record(a, "Y", x);
    const z = record(a, "Z", y);
    update(a, z, { status: "archived" });
    const other = a.store.addProject("Other", directory()).id;
    a.db.prepare("UPDATE knowledge SET project_id = ?, status = 'active' WHERE id = ?").run(other, z);

    expect(update(a, x, { status: "active" }).outcome).toBe("knowledge_updated");
  });

  it("names the nearest active successor", () => {
    const a = machine();
    const x = record(a, "X");
    const y = record(a, "Y", x);
    const w = record(a, "W", x);
    record(a, "W2", w);

    expect(update(a, x, { status: "active" })).toMatchObject({ outcome: "rejected", successorId: y });
  });

  it("refuses an Agent the restore that would take the predecessor's convention", () => {
    const a = machine();
    const x = record(a, "X");
    const y = record(a, "Y", x);
    update(a, y, { status: "archived" });
    update(a, x, { status: "active" });
    convention(a, x);

    const result = update(a, y, { status: "active" });

    expect(result).toMatchObject({ outcome: "rejected", reason: "person_only", knowledgeId: x });
    expect(marked(a, x)).toBe(true);
  });

  it("archives the active items of a cycle that an active item outside it reaches", () => {
    const a = machine();
    const first = record(a, "First");
    const second = record(a, "Second");
    const link = a.db.prepare("UPDATE knowledge SET supersedes_id = ? WHERE id = ?");
    link.run(second, first);
    link.run(first, second);

    record(a, "Outside", first);

    expect([knowledge(a, first).status, knowledge(a, second).status]).toEqual(["archived", "archived"]);
  });
});

describe("completing a report request by an imported summary", () => {
  it.each(IMPORT_PATHS)("dates a request cancelled here by the summary (%s)", (path) => {
    const a = machine();
    tick();
    a.store.finalizeSession({
      projectRoot: a.root,
      idempotencyKey: `tail-${(keys += 1)}`,
      title: "Fictional Session",
      summary: "Fictional summary.",
    });
    const request = a.store.createReportSynthesisRequest({
      period: "day",
      date: "2030-01-01",
      projectId: a.projectId,
      idempotencyKey: "tail-report",
    });
    if (request.outcome !== "report_synthesis_request") throw new Error(request.outcome);
    const b = machine(a.projectId);
    load(b, a, path);
    shareRequests(a.db, b.db, "report_synthesis_requests");
    tick();
    b.store.cancelReportSynthesisRequest(request.request.id);
    const cancelledAt = new Date().toISOString();
    const context = a.store.getReportSynthesisContext({ requestId: request.request.id });
    if (context.outcome !== "report_context") throw new Error(context.outcome);
    tick();
    const saved = a.store.saveReportSummary({
      requestId: request.request.id,
      title: "Fictional report",
      executiveSummary: "A fictional day.",
      highlights: [],
      risks: [],
      decisions: [],
      nextSteps: [],
      sourceSessionIds: context.sessions.map((session) => session.id),
      generatedByAgent: "claude",
      promptVersion: "report-synthesis-v2",
    });
    expect(saved.outcome).toBe("report_summary_saved");
    tick();
    const remap = [{ from: canonicalizeProjectRoot(a.root), to: canonicalizeProjectRoot(b.root) }];
    b.store.importProjectData(importInputThrough(path, fileOf(a), { remap }));

    // The default strategy changes no row, so the completion is the one the summary proves: 1 ms before it, so that it
    // ranks before every real completion, and not the time of the cancellation.
    const completed = b.db
      .prepare(
        `SELECT r.status, r.completed_at AS at, s.created_at AS written FROM report_synthesis_requests r
         JOIN report_summaries s ON s.request_id = r.id`,
      )
      .get() as { status: string; at: string; written: string };
    expect(completed.status).toBe("completed");
    expect(completed.at).toBe(new Date(Date.parse(completed.written) - 1).toISOString());
    expect(completed.at).not.toBe(cancelledAt);

    // `newer-wins` takes the file's row, which carries the real completion.
    b.store.importProjectData(importInputThrough(path, fileOf(a), { remap, strategy: "newer-wins" }));
    expect(b.db.prepare("SELECT completed_at AS at FROM report_synthesis_requests").get()).toEqual({
      at: completed.written,
    });
  });
});

describe("a pending decision", () => {
  it("carries no review time in the decision list or a report", () => {
    const a = machine();
    tick();
    a.store.finalizeSession({
      projectRoot: a.root,
      idempotencyKey: `tail-${(keys += 1)}`,
      title: "Fictional Session",
      summary: "Fictional summary.",
      workSummary: {
        outcomes: [],
        scope: [],
        decisions: [{ text: "Fictional decision", origin: "agent_autonomous" }],
        verification: [],
        nextSteps: [],
      },
    });
    const listed = () => {
      const result = a.store.listSessionDecisions({ status: "pending" });
      if (result.outcome !== "session_decisions") throw new Error(result.outcome);
      return result.items[0]!;
    };
    const id = listed().id;
    tick();
    const review = a.store.createAgentReviewRequest({ projectId: a.projectId, idempotencyKey: "tail-review" });
    if (review.outcome !== "agent_review_request") throw new Error(review.outcome);
    a.store.submitAgentReviewVerdicts(
      asRead(a.store, {
        requestId: review.request.id,
        idempotencyKey: "tail-verdicts",
        verdicts: [{ itemKind: "decision", itemId: id, verdict: "confirm", reason: "Fictional." }],
      }),
    );
    tick();
    overturnAsListed(a.store, a.db, { projectRoot: a.root, itemKind: "decision", itemId: id });

    expect(listed()).not.toHaveProperty("reviewedAt");
    const report = a.store.getReport({ language: "zh-TW", period: "day", date: "2030-01-01", projectId: a.projectId });
    if (report.outcome !== "report") throw new Error(report.outcome);
    expect(report.agentAutonomousDecisions.pendingItems).toHaveLength(1);
    expect(report.agentAutonomousDecisions.pendingItems[0]).not.toHaveProperty("reviewedAt");
    expect(a.db.prepare("SELECT reviewed_at IS NOT NULL AS kept FROM session_decisions").get()).toEqual({ kept: 1 });
  });
});
