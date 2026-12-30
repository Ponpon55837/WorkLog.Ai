import { mkdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { DatabaseSync } from "node:sqlite";
import { projectionSettler } from "./settle-projections.mjs";
import { copier, pageReadAtSave, templateRow } from "./synthetic-scale.mjs";

export const WINDOW_COUNTS = {
  versions: 60,
  appliesToKnowledge: 2_001,
  graphSessions: 50,
  graphFiles: 18,
  pathSessions: 51,
  pendingItems: 120,
  presentationRevisions: 31,
  historyAudit: 121,
  historyFeedback: 121,
  pendingCandidates: 261,
  rejectedCandidates: 211,
  reviewedKnowledge: 211,
};

const WIDGET_PATH = "src/special/widget.ts";
const BASE_MS = Date.parse("2026-01-01T00:00:00.000Z");
const TIE_DAY = "2026-11-20";

/**
 * @param {string[]} [nextSteps]
 * @param {{ text: string, origin: string }[]} [decisions]
 */
function workSummary(nextSteps = [], decisions = []) {
  return {
    outcomes: ["Window fixture outcome"],
    scope: ["src"],
    decisions,
    verification: ["pnpm test passed"],
    nextSteps,
  };
}

/**
 * A small deterministic database in which every fixed read window is exceeded by a known amount (docs/testing.md).
 * It is generated with the base build, so its schema is the base schema.
 */
/**
 * @param {{ directory: string, repositoryRoot: string, log?: (message: string) => void }} options
 */
export async function generateWindowDatabase({ directory, repositoryRoot, log = () => {} }) {
  const { WorkIntelligenceStore } = await import(
    pathToFileURL(join(repositoryRoot, "packages", "storage", "dist", "index.js")).href
  );
  mkdirSync(directory, { recursive: true });
  const databasePath = join(directory, "window.sqlite");
  const store = new WorkIntelligenceStore(databasePath);
  const settle = await projectionSettler(repositoryRoot);

  const project = (name) => {
    const root = join(directory, name);
    mkdirSync(root, { recursive: true });
    const record = store.addProject(`Window ${name}`, root);
    store.updateProject(record.id, { status: "tracked" });
    return { id: record.id, root };
  };
  /**
   * @param {{ id: string, root: string }} owner
   * @param {string} key
   * @param {{ title: string, completedAt: string, files?: string[], verification?: { status: string, summary?: string }, nextSteps?: string[], decisions?: { text: string, origin: string }[] }} session
   * `files` and `verification` are the caller's: a Session that leaves one out is finalized without it (no `changedFiles`
   * leaves the file list unconfirmed, no `verification` leaves it not supplied), and one that leaves neither key in
   * `session` is a complete Session (the default: a passed verification, the files given).
   */
  const finalize = (owner, key, session) => {
    const { title, completedAt, files, nextSteps, decisions } = session;
    const verification = "verification" in session ? session.verification : { status: "passed", summary: "synthetic" };
    const result = store.finalizeSession({
      projectRoot: owner.root,
      idempotencyKey: key,
      title,
      summary: `Window fixture Session ${key}.`,
      completedAt,
      workSummary: workSummary(nextSteps, decisions),
      ...(files === undefined ? {} : { changedFiles: files }),
      ...(verification === undefined ? {} : { verification }),
      events: [{ type: "execution", summary: "Step", occurredAt: completedAt }],
    });
    if (result.outcome !== "finalized") throw new Error(`Could not finalize ${key}.`);
    return result.session.id;
  };
  const at = (days, hours = 0) => new Date(BASE_MS + days * 86_400_000 + hours * 3_600_000).toISOString();

  const knowledgeProject = project("knowledge");
  const knowledgeSessions = [0, 1, 2].map((index) =>
    finalize(knowledgeProject, `k-${index}`, {
      title: `Knowledge project Session ${index}`,
      completedAt: at(40, index),
      files: [`src/knowledge/file-${index}.ts`],
    }),
  );
  const seeded = store.recordKnowledge(
    {
      projectRoot: knowledgeProject.root,
      idempotencyKey: "window-template-knowledge",
      kind: "gotcha",
      title: "Window template knowledge",
      body: "Window template knowledge body.",
      appliesTo: ["src/template/seed.ts"],
    },
    "agent",
  );
  if (seeded.outcome !== "knowledge_recorded") throw new Error("Could not seed Knowledge.");

  const graphProject = project("graph");
  const graphFiles = Array.from({ length: WINDOW_COUNTS.graphFiles }, (_, index) => `src/graph/file-${index}.ts`);
  const graphSessions = Array.from({ length: WINDOW_COUNTS.graphSessions }, (_, index) =>
    finalize(graphProject, `g-${index}`, {
      title: `Graph Session ${index}`,
      completedAt: at(60, index),
      files: graphFiles,
    }),
  );
  const link = store.linkSessions(
    {
      sessionId: graphSessions[1],
      relatedSessionId: graphSessions[0],
      relation: "related",
      linked: true,
    },
    "agent",
  );
  if (link.outcome !== "session_link_updated") throw new Error("Could not save the Session link.");

  const pathProject = project("path");
  const relayFiles = Array.from({ length: WINDOW_COUNTS.graphFiles }, (_, index) => `src/relay/file-${index}.ts`);
  finalize(pathProject, "p-relay", {
    title: "Relay Session",
    completedAt: at(90),
    files: ["src/relay/x.ts", "src/relay/y.ts"],
  });
  for (let index = 0; index < WINDOW_COUNTS.pathSessions - 1; index += 1)
    finalize(pathProject, `p-${index}`, {
      title: `Path Session ${index}`,
      completedAt: at(91, index),
      files: relayFiles,
    });

  for (const name of ["tie-a", "tie-b"]) {
    const owner = project(name);
    [10, 11].forEach((hour, index) =>
      finalize(owner, `${name}-${index}`, {
        title: `Tie Session ${index}`,
        completedAt: `${TIE_DAY}T${hour}:00:00.000Z`,
        files: ["src/tie/shared.ts"],
      }),
    );
  }

  const pageProject = project("versions");
  const pageSession = finalize(pageProject, "v-0", {
    title: "Page project Session",
    completedAt: at(120),
    files: ["src/page/file.ts"],
  });
  store.requestKnowledgePageUpdate({ projectRoot: pageProject.root, slug: "architecture" });
  const saved = store.saveKnowledgePage({
    projectRoot: pageProject.root,
    slug: "architecture",
    idempotencyKey: "window-page",
    sections: [{ heading: "Window", content: "Window page content.", sourceSessionIds: [pageSession] }],
  });
  if (saved.outcome !== "knowledge_page_saved") throw new Error("Could not seed the page.");
  pageReadAtSave(databasePath, saved.page.id);

  const pendingProject = project("pending");
  finalize(pendingProject, "o-0", {
    title: "Pending project Session",
    completedAt: at(130),
    files: ["src/pending/file.ts"],
    nextSteps: ["Pending step 0"],
    decisions: [{ text: "Window decision awaiting confirmation", origin: "agent_autonomous" }],
  });
  const reportProject = project("report");
  const reportSession = finalize(reportProject, "r-0", {
    title: "Report project Session",
    completedAt: at(140),
    files: ["src/report/file.ts"],
  });
  const reportRequest = store.createReportSynthesisRequest({
    period: "week",
    date: at(140).slice(0, 10),
    projectId: reportProject.id,
  });
  if (reportRequest.outcome !== "report_synthesis_request") throw new Error("Could not request the report.");
  store.getReportSynthesisContext({ requestId: reportRequest.request.id });
  const reportBlock = { title: "Window outcome", detail: "Window report detail.", sourceSessionIds: [reportSession] };
  const report = store.saveReportSummary({
    requestId: reportRequest.request.id,
    title: "Window weekly report",
    executiveSummary: "Window report summary.",
    themes: [reportBlock],
    highlights: [reportBlock],
    verification: [],
    risks: [],
    decisions: [],
    nextSteps: [],
    sourceSessionIds: [reportSession],
    generatedByAgent: "window-fixture",
    promptVersion: "window-v1",
  });
  if (report.outcome !== "report_summary_saved") throw new Error("Could not save the report.");

  // #661: three decisions, two of them reviewed, for the decisions.rewrite case.
  const decisionProject = project("decisions");
  const decisionSession = finalize(decisionProject, "d-0", {
    title: "Reviewed decisions Session",
    completedAt: at(160),
    files: ["src/decisions/file.ts"],
    decisions: ["Confirmed window decision", "Rejected window decision", "Unreviewed window decision"].map((text) => ({
      text,
      origin: "agent_autonomous",
    })),
  });
  const decisionIds = (store.getSessionDetail(decisionSession)?.decisions ?? []).map((decision) => decision.id);
  ["confirmed", "rejected"].forEach((reviewStatus, index) => {
    const reviewed = store.reviewSessionDecision({
      decisionId: decisionIds[index],
      projectRoot: decisionProject.root,
      reviewStatus,
    });
    if (reviewed.outcome !== "session_decision_reviewed") throw new Error("Could not review a window decision.");
  });

  // #662: a Knowledge item that an Agent review confirmed, for the feedback.withdrawThenImport case.
  const trustProject = project("trust");
  const trusted = store.recordKnowledge(
    {
      projectRoot: trustProject.root,
      idempotencyKey: "window-trusted-knowledge",
      kind: "gotcha",
      title: "Window confirmed rule",
      body: "Window confirmed rule body.",
      appliesTo: ["src/trust/rule.ts"],
    },
    "agent",
  );
  if (trusted.outcome !== "knowledge_recorded") throw new Error("Could not record the confirmed rule.");
  const contradicting = store.finalizeSession({
    projectRoot: trustProject.root,
    idempotencyKey: "t-0",
    title: "Contradicting Session",
    summary: "Window fixture Session t-0.",
    completedAt: at(170),
    workSummary: workSummary(),
    changedFiles: ["src/trust/rule.ts"],
    verification: { status: "passed", summary: "synthetic" },
    contradictedKnowledgeIds: [trusted.knowledge.id],
  });
  if (contradicting.outcome !== "finalized") throw new Error("Could not finalize the contradicting Session.");
  // A verdict on a Knowledge record needs to know what later work changed.
  settle(store);
  const request = store.requestAgentReview({ projectRoot: trustProject.root, idempotencyKey: "window-review" });
  if (request.outcome !== "agent_review_request") throw new Error("Could not open the window review request.");
  const context = store.getAgentReviewContext({ requestId: request.request.id });
  if (context.outcome !== "agent_review_context") throw new Error("Could not read the window review request.");
  const submitted = store.submitAgentReviewVerdicts({
    requestId: request.request.id,
    idempotencyKey: "window-review-submit",
    verdicts: [
      {
        itemKind: "knowledge",
        itemId: trusted.knowledge.id,
        seen: context.items.find((item) => item.id === trusted.knowledge.id)?.seen,
        verdict: "confirm",
        reason: "Still holds in the window.",
      },
    ],
  });
  if (submitted.outcome !== "agent_review_verdicts_submitted") throw new Error("Could not confirm the window rule.");
  const historyProject = project("history");
  const historyKnowledge = store.recordKnowledge(
    {
      projectRoot: historyProject.root,
      idempotencyKey: "window-history-knowledge",
      kind: "gotcha",
      title: "Window history knowledge",
      body: "Window history knowledge body.",
    },
    "agent",
  );
  if (historyKnowledge.outcome !== "knowledge_recorded") throw new Error("Could not seed the history Knowledge.");
  const candidateProject = project("candidates");
  // The three ways a Session is left incomplete, one each, through the public API and with no file path (so no search,
  // graph, hotspot or file-history row is added): a verification that was not run, one that was not supplied, and a file list
  // that was never confirmed. They are what the follow-up reads (previewMetadataBackfill, countMetadataBackfillFollowUps)
  // count; on a database of complete Sessions those reads answer nothing. July 2026 holds no other Session.
  const followUpProject = project("follow-ups");
  finalize(followUpProject, "f-not-run", {
    title: "Follow-up Session, verification not run",
    completedAt: at(200, 0),
    files: [],
    verification: { status: "not_run" },
  });
  finalize(followUpProject, "f-not-supplied", {
    title: "Follow-up Session, verification not supplied",
    completedAt: at(200, 1),
    files: [],
    verification: undefined,
  });
  finalize(followUpProject, "f-unconfirmed-files", {
    title: "Follow-up Session, file list not confirmed",
    completedAt: at(200, 2),
  });
  store.close();
  log("window projects seeded");

  const database = new DatabaseSync(databasePath);
  database.exec("PRAGMA synchronous = OFF");
  try {
    database.exec("BEGIN");
    const knowledgeTemplate = templateRow(
      database,
      "SELECT * FROM knowledge WHERE project_id = ? AND idempotency_key = 'window-template-knowledge'",
      knowledgeProject.id,
    );
    const addKnowledge = copier(database, "knowledge", knowledgeTemplate);
    const total = WINDOW_COUNTS.appliesToKnowledge - 1;
    for (let index = 0; index < total; index += 1) {
      const widget = index === 0;
      const stamp = widget ? "2020-01-01T00:00:00.000Z" : new Date(BASE_MS + index * 1000).toISOString();
      addKnowledge({
        id: `wk-${index}`,
        idempotency_key: `wk-${index}`,
        title: widget ? "Widget registry refresh rule" : `Window rule ${index}`,
        body: widget
          ? "Refresh the widget registry whenever the schema changes because the registry caches parsed fields."
          : `Window rule body ${index}.`,
        created_at: stamp,
        updated_at: stamp,
        applies_to_json: JSON.stringify([widget ? WIDGET_PATH : `src/other/file-${index}.ts`]),
        session_id: knowledgeSessions[index % knowledgeSessions.length],
      });
    }

    const page = templateRow(database, "SELECT * FROM knowledge_pages WHERE project_id = ?", pageProject.id);
    const versionTemplate = templateRow(database, "SELECT * FROM knowledge_page_versions WHERE page_id = ?", page.id);
    const addVersion = copier(database, "knowledge_page_versions", versionTemplate);
    for (let version = 2; version <= WINDOW_COUNTS.versions; version += 1) {
      addVersion({
        id: `wpv-${version}`,
        page_id: page.id,
        version,
        idempotency_key: null,
        created_at: new Date(BASE_MS + version * 3_600_000).toISOString(),
      });
    }
    database.prepare("UPDATE knowledge_pages SET version = ? WHERE id = ?").run(WINDOW_COUNTS.versions, page.id);

    const itemTemplate = templateRow(
      database,
      "SELECT * FROM outstanding_items WHERE project_id = ?",
      pendingProject.id,
    );
    const addItem = copier(database, "outstanding_items", itemTemplate);
    for (let index = 1; index < WINDOW_COUNTS.pendingItems; index += 1)
      addItem({ id: `woi-${index}`, position: index, text: `Pending step ${index}`, status: "pending" });
    const addRevision = database.prepare(
      `INSERT INTO report_presentations (id, summary_id, revision, state_json, actor, created_at)
       VALUES (?, ?, ?, '{"pinned":[],"hidden":[],"overrides":[]}', 'web', ?)`,
    );
    for (let revision = 1; revision <= WINDOW_COUNTS.presentationRevisions; revision += 1)
      addRevision.run(
        `wrp-${revision}`,
        report.summary.id,
        revision,
        new Date(BASE_MS + revision * 60_000).toISOString(),
      );

    // Rows come in pairs that share one timestamp, inserted in ID order so rowid and ID agree on every tie.
    const historyId = historyKnowledge.knowledge.id;
    const pairStamp = (index) => new Date(BASE_MS + Math.floor(index / 2) * 60_000).toISOString();
    const auditTemplate = templateRow(database, "SELECT * FROM knowledge_audit WHERE knowledge_id = ?", historyId);
    const addAudit = copier(database, "knowledge_audit", auditTemplate);
    for (let index = 1; index < WINDOW_COUNTS.historyAudit; index += 1)
      addAudit({ id: `wka-${String(index).padStart(4, "0")}`, action: "updated", occurred_at: pairStamp(index) });
    const addFeedback = database.prepare(
      `INSERT INTO knowledge_feedback (id, knowledge_id, project_id, session_id, kind, occurred_at)
       VALUES (?, ?, ?, NULL, 'manual_confirm', ?)`,
    );
    for (let index = 0; index < WINDOW_COUNTS.historyFeedback; index += 1)
      // Two person's reports of one record never share a time, so the pair is a millisecond apart.
      addFeedback.run(
        `wkf-${String(index).padStart(4, "0")}`,
        historyId,
        historyProject.id,
        new Date(Date.parse(pairStamp(index)) + (index % 2)).toISOString(),
      );

    // Candidates also come in pairs of one creation time. Rejected ones were decided in the reverse order of creation,
    // so a list ordered by creation and one ordered by decision disagree.
    database
      .prepare(
        `INSERT INTO knowledge_candidate_requests (id, project_id, status, requested_at, completed_at, source_session_ids_json, candidate_count)
         VALUES ('wcr-1', ?, 'completed', ?, ?, '[]', ?)`,
      )
      .run(
        candidateProject.id,
        pairStamp(0),
        pairStamp(0),
        WINDOW_COUNTS.pendingCandidates + WINDOW_COUNTS.rejectedCandidates,
      );
    const addCandidate = database.prepare(
      `INSERT INTO knowledge_candidates (id, request_id, project_id, session_id, kind, title, body, tags_json, references_json,
         applies_to_json, rationale, status, created_at, decided_at, reviewed_by)
       VALUES (?, 'wcr-1', ?, NULL, 'pattern', ?, 'Window candidate body.', '[]', '[]', '[]', 'Window rationale.', ?, ?, ?, ?)`,
    );
    for (let index = 0; index < WINDOW_COUNTS.pendingCandidates; index += 1) {
      const id = `wkc-p-${String(index).padStart(4, "0")}`;
      addCandidate.run(id, candidateProject.id, `Window candidate ${id}`, "proposed", pairStamp(index), null, null);
    }
    for (let index = 0; index < WINDOW_COUNTS.rejectedCandidates; index += 1) {
      const id = `wkc-r-${String(index).padStart(4, "0")}`;
      const decided = new Date(BASE_MS + 86_400_000 * 30 - index * 60_000).toISOString();
      addCandidate.run(
        id,
        candidateProject.id,
        `Window candidate ${id}`,
        "rejected",
        pairStamp(index),
        decided,
        "user",
      );
    }

    // Standing Agent confirmations on the window rules, in pairs of one decision time, each in its own request; the
    // row IDs are inserted in order so the old rowid tie-break and the new ID tie-break agree.
    const addReviewRequest = database.prepare(
      `INSERT INTO agent_review_requests (id, project_id, idempotency_key, status, requested_at, completed_at, item_count)
       VALUES (?, ?, ?, 'completed', ?, ?, 1)`,
    );
    const addReviewItem = database.prepare(
      `INSERT INTO agent_review_request_items
         (id, request_id, project_id, item_kind, item_id, position, fingerprint, verdict, outcome, reason, decided_at)
       VALUES (?, ?, ?, 'knowledge', ?, 0, 'window', 'confirm', 'applied', 'Still holds in the window.', ?)`,
    );
    for (let index = 0; index < WINDOW_COUNTS.reviewedKnowledge; index += 1) {
      const key = `wrr-${String(index).padStart(4, "0")}`;
      // Later than the store-written confirmation above, which the #662 case selects as the oldest one.
      const decided = new Date(Date.UTC(2030, 0, 1) + Math.floor(index / 2) * 60_000).toISOString();
      addReviewRequest.run(key, knowledgeProject.id, key, decided, decided);
      addReviewItem.run(`${key}-item`, key, knowledgeProject.id, `wk-${index + 1}`, decided);
    }
    database.exec("COMMIT");
  } finally {
    database.close();
  }

  const reopened = new WorkIntelligenceStore(databasePath);
  reopened.syncSearchIndex?.();
  settle(reopened);
  log("window database ready");
  return { store: reopened, databasePath, stats: { fileBytes: statSync(databasePath).size } };
}
