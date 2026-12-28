// How an import merges two copies of a request, what its child rows prove about it, and what cites it.
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  REQUEST_STATUS_LEVELS,
  type ProjectDataExport,
  type ProjectDataImportStrategy,
} from "../../packages/core/src/index.js";
import { canonicalizeProjectRoot } from "../../packages/project-policy/src/index.js";
import { openStatusSql } from "../../packages/storage/src/request-statuses.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { IMPORT_PATHS, importInputThrough, type ImportPath } from "../helpers/import-paths.js";
import { shareRequests } from "../helpers/shared-request.js";

const undo: Array<() => void> = [];
let keys = 0;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(Date.UTC(2030, 0, 1, 9));
});
afterEach(() => {
  vi.useRealTimers();
  for (const step of undo.splice(0).reverse()) step();
});

const tick = () => vi.setSystemTime(Date.now() + 60_000);
const before = (time: string) => new Date(Date.parse(time) - 1).toISOString();

function open() {
  const parent = mkdtempSync(join(tmpdir(), "wi-request-merge-"));
  undo.push(() => rmSync(parent, { recursive: true, force: true }));
  const root = join(parent, "p");
  mkdirSync(root);
  const store = new WorkIntelligenceStore(":memory:");
  undo.push(() => store.close());
  return { store, db: (store as unknown as { db: DatabaseSync }).db, root };
}

type Machine = ReturnType<typeof open> & { projectId: string };

const file = (from: Machine) => structuredClone(from.store.exportProjectData({ type: "all" }));

function bring(to: Machine, from: Machine, path: ImportPath, bundle: ProjectDataExport, strategy: Strategy) {
  tick();
  const remap = [{ from: canonicalizeProjectRoot(from.root), to: canonicalizeProjectRoot(to.root) }];
  const input = () => importInputThrough(path, bundle, { remap, strategy });
  const preview = to.store.previewProjectDataImport(input());
  const result = to.store.importProjectData(input());
  expect(result.updates).toEqual(preview.updates);
  expect(result.additions).toEqual(preview.additions);
  expect(result.changed).toBe(preview.writesData);
  return result;
}
type Strategy = ProjectDataImportStrategy;

function record(m: Machine, decisions: string[] = [], nextStep?: string): string {
  tick();
  const result = m.store.finalizeSession({
    projectRoot: m.root,
    idempotencyKey: `merge-${(keys += 1)}`,
    title: "Fictional Session",
    summary: "Fictional summary.",
    changedFiles: ["src/a.ts"],
    verification: { status: "passed" },
    workSummary: {
      outcomes: ["Fictional outcome."],
      scope: [],
      verification: [],
      decisions: decisions.map((text) => ({ text, origin: "agent_autonomous" as const })),
      nextSteps: nextStep ? [nextStep] : [],
    },
  });
  if (result.outcome !== "finalized") throw new Error(result.outcome);
  return result.session.id;
}

/** Two machines that track one project and hold the same Session. */
function pair(path: ImportPath, decisions: string[] = []) {
  const a: Machine = { ...open(), projectId: "" };
  a.projectId = a.store.addProject("Merge fixture", a.root).id;
  a.store.updateProject(a.projectId, { status: "tracked" });
  record(a, decisions);
  const b: Machine = { ...open(), projectId: a.projectId };
  bring(b, a, path, file(a), "merge");
  b.db.prepare("UPDATE projects SET root_path = ? WHERE id = ?").run(canonicalizeProjectRoot(b.root), a.projectId);
  b.store.updateProject(a.projectId, { status: "tracked" });
  return { a, b };
}

const rows = (m: Machine, sql: string) =>
  m.db
    .prepare(sql)
    .all()
    .map((row) => ({ ...row }));

function candidateRequest(m: Machine): string {
  tick();
  const requested = m.store.requestKnowledgeCandidates(m.root);
  if (requested.outcome !== "knowledge_candidate_request") throw new Error(requested.outcome);
  return requested.request.id;
}

function submitCandidates(m: Machine, requestId: string, count = 1): void {
  tick();
  const context = m.store.getKnowledgeCandidateContext({ requestId });
  if (context.outcome !== "knowledge_candidate_context") throw new Error(context.outcome);
  tick();
  const submitted = m.store.submitKnowledgeCandidates({
    requestId,
    candidates: Array.from({ length: count }, () => {
      const text = `Fictional ${(keys += 1)}.`;
      const sourceSessionId = context.sessions[0]!.id;
      return { sourceSessionId, kind: "gotcha" as const, title: text, body: text, rationale: text };
    }),
  });
  if (submitted.outcome !== "knowledge_candidates_submitted") throw new Error(submitted.outcome);
}

const CANDIDATE = "SELECT status, completed_at, candidate_count FROM knowledge_candidate_requests";
const REVIEW = "SELECT status, completed_at FROM agent_review_requests";

describe.each(IMPORT_PATHS)("requests in a %s import", (path) => {
  it("a verdict arrives without the citation of a request that did not come, and takes it once it does", () => {
    const { a, b } = pair(path, ["First choice.", "Second choice."]);
    tick();
    const asked = a.store.requestAgentReview({ projectRoot: a.root });
    if (asked.outcome !== "agent_review_request") throw new Error(asked.outcome);
    const context = a.store.getAgentReviewContext({ requestId: asked.request.id });
    if (context.outcome !== "agent_review_context") throw new Error(context.outcome);
    tick();
    const item = context.items[0]!;
    a.store.submitAgentReviewVerdicts({
      requestId: asked.request.id,
      idempotencyKey: "merge-verdict",
      complete: true,
      verdicts: [{ itemKind: "decision", itemId: item.id, verdict: "confirm", reason: "Fictional." }],
    });

    const without = file(a);
    without.tables.agent_review_requests = [];
    without.tables.agent_review_request_items = [];
    without.tables.agent_review_submissions = [];
    const first = bring(b, a, path, without, "newer-wins");
    expect(first.conflicts.session_decisions ?? 0).toBe(0);
    const cited = "SELECT review_status, review_request_id FROM session_decisions WHERE review_status <> 'pending'";
    expect(rows(b, cited)).toEqual([{ review_status: "confirmed", review_request_id: null }]);

    // The way back: a copy of the same verdict without the citation does not take it from the row that has it.
    bring(a, b, path, file(b), "newer-wins");
    expect(rows(a, cited)).toEqual([{ review_status: "confirmed", review_request_id: asked.request.id }]);

    // The rows are the same, and the citation comes back with the request it names.
    expect(bring(b, a, path, file(a), "merge").updates.session_decisions ?? 0).toBe(0);
    expect(rows(b, cited)).toEqual([{ review_status: "confirmed", review_request_id: asked.request.id }]);
    expect(bring(b, a, path, file(a), "merge").changed).toBe(false);
  });

  it.each(["processing", "failed"])(
    "a decision and a candidate judged in a review still %s on the other machine can be put back here",
    (status) => {
      const { a, b } = pair(path, ["First choice.", "Second choice."]);
      submitCandidates(a, candidateRequest(a));
      tick();
      const asked = a.store.requestAgentReview({ projectRoot: a.root });
      if (asked.outcome !== "agent_review_request") throw new Error(asked.outcome);
      const requestId = asked.request.id;
      const context = a.store.getAgentReviewContext({ requestId });
      if (context.outcome !== "agent_review_context") throw new Error(context.outcome);
      const picked = (["decision", "candidate"] as const).map((itemKind) =>
        context.items.find((item) => item.itemKind === itemKind)!,
      );
      tick();
      a.store.submitAgentReviewVerdicts({
        requestId,
        idempotencyKey: "merge-open-verdicts",
        verdicts: picked.map(({ itemKind, id }) => ({
          itemKind: itemKind as "decision" | "candidate",
          itemId: id,
          verdict: "reject",
          reason: "Fictional.",
        })),
      });
      if (status === "failed") {
        vi.setSystemTime(Date.now() + 31 * 60_000);
        a.store.listAgentReviewRequests({});
      }
      expect(rows(a, "SELECT status FROM agent_review_requests")).toEqual([{ status }]);
      bring(b, a, path, file(a), "newer-wins");

      for (const { itemKind, id } of picked) {
        const input = { projectRoot: b.root, itemKind, itemId: id };
        tick();
        // The other machine has the request: there it must be named.
        expect(a.store.overturnAgentReview({ ...input, projectRoot: a.root })).toEqual({
          outcome: "rejected",
          reason: "decision_changed",
          requestId,
        });
        expect(b.store.overturnAgentReview(input)).toMatchObject({ outcome: "agent_review_overturned" });
        expect(b.store.overturnAgentReview(input)).toEqual({ outcome: "rejected", reason: "not_agent_reviewed" });
      }
      const state = `SELECT review_status AS state, reviewed_by, review_request_id FROM session_decisions
        WHERE text = 'First choice.' UNION ALL SELECT status, reviewed_by, review_request_id FROM knowledge_candidates`;
      const back = { reviewed_by: null, review_request_id: null };
      expect(rows(b, state)).toEqual([
        { state: "pending", ...back },
        { state: "proposed", ...back },
      ]);

      // The review ends there and its rows arrive: what was put back here later stays.
      tick();
      a.store.cancelAgentReviewRequest(requestId);
      bring(b, a, path, file(a), "newer-wins");
      expect(rows(b, state)).toEqual([
        { state: "pending", ...back },
        { state: "proposed", ...back },
      ]);
    },
  );

  it("a decision the file confirms without a time is a verdict by either entry", () => {
    const { a, b } = pair(path, ["First choice."]);
    tick();
    expect(b.store.requestAgentReview({ projectRoot: b.root }).outcome).toBe("agent_review_request");
    tick();
    const [session] = rows(a, "SELECT id FROM sessions");
    a.store.updateSessionWorkSummary({
      sessionId: session!.id as string,
      idempotencyKey: "merge-later-summary",
      mode: "replace",
      workSummary: {
        outcomes: ["Later outcome."],
        scope: [],
        verification: [],
        decisions: [{ text: "First choice.", origin: "agent_autonomous" }],
        nextSteps: [],
      },
    });
    // Only an edited file holds this verdict: the product always stores its time.
    const edited = file(a);
    for (const row of edited.tables.session_decisions!) row.review_status = "confirmed";
    bring(b, a, path, edited, "newer-wins");
    expect(rows(b, "SELECT review_status FROM session_decisions")).toEqual([{ review_status: "confirmed" }]);
  });

  it("candidates of both machines are counted once and the same file again writes nothing", () => {
    const { a, b } = pair(path);
    const requestId = candidateRequest(a);
    shareRequests(a.db, b.db, "knowledge_candidate_requests");
    // Five each: as text "5" is above "10", so a count in the key would let the file win every time.
    submitCandidates(a, requestId, 5);
    submitCandidates(b, requestId, 5);

    const theirs = file(b);
    bring(a, b, path, theirs, "newer-wins");
    expect(rows(a, CANDIDATE)).toMatchObject([{ status: "completed", candidate_count: 10 }]);
    expect(bring(a, b, path, theirs, "newer-wins").changed).toBe(false);
  });

  it("a candidate completes the request open here under either strategy, 1 ms before it was written", () => {
    const { a, b } = pair(path);
    const requestId = candidateRequest(a);
    shareRequests(a.db, b.db, "knowledge_candidate_requests");
    submitCandidates(a, requestId);

    bring(b, a, path, file(a), "merge");
    const written = rows(b, "SELECT created_at FROM knowledge_candidates")[0]!.created_at as string;
    expect(rows(b, CANDIDATE)).toEqual([{ status: "completed", completed_at: before(written), candidate_count: 1 }]);
    expect(bring(b, a, path, file(a), "merge").changed).toBe(false);
  });

  it("a file's judged review is completed unless it was cancelled", () => {
    const { a, b } = pair(path, ["Only choice."]);
    tick();
    const asked = a.store.requestAgentReview({ projectRoot: a.root });
    if (asked.outcome !== "agent_review_request") throw new Error(asked.outcome);
    const context = a.store.getAgentReviewContext({ requestId: asked.request.id });
    if (context.outcome !== "agent_review_context") throw new Error(context.outcome);
    tick();
    const item = context.items[0]!;
    a.store.submitAgentReviewVerdicts({
      requestId: asked.request.id,
      idempotencyKey: "merge-verdict",
      verdicts: [{ itemKind: "decision", itemId: item.id, verdict: "confirm", reason: "Fictional." }],
    });
    const decided = rows(a, "SELECT decided_at FROM agent_review_request_items")[0]!.decided_at as string;
    const with_ = (status: string) => {
      const bundle = file(a);
      Object.assign(bundle.tables.agent_review_requests[0]!, { status, completed_at: null });
      return bundle;
    };

    bring(b, a, path, with_("cancelled"), "newer-wins");
    expect(rows(b, REVIEW)).toEqual([{ status: "cancelled", completed_at: null }]);
    bring(b, a, path, with_("processing"), "newer-wins");
    expect(rows(b, REVIEW)).toEqual([{ status: "completed", completed_at: before(decided) }]);
  });

  it.each([
    ["cancelled", "failed"],
    ["completed", "cancelled"],
    ["completed", "failed"],
  ])("a %s review is not replaced by a later %s copy of it", (held, later) => {
    const { a, b } = pair(path, ["Only choice."]);
    tick();
    const asked = a.store.requestAgentReview({ projectRoot: a.root });
    if (asked.outcome !== "agent_review_request") throw new Error(asked.outcome);
    shareRequests(a.db, b.db, "agent_review_requests");
    tick();
    const at = new Date().toISOString();
    b.db.prepare("UPDATE agent_review_requests SET status = ?, completed_at = ?").run(held, at);
    tick();
    const bundle = file(a);
    Object.assign(bundle.tables.agent_review_requests[0]!, {
      status: later,
      started_at: new Date().toISOString(),
      completed_at: later === "cancelled" ? new Date().toISOString() : null,
    });

    bring(b, a, path, bundle, "newer-wins");
    expect(rows(b, REVIEW)).toEqual([{ status: held, completed_at: at }]);
  });
});

const TABLES_OF_A_FILE = (bundle: ProjectDataExport) =>
  Object.entries(bundle.tables).filter(([, list]) => list.length > 0);

/** A machine with an open cleanup (one item judged, one not), an open review and every other request open. */
function working(path: ImportPath) {
  const { a, b } = pair(path, ["First choice.", "Second choice."]);
  for (const text of ["First step.", "Second step."]) record(a, [], text);
  const evidence = record(a);
  // A Session without metadata, for the backfill request to ask about.
  a.store.finalizeSession({ projectRoot: a.root, idempotencyKey: "bare", title: "Fictional", summary: "Fictional." });
  tick();
  const cleanup = a.store.createOutstandingCleanupRequest({ projectId: a.projectId, idempotencyKey: "open-cleanup" });
  if (cleanup.outcome !== "outstanding_cleanup_request_created") throw new Error(cleanup.outcome);
  const context = a.store.getOutstandingCleanupContext({ requestId: cleanup.request.id });
  if (context.outcome !== "outstanding_cleanup_context") throw new Error(context.outcome);
  tick();
  const { id: itemId } = context.items[0]!;
  const submitted = a.store.submitOutstandingCleanupProposals({
    requestId: cleanup.request.id,
    idempotencyKey: "open-cleanup-submit",
    examinedItemIds: [itemId],
    proposals: [{ itemId, status: "completed", reason: "Fictional.", evidenceSessionIds: [evidence] }],
  });
  if (submitted.outcome !== "outstanding_cleanup_proposals_submitted") throw new Error(JSON.stringify(submitted));
  tick();
  const review = a.store.requestAgentReview({ projectRoot: a.root });
  if (review.outcome !== "agent_review_request") throw new Error(review.outcome);
  const items = a.store.getAgentReviewContext({ requestId: review.request.id });
  if (items.outcome !== "agent_review_context") throw new Error(items.outcome);
  tick();
  a.store.submitAgentReviewVerdicts({
    requestId: review.request.id,
    idempotencyKey: "open-review-verdict",
    verdicts: [{ itemKind: "decision", itemId: items.items[0]!.id, verdict: "confirm", reason: "Fictional." }],
  });
  candidateRequest(a);
  tick();
  a.store.createMetadataBackfillRequest({});
  tick();
  a.store.createReportSynthesisRequest({ period: "day", date: "2030-01-01", idempotencyKey: "open-report" });
  return { a, b };
}

describe.each(IMPORT_PATHS)("open requests in a %s import", (path) => {
  it("carries none of them nor what goes with one, and gives every row of the file a destination", () => {
    const { a, b } = working(path);
    const bundle = file(a);
    const preview = bring(b, a, path, bundle, "newer-wins");
    expect(preview.openRequestsNotCarried).toEqual({
      agent_review_requests: 1,
      agent_review_submissions: 1,
      agent_review_request_items: bundle.tables.agent_review_request_items.length,
      knowledge_candidate_requests: 1,
      report_synthesis_requests: 1,
      metadata_backfill_requests: 1,
      outstanding_cleanup_requests: 1,
      outstanding_cleanup_submissions: 1,
      outstanding_cleanup_request_items: bundle.tables.outstanding_cleanup_request_items.length,
      outstanding_cleanup_proposals: 1,
      outstanding_cleanup_proposal_evidence: 1,
      outstanding_item_events: bundle.tables.outstanding_item_events.filter((row) => row.cleanup_request_id).length,
    });
    expect(bundle.tables.outstanding_item_events.some((row) => row.cleanup_request_id)).toBe(true);
    expect(preview.conflictDetails).toEqual([]);
    const counted = [preview.additions, preview.updates, preview.skipped, preview.keptLocal, preview.conflicts];
    for (const [table, list] of TABLES_OF_A_FILE(bundle)) {
      const name = table as keyof typeof preview.additions;
      const total = [...counted, preview.openRequestsNotCarried!].reduce((sum, counts) => sum + (counts[name] ?? 0), 0);
      // Items the import creates from a Session's summary are added beside the file's own.
      expect(total, table).toBeGreaterThanOrEqual(list.length);
      if (name !== "outstanding_items" && name !== "outstanding_item_events") expect(total, table).toBe(list.length);
    }
    expect(
      rows(b, "SELECT review_status, review_request_id FROM session_decisions WHERE reviewed_by = 'agent'"),
    ).toEqual([{ review_status: "confirmed", review_request_id: null }]);
  });

  it("counts them by the file alone: the same for every database that reads it", () => {
    const { a, b } = working(path);
    const bundle = file(a);
    const count = (m: Machine) => {
      const move = { from: canonicalizeProjectRoot(a.root), to: canonicalizeProjectRoot(m.root) };
      const remap = move.from === move.to ? [] : [move];
      return m.store.previewProjectDataImport(importInputThrough(path, bundle, { remap })).openRequestsNotCarried;
    };
    const empty: Machine = { ...open(), projectId: a.projectId };
    expect(count(b)).toEqual(count(empty));
    expect(count(a)).toEqual(count(empty));
  });
});

// The schema and its migrations write statuses as literals, which the status table must agree with.
describe("the statuses the schema repeats", () => {
  const tables = Object.keys(REQUEST_STATUS_LEVELS) as Array<keyof typeof REQUEST_STATUS_LEVELS>;
  const literals = (list: string) => [...list.matchAll(/'(\w+)'/g)].map((match) => match[1]!).sort();
  const sqlOf = (where: string) =>
    open()
      .db.prepare(`SELECT sql FROM sqlite_master WHERE ${where} AND sql IS NOT NULL`)
      .all()
      .map((row) => String(row.sql));

  it.each(tables)("%s: CHECK allows exactly its statuses", (table) => {
    const [sql] = sqlOf(`name = '${table}'`);
    const allowed = /status TEXT NOT NULL CHECK \(status IN \(([^)]*)\)/.exec(sql!)![1]!;
    expect(literals(allowed)).toEqual(Object.keys(REQUEST_STATUS_LEVELS[table]).sort());
  });

  it("every partial index on open requests covers the open statuses", () => {
    const covered = tables.flatMap((table) =>
      sqlOf(`type = 'index' AND tbl_name = '${table}'`)
        .filter((sql) => sql.includes("WHERE status IN "))
        .map((sql) => {
          expect(sql).toContain(`WHERE status IN ${openStatusSql(table)}`);
          return table;
        }),
    );
    expect(covered.sort()).toEqual([
      "agent_review_requests",
      "knowledge_candidate_requests",
      "metadata_backfill_requests",
      "outstanding_cleanup_requests",
    ]);
  });

  it("an open report request needs a calendar", () => {
    const [sql] = sqlOf("name = 'report_synthesis_requests'");
    expect(sql).toContain(`status NOT IN ${openStatusSql("report_synthesis_requests")}`);
  });
});
