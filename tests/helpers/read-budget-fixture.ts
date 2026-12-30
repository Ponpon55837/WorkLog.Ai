import { basename, dirname, join, resolve, sep } from "node:path";
import { seedRandomUuids } from "../../packages/storage/bench/lib/work-baseline.mjs";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { buildProjections } from "./build-projections.js";

export const READ_BUDGET_PAGE_SIZE = 10;
/** The days of the fixture's Sessions, with a day on each side whatever the time zone. */
const TIMELINE_RANGE = { from: "2025-12-31", to: "2026-01-02" };

/**
 * Every read of a project row returns its root path, so the root is a fixed synthetic path of this length on every
 * machine. The database is in memory and the store only looks for a git checkout under the root (none, as under an
 * empty temporary directory before), so no directory is made, and a user's temporary directory (its length, or a user
 * name outside ASCII in Windows's TEMP) can neither move the measured bytes nor stop the test (red team gates round 5,
 * L2). On Windows the path starts with the working directory's drive, so it has the same length there.
 */
export const READ_BUDGET_ROOT_LENGTH = 96;
const FIXTURE_TOP = resolve(sep, "wi-read-budget-fixture");
const FIXTURE_ROOT = join(FIXTURE_TOP, "p".repeat(READ_BUDGET_ROOT_LENGTH - FIXTURE_TOP.length - 1));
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
  /** A written Knowledge page whose version total grows with the history. */
  knowledgePageId: string;
  /** The newest version of that page, citing one Session. */
  knowledgePageVersionId: string;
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
  /** The second page of the graph walk of "Apiary" (inside its Sessions). */
  graphCursor: string;
  /** The second page of the graph walk of every tracked project (inside the Sessions). */
  allGraphCursor: string;
  /** The second page of the outstanding items' walk of "Apiary", pages cut by `TEN_ROW_BUDGET`. */
  outstandingWalkCursor: string;
  /** The second page of the cleanup requests of "Apiary", ten requests a page. */
  cleanupRequestCursor: string;
  /** The second pages of the report synthesis and metadata backfill requests of "Apiary", ten requests a page. */
  synthesisRequestCursor: string;
  backfillRequestCursor: string;
  close(): void;
}

export interface ReadBudgetPath {
  name: string;
  items: number;
  /** Partitions an all-projects read merges (one per tracked project and source); 1 for one partition. */
  partitions?: number;
  /** A path with a formula for its answer (`ANSWERS`, read-budget-answers.ts) also reads pages of another `size`. */
  run(fixture: ReadBudgetFixture, size?: number): unknown;
}

const TRACKED_PROJECTS = 1 + READ_BUDGET_SIBLING_PROJECTS;
/**
 * An answer budget that holds ten items of weight one, with no frame: the page is cut by the budget, not by `limit`,
 * which stays at the walk's largest, so a reader that fetched `limit` rows and trimmed them shows in the rows.
 */
export const TEN_ROW_BUDGET = { capacity: READ_BUDGET_PAGE_SIZE, frame: () => 0, weigh: () => 1 };
const TIMELINE_SOURCES = 4;
/** A graph page of ten Sessions; nodes and edges have room for all of them, so the Session limit ends the page. */
const GRAPH_PAGE = { limit: READ_BUDGET_PAGE_SIZE, pageSize: 200, maxEdges: 400 };

/**
 * Page-number lists answer with an exact total: a `COUNT(*)` of every match, whose rows the read probe counts
 * (`aggregatedRows`). Their page is page-linear and keeps its budget; the total costs a fixed number of steps per match,
 * which a formula of scale-answer-costs.json holds (`ANSWERS`, read-budget-answers.ts).
 */
const SESSIONS_LIST_PATH: ReadBudgetPath = {
  name: "sessions.list",
  items: READ_BUDGET_PAGE_SIZE,
  run: ({ store, projectId }) =>
    store.listSessionsPage({ projectId, trackedOnly: true, page: 1, pageSize: READ_BUDGET_PAGE_SIZE }),
};
const OUTSTANDING_LIST_PATH: ReadBudgetPath = {
  name: "outstanding.list",
  items: READ_BUDGET_PAGE_SIZE,
  run: ({ store, projectId }) => store.listOutstandingItems({ projectId, page: 1, pageSize: READ_BUDGET_PAGE_SIZE }),
};
const AGENT_READS_LIST_PATH: ReadBudgetPath = {
  name: "agentReads.list",
  items: READ_BUDGET_PAGE_SIZE,
  run: ({ store, projectId }, size = READ_BUDGET_PAGE_SIZE) =>
    store.listAgentReads({ projectId, page: 1, pageSize: size }),
};

/**
 * Paths with no page-linear budget, held to the formula of their answer and to a rest that does not grow: the Knowledge
 * list reads what was said of the Knowledge it shows, and the Knowledge pages are listed whole.
 */
export const UNBUDGETED_PATHS: readonly ReadBudgetPath[] = [
  {
    name: "knowledge.list",
    items: READ_BUDGET_PAGE_SIZE,
    run: ({ store, projectId }, size = READ_BUDGET_PAGE_SIZE) =>
      store.searchKnowledge({ projectId, page: 1, pageSize: size }),
  },
  {
    name: "knowledgePages.list",
    items: READ_BUDGET_PAGE_SIZE,
    run: ({ store }) => store.listKnowledgePages({}),
  },
];

export const READ_BUDGET_PATHS: readonly ReadBudgetPath[] = [
  SESSIONS_LIST_PATH,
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
    // Text search walks the newest matches by key and stops at the page's look-ahead; its exact total compares every text.
    name: "knowledge.search.compact",
    items: READ_BUDGET_PAGE_SIZE,
    run: ({ store, projectId }, size = READ_BUDGET_PAGE_SIZE) =>
      store.searchKnowledgeCompactForAgent({ projectId, query: "hive", limit: size }),
  },
  {
    name: "outstanding.ids",
    items: READ_BUDGET_PAGE_SIZE,
    run: ({ store, projectId }) => store.listOutstandingItemIds({ projectId, limit: READ_BUDGET_PAGE_SIZE }),
  },
  OUTSTANDING_LIST_PATH,
  {
    // A later page: the exact total comes with the first page only.
    name: "outstanding.walk",
    items: READ_BUDGET_PAGE_SIZE,
    run: ({ store, projectId, outstandingWalkCursor }) =>
      store.walkOutstandingItems({ projectId, budget: TEN_ROW_BUDGET, cursor: outstandingWalkCursor }),
  },
  {
    // A later page of the cleanup requests: no total.
    name: "cleanup.requests",
    items: READ_BUDGET_PAGE_SIZE,
    run: ({ store, projectId, cleanupRequestCursor }) =>
      store.listOutstandingCleanupRequestsForAgent({
        projectId,
        limit: READ_BUDGET_PAGE_SIZE,
        cursor: cleanupRequestCursor,
      }),
  },
  {
    // A later page of the report synthesis requests: each with the count of its 100 source Sessions, not the list.
    name: "synthesis.requests",
    items: READ_BUDGET_PAGE_SIZE,
    run: ({ store, projectId, synthesisRequestCursor }) =>
      store.listReportSynthesisRequestsByCursor({
        projectId,
        limit: READ_BUDGET_PAGE_SIZE,
        cursor: synthesisRequestCursor,
      }),
  },
  {
    name: "backfill.requests",
    items: READ_BUDGET_PAGE_SIZE,
    run: ({ store, projectId, backfillRequestCursor }) =>
      store.listMetadataBackfillRequestsByCursor({
        projectId,
        limit: READ_BUDGET_PAGE_SIZE,
        cursor: backfillRequestCursor,
      }),
  },
  AGENT_READS_LIST_PATH,
  {
    name: "report.presentationHistory",
    items: READ_BUDGET_PAGE_SIZE,
    run: ({ store, summaryId }) => store.listReportPresentationHistory({ summaryId, limit: READ_BUDGET_PAGE_SIZE }),
  },
  {
    // Both lists of one Knowledge, a page of each.
    name: "knowledge.history",
    items: READ_BUDGET_PAGE_SIZE * 2,
    run: ({ store, root, historyKnowledgeId }, size = READ_BUDGET_PAGE_SIZE) =>
      store.getKnowledgeHistory({ projectRoot: root, knowledgeId: historyKnowledgeId, limit: size }),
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
    name: "graph.page",
    items: READ_BUDGET_PAGE_SIZE,
    run: ({ store, projectId, graphCursor }) => store.getGraph({ projectId, ...GRAPH_PAGE, cursor: graphCursor }),
  },
  {
    name: "graph.page (all projects)",
    items: READ_BUDGET_PAGE_SIZE,
    partitions: TRACKED_PROJECTS,
    run: ({ store, allGraphCursor }) => store.getGraph({ ...GRAPH_PAGE, cursor: allGraphCursor }),
  },
  {
    // The first page.
    name: "knowledgePage.versions",
    items: READ_BUDGET_PAGE_SIZE,
    run: ({ store, knowledgePageId }) =>
      store.listKnowledgePageVersions(knowledgePageId, { limit: READ_BUDGET_PAGE_SIZE }),
  },
  {
    // Items are the Sessions the version cites.
    name: "knowledgePage.version",
    items: 1,
    run: ({ store, knowledgePageId, knowledgePageVersionId }) =>
      store.getKnowledgePageVersion({ pageId: knowledgePageId, versionId: knowledgePageVersionId }),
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
 * same on every run. The real generator is back once the fixture is built.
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
  const root = FIXTURE_ROOT;
  const padding = basename(root).length;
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
    store.recordKnowledge(
      {
        projectRoot: root,
        idempotencyKey: `budget-knowledge-${index}`,
        kind: "gotcha",
        title: `Hive knowledge ${index}`,
        body: "Synthetic hive knowledge body.",
        appliesTo: [`src/hive-${index % 20}.ts`],
      },
      "agent",
    );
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
  const historyKnowledge = store.recordKnowledge(
    {
      projectRoot: root,
      idempotencyKey: "budget-history-knowledge",
      kind: "gotcha",
      title: "Hive history knowledge",
      body: "Synthetic hive history body.",
    },
    "agent",
  );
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
  // One written page with versions in proportion to the history (more than a page of them at the smallest).
  const savedPage = store.saveKnowledgePage({
    projectRoot: root,
    slug: "hive-page-0",
    idempotencyKey: "budget-page-version-1",
    sections: [{ heading: "Frames", content: "Frames are tended weekly.", sourceSessionIds: [newestSessionId] }],
  });
  if (savedPage.outcome !== "knowledge_page_saved") throw new Error(`Expected a saved page: ${savedPage.outcome}`);
  const knowledgePageId = savedPage.page.id;
  const versionTemplate = store.databaseHandle
    .prepare("SELECT * FROM knowledge_page_versions WHERE page_id = ?")
    .get(knowledgePageId) as Record<string, unknown>;
  const versionColumns = Object.keys(versionTemplate).filter((column) => column !== "walk_seq");
  const addVersion = store.databaseHandle.prepare(
    `INSERT INTO knowledge_page_versions (${versionColumns.join(", ")}) VALUES (${versionColumns.map(() => "?").join(", ")})`,
  );
  const versionTotal = Math.max(READ_BUDGET_PAGE_SIZE + 2, Math.floor(history / 2));
  for (let version = 2; version <= versionTotal; version += 1) {
    const row: Record<string, unknown> = {
      ...versionTemplate,
      id: `budget-page-version-${version}`,
      version,
      idempotency_key: null,
      created_at: new Date(Date.UTC(2026, 1, 1, 0, 0, version)).toISOString(),
    };
    addVersion.run(...(versionColumns.map((column) => row[column]) as never[]));
  }
  store.databaseHandle
    .prepare("UPDATE knowledge_pages SET version = ? WHERE id = ?")
    .run(versionTotal, knowledgePageId);
  const knowledgePageVersionId = `budget-page-version-${versionTotal}`;
  // Knowledge in proportion to the history, each with one applied Agent confirmation in its own completed request. It
  // has no appliesTo, so its trust read does not scan later Sessions (that window is measured on its own).
  for (let index = 0; index < Math.max(21, Math.floor(history / 3)); index += 1) {
    const reviewed = store.recordKnowledge(
      {
        projectRoot: root,
        idempotencyKey: `budget-reviewed-knowledge-${index}`,
        kind: "gotcha",
        title: `Hive reviewed knowledge ${index}`,
        body: "Synthetic hive knowledge the Agent confirmed.",
      },
      "agent",
    );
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
    const siblingRoot = join(dirname(root), `${sibling}`.padEnd(padding, "s"));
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
      const reviewed = store.recordKnowledge(
        {
          projectRoot: siblingRoot,
          idempotencyKey: `budget-sibling-${sibling}-knowledge-${index}`,
          kind: "gotcha",
          title: `Sibling ${sibling} reviewed knowledge ${index}`,
          body: "Synthetic sibling knowledge the Agent confirmed.",
        },
        "agent",
      );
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
  const graphCursor = secondPageCursor(store.getGraph({ projectId: project.id, ...GRAPH_PAGE }));
  const allGraphCursor = secondPageCursor(store.getGraph(GRAPH_PAGE));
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
  const outstandingWalkCursor = secondPageCursor(
    store.walkOutstandingItems({ projectId: project.id, budget: TEN_ROW_BUDGET }),
  );
  // Completed cleanup requests in proportion to the history size.
  const addCleanupRequest = store.databaseHandle.prepare(
    `INSERT INTO outstanding_cleanup_requests (id, project_id, idempotency_key, status, requested_at, completed_at, item_count)
     VALUES (?, ?, ?, 'completed', ?, ?, 0)`,
  );
  for (let index = 0; index < Math.max(READ_BUDGET_PAGE_SIZE * 2 + 1, Math.floor(history / 2)); index += 1) {
    const at = new Date(Date.UTC(2026, 2, 3, 0, 0, index)).toISOString();
    addCleanupRequest.run(
      `budget-cleanup-${String(index).padStart(5, "0")}`,
      project.id,
      `budget-cleanup-${index}`,
      at,
      at,
    );
  }
  const cleanupRequestCursor = secondPageCursor(
    store.listOutstandingCleanupRequestsForAgent({ projectId: project.id, limit: READ_BUDGET_PAGE_SIZE }),
  );
  // Completed report synthesis and metadata backfill requests in proportion to the history size, each saving 100 source
  // Session IDs (3,700 bytes of JSON): a page that read the lists instead of their counts goes over its byte budget.
  const sources = JSON.stringify(
    Array.from({ length: 100 }, (_, index) => `00000000-0000-4000-8000-${String(index).padStart(12, "0")}`),
  );
  const addSynthesisRequest = store.databaseHandle.prepare(
    `INSERT INTO report_synthesis_requests (id, idempotency_key, scope_type, project_id, period, range_from, range_to,
       status, requested_at, completed_at, source_session_ids_json)
     VALUES (?, ?, 'project', ?, 'day', '2026-03-04', '2026-03-04', 'completed', ?, ?, ?)`,
  );
  const addBackfillRequest = store.databaseHandle.prepare(
    `INSERT INTO metadata_backfill_requests (id, idempotency_key, scope_type, project_id, status, requested_at,
       completed_at, source_session_ids_json)
     VALUES (?, ?, 'project', ?, 'completed', ?, ?, ?)`,
  );
  for (let index = 0; index < Math.max(READ_BUDGET_PAGE_SIZE * 2 + 1, Math.floor(history / 2)); index += 1) {
    const at = new Date(Date.UTC(2026, 2, 4, 0, 0, index)).toISOString();
    addSynthesisRequest.run(`budget-synthesis-${index}`, `budget-synthesis-${index}`, project.id, at, at, sources);
    addBackfillRequest.run(`budget-backfill-${index}`, `budget-backfill-${index}`, project.id, at, at, sources);
  }
  const synthesisRequestCursor = secondPageCursor(
    store.listReportSynthesisRequestsByCursor({ projectId: project.id, limit: READ_BUDGET_PAGE_SIZE }),
  );
  const backfillRequestCursor = secondPageCursor(
    store.listMetadataBackfillRequestsByCursor({ projectId: project.id, limit: READ_BUDGET_PAGE_SIZE }),
  );
  // As after a sweep that has had time: a read of a projection that is not built answers from every Session instead.
  buildProjections(store);
  return {
    store,
    root,
    projectId: project.id,
    newestSessionId,
    summaryId: report.summary.id,
    historyKnowledgeId,
    knowledgePageId,
    knowledgePageVersionId,
    candidateCursor,
    reviewedKnowledgeCursor,
    allCandidateCursor,
    allReviewedKnowledgeCursor,
    timelineCursor,
    outstandingWalkCursor,
    cleanupRequestCursor,
    synthesisRequestCursor,
    backfillRequestCursor,
    graphCursor,
    allGraphCursor,
    close() {
      store.close();
    },
  };
}
