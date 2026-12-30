/*
 * The rows of the write retry contract for requests to an Agent: asking for one, reading one (which claims it),
 * cancelling and retrying one.
 */
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import type { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { candidateRequest, expectOutcome, recorded, session, type Flow, type World } from "./write-retry-flows.js";

function otherProject(world: World): { projectId: string; root: string } {
  const root = join(world.directory, "meadow");
  mkdirSync(root, { recursive: true });
  const { id: projectId } = world.store.addProject("Fictional meadow", root);
  world.store.updateProject(projectId, { status: "tracked" });
  session({ ...world, root, projectId }, "meadow");
  return { projectId, root };
}

const reviewRequest = (world: World) =>
  expectOutcome(
    world.store.requestAgentReview({ projectRoot: world.root, idempotencyKey: "review" }),
    "agent_review_request",
  ).request.id;

const synthesisInput = (world: World) => ({
  period: "day" as const,
  date: "2026-01-01",
  timeZone: "UTC",
  projectId: world.projectId,
  idempotencyKey: "synthesis",
});

const synthesisRequest = (world: World) =>
  expectOutcome(world.store.createReportSynthesisRequest(synthesisInput(world)), "report_synthesis_request").request.id;

function backfillable(world: World): void {
  session(world, "bare", 1, { changedFiles: [] });
  world.store.databaseHandle.exec("UPDATE sessions SET verification_json = NULL, changed_files_json = '[]'");
}

const backfillRequest = (world: World) => {
  backfillable(world);
  return expectOutcome(
    world.store.createMetadataBackfillRequest({ projectId: world.projectId }),
    "metadata_backfill_request",
  ).request.id;
};

const cleanupRequest = (world: World) => {
  session(world, "source");
  return expectOutcome(
    world.store.createOutstandingCleanupRequest({ projectId: world.projectId, idempotencyKey: "cleanup" }),
    "outstanding_cleanup_request_created",
  ).request.id;
};

/** A call that moves one request to its next state: stored once, and `again` when it is sent once more. */
function onRequest(
  name: string,
  request: (world: World) => string,
  send: (store: WorkIntelligenceStore, requestId: string) => unknown,
  answers: { stored: Record<string, unknown>; again: Record<string, unknown>; againWrites?: readonly string[] },
): Flow {
  return {
    name,
    prepare: (world) => {
      const requestId = request(world);
      return { send: (store) => send(store, requestId), ...answers };
    },
  };
}

const cancellation = (outcome: string) => ({
  stored: { outcome, duplicate: false },
  again: { outcome, duplicate: true },
});

const claim = (outcome: string, againWrites?: readonly string[]) => ({
  stored: { outcome },
  again: { outcome },
  againWrites,
});

export const REQUEST_FLOWS: readonly Flow[] = [
  {
    name: "ask for Knowledge candidates",
    prepare: (world) => {
      session(world, "source");
      return {
        send: (store) => store.requestKnowledgeCandidates(world.root),
        stored: { outcome: "knowledge_candidate_request", duplicate: false },
        again: { outcome: "knowledge_candidate_request", duplicate: true },
      };
    },
  },
  onRequest(
    "read a Knowledge candidate request",
    (world) => {
      session(world, "source");
      return candidateRequest(world);
    },
    (store, requestId) => store.getKnowledgeCandidateContext({ requestId }),
    claim("knowledge_candidate_context", ["change_revisions", "knowledge_candidate_requests"]),
  ),
  onRequest(
    "cancel a Knowledge candidate request",
    (world) => {
      session(world, "source");
      return candidateRequest(world);
    },
    (store, requestId) => store.cancelKnowledgeCandidateRequest(requestId),
    cancellation("knowledge_candidate_request_cancelled"),
  ),
  {
    name: "ask for an Agent review",
    keyed: true,
    prepare: (world) => {
      session(world, "source");
      const other = otherProject(world);
      const input = { projectRoot: world.root, idempotencyKey: "review" };
      return {
        send: (store) => store.requestAgentReview(input),
        stored: { outcome: "agent_review_request", duplicate: false },
        again: { outcome: "agent_review_request", duplicate: true },
        conflict: {
          send: (store) => store.requestAgentReview({ ...input, projectRoot: other.root }),
          answers: { outcome: "rejected", reason: "idempotency_conflict" },
        },
      };
    },
  },
  onRequest(
    "read an Agent review request",
    (world) => {
      session(world, "source");
      return reviewRequest(world);
    },
    (store, requestId) => store.getAgentReviewContext({ requestId }),
    claim("agent_review_context", ["agent_review_requests", "change_revisions"]),
  ),
  onRequest(
    "cancel an Agent review request",
    (world) => {
      session(world, "source");
      return reviewRequest(world);
    },
    (store, requestId) => store.cancelAgentReviewRequest(requestId),
    cancellation("agent_review_request_cancelled"),
  ),
  {
    name: "ask for a report summary",
    keyed: true,
    prepare: (world) => {
      session(world, "source");
      const input = synthesisInput(world);
      return {
        send: (store) => store.createReportSynthesisRequest(input),
        stored: { outcome: "report_synthesis_request", duplicate: false },
        again: { outcome: "report_synthesis_request", duplicate: true },
        conflict: {
          send: (store) => store.createReportSynthesisRequest({ ...input, date: "2026-01-02" }),
          answers: { outcome: "idempotency_conflict" },
        },
      };
    },
  },
  onRequest(
    "read a report summary request",
    (world) => {
      session(world, "source");
      return synthesisRequest(world);
    },
    (store, requestId) => store.getReportSynthesisContext({ requestId }),
    claim("report_context", ["change_revisions", "report_synthesis_requests"]),
  ),
  onRequest(
    "cancel a report summary request",
    (world) => {
      session(world, "source");
      return synthesisRequest(world);
    },
    (store, requestId) => store.cancelReportSynthesisRequest(requestId),
    cancellation("report_synthesis_request_cancelled"),
  ),
  onRequest(
    "retry a report summary request",
    (world) => {
      session(world, "source");
      const requestId = synthesisRequest(world);
      world.store.cancelReportSynthesisRequest(requestId);
      return requestId;
    },
    (store, requestId) => store.retryReportSynthesisRequest(requestId),
    {
      stored: { outcome: "report_synthesis_request_retried", duplicate: false },
      again: { outcome: "report_synthesis_request_retried", duplicate: true },
    },
  ),
  {
    name: "ask for a metadata backfill",
    keyed: true,
    prepare: (world) => {
      backfillable(world);
      const other = otherProject(world);
      const input = { projectId: world.projectId, idempotencyKey: "backfill" };
      return {
        send: (store) => store.createMetadataBackfillRequest(input),
        stored: { outcome: "metadata_backfill_request", duplicate: false },
        again: { outcome: "metadata_backfill_request", duplicate: true },
        conflict: {
          send: (store) => store.createMetadataBackfillRequest({ ...input, projectId: other.projectId }),
          answers: { outcome: "idempotency_conflict" },
        },
      };
    },
  },
  onRequest(
    "read a metadata backfill request",
    backfillRequest,
    (store, requestId) => store.getMetadataBackfillContext({ requestId }),
    claim("metadata_backfill_context", ["change_revisions", "metadata_backfill_requests"]),
  ),
  onRequest(
    "cancel a metadata backfill request",
    backfillRequest,
    (store, requestId) => store.cancelMetadataBackfillRequest(requestId),
    cancellation("metadata_backfill_request_cancelled"),
  ),
  {
    name: "ask for an outstanding cleanup",
    keyed: true,
    prepare: (world) => {
      session(world, "source");
      const other = otherProject(world);
      const input = { projectId: world.projectId, idempotencyKey: "cleanup" };
      return {
        send: (store) => store.createOutstandingCleanupRequest(input),
        stored: { outcome: "outstanding_cleanup_request_created", duplicate: false },
        again: { outcome: "outstanding_cleanup_request_created", duplicate: true },
        conflict: {
          send: (store) => store.createOutstandingCleanupRequest({ ...input, projectId: other.projectId }),
          answers: { outcome: "rejected", reason: "idempotency_conflict" },
        },
      };
    },
  },
  onRequest(
    "cancel an outstanding cleanup request",
    cleanupRequest,
    (store, requestId) => store.cancelOutstandingCleanupRequest(requestId),
    cancellation("outstanding_cleanup_request_cancelled"),
  ),
  {
    name: "ask for a Knowledge page update",
    prepare: (world) => {
      recorded(world, "kept");
      return {
        send: (store) => store.requestKnowledgePageUpdate({ projectRoot: world.root, slug: "architecture" }),
        stored: { outcome: "knowledge_page_update_requested" },
        again: { outcome: "knowledge_page_update_requested" },
        // Asking twice is two requests (the tool is declared additive), so a resend leaves a second one waiting.
        againWrites: ["change_revisions", "knowledge_page_update_requests", "knowledge_pages", "record_changes"],
      };
    },
  },
  {
    name: "ask for an Agent review on the web",
    keyed: true,
    prepare: (world) => {
      session(world, "source");
      const other = otherProject(world);
      const input = { projectId: world.projectId, idempotencyKey: "review" };
      return {
        send: (store) => store.createAgentReviewRequest(input),
        stored: { outcome: "agent_review_request", duplicate: false },
        again: { outcome: "agent_review_request", duplicate: true },
        conflict: {
          send: (store) => store.createAgentReviewRequest({ ...input, projectId: other.projectId }),
          answers: { outcome: "rejected", reason: "idempotency_conflict" },
        },
      };
    },
  },
  {
    name: "an Agent asks for a report summary",
    keyed: true,
    prepare: (world) => {
      session(world, "source");
      const { projectId: _projectId, ...period } = synthesisInput(world);
      const input = { ...period, projectRoot: world.root };
      return {
        send: (store) => store.requestReportSynthesis(input),
        stored: { outcome: "report_synthesis_request", duplicate: false },
        again: { outcome: "report_synthesis_request", duplicate: true },
        conflict: {
          send: (store) => store.requestReportSynthesis({ ...input, date: "2026-01-02" }),
          answers: { outcome: "idempotency_conflict" },
        },
      };
    },
  },
  {
    name: "an Agent asks for a metadata backfill",
    keyed: true,
    prepare: (world) => {
      backfillable(world);
      const other = otherProject(world);
      const input = { projectRoot: world.root, idempotencyKey: "backfill" };
      return {
        send: (store) => store.requestMetadataBackfill(input),
        stored: { outcome: "metadata_backfill_request", duplicate: false },
        again: { outcome: "metadata_backfill_request", duplicate: true },
        conflict: {
          send: (store) => store.requestMetadataBackfill({ ...input, projectRoot: other.root }),
          answers: { outcome: "idempotency_conflict" },
        },
      };
    },
  },
  {
    name: "an Agent asks for an outstanding cleanup",
    keyed: true,
    prepare: (world) => {
      session(world, "source");
      const other = otherProject(world);
      const input = { projectRoot: world.root, idempotencyKey: "cleanup" };
      return {
        send: (store) => store.requestOutstandingCleanup(input),
        stored: { outcome: "outstanding_cleanup_request_created", duplicate: false },
        again: { outcome: "outstanding_cleanup_request_created", duplicate: true },
        conflict: {
          send: (store) => store.requestOutstandingCleanup({ ...input, projectRoot: other.root }),
          answers: { outcome: "rejected", reason: "idempotency_conflict" },
        },
      };
    },
  },
  onRequest(
    "an Agent reads a metadata backfill request",
    backfillRequest,
    (store, requestId) => store.getMetadataBackfillContextForAgent({ requestId }),
    claim("metadata_backfill_context", ["change_revisions", "metadata_backfill_requests"]),
  ),
];
