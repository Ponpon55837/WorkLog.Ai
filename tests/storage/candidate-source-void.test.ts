import { rmSync } from "node:fs";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import type { KnowledgeCandidateInput } from "../../packages/core/src/index.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { overturnAsListed } from "../helpers/agent-review-overturn.js";
import { asRead } from "../helpers/submit-as-read.js";
import { makeTemporaryDirectory } from "../helpers/temporary-directory.js";

const stores: WorkIntelligenceStore[] = [];
const tempDirs: string[] = [];

afterEach(() => {
  for (const store of stores.splice(0)) store.close();
  for (const directory of tempDirs.splice(0)) rmSync(directory, { recursive: true, force: true });
});

function setup(file = false) {
  const root = makeTemporaryDirectory("work-intelligence-source-void-");
  tempDirs.push(root);
  // Permanent deletion backs the database up first, so it needs a file.
  const store = new WorkIntelligenceStore(file ? join(root, "work.sqlite") : ":memory:");
  stores.push(store);
  const project = store.addProject("Orchard", root);
  store.updateProject(project.id, { status: "tracked" });
  const [a, b] = ["a", "b"].map((name) => {
    const finalized = store.finalizeSession({
      projectRoot: root,
      idempotencyKey: name,
      title: `Session ${name}`,
      summary: "Fictional summary.",
      handoffContent: `# Handoff\n## Gotcha\nFictional failure ${name} and its fix.`,
      workSummary: { outcomes: [], scope: [], decisions: [`Decided ${name}.`], verification: [], nextSteps: [] },
    });
    if (finalized.outcome !== "finalized") throw new Error("Expected a finalized Session.");
    return finalized.session.id;
  }) as [string, string];
  const requested = store.requestKnowledgeCandidates(root);
  if (requested.outcome !== "knowledge_candidate_request") throw new Error("Expected a candidate request.");
  const db = (store as unknown as { db: DatabaseSync }).db;
  return { store, db, root, a, b, requestId: requested.request.id };
}

type Fixture = ReturnType<typeof setup>;

function candidate(sourceSessionId: string, title: string): KnowledgeCandidateInput {
  return { sourceSessionId, kind: "gotcha", title, body: `${title} body.`, rationale: "Reusable." };
}

function submit(fixture: Fixture, candidates: KnowledgeCandidateInput[]) {
  return fixture.store.submitKnowledgeCandidates({ requestId: fixture.requestId, candidates });
}

function proposed(fixture: Fixture, source: string): string {
  const result = submit(fixture, [candidate(source, "Frost")]);
  if (result.outcome !== "knowledge_candidates_submitted") throw new Error(result.outcome);
  return result.candidates[0]!.id;
}

function voidSession(fixture: Fixture, sessionId: string, voided = true): void {
  fixture.store.setSessionVoid({ sessionId, voided, ...(voided ? { reason: "Fictional mistake." } : {}) });
}

function written(fixture: Fixture): number {
  const found = fixture.store.searchKnowledge({ projectRoot: fixture.root });
  if (found.outcome !== "knowledge") throw new Error(found.outcome);
  return found.items.length;
}

function statusOf(fixture: Fixture, status: "proposed" | "accepted" | "rejected"): string[] {
  const listed = fixture.store.listKnowledgeCandidates({ projectRoot: fixture.root, status });
  if (listed.outcome !== "knowledge_candidates") throw new Error(listed.outcome);
  return listed.items.map((item) => item.id);
}

/** How many wait for a person and how many a review would hand an Agent, which count what their lists hold. */
function counted({ store, root }: Fixture): { list: number | undefined; waiting: number; review: number } {
  const listed = store.listKnowledgeCandidates({ projectRoot: root });
  const waiting = store.getWaitingKnowledge();
  const review = store.listAgentReviewPending();
  if (listed.outcome !== "knowledge_candidates" || waiting.outcome !== "waiting_knowledge") throw new Error("skipped");
  if (listed.items.length !== listed.total) throw new Error("The list is miscounted.");
  return {
    list: listed.total,
    waiting: waiting.candidates.listed,
    review: review.projects[0]?.candidateCount ?? 0,
  };
}

function openReview({ store, root }: Fixture, idempotencyKey: string) {
  const opened = store.requestAgentReview({ projectRoot: root, idempotencyKey });
  if (opened.outcome !== "agent_review_request") throw new Error(opened.outcome);
  return opened.request;
}

function judge(fixture: Fixture, requestId: string, itemId: string, verdict: "accept" | "reject", key: string) {
  return fixture.store.submitAgentReviewVerdicts(
    asRead(fixture.store, {
      requestId,
      idempotencyKey: key,
      verdicts: [{ itemKind: "candidate", itemId, verdict, reason: "Fictional." }],
    }),
  );
}

describe("Knowledge candidates of a voided source Session (#605)", () => {
  it("stores the rest of a batch and says which positions it left out", () => {
    const fixture = setup();
    voidSession(fixture, fixture.a);
    const batch = [candidate(fixture.a, "One"), candidate(fixture.b, "Two"), candidate(fixture.a, "Three")];
    const skippedCandidates = [0, 2].map((candidateIndex) => ({
      candidateIndex,
      sourceSessionId: fixture.a,
      outcome: "skipped_source_voided",
    }));
    const first = submit(fixture, batch);
    expect(first).toMatchObject({
      candidates: [{ title: "Two" }],
      skippedCandidates,
      request: { status: "completed", candidateCount: 1 },
    });
    expect(submit(fixture, batch)).toMatchObject({ duplicate: true, skippedCandidates });
    // Another batch is not a replay, and neither is one whose left-out source takes candidates again.
    expect(submit(fixture, [...batch, candidate(fixture.b, "Four")]).outcome).toBe("request_not_open");
    voidSession(fixture, fixture.a, false);
    expect(submit(fixture, batch).outcome).toBe("request_not_open");
  });

  it("answers a batch with every source live without skippedCandidates", () => {
    const fixture = setup();
    expect(submit(fixture, [candidate(fixture.a, "One")])).not.toHaveProperty("skippedCandidates");
  });

  it("does not accept by hand while the source is void, and accepts after it is restored", () => {
    const fixture = setup();
    const id = proposed(fixture, fixture.a);
    voidSession(fixture, fixture.a);
    expect(fixture.store.decideKnowledgeCandidate({ candidateId: id, decision: "accept" })).toMatchObject({
      outcome: "skipped_source_voided",
      candidate: { id, status: "proposed" },
      reason: expect.any(String),
    });
    expect([written(fixture), statusOf(fixture, "proposed")]).toEqual([0, []]);
    voidSession(fixture, fixture.a, false);
    expect(statusOf(fixture, "proposed")).toEqual([id]);
    expect(fixture.store.decideKnowledgeCandidate({ candidateId: id, decision: "accept" })).toMatchObject({
      outcome: "knowledge_candidate_decided",
    });
    expect(written(fixture)).toBe(1);
  });

  it("still rejects a candidate of a voided source", () => {
    const fixture = setup();
    const id = proposed(fixture, fixture.a);
    voidSession(fixture, fixture.a);
    fixture.store.decideKnowledgeCandidate({ candidateId: id, decision: "reject" });
    expect(statusOf(fixture, "rejected")).toEqual([id]);
  });

  it("does not accept a candidate whose source was moved to another project", () => {
    const fixture = setup();
    const id = proposed(fixture, fixture.a);
    const other = fixture.store.addProject("Other", `${fixture.root}-other`);
    fixture.db.prepare("UPDATE sessions SET project_id = ? WHERE id = ?").run(other.id, fixture.a);
    expect(fixture.store.decideKnowledgeCandidate({ candidateId: id, decision: "accept" })).toMatchObject({
      outcome: "skipped_source_voided",
    });
    expect(written(fixture)).toBe(0);
  });

  it("accepts by hand a candidate whose source was permanently deleted", () => {
    const fixture = setup(true);
    const id = proposed(fixture, fixture.a);
    voidSession(fixture, fixture.a);
    fixture.store.deleteSession(fixture.a);
    expect(fixture.store.decideKnowledgeCandidate({ candidateId: id, decision: "accept" })).toMatchObject({
      outcome: "knowledge_candidate_decided",
    });
    expect(written(fixture)).toBe(1);
  });

  it("lets an Agent review accept a candidate whose source was permanently deleted", () => {
    const fixture = setup(true);
    const id = proposed(fixture, fixture.a);
    voidSession(fixture, fixture.a);
    fixture.store.deleteSession(fixture.a);
    const opened = fixture.store.requestAgentReview({ projectRoot: fixture.root, idempotencyKey: "review" });
    if (opened.outcome !== "agent_review_request") throw new Error(opened.outcome);
    expect(
      fixture.store.submitAgentReviewVerdicts(
        asRead(fixture.store, {
          requestId: opened.request.id,
          idempotencyKey: "after-deletion",
          verdicts: [{ itemKind: "candidate", itemId: id, verdict: "accept", reason: "Fictional." }],
        }),
      ),
    ).toMatchObject({ results: [{ outcome: "applied" }] });
    expect(written(fixture)).toBe(1);
  });

  it.each(["accept", "reject"] as const)(
    "takes no %s of an open review while the source is void, and hands the candidate out again once it is restored",
    (verdict) => {
      const fixture = setup();
      const id = proposed(fixture, fixture.a);
      const { id: requestId } = openReview(fixture, "review");
      const stored = () => fixture.db.prepare("SELECT * FROM knowledge_candidates").get();
      const before = stored();
      voidSession(fixture, fixture.a);
      const context = fixture.store.getAgentReviewContext({ requestId });
      if (context.outcome !== "agent_review_context") throw new Error(context.outcome);
      expect(context.items.find((item) => item.id === id)).toMatchObject({ state: "stale" });
      const result = judge(fixture, requestId, id, verdict, "while-void");
      expect(result).toMatchObject({ results: [{ outcome: "skipped_stale" }] });
      expect([written(fixture), stored()]).toEqual([0, before]);
      fixture.store.cancelAgentReviewRequest(requestId);
      voidSession(fixture, fixture.a, false);
      const again = judge(fixture, openReview(fixture, "again").id, id, "accept", "restored");
      expect(again).toMatchObject({ results: [{ outcome: "applied" }] });
      expect(written(fixture)).toBe(1);
    },
  );

  it("lets an open review judge a candidate whose source was voided and restored in between", () => {
    const fixture = setup();
    const id = proposed(fixture, fixture.a);
    const { id: requestId } = openReview(fixture, "review");
    voidSession(fixture, fixture.a);
    voidSession(fixture, fixture.a, false);
    expect(judge(fixture, requestId, id, "accept", "restored")).toMatchObject({ results: [{ outcome: "applied" }] });
  });

  it("is in no list, count or review request while the source is void, and in each once it is restored or deleted", () => {
    const fixture = setup(true);
    const batch = submit(fixture, [candidate(fixture.a, "One"), candidate(fixture.b, "Two")]);
    if (batch.outcome !== "knowledge_candidates_submitted") throw new Error(batch.outcome);
    const [one, two] = batch.candidates.map(({ id }) => id) as [string, string];
    let reviews = 0;
    const reviewed = () => {
      const request = openReview(fixture, `review-${reviews++}`);
      fixture.store.cancelAgentReviewRequest(request.id);
      return request.candidateCount;
    };
    expect([counted(fixture), reviewed()]).toEqual([{ list: 2, waiting: 2, review: 2 }, 2]);
    voidSession(fixture, fixture.a);
    expect([counted(fixture), reviewed()]).toEqual([{ list: 1, waiting: 1, review: 1 }, 1]);
    expect(statusOf(fixture, "proposed")).toEqual([two]);
    voidSession(fixture, fixture.a, false);
    expect(counted(fixture)).toEqual({ list: 2, waiting: 2, review: 2 });
    voidSession(fixture, fixture.a);
    fixture.store.deleteSession(fixture.a);
    expect([counted(fixture), reviewed()]).toEqual([{ list: 2, waiting: 2, review: 2 }, 2]);
    expect(statusOf(fixture, "proposed").sort()).toEqual([one, two].sort());
  });

  it("is taken off neither side alone where a person had overturned a verdict on it", () => {
    const fixture = setup();
    const id = proposed(fixture, fixture.a);
    judge(fixture, openReview(fixture, "review").id, id, "reject", "verdict");
    overturnAsListed(fixture.store, fixture.db, { projectRoot: fixture.root, itemKind: "candidate", itemId: id });
    expect(counted(fixture)).toEqual({ list: 1, waiting: 1, review: 0 });
    voidSession(fixture, fixture.a);
    expect(counted(fixture)).toEqual({ list: 0, waiting: 0, review: 0 });
    expect(fixture.store.listAgentReviewPending().projects[0]?.candidateCount ?? 0).toBe(0);
  });

  it("stays in the list of what was decided, whatever became of its source", () => {
    const fixture = setup();
    const id = proposed(fixture, fixture.a);
    fixture.store.decideKnowledgeCandidate({ candidateId: id, decision: "reject" });
    voidSession(fixture, fixture.a);
    expect(statusOf(fixture, "rejected")).toEqual([id]);
  });
});

describe("the preview before the source is voided", () => {
  const foretold = ({ store }: Fixture, sessionId: string) => {
    const impact = store.getSessionVoidImpact(sessionId);
    if (impact.outcome !== "session_void_impact") throw new Error(impact.outcome);
    return impact.candidates;
  };

  it("counts the pending candidates that leave the lists with it, of that Session alone", () => {
    const fixture = setup();
    const { a, b, store } = fixture;
    const result = submit(fixture, [
      candidate(a, "One"),
      candidate(a, "Two"),
      candidate(a, "Three"),
      candidate(b, "Four"),
    ]);
    if (result.outcome !== "knowledge_candidates_submitted") throw new Error(result.outcome);
    store.decideKnowledgeCandidate({ candidateId: result.candidates[0]!.id, decision: "reject" });
    expect([foretold(fixture, a), foretold(fixture, b)]).toEqual([2, 1]);

    const before = counted(fixture);
    voidSession(fixture, a);
    expect(counted(fixture)).toEqual({
      list: before.list! - 2,
      waiting: before.waiting - 2,
      review: before.review - 2,
    });
    voidSession(fixture, a, false);
    expect(counted(fixture)).toEqual(before);
    expect(foretold(fixture, a)).toBe(2);
  });

  it("counts none that an import filed under another project than its Session", () => {
    const fixture = setup();
    proposed(fixture, fixture.a);
    const other = fixture.store.addProject("Meadow", join(fixture.root, "..", `${Date.now()}-meadow`));
    fixture.db.prepare("UPDATE knowledge_candidates SET project_id = ?").run(other.id);
    expect(foretold(fixture, fixture.a)).toBe(0);
  });
});
