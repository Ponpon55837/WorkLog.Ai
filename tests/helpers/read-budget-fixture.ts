import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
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
  /** The second page of the timeline stream over the days of the history's Sessions. */
  timelineCursor: string;
  close(): void;
}

export interface ReadBudgetPath {
  name: string;
  items: number;
  run(fixture: ReadBudgetFixture): unknown;
}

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
    name: "timeline",
    items: READ_BUDGET_PAGE_SIZE,
    run: ({ store, timelineCursor }) =>
      store.getTimeline({ ...TIMELINE_RANGE, limit: READ_BUDGET_PAGE_SIZE, cursor: timelineCursor }),
  },
  {
    name: "session.detail",
    items: 1,
    run: ({ store, newestSessionId }) => store.getSessionDetail(newestSessionId),
  },
];

/** Builds one tracked project whose history size is `history` Sessions, with Knowledge, Outstanding items and Agent reads in proportion. */
export function createReadBudgetFixture(history: number): ReadBudgetFixture {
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
  return {
    store,
    root,
    projectId: project.id,
    newestSessionId,
    summaryId: report.summary.id,
    historyKnowledgeId,
    candidateCursor,
    reviewedKnowledgeCursor,
    timelineCursor,
    close() {
      store.close();
      rmSync(base, { recursive: true, force: true });
    },
  };
}
