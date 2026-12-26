import { plain, times, wide, wideName, type OperationCase, type World } from "./harness.js";
import { hours, seedMany, unregisteredPath } from "./shared.js";

// The two review flows: outstanding cleanup and Agent review.

const EMPTY_SECTIONS = { outcomes: [], scope: [], decisions: [], verification: [], nextSteps: [] };

/** 100 pending items in an open cleanup request, then ten later Sessions that can be their evidence. */
const cleanupRequest = (world: World) => {
  seedMany(world, 5, (index) => ({
    workSummary: { ...EMPTY_SECTIONS, nextSteps: times(20, (step) => `item ${index}-${step}`) },
  }));
  const evidence = times(10, (index) => world.seedSession(`evidence-${index}`, { completedAt: hours(100 + index) }).id);
  const request = world.store.requestOutstandingCleanup({ projectRoot: world.root });
  if (request.outcome !== "outstanding_cleanup_request_created") throw new Error(request.outcome);
  const items = world.store.listOutstandingItemIds({ limit: 100 });
  if (items.outcome !== "outstanding_item_ids") throw new Error(items.outcome);
  return { requestId: request.request.id, itemIds: items.itemIds, evidence };
};

const submit = (world: World, requestId: string, itemIds: string[], evidence: string[]) =>
  world.call("work_submit_outstanding_cleanup_proposals", {
    requestId,
    idempotencyKey: "cleanup",
    examinedItemIds: itemIds,
    proposals: itemIds.map((itemId) => ({
      itemId,
      status: "completed",
      reason: plain(2_000),
      evidenceSessionIds: evidence,
    })),
  });

/** 500 pending Agent decisions: the largest snapshot a review request holds. */
const reviewRequest = (world: World) => {
  seedMany(world, 25, (index) => ({
    title: wide(300),
    workSummary: {
      ...EMPTY_SECTIONS,
      decisions: times(20, (decision) => ({
        text: `${index}-${decision} ${wide(2_100)}`,
        origin: "agent_autonomous",
      })),
    },
  }));
  const result = world.store.requestAgentReview({ projectRoot: world.root });
  if (result.outcome !== "agent_review_request") throw new Error(result.outcome);
  return result.request.id;
};

const snapshot = (world: World, requestId: string): Array<{ id: string; seen?: string }> => {
  const page = world.store.getAgentReviewContext({ requestId });
  if (page.outcome !== "agent_review_context") throw new Error(page.outcome);
  return page.items;
};

const verdicts = (items: Array<{ id: string; seen?: string }>) =>
  items.map((item) => ({
    itemKind: "decision",
    itemId: item.id,
    seen: item.seen ?? "not-in-request",
    verdict: "confirm",
    reason: wide(2_000),
  }));

export const reviewCases: OperationCase[] = [
  {
    operation: "work_request_outstanding_cleanup",
    input: "projectRoot and idempotencyKey of 200 units",
    paths: [
      {
        name: "request created, then returned as the open one",
        outcome: "outstanding_cleanup_request_active",
        run: async (world) => {
          cleanupRequest(world);
          return world.call("work_request_outstanding_cleanup", { projectRoot: world.root, idempotencyKey: wide(200) });
        },
      },
      unregisteredPath("work_request_outstanding_cleanup", {}),
    ],
  },
  {
    operation: "work_submit_outstanding_cleanup_proposals",
    input: "100 examined items, 100 verdicts with a 2,000 unit reason and 10 evidence ids",
    paths: [
      {
        name: "100 verdicts applied, then replayed",
        outcome: "outstanding_cleanup_proposals_submitted",
        run: async (world) => {
          const { requestId, itemIds, evidence } = cleanupRequest(world);
          await submit(world, requestId, itemIds, evidence);
          return submit(world, requestId, itemIds, evidence);
        },
      },
      {
        name: "100 unknown items",
        outcome: "rejected",
        run: (world) => {
          const { requestId, evidence } = cleanupRequest(world);
          return submit(
            world,
            requestId,
            times(100, (index) => wideName(index)),
            evidence.slice(0, 1),
          );
        },
      },
      {
        name: "every evidence id unknown",
        outcome: "rejected",
        run: (world) => {
          const { requestId, itemIds } = cleanupRequest(world);
          return submit(
            world,
            requestId,
            itemIds,
            times(10, (index) => wideName(index, 100)),
          );
        },
      },
    ],
  },
  {
    operation: "work_request_agent_review",
    input: "projectRoot and idempotencyKey of 200 units; counts only",
    paths: [
      {
        name: "request created over 500 decisions, then returned again",
        outcome: "agent_review_request",
        run: async (world) => {
          reviewRequest(world);
          return world.call("work_request_agent_review", { projectRoot: world.root, idempotencyKey: wide(200) });
        },
      },
      unregisteredPath("work_request_agent_review", {}),
    ],
  },
  {
    operation: "work_get_agent_review_context",
    input: "500 snapshot decisions; the page is cut by the answer budget",
    paths: [
      {
        name: "first page of 500 decisions",
        outcome: "agent_review_context",
        run: (world) => world.call("work_get_agent_review_context", { requestId: reviewRequest(world) }),
      },
      unregisteredPath("work_get_agent_review_context", {}),
    ],
  },
  {
    operation: "work_submit_agent_review_verdicts",
    input: "50 verdicts with a 2,000 unit reason",
    paths: [
      {
        name: "50 verdicts applied",
        outcome: "agent_review_verdicts_submitted",
        run: (world) => {
          const requestId = reviewRequest(world);
          return world.call("work_submit_agent_review_verdicts", {
            requestId,
            idempotencyKey: "verdicts",
            verdicts: verdicts(snapshot(world, requestId).slice(0, 50)),
          });
        },
      },
      {
        name: "50 items not in the request",
        outcome: "agent_review_verdicts_submitted",
        run: (world) =>
          world.call("work_submit_agent_review_verdicts", {
            requestId: reviewRequest(world),
            idempotencyKey: "verdicts",
            verdicts: verdicts(times(50, (index) => ({ id: wideName(index) }))),
          }),
      },
    ],
  },
];
