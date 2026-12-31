/* The rows of the write retry contract for judging what was proposed: candidates, Agent verdicts, cleanups, items. */
import type { AgentReviewVerdict } from "../../packages/core/src/index.js";
import { buildProjections } from "./build-projections.js";
import {
  candidateOf,
  candidateRequest,
  expectOutcome,
  recorded,
  seenIn,
  session,
  type Flow,
  type World,
} from "./write-retry-flows.js";

function proposed(world: World) {
  const source = session(world, "source");
  const { candidates } = expectOutcome(
    world.store.submitKnowledgeCandidates({
      requestId: candidateRequest(world),
      candidates: [candidateOf(source.id, "Valve order")],
    }),
    "knowledge_candidates_submitted",
  );
  return { source, candidateId: candidates[0]!.id };
}

type Judged = AgentReviewVerdict extends infer Each
  ? Each extends AgentReviewVerdict
    ? Omit<Each, "reason" | "seen">
    : never
  : never;

/** An Agent review whose one verdict is applied. */
export function reviewed(world: World, verdict: Judged) {
  const { request } = expectOutcome(
    world.store.requestAgentReview({ projectRoot: world.root, idempotencyKey: "review" }),
    "agent_review_request",
  );
  const sent = { ...verdict, seen: seenIn(world, request.id)(verdict.itemId), reason: "Fictional." };
  expectOutcome(
    world.store.submitAgentReviewVerdicts({ requestId: request.id, idempotencyKey: "verdicts", verdicts: [sent] }),
    "agent_review_verdicts_submitted",
  );
  return { requestId: request.id, sent };
}

/** A rule a later Session found no longer true, confirmed by an Agent review. */
export function confirmedByReview(world: World) {
  const knowledgeId = recorded(world, "doubted");
  session(world, "doubter", 2, { contradictedKnowledgeIds: [knowledgeId] });
  // A verdict on Knowledge waits for the first build of the index later work is read from.
  buildProjections(world.store);
  const { requestId, sent } = reviewed(world, { itemKind: "knowledge", itemId: knowledgeId, verdict: "confirm" });
  const listed = expectOutcome(
    world.store.listAgentReviewedKnowledge({ projectRoot: world.root }),
    "agent_reviewed_knowledge",
  );
  return { knowledgeId, requestId, sent, revision: listed.items[0]!.knowledgeRevision };
}

function cleanup(world: World) {
  const source = session(world, "source");
  const actor = session(world, "actor", 2);
  const { request } = expectOutcome(
    world.store.createOutstandingCleanupRequest({ projectId: world.projectId, idempotencyKey: "cleanup" }),
    "outstanding_cleanup_request_created",
  );
  const proposals = source.itemIds.map((itemId) => ({
    itemId,
    status: "completed" as const,
    reason: "The fictional actor did it.",
    evidenceSessionIds: [actor.id],
  }));
  const input = {
    requestId: request.id,
    idempotencyKey: "proposals",
    examinedItemIds: source.itemIds,
    proposals,
  };
  return { source, input };
}

export const REVIEW_FLOWS: readonly Flow[] = [
  {
    name: "accept a Knowledge candidate",
    prepare: (world) => {
      const { candidateId } = proposed(world);
      return {
        send: (store) => store.decideKnowledgeCandidate({ candidateId, decision: "accept" }),
        stored: { outcome: "knowledge_candidate_decided" },
        again: { outcome: "already_decided" },
      };
    },
  },
  {
    name: "reject a Knowledge candidate",
    prepare: (world) => {
      const { candidateId } = proposed(world);
      return {
        send: (store) => store.decideKnowledgeCandidate({ candidateId, decision: "reject" }),
        stored: { outcome: "knowledge_candidate_decided" },
        again: { outcome: "already_decided" },
      };
    },
  },
  {
    name: "overturn a decision an Agent confirmed",
    prepare: (world) => {
      const itemId = session(world, "source").decisionIds[0]!;
      const { requestId: expectedRequestId } = reviewed(world, { itemKind: "decision", itemId, verdict: "confirm" });
      const input = { projectRoot: world.root, itemKind: "decision" as const, itemId, expectedRequestId };
      return {
        send: (store) => store.overturnAgentReview(input),
        stored: { outcome: "agent_review_overturned" },
        again: { outcome: "agent_review_overturned", duplicate: true },
      };
    },
  },
  {
    name: "overturn a candidate an Agent accepted",
    prepare: (world) => {
      const { candidateId: itemId } = proposed(world);
      const { requestId: expectedRequestId } = reviewed(world, { itemKind: "candidate", itemId, verdict: "accept" });
      const input = { projectRoot: world.root, itemKind: "candidate" as const, itemId, expectedRequestId };
      return {
        send: (store) => store.overturnAgentReview(input),
        stored: { outcome: "agent_review_overturned" },
        again: { outcome: "agent_review_overturned", duplicate: true },
      };
    },
  },
  {
    name: "overturn a rule an Agent confirmed",
    writesAfterCommit: true,
    prepare: (world) => {
      const { knowledgeId, requestId, revision } = confirmedByReview(world);
      const input = {
        projectRoot: world.root,
        itemKind: "knowledge" as const,
        itemId: knowledgeId,
        expectedRequestId: requestId,
        expectedKnowledgeRevision: revision,
      };
      return {
        send: (store) => store.overturnAgentReview(input),
        stored: { outcome: "agent_review_overturned", reviewedKnowledge: { action: "confirmation_withdrawn" } },
        again: { outcome: "agent_review_overturned", duplicate: true },
      };
    },
  },
  {
    name: "submit cleanup proposals",
    keyed: true,
    prepare: (world) => {
      const { input } = cleanup(world);
      return {
        send: (store) => store.submitOutstandingCleanupProposals(input),
        stored: { outcome: "outstanding_cleanup_proposals_submitted", duplicate: false },
        again: { outcome: "outstanding_cleanup_proposals_submitted", duplicate: true },
        conflict: {
          send: (store) => store.submitOutstandingCleanupProposals({ ...input, proposals: [] }),
          answers: { outcome: "rejected", reason: "idempotency_conflict" },
        },
      };
    },
  },
  {
    name: "reopen an item a cleanup closed",
    prepare: (world) => {
      const { source, input } = cleanup(world);
      expectOutcome(world.store.submitOutstandingCleanupProposals(input), "outstanding_cleanup_proposals_submitted");
      return {
        send: (store) => store.updateOutstandingItemStatus(source.itemIds[0]!, "pending", "web"),
        stored: { outcome: "outstanding_item_updated", duplicate: false },
        again: { outcome: "outstanding_item_updated", duplicate: true },
      };
    },
  },
  {
    name: "close one outstanding item",
    prepare: (world) => {
      const source = session(world, "source");
      return {
        send: (store) => store.updateOutstandingItemStatus(source.itemIds[0]!, "completed", "web"),
        stored: { outcome: "outstanding_item_updated", duplicate: false },
        again: { outcome: "outstanding_item_updated", duplicate: true },
      };
    },
  },
  {
    name: "confirm a work decision",
    prepare: (world) => {
      const source = session(world, "source");
      const input = {
        projectRoot: world.root,
        decisionId: source.decisionIds[0]!,
        reviewStatus: "confirmed" as const,
        expectedStatus: "pending" as const,
      };
      return {
        send: (store) => store.reviewSessionDecision(input),
        stored: { outcome: "session_decision_reviewed", duplicate: false },
        again: { outcome: "session_decision_reviewed", duplicate: true },
      };
    },
  },
  {
    name: "make a work decision Knowledge",
    prepare: (world) => {
      const source = session(world, "source");
      const input = {
        projectRoot: world.root,
        decisionId: source.decisionIds[0]!,
        reviewStatus: "promoted" as const,
        knowledge: { idempotencyKey: "made", kind: "decision" as const, title: "Rows", body: "Plant in rows." },
        expectedStatus: "pending" as const,
      };
      return {
        send: (store) => store.reviewSessionDecision(input),
        stored: { outcome: "session_decision_reviewed", duplicate: false },
        again: { outcome: "session_decision_reviewed", duplicate: true },
      };
    },
  },
];
