// Reproduction of #662 (withdrawn confirmation), written only against calls that exist on the base ref (3028c80a).
import { mkdirSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import { buildProjectionsIfAny } from "../../helpers/projections-if-any.js";
import { fixture, oneProject } from "../../helpers/repro-fixture.js";

afterEach(() => {
  vi.useRealTimers();
});

describe("#662 confirmation", () => {
  it("#662: a confirmation withdrawn on one computer stays withdrawn after importing the other computer's export", () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(Date.UTC(2030, 0, 1));
    const tick = () => vi.setSystemTime(Date.now() + 60_000);
    const a = fixture();
    const b = fixture();
    buildProjectionsIfAny(a.store);
    buildProjectionsIfAny(b.store);
    const shared = a.project("shared");
    const rootOnB = `${shared.root}-on-b`;
    mkdirSync(rootOnB);

    tick();
    const recorded = a.store.recordKnowledge(
      {
        projectRoot: shared.root,
        idempotencyKey: "rule",
        kind: "gotcha",
        title: "Shared rule",
        body: "Shared rule body.",
        appliesTo: ["src/rule/**"],
      },
      "agent",
    );
    if (recorded.outcome !== "knowledge_recorded") throw new Error("Could not record Knowledge.");
    const knowledgeId = recorded.knowledge.id;
    tick();
    const contradicting = a.store.finalizeSession({
      projectRoot: shared.root,
      idempotencyKey: "contradicting",
      title: "Contradicting Session",
      summary: "Contradicts the rule.",
      workSummary: { outcomes: [], scope: [], decisions: [], verification: [], nextSteps: [] },
      changedFiles: ["src/rule/one.ts"],
      verification: { status: "passed" },
      contradictedKnowledgeIds: [knowledgeId],
    });
    if (contradicting.outcome !== "finalized") throw new Error("Could not finalize.");
    tick();
    const request = a.store.requestAgentReview({ projectRoot: shared.root, idempotencyKey: "review" });
    if (request.outcome !== "agent_review_request") throw new Error("Could not open a review request.");
    tick();
    // What the Agent read of the item, where the read says it: the base takes a verdict without it.
    const read = a.store.getAgentReviewContext({ requestId: request.request.id });
    if (read.outcome !== "agent_review_context") throw new Error("Could not read the request.");
    const submitted = a.store.submitAgentReviewVerdicts({
      requestId: request.request.id,
      idempotencyKey: "submit",
      verdicts: [
        {
          itemKind: "knowledge",
          itemId: knowledgeId,
          verdict: "confirm",
          reason: "Still holds.",
          seen: read.items.find(({ id }) => id === knowledgeId)!.seen,
        },
      ],
    });
    if (submitted.outcome !== "agent_review_verdicts_submitted") throw new Error("Could not submit.");

    tick();
    b.store.importProjectData({
      bundle: a.store.exportProjectData(oneProject(shared.id)),
      remap: [{ from: shared.root, to: rootOnB }],
      strategy: "newer-wins",
    });
    b.store.updateProject(shared.id, { status: "tracked" });

    tick();
    // The verdict as the person saw it listed; its tokens are the reversal's expected state where it takes one.
    const seen = a.store.listAgentReviewedKnowledge({ projectRoot: shared.root }) as unknown as {
      items: Array<{ requestId: string; knowledgeRevision?: string }>;
    };
    const overturned = a.store.overturnAgentReview({
      projectRoot: shared.root,
      itemKind: "knowledge",
      itemId: knowledgeId,
      expectedRequestId: seen.items[0]?.requestId,
      expectedKnowledgeRevision: seen.items[0]?.knowledgeRevision,
    } as never);
    expect(overturned).toMatchObject({ reviewedKnowledge: { action: "confirmation_withdrawn" } });

    tick();
    a.store.importProjectData({
      bundle: b.store.exportProjectData(oneProject(shared.id)),
      strategy: "newer-wins",
    });
    const listed = a.store.searchKnowledge({ projectRoot: shared.root, status: "active", limit: 10 });
    const knowledge = listed.outcome === "knowledge" ? listed.items.find((item) => item.id === knowledgeId) : undefined;
    expect(knowledge?.lastConfirmedAt).toBeUndefined();
    expect(knowledge?.evidence?.confirmed ?? 0).toBe(0);
  });
});
