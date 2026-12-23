// How an import merges two copies of a request, what its child rows prove about it, and what cites it.
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ProjectDataExport, ProjectDataImportStrategy } from "../../packages/core/src/index.js";
import { canonicalizeProjectRoot } from "../../packages/project-policy/src/index.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { IMPORT_PATHS, importInputThrough, type ImportPath } from "../helpers/import-paths.js";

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

function record(m: Machine, decisions: string[] = []): string {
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
      nextSteps: [],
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

    // `merge` changes no row, and still fills the citation the row lacks.
    expect(bring(b, a, path, file(a), "merge").updates.session_decisions).toBe(1);
    expect(rows(b, cited)).toEqual([{ review_status: "confirmed", review_request_id: asked.request.id }]);
    expect(bring(b, a, path, file(a), "merge").changed).toBe(false);
  });

  it("candidates of both machines are counted once and the same file again writes nothing", () => {
    const { a, b } = pair(path);
    const requestId = candidateRequest(a);
    bring(b, a, path, file(a), "newer-wins");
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
    bring(b, a, path, file(a), "newer-wins");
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
    bring(b, a, path, file(a), "newer-wins");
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
