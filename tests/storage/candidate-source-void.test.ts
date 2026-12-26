import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import type { KnowledgeCandidateInput } from "../../packages/core/src/index.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { asRead } from "../helpers/submit-as-read.js";

const stores: WorkIntelligenceStore[] = [];
const tempDirs: string[] = [];

afterEach(() => {
  for (const store of stores.splice(0)) store.close();
  for (const directory of tempDirs.splice(0)) rmSync(directory, { recursive: true, force: true });
});

function setup(file = false) {
  const root = mkdtempSync(join(tmpdir(), "work-intelligence-source-void-"));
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
    expect([written(fixture), statusOf(fixture, "proposed")]).toEqual([0, [id]]);
    voidSession(fixture, fixture.a, false);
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

  it("does not let an open Agent review accept while the source is void, and keeps the item open", () => {
    const fixture = setup();
    const id = proposed(fixture, fixture.a);
    const opened = fixture.store.requestAgentReview({ projectRoot: fixture.root, idempotencyKey: "review" });
    if (opened.outcome !== "agent_review_request") throw new Error(opened.outcome);
    const accept = (idempotencyKey: string) =>
      fixture.store.submitAgentReviewVerdicts(
        asRead(fixture.store, {
          requestId: opened.request.id,
          idempotencyKey,
          verdicts: [{ itemKind: "candidate", itemId: id, verdict: "accept", reason: "Fictional." }],
        }),
      );
    voidSession(fixture, fixture.a);
    expect(accept("while-void")).toMatchObject({
      results: [{ outcome: "knowledge_rejected", knowledgeOutcome: "rejected", knowledgeReason: "source_voided" }],
    });
    expect([written(fixture), statusOf(fixture, "proposed")]).toEqual([0, [id]]);
    voidSession(fixture, fixture.a, false);
    expect(accept("restored")).toMatchObject({ results: [{ outcome: "applied" }] });
    expect(written(fixture)).toBe(1);
  });
});
