/*
 * The calls of `write-retry-coverage.test.ts`: every public store method that needs no resend row is either called here,
 * against a world with something of every kind waiting, or excused with a reason.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { PROJECTIONS, type WorkIntelligenceStore } from "../../packages/storage/src/index.js";
import { REPORT_LISTS } from "../../packages/core/src/index.js";
import { buildProjections } from "./build-projections.js";
import { expectOutcome, recorded, rule, savedPage, session, type World } from "./write-retry-flows.js";

export function seedReadWorld(world: World) {
  const { store, root, projectId, directory } = world;
  const source = session(world, "source", 1, { changedFiles: ["src/a.ts", "src/b.ts"] });
  const bare = session(world, "bare", 2, { changedFiles: [] });
  store.linkSessions({ sessionId: source.id, relatedSessionId: bare.id, relation: "continues", linked: true }, "agent");
  const knowledgeId = recorded(world, "kept", { sessionId: source.id });
  const replaced = recorded(world, "replaced");
  for (const key of ["first", "second"]) store.recordKnowledge(rule(world, key, { supersedesId: replaced }), "agent");
  expectOutcome(store.saveKnowledgePage(savedPage(world, "architecture", source.id)), "knowledge_page_saved");
  const page = expectOutcome(
    store.requestKnowledgePageUpdate({ projectRoot: root, slug: "architecture" }),
    "knowledge_page_update_requested",
  ).page;
  const review = expectOutcome(
    store.requestAgentReview({ projectRoot: root, idempotencyKey: "review" }),
    "agent_review_request",
  ).request.id;
  expectOutcome(store.requestKnowledgeCandidates(root), "knowledge_candidate_request");
  const date = { period: "day" as const, date: "2026-01-01", timeZone: "UTC", projectId };
  const { request: saved } = expectOutcome(
    store.createReportSynthesisRequest({ ...date, idempotencyKey: "saved" }),
    "report_synthesis_request",
  );
  store.getReportSynthesisContext({ requestId: saved.id });
  const summary = expectOutcome(
    store.saveReportSummary({
      requestId: saved.id,
      title: "Fictional day",
      executiveSummary: "Fictional work.",
      highlights: [],
      risks: [],
      decisions: [],
      nextSteps: [],
      sourceSessionIds: [source.id],
      generatedByAgent: "fiction",
      promptVersion: "report-synthesis-v2",
    }),
    "report_summary_saved",
  );
  const synthesis = expectOutcome(
    store.createReportSynthesisRequest({ ...date, idempotencyKey: "synthesis" }),
    "report_synthesis_request",
  ).request.id;
  store.databaseHandle.exec(`UPDATE sessions SET verification_json = NULL WHERE id = '${bare.id}'`);
  expectOutcome(store.createMetadataBackfillRequest({ projectId }), "metadata_backfill_request");
  const cleanup = expectOutcome(
    store.createOutstandingCleanupRequest({ projectId, idempotencyKey: "cleanup" }),
    "outstanding_cleanup_request_created",
  ).request.id;
  const handoffs = join(root, ".openspec", "handoffs");
  mkdirSync(handoffs, { recursive: true });
  writeFileSync(join(handoffs, "h1.md"), "# Fictional handoff\n\nWatered the fictional trees.\n");
  const differences = join(directory, "differences");
  mkdirSync(differences, { recursive: true });
  buildProjections(store);
  return {
    ...world,
    sessionId: source.id,
    bareId: bare.id,
    knowledgeId,
    replaced,
    pageId: page.id,
    review,
    synthesis,
    summaryId: summary.summary.id,
    cleanup,
    differences,
  };
}

export type ReadWorld = ReturnType<typeof seedReadWorld>;
type Call = (store: WorkIntelligenceStore, world: ReadWorld) => unknown;

/** Excused from being called: each does write, or cannot be called on a store that stays in use. */
export const EXCUSED: Readonly<Record<string, string>> = {
  finalizeSession: "Has its own resend contract, finalize-retry.test.ts.",
  finishOwedDeletion: "The cleanup of a deletion, which the deletion rows run again until nothing is left.",
  recordAgentRead: "Appends one audit row for each read by design; a second send is a second read.",
  close: "Ends the connection the other calls use.",
  startProjectionSweep: "Starts timers that write only derived tables, under the projector's own tests.",
};

const root = (w: ReadWorld) => ({ projectRoot: w.root });
const finalizing = (w: ReadWorld) => ({
  ...root(w),
  idempotencyKey: "observed",
  title: "Fictional",
  summary: "Fictional summary.",
});
const day = { period: "day" as const, date: "2026-01-01", timeZone: "UTC" };
const scope = (w: ReadWorld) => ({ projectIds: [w.projectId] });

/** Called in this order: a backup exists before it is deleted, an import is previewed before its differences are read. */
export const READS: Record<string, Call> = {
  resolveProjectScope: (s, w) => s.resolveProjectScope(root(w)),
  getChangeToken: (s) => s.getChangeToken(),
  passingAnswerCounts: (s) => s.passingAnswerCounts(),
  hasCaughtUp: (s) => s.hasCaughtUp(PROJECTIONS[0]!),
  explainFailure: (s) => s.explainFailure(new Error("Fictional.")),
  enterWrite: (s) => s.enterWrite(() => true),
  owesFileRewrite: (s) => s.owesFileRewrite(),
  createBackup: (s) => s.createBackup(),
  listBackups: (s) => s.listBackups(),
  deleteBackup: (s) => {
    const made = s.createBackup();
    return "created" in made ? s.deleteBackup(made.created.fileName) : made;
  },
  backupIfDue: (s) => s.backupIfDue(new Date(Date.UTC(2027, 0, 1))),
  exportTo: (s, w) => s.exportTo(join(w.directory, "copy.db")),
  listImportHistory: (s) => s.listImportHistory(),
  getProjectByRootPath: (s, w) => s.getProjectByRootPath(w.root),
  readProjectByRootPath: (s, w) => s.readProjectByRootPath(w.root),
  readRepositoryProjects: (s, w) => s.readRepositoryProjects(w.root),
  sessionFolder: (s, w) => s.sessionFolder(w.sessionId),
  getProjectById: (s, w) => s.getProjectById(w.projectId),
  listProjects: (s) => s.listProjects(),
  matchingProjects: (s, w) => s.matchingProjects(w.root),
  countProjects: (s) => s.countProjects(),
  listProjectsWithGitSource: (s) => s.listProjectsWithGitSource(),
  listAgentReads: (s) => s.listAgentReads(),
  summarizeAgentReads: (s) => s.summarizeAgentReads(),
  getAgentReadsForRecord: (s, w) => s.getAgentReadsForRecord("session", w.sessionId),
  listProjectDeletionAudits: (s) => s.listProjectDeletionAudits(),
  previewMetadataBackfill: (s) => s.previewMetadataBackfill({}),
  previewMetadataBackfillByCursor: (s) => s.previewMetadataBackfillByCursor(),
  countMetadataBackfillFollowUps: (s) => s.countMetadataBackfillFollowUps(),
  listMetadataBackfillRequests: (s) => s.listMetadataBackfillRequests(),
  listMetadataBackfillRequestsByCursor: (s) => s.listMetadataBackfillRequestsByCursor(),
  observeMetadataBackfill: (s, w) =>
    s.observeMetadataBackfill({ updates: [{ sessionId: w.bareId, verification: { status: "passed" } }] }),
  previewHandoffImport: (s, w) => s.previewHandoffImport(root(w)),
  observeHandoffImport: (s, w) => s.observeHandoffImport({ ...root(w), sourcePaths: [".openspec/handoffs/h1.md"] }),
  getRelatedWork: (s, w) => s.getRelatedWork(w.sessionId),
  getAttention: (s) => s.getAttention(),
  getWaitingKnowledge: (s) => s.getWaitingKnowledge(),
  getDashboardSummary: (s) => s.getDashboardSummary(),
  getReport: (s) => s.getReport({ ...day, language: "en-US" }),
  getReportSources: (s) => s.getReportSources({ ...day, language: "en-US" }),
  exportReport: (s) => s.exportReport({ ...day, language: "en-US", format: "markdown" }),
  getReportPage: (s) => s.getReportPage({ ...day, language: "en-US" }),
  getReportList: (s) => s.getReportList(REPORT_LISTS[0], day),
  listReportSynthesisRequests: (s) => s.listReportSynthesisRequests(),
  listReportSynthesisRequestsByCursor: (s) => s.listReportSynthesisRequestsByCursor(),
  getReportSynthesisRequest: (s, w) => s.getReportSynthesisRequest(w.synthesis),
  listReportSummaries: (s) => s.listReportSummaries(),
  getReportSynthesisState: (s) => s.getReportSynthesisState(day),
  getReportPresentation: (s, w) => s.getReportPresentation(w.summaryId),
  listReportPresentationHistory: (s, w) => s.listReportPresentationHistory({ summaryId: w.summaryId }),
  exportReportPresentation: (s, w) =>
    s.exportReportPresentation({ summaryId: w.summaryId, revision: 0, locale: "en-US" }),
  listSessions: (s) => s.listSessions(),
  listSessionsPage: (s) => s.listSessionsPage(),
  listSessionsByCursor: (s) => s.listSessionsByCursor(),
  getAdjacentSessions: (s, w) => s.getAdjacentSessions({ sessionId: w.sessionId }),
  walkSessionIds: (s) => s.walkSessionIds(),
  listSessionAgentClients: (s) => s.listSessionAgentClients(),
  pendingOutstandingItemsForSessions: (s, w) => s.pendingOutstandingItemsForSessions([w.sessionId]),
  getSessionById: (s, w) => s.getSessionById(w.sessionId),
  listKnowledgeCandidates: (s) => s.listKnowledgeCandidates(),
  listAgentReviewRequests: (s) => s.listAgentReviewRequests(),
  listAgentReviewPending: (s) => s.listAgentReviewPending(),
  listAgentReviewedKnowledge: (s) => s.listAgentReviewedKnowledge(),
  listSessionLinks: (s, w) => s.listSessionLinks({ sessionId: w.sessionId }),
  listThreads: (s) => s.listThreads(),
  getThread: (s, w) => s.getThread(w.sessionId),
  listThreadOwed: (s, w) => s.listThreadOwed({ sessionId: w.sessionId }),
  listThreadSegment: (s, w) => s.listThreadSegment({ sessionId: w.sessionId, after: w.sessionId, before: w.bareId }),
  observeSessionMetadata: (s, w) =>
    s.observeSessionMetadata({ sessionId: w.bareId, verification: { status: "passed" } }),
  getSessionDetail: (s, w) => s.getSessionDetail(w.sessionId),
  getSessionDetailForAgent: (s, w) => s.getSessionDetailForAgent({ sessionId: w.sessionId }),
  listSessionDecisions: (s) => s.listSessionDecisions(),
  listSessionDecisionsForAgent: (s, w) => s.listSessionDecisionsForAgent(root(w)),
  listOutstandingCleanupRequests: (s) => s.listOutstandingCleanupRequests(),
  listOutstandingCleanupRequestsForAgent: (s) => s.listOutstandingCleanupRequestsForAgent(),
  getOutstandingCleanupContext: (s, w) => s.getOutstandingCleanupContext({ requestId: w.cleanup }),
  getOutstandingCleanupContextForAgent: (s, w) => s.getOutstandingCleanupContextForAgent({ requestId: w.cleanup }),
  listOutstandingCleanupProposals: (s, w) => s.listOutstandingCleanupProposals({ requestId: w.cleanup }),
  listOutstandingItems: (s) => s.listOutstandingItems(),
  listOutstandingItemIds: (s) => s.listOutstandingItemIds(),
  walkOutstandingItems: (s) => s.walkOutstandingItems(),
  searchKnowledgePages: (s) => s.searchKnowledgePages({ q: "shed" }),
  listKnowledgePages: (s) => s.listKnowledgePages(),
  listKnowledgePagesByCursor: (s) => s.listKnowledgePagesByCursor(),
  getKnowledgePageContext: (s, w) => s.getKnowledgePageContext({ ...root(w), slug: "architecture" }),
  listKnowledgePageVersions: (s, w) => s.listKnowledgePageVersions(w.pageId),
  countKnowledgePageVersions: (s, w) => s.countKnowledgePageVersions(w.pageId),
  getKnowledgePageVersion: (s, w) => {
    const listed = expectOutcome(s.listKnowledgePageVersions(w.pageId), "knowledge_page_version_list");
    return s.getKnowledgePageVersion({ pageId: w.pageId, versionId: listed.versions[0]!.id });
  },
  getSessionVoidImpact: (s, w) => s.getSessionVoidImpact(w.sessionId),
  getProjectDeletionImpact: (s, w) => s.getProjectDeletionImpact(w.projectId),
  getSessionDeletionImpact: (s, w) => s.getSessionDeletionImpact(w.sessionId),
  getKnowledgeFork: (s, w) => s.getKnowledgeFork({ ...root(w), knowledgeId: w.replaced }),
  getKnowledgeHistory: (s, w) => s.getKnowledgeHistory({ ...root(w), knowledgeId: w.knowledgeId }),
  searchKnowledge: (s) => s.searchKnowledge(),
  searchKnowledgeForAgent: (s, w) => s.searchKnowledgeForAgent(root(w)),
  searchKnowledgeCompactForAgent: (s, w) => s.searchKnowledgeCompactForAgent(root(w)),
  getGraph: (s) => s.getGraph(),
  getGraphPath: (s, w) => s.getGraphPath({ ...root(w), from: `session:${w.sessionId}`, to: `session:${w.bareId}` }),
  countKnowledgeBySession: (s, w) => s.countKnowledgeBySession([w.sessionId]),
  getTimeline: (s) => s.getTimeline(),
  getActivity: (s) => s.getActivity({ from: "2026-01-01", to: "2026-01-02" }),
  getHotspots: (s) => s.getHotspots(),
  getHotspotSessions: (s, w) => s.getHotspotSessions({ projectId: w.projectId, path: "src/a.ts" }),
  getFileHistory: (s, w) => s.getFileHistory({ ...root(w), paths: ["src/a.ts"] }),
  prepareChangedFileObservation: (s, w) => s.prepareChangedFileObservation(finalizing(w)),
  prepareBaselineFingerprint: (s, w) => s.prepareBaselineFingerprint(finalizing(w)),
  observeHeadAt: (s, w) => s.observeHeadAt(w.root),
  observeStart: (s, w) => s.observeStart(w.root),
  observeFinalize: (s, w) => s.observeFinalize(finalizing(w)),
  getContext: (s, w) => s.getContext(w.root),
  getContextForAgent: (s, w) => s.getContextForAgent(w.root),
  sessionSources: (s) => s.sessionSources(),
  recall: (s, w) => s.recall({ ...root(w), q: "fictional" }),
  search: (s) => s.search("fictional"),
  searchForAgent: (s) => s.searchForAgent("fictional"),
  getProjectStatus: (s, w) => s.getProjectStatus(w.root),
  listSessionsForAgent: (s, w) => s.listSessionsForAgent(root(w)),
  listProjectDataCounts: (s) => s.listProjectDataCounts(),
  previewProjectDataExport: (s, w) => s.previewProjectDataExport(scope(w)),
  exportProjectData: (s, w) => s.exportProjectData(scope(w)),
  writeProjectDataExport: (s, w) => s.writeProjectDataExport(scope(w), join(w.directory, "export.json")),
  previewProjectDataImport: (s, w) =>
    s.previewProjectDataImport({ bundle: s.exportProjectData(scope(w)) }, w.differences),
  listImportDifferences: (s, w) => s.listImportDifferences(w.differences, { options: {} }),
};
