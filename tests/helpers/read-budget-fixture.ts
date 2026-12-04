import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { seedRandomUuids } from "../../packages/storage/bench/lib/work-baseline.mjs";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";

export const READ_BUDGET_PAGE_SIZE = 10;
/** The days of the fixture's Sessions, with a day on each side whatever the time zone. */
const TIMELINE_RANGE = { from: "2025-12-31", to: "2026-01-02" };

/**
 * Every read of a project row returns its root path, so a root under the platform's temp directory (/tmp on Linux,
 * /var/folders/… on macOS) would make the measured bytes differ by platform. The project root is padded to this
 * length on every platform, so the probe measures the same bytes everywhere.
 */
export const READ_BUDGET_ROOT_LENGTH = 96;
/**
 * Tracked projects beside "Apiary", each with a little more than a page of Sessions in the timeline range, pending
 * candidates and Agent verdicts at the newest times. An all-projects list reads one partition per project, so these
 * make a merge that read a page from every partition show in the rows.
 */
export const READ_BUDGET_SIBLING_PROJECTS = 4;
const SIBLING_ROWS = READ_BUDGET_PAGE_SIZE + 2;

export interface ReadBudgetFixture {
  store: WorkIntelligenceStore;
  root: string;
  projectId: string;
  newestSessionId: string;
  summaryId: string;
  historyKnowledgeId: string;
  /** The second page of the pending candidate list; the first read also warms the candidate backlog cache. */
  candidateCursor: string;
  /** The second page of the Agent-reviewed Knowledge list. */
  reviewedKnowledgeCursor: string;
  /** The second page of the pending candidate list of every tracked project. */
  allCandidateCursor: string;
  /** The second page of the Agent-reviewed Knowledge list of every tracked project. */
  allReviewedKnowledgeCursor: string;
  /** The second page of the timeline stream of every tracked project over the days of the history's Sessions. */
  timelineCursor: string;
  close(): void;
}

export interface ReadBudgetPath {
  name: string;
  items: number;
  /** Partitions an all-projects read merges (one per tracked project and source); 1 for one partition. */
  partitions?: number;
  run(fixture: ReadBudgetFixture): unknown;
}

const TRACKED_PROJECTS = 1 + READ_BUDGET_SIBLING_PROJECTS;
const TIMELINE_SOURCES = 4;

export const KNOWN_UNBOUNDED_PATHS: readonly (ReadBudgetPath & { phase: number })[] = [
  {
    name: "knowledge.list",
    items: READ_BUDGET_PAGE_SIZE,
    phase: 3,
    run: ({ store, projectId }) => store.searchKnowledge({ projectId, page: 1, pageSize: READ_BUDGET_PAGE_SIZE }),
  },
  {
    name: "knowledge.search.compact",
    items: READ_BUDGET_PAGE_SIZE,
    phase: 3,
    run: ({ store, projectId }) =>
      store.searchKnowledgeCompactForAgent({ projectId, query: "hive", limit: READ_BUDGET_PAGE_SIZE }),
  },
  {
    name: "knowledgePages.list",
    items: READ_BUDGET_PAGE_SIZE,
    phase: 3,
    run: ({ store }) => store.listKnowledgePages({}),
  },
];

/** The work a listed path may do at the larger history, per planner-statistics state: its ceiling. */
export interface KnownWorkCeiling {
  executions: number;
  vmSteps: number;
}

/**
 * Budget paths whose rows stay page-linear but whose SQL work (VM steps, Node 26.8+) still grows with history, each with
 * the statement that grows (measured at 40 and 400 Sessions of history) and the phase that removes it. read-budgets.test.ts
 * fails when one of them stops growing, so the list shrinks in the commit that fixes it; when its phase has ended
 * (phase below CURRENT_PHASE, bench/lib/work-gates.mjs); and when it does more work at 400 Sessions than `at400`
 * records, within the work baseline's tolerance (seeded ids make the fixture's values the same on every run), so a
 * listed path cannot grow further unseen. A recorded value moves only in a reviewed edit of this file, with its note.
 */
export const KNOWN_WORK_GROWTH: Readonly<
  Record<
    string,
    { phase: number; issue: string; note: string; at400: Record<"no-stats" | "analyzed", KnownWorkCeiling> }
  >
> = {
  "sessions.list": {
    phase: 3,
    issue: "#659",
    note: "The exact page total, SELECT COUNT(*) over the project's live Sessions (333 -> 3,213 steps); the page itself is 427 at both sizes. Phase 3 per-project counters.",
    at400: {
      "no-stats": { executions: 2, vmSteps: 4050 },
      analyzed: { executions: 2, vmSteps: 1718 },
    },
  },
  "sessions.cursor (all projects, voided only)": {
    phase: 3,
    issue: "#659",
    note: "Walks idx_sessions_completed until a page of voided Sessions matches (365 -> 1,805 steps); the scale bench lists the same shape for a rare Agent. Phase 3 list projection.",
    at400: {
      "no-stats": { executions: 2, vmSteps: 1813 },
      analyzed: { executions: 2, vmSteps: 1813 },
    },
  },
  "sessions.cursor (all projects, one Agent)": {
    phase: 3,
    issue: "#659",
    note: "Walks idx_sessions_completed until a page of the Agent's Sessions matches (366 -> 1,806 steps). Phase 3 list projection or an (agent_client, completed_at, id) index.",
    at400: {
      "no-stats": { executions: 2, vmSteps: 1814 },
      analyzed: { executions: 2, vmSteps: 1814 },
    },
  },
  "outstanding.list": {
    phase: 3,
    issue: "#659",
    note: "The exact page total joins each item to its Session for the voided check (356 -> 3,416 steps); the page is 863 at both sizes. Phase 3 per-project counters.",
    at400: {
      "no-stats": { executions: 4, vmSteps: 4527 },
      analyzed: { executions: 4, vmSteps: 3398 },
    },
  },
  "agentReads.list": {
    phase: 3,
    issue: "#659",
    note: "The exact page total, SELECT COUNT(*) over every audit row of tracked projects (209 -> 2,009 steps). Phase 3 counters.",
    at400: {
      "no-stats": { executions: 3, vmSteps: 2377 },
      analyzed: { executions: 3, vmSteps: 2377 },
    },
  },
  "knowledge.history": {
    phase: 3,
    issue: "#659",
    note: "The trust counts aggregate every live feedback row of the Knowledge (SUM ... GROUP BY knowledge_id: 1,293 -> 12,453 steps) for each page. Phase 3 knowledge_trust.",
    at400: {
      "no-stats": { executions: 7, vmSteps: 12998 },
      analyzed: { executions: 7, vmSteps: 13008 },
    },
  },
  "agentReview.reviewedKnowledge": {
    phase: 3,
    issue: "#659",
    note: "The page's Knowledge rows are read by id IN json_each AND project_id = ?, which the planner answers by walking idx_knowledge_project_updated over the whole project (628 -> 2,716 steps) instead of seeking the ids. A seek by primary key removes it; listed under Phase 3 with the review list rework.",
    at400: {
      "no-stats": { executions: 6, vmSteps: 3436 },
      analyzed: { executions: 6, vmSteps: 1083 },
    },
  },
};

export const READ_BUDGET_PATHS: readonly ReadBudgetPath[] = [
  {
    name: "sessions.list",
    items: READ_BUDGET_PAGE_SIZE,
    run: ({ store, projectId }) =>
      store.listSessionsPage({ projectId, trackedOnly: true, page: 1, pageSize: READ_BUDGET_PAGE_SIZE }),
  },
  {
    name: "sessions.cursor",
    items: READ_BUDGET_PAGE_SIZE,
    run: ({ store, projectId }) =>
      store.listSessionsByCursor({ projectId, trackedOnly: true }, { limit: READ_BUDGET_PAGE_SIZE }),
  },
  {
    name: "sessions.cursor (all projects, voided only)",
    items: READ_BUDGET_PAGE_SIZE,
    run: ({ store }) =>
      store.listSessionsByCursor({ trackedOnly: true, voided: "only" }, { limit: READ_BUDGET_PAGE_SIZE }),
  },
  {
    name: "sessions.cursor (all projects, one Agent)",
    items: READ_BUDGET_PAGE_SIZE,
    run: ({ store }) =>
      store.listSessionsByCursor({ trackedOnly: true, agentClient: "codex" }, { limit: READ_BUDGET_PAGE_SIZE }),
  },
  {
    name: "sessions.cursor (all projects, commit)",
    items: READ_BUDGET_PAGE_SIZE,
    run: ({ store }) =>
      store.listSessionsByCursor({ trackedOnly: true, commitSha: "abcdef1" }, { limit: READ_BUDGET_PAGE_SIZE }),
  },
  {
    name: "outstanding.ids",
    items: READ_BUDGET_PAGE_SIZE,
    run: ({ store, projectId }) => store.listOutstandingItemIds({ projectId, limit: READ_BUDGET_PAGE_SIZE }),
  },
  {
    name: "outstanding.list",
    items: READ_BUDGET_PAGE_SIZE,
    run: ({ store, projectId }) => store.listOutstandingItems({ projectId, page: 1, pageSize: READ_BUDGET_PAGE_SIZE }),
  },
  {
    name: "agentReads.list",
    items: READ_BUDGET_PAGE_SIZE,
    run: ({ store, projectId }) => store.listAgentReads({ projectId, page: 1, pageSize: READ_BUDGET_PAGE_SIZE }),
  },
  {
    name: "report.presentationHistory",
    items: READ_BUDGET_PAGE_SIZE,
    run: ({ store, summaryId }) => store.listReportPresentationHistory({ summaryId, limit: READ_BUDGET_PAGE_SIZE }),
  },
  {
    // Both lists of one Knowledge, a page of each.
    name: "knowledge.history",
    items: READ_BUDGET_PAGE_SIZE * 2,
    run: ({ store, root, historyKnowledgeId }) =>
      store.getKnowledgeHistory({
        projectRoot: root,
        knowledgeId: historyKnowledgeId,
        limit: READ_BUDGET_PAGE_SIZE,
      }),
  },
  {
    // A later page: the backlog counts beside the list are cached per data revision and are not part of the page.
    name: "candidates.list",
    items: READ_BUDGET_PAGE_SIZE,
    run: ({ store, root, candidateCursor }) =>
      store.listKnowledgeCandidates({ projectRoot: root, limit: READ_BUDGET_PAGE_SIZE, cursor: candidateCursor }),
  },
  {
    name: "agentReview.reviewedKnowledge",
    items: READ_BUDGET_PAGE_SIZE,
    run: ({ store, root, reviewedKnowledgeCursor }) =>
      store.listAgentReviewedKnowledge({
        projectRoot: root,
        limit: READ_BUDGET_PAGE_SIZE,
        cursor: reviewedKnowledgeCursor,
      }),
  },
  {
    name: "candidates.list (all projects)",
    items: READ_BUDGET_PAGE_SIZE,
    partitions: TRACKED_PROJECTS,
    run: ({ store, allCandidateCursor }) =>
      store.listKnowledgeCandidates({ limit: READ_BUDGET_PAGE_SIZE, cursor: allCandidateCursor }),
  },
  {
    name: "agentReview.reviewedKnowledge (all projects)",
    items: READ_BUDGET_PAGE_SIZE,
    partitions: TRACKED_PROJECTS,
    run: ({ store, allReviewedKnowledgeCursor }) =>
      store.listAgentReviewedKnowledge({ limit: READ_BUDGET_PAGE_SIZE, cursor: allReviewedKnowledgeCursor }),
  },
  {
    name: "timeline",
    items: READ_BUDGET_PAGE_SIZE,
    partitions: TRACKED_PROJECTS * TIMELINE_SOURCES,
    run: ({ store, timelineCursor }) =>
      store.getTimeline({ ...TIMELINE_RANGE, limit: READ_BUDGET_PAGE_SIZE, cursor: timelineCursor }),
  },
  {
    name: "session.detail",
    items: 1,
    run: ({ store, newestSessionId }) => store.getSessionDetail(newestSessionId),
  },
];

function secondPageCursor(result: { outcome: string; completeness?: { state: string; nextCursor?: string } }): string {
  const cursor = result.completeness?.state === "partial" ? result.completeness.nextCursor : undefined;
  if (!cursor) throw new Error(`Expected a second page of ${result.outcome}`);
  return cursor;
}

/**
 * Builds the tracked project "Apiary" whose history size is `history` Sessions, with Knowledge, Outstanding items and
 * Agent reads in proportion, and the sibling projects of a fixed size beside it.
 */
/**
 * The fixture's ids come from a seeded generator, so its B-trees, and the VM steps of a read that walks them, are the
 * same on every run (KNOWN_WORK_GROWTH records values). The real generator is back once the fixture is built.
 */
export function createReadBudgetFixture(history: number): ReadBudgetFixture {
  const restore = seedRandomUuids();
  try {
    return buildReadBudgetFixture(history);
  } finally {
    restore();
  }
}

function buildReadBudgetFixture(history: number): ReadBudgetFixture {
  const base = mkdtempSync(join(tmpdir(), "wi-rb-"));
  const padding = READ_BUDGET_ROOT_LENGTH - base.length - 1;
  if (padding < 1) throw new Error(`The temp directory ${base} is longer than the fixed project root length.`);
  const root = join(base, "r".repeat(padding));
  mkdirSync(root);
  const store = new WorkIntelligenceStore(":memory:");
  const project = store.addProject("Apiary", root);
  store.updateProject(project.id, { status: "tracked" });
  let newestSessionId = "";
  for (let index = 0; index < history; index += 1) {
    const result = store.finalizeSession({
      projectRoot: root,
      idempotencyKey: `budget-${index}`,
      title: `Hive session ${index}`,
      summary: `Tended frame ${index} of the apiary.`,
      completedAt: new Date(Date.UTC(2026, 0, 1, 0, 0, index)).toISOString(),
      workSummary: {
        outcomes: [`Outcome ${index}`],
        scope: [`src/hive-${index % 20}.ts`],
        decisions: [],
        verification: ["pnpm test passed"],
        nextSteps: index % 2 === 0 ? [`Inspect frame ${index}`] : [],
      },
      changedFiles: [`src/hive-${index % 20}.ts`, `src/frame-${index % 40}/index.ts`],
      verification: { status: "passed", summary: "synthetic" },
      events: [
        {
          type: "execution",
          summary: `Step ${index}`,
          occurredAt: new Date(Date.UTC(2026, 0, 1, 0, 0, index)).toISOString(),
        },
      ],
    });
    if (result.outcome !== "finalized") throw new Error("Expected finalize");
    newestSessionId = result.session.id;
  }
  for (let index = 0; index < Math.max(1, Math.floor(history / 3)); index += 1) {
    store.recordKnowledge({
      projectRoot: root,
      idempotencyKey: `budget-knowledge-${index}`,
      kind: "gotcha",
      title: `Hive knowledge ${index}`,
      body: "Synthetic hive knowledge body.",
      appliesTo: [`src/hive-${index % 20}.ts`],
    });
    store.recordAgentRead({ tool: "work_recall", projectId: project.id, result: { outcome: "recall" } });
  }
  // One report citing the newest Session, with one saved presentation revision per Session of history.
  const reportRequest = store.createReportSynthesisRequest({
    period: "week",
    date: "2026-01-01",
    projectId: project.id,
  });
  if (reportRequest.outcome !== "report_synthesis_request") throw new Error("Expected a report request");
  store.getReportSynthesisContext({ requestId: reportRequest.request.id });
  const reportBlock = { title: "Hive outcome", detail: "Hive report detail.", sourceSessionIds: [newestSessionId] };
  const report = store.saveReportSummary({
    requestId: reportRequest.request.id,
    title: "Hive weekly report",
    executiveSummary: "Hive report summary.",
    themes: [reportBlock],
    highlights: [reportBlock],
    verification: [],
    risks: [],
    decisions: [],
    nextSteps: [],
    sourceSessionIds: [newestSessionId],
    generatedByAgent: "budget-fixture",
    promptVersion: "budget-v1",
  });
  if (report.outcome !== "report_summary_saved") throw new Error("Expected a report summary");
  const addRevision = store.databaseHandle.prepare(
    `INSERT INTO report_presentations (id, summary_id, revision, state_json, actor, created_at)
     VALUES (?, ?, ?, '{"pinned":[],"hidden":[],"overrides":[]}', 'web', ?)`,
  );
  for (let revision = 1; revision <= history; revision += 1)
    addRevision.run(
      `budget-revision-${revision}`,
      report.summary.id,
      revision,
      new Date(Date.UTC(2026, 2, 1, 0, 0, revision)).toISOString(),
    );
  const historyKnowledge = store.recordKnowledge({
    projectRoot: root,
    idempotencyKey: "budget-history-knowledge",
    kind: "gotcha",
    title: "Hive history knowledge",
    body: "Synthetic hive history body.",
  });
  if (historyKnowledge.outcome !== "knowledge_recorded") throw new Error("Expected Knowledge");
  const historyKnowledgeId = historyKnowledge.knowledge.id;
  const addAudit = store.databaseHandle.prepare(
    `INSERT INTO knowledge_audit (id, knowledge_id, project_id, action, before_json, after_json, changed_fields_json, occurred_at)
     SELECT ?, knowledge_id, project_id, 'updated', after_json, after_json, '["body"]', ? FROM knowledge_audit
     WHERE knowledge_id = ? LIMIT 1`,
  );
  const addFeedback = store.databaseHandle.prepare(
    `INSERT INTO knowledge_feedback (id, knowledge_id, project_id, session_id, kind, occurred_at)
     VALUES (?, ?, ?, NULL, 'manual_confirm', ?)`,
  );
  // The history Knowledge gains audit and feedback rows in proportion to the history size.
  for (let index = 0; index < history; index += 1) {
    const at = new Date(Date.UTC(2026, 1, 1, 0, 0, index)).toISOString();
    addAudit.run(`budget-audit-${String(index).padStart(5, "0")}`, at, historyKnowledgeId);
    addFeedback.run(`budget-feedback-${String(index).padStart(5, "0")}`, historyKnowledgeId, project.id, at);
  }
  for (let index = 0; index < Math.max(1, Math.floor(history / 4)); index += 1) {
    store.requestKnowledgePageUpdate({
      projectRoot: root,
      slug: `hive-page-${index}`,
      title: `Hive page ${index}`,
      question: `What should be known about hive ${index}?`,
    });
  }
  // Knowledge in proportion to the history, each with one applied Agent confirmation in its own completed request. It
  // has no appliesTo, so its trust read does not scan later Sessions (that window is measured on its own).
  for (let index = 0; index < Math.max(21, Math.floor(history / 3)); index += 1) {
    const reviewed = store.recordKnowledge({
      projectRoot: root,
      idempotencyKey: `budget-reviewed-knowledge-${index}`,
      kind: "gotcha",
      title: `Hive reviewed knowledge ${index}`,
      body: "Synthetic hive knowledge the Agent confirmed.",
    });
    if (reviewed.outcome !== "knowledge_recorded") throw new Error("Expected Knowledge");
  }
  // Older than the rest, so the Knowledge list's newest page still holds the Knowledge with appliesTo.
  store.databaseHandle
    .prepare(
      `UPDATE knowledge SET created_at = '2025-01-01T00:00:00.000Z', updated_at = '2025-01-01T00:00:00.000Z'
       WHERE project_id = ? AND title LIKE 'Hive reviewed knowledge %'`,
    )
    .run(project.id);
  const addReviewRequest = store.databaseHandle.prepare(
    `INSERT INTO agent_review_requests (id, project_id, idempotency_key, status, requested_at, completed_at, item_count)
     VALUES (?, ?, ?, 'completed', ?, ?, 1)`,
  );
  const addReviewItem = store.databaseHandle.prepare(
    `INSERT INTO agent_review_request_items
       (id, request_id, project_id, item_kind, item_id, position, fingerprint, verdict, outcome, reason, decided_at)
     VALUES (?, ?, ?, 'knowledge', ?, 0, 'budget', 'confirm', 'applied', 'Still holds for the hive.', ?)`,
  );
  const reviewedIds = (
    store.databaseHandle
      .prepare("SELECT id FROM knowledge WHERE project_id = ? AND title LIKE 'Hive reviewed knowledge %' ORDER BY id")
      .all(project.id) as Array<{ id: string }>
  ).map((row) => row.id);
  reviewedIds.forEach((knowledgeId, index) => {
    const key = `budget-review-${String(index).padStart(5, "0")}`;
    const at = new Date(Date.UTC(2026, 3, 1, 0, 0, index)).toISOString();
    addReviewRequest.run(key, project.id, key, at, at);
    addReviewItem.run(`${key}-item`, key, project.id, knowledgeId, at);
  });
  const reviewedCount = reviewedIds.length;
  for (let sibling = 1; sibling <= READ_BUDGET_SIBLING_PROJECTS; sibling += 1) {
    const siblingRoot = join(base, `${sibling}`.padEnd(padding, "s"));
    mkdirSync(siblingRoot);
    const siblingProject = store.addProject(`Apiary ${sibling}`, siblingRoot);
    store.updateProject(siblingProject.id, { status: "tracked" });
    for (let index = 0; index < SIBLING_ROWS; index += 1) {
      const result = store.finalizeSession({
        projectRoot: siblingRoot,
        idempotencyKey: `budget-sibling-${sibling}-${index}`,
        title: `Sibling ${sibling} session ${index}`,
        summary: "Synthetic sibling Session.",
        // Interleaved with the newest Apiary Sessions, a millisecond apart per project.
        completedAt: new Date(Date.UTC(2026, 0, 1, 0, 0, Math.max(0, history - 1 - index)) + sibling).toISOString(),
        workSummary: { outcomes: ["Outcome"], scope: [], decisions: [], verification: [], nextSteps: [] },
        changedFiles: [],
        verification: { status: "passed", summary: "synthetic" },
      });
      if (result.outcome !== "finalized") throw new Error("Expected finalize");
      const reviewed = store.recordKnowledge({
        projectRoot: siblingRoot,
        idempotencyKey: `budget-sibling-${sibling}-knowledge-${index}`,
        kind: "gotcha",
        title: `Sibling ${sibling} reviewed knowledge ${index}`,
        body: "Synthetic sibling knowledge the Agent confirmed.",
      });
      if (reviewed.outcome !== "knowledge_recorded") throw new Error("Expected Knowledge");
      const key = `budget-sibling-${sibling}-review-${index}`;
      const at = new Date(Date.UTC(2026, 3, 1, 0, 0, Math.max(0, reviewedCount - 1 - index)) + sibling).toISOString();
      addReviewRequest.run(key, siblingProject.id, key, at, at);
      addReviewItem.run(`${key}-item`, key, siblingProject.id, reviewed.knowledge.id, at);
    }
    store.databaseHandle
      .prepare(
        `UPDATE knowledge SET created_at = '2025-01-01T00:00:00.000Z', updated_at = '2025-01-01T00:00:00.000Z'
         WHERE project_id = ?`,
      )
      .run(siblingProject.id);
    store.databaseHandle
      .prepare(
        `INSERT INTO knowledge_candidate_requests (id, project_id, status, requested_at, completed_at)
         VALUES (?, ?, 'completed', '2026-03-01T00:00:00.000Z', '2026-03-01T00:00:00.000Z')`,
      )
      .run(`budget-sibling-${sibling}-request`, siblingProject.id);
    const addSiblingCandidate = store.databaseHandle.prepare(
      `INSERT INTO knowledge_candidates (id, request_id, project_id, kind, title, body, rationale, status, created_at)
       VALUES (?, ?, ?, 'gotcha', ?, 'Synthetic sibling candidate body.', 'Synthetic.', 'proposed', ?)`,
    );
    for (let index = 0; index < SIBLING_ROWS; index += 1)
      addSiblingCandidate.run(
        `budget-sibling-${sibling}-candidate-${index}`,
        `budget-sibling-${sibling}-request`,
        siblingProject.id,
        `Sibling ${sibling} candidate ${index}`,
        new Date(Date.UTC(2026, 2, 2, 0, 0, Math.max(0, history - 1 - index)) + sibling).toISOString(),
      );
  }
  const firstReviewed = store.listAgentReviewedKnowledge({ projectRoot: root, limit: READ_BUDGET_PAGE_SIZE });
  const reviewedKnowledgeCursor =
    firstReviewed.outcome === "agent_reviewed_knowledge" &&
    firstReviewed.completeness.state === "partial" &&
    "nextCursor" in firstReviewed.completeness
      ? firstReviewed.completeness.nextCursor
      : undefined;
  if (!reviewedKnowledgeCursor) throw new Error("Expected a second reviewed Knowledge page");
  const firstTimeline = store.getTimeline({ ...TIMELINE_RANGE, limit: READ_BUDGET_PAGE_SIZE });
  const timelineCursor =
    firstTimeline.outcome === "timeline" &&
    firstTimeline.completeness.state === "partial" &&
    "nextCursor" in firstTimeline.completeness
      ? firstTimeline.completeness.nextCursor
      : undefined;
  if (!timelineCursor) throw new Error("Expected a second timeline page");
  // Pending candidates in proportion to the history size, under one completed request.
  store.databaseHandle
    .prepare(
      `INSERT INTO knowledge_candidate_requests (id, project_id, status, requested_at, completed_at)
       VALUES ('budget-candidate-request', ?, 'completed', '2026-03-01T00:00:00.000Z', '2026-03-01T00:00:00.000Z')`,
    )
    .run(project.id);
  const addCandidate = store.databaseHandle.prepare(
    `INSERT INTO knowledge_candidates (id, request_id, project_id, kind, title, body, rationale, status, created_at)
     VALUES (?, 'budget-candidate-request', ?, 'gotcha', ?, 'Synthetic hive candidate body.', 'Synthetic.', 'proposed', ?)`,
  );
  for (let index = 0; index < history; index += 1)
    addCandidate.run(
      `budget-candidate-${String(index).padStart(5, "0")}`,
      project.id,
      `Hive candidate ${index}`,
      new Date(Date.UTC(2026, 2, 2, 0, 0, index)).toISOString(),
    );
  const firstCandidates = store.listKnowledgeCandidates({ projectRoot: root, limit: READ_BUDGET_PAGE_SIZE });
  const candidateCursor =
    firstCandidates.outcome === "knowledge_candidates" &&
    firstCandidates.completeness.state === "partial" &&
    "nextCursor" in firstCandidates.completeness
      ? firstCandidates.completeness.nextCursor
      : undefined;
  if (!candidateCursor) throw new Error("Expected a second candidate page");
  const allCandidateCursor = secondPageCursor(store.listKnowledgeCandidates({ limit: READ_BUDGET_PAGE_SIZE }));
  const allReviewedKnowledgeCursor = secondPageCursor(
    store.listAgentReviewedKnowledge({ limit: READ_BUDGET_PAGE_SIZE }),
  );
  return {
    store,
    root,
    projectId: project.id,
    newestSessionId,
    summaryId: report.summary.id,
    historyKnowledgeId,
    candidateCursor,
    reviewedKnowledgeCursor,
    allCandidateCursor,
    allReviewedKnowledgeCursor,
    timelineCursor,
    close() {
      store.close();
      rmSync(base, { recursive: true, force: true });
    },
  };
}
