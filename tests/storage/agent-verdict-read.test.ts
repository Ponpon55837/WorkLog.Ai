// A verdict is bounded by the state the Agent read (#698).
import { describe, expect, it } from "vitest";
import { fakeClock, tick, verdictWorld } from "../helpers/agent-verdict-world.js";

fakeClock();

describe("a verdict is bounded by the state the Agent read (#698)", () => {
  it("K17 keeps what a person overturned on another computer out of a request already open here", () => {
    const w = verdictWorld();
    const id = w.recorded("Rule");
    w.doubt(id);
    const other = w.second();
    tick();
    const review = other.open();
    review.submit("knowledge", id, "confirm");
    tick();
    other.overturn("knowledge", id);
    tick();
    const here = w.open();
    other.move(other.store, w.store);
    // The Agent reads the item again after the import, so its seen is the current one.
    const again = w.open();
    expect(again.id).toBe(here.id);
    expect(again.submit("knowledge", id, "archive").outcome).not.toBe("applied");
  });

  for (const again of ["confirm", "archive"])
    it(`K15 a verdict sent again as ${again} leaves the applied one on the list`, () => {
      const w = verdictWorld();
      const id = w.recorded("Rule");
      const waiting = w.recorded("Waiting");
      w.doubt(id, waiting);
      tick();
      const review = w.open();
      expect(review.submit("knowledge", id, "archive").outcome).toBe("applied");
      tick();
      expect(review.submit("knowledge", id, again).outcome).toBe("skipped_reviewed");
      expect(w.listed()).toEqual([id]);
      w.overturn("knowledge", id);
      expect(w.status(id)).toBe("active");
    });

  it("K8 refuses a Knowledge verdict after a person archived and restored it", () => {
    const w = verdictWorld();
    const id = w.recorded("Rule");
    w.doubt(id);
    tick();
    const review = w.open();
    tick();
    w.update(id, { status: "archived" }, "user");
    w.update(id, { status: "active" }, "user");
    tick();
    expect(review.submit("knowledge", id, "archive").outcome).not.toBe("applied");
    expect(w.status(id)).toBe("active");
  });

  const candidates = (w: ReturnType<typeof verdictWorld>, ...bodies: string[]) => {
    const session = w.store.finalizeSession({
      projectRoot: w.root,
      idempotencyKey: "source",
      title: "Session",
      summary: "Session.",
      workSummary: { outcomes: [], scope: [], decisions: [], verification: [], nextSteps: [] },
      changedFiles: [],
      verification: { status: "passed" },
    });
    if (session.outcome !== "finalized") throw new Error(session.outcome);
    const asked = w.store.requestKnowledgeCandidates(w.root);
    if (asked.outcome !== "knowledge_candidate_request") throw new Error(asked.outcome);
    const proposed = w.store.submitKnowledgeCandidates({
      requestId: asked.request.id,
      candidates: bodies.map((body, index) => ({
        sourceSessionId: session.session.id,
        kind: "gotcha" as const,
        title: `Pears ${index}`,
        body,
        appliesTo: [],
        rationale: "Seen.",
      })),
    });
    if (proposed.outcome !== "knowledge_candidates_submitted") throw new Error(proposed.outcome);
    return proposed.candidates.map((candidate) => candidate.id);
  };

  for (const [name, body, whole] of [
    ["fits", "x".repeat(19_990), true],
    ["is cut", '\\"'.repeat(9_990), false],
  ] as const)
    it(`K19 a candidate whose text ${name} ${whole ? "can" : "cannot"} be accepted as read`, () => {
      const w = verdictWorld();
      const [id] = candidates(w, body);
      const review = w.open();
      expect(review.seen.get(id!) !== undefined).toBe(whole);
      expect(review.submit("candidate", id!, "accept").outcome === "applied").toBe(whole);
    });

  it("K20 refuses it also when the reversal came without its request, still open there", () => {
    const w = verdictWorld();
    const [id] = candidates(w, "Prune.", "Water.");
    const other = w.second();
    tick();
    const review = w.open();
    tick();
    other.open().submit("candidate", id!, "accept");
    tick();
    other.overturn("candidate", id!);
    other.move(other.store, w.store);
    tick();
    expect(review.submit("candidate", id!, "accept").outcome).not.toBe("applied");
  });

  it("K9 refuses a candidate verdict after a person reversed one like it on another computer", () => {
    const w = verdictWorld();
    const session = w.store.finalizeSession({
      projectRoot: w.root,
      idempotencyKey: "source",
      title: "Session",
      summary: "Session.",
      workSummary: { outcomes: [], scope: [], decisions: [], verification: [], nextSteps: [] },
      changedFiles: [],
      verification: { status: "passed" },
    });
    if (session.outcome !== "finalized") throw new Error(session.outcome);
    const asked = w.store.requestKnowledgeCandidates(w.root);
    if (asked.outcome !== "knowledge_candidate_request") throw new Error(asked.outcome);
    const proposed = w.store.submitKnowledgeCandidates({
      requestId: asked.request.id,
      candidates: [
        {
          sourceSessionId: session.session.id,
          kind: "gotcha",
          title: "Pears",
          body: "Prune.",
          appliesTo: [],
          rationale: "Seen.",
        },
      ],
    });
    if (proposed.outcome !== "knowledge_candidates_submitted") throw new Error(proposed.outcome);
    const id = proposed.candidates[0]!.id;
    const other = w.second();
    tick();
    const review = w.open();
    tick();
    other.open().submit("candidate", id, "accept");
    tick();
    other.overturn("candidate", id);
    other.move(other.store, w.store);
    tick();
    expect(review.submit("candidate", id, "accept").outcome).not.toBe("applied");
  });
});
