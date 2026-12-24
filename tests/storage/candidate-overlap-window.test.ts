import { afterEach, describe, expect, it, vi } from "vitest";
import { findKnowledgeCandidateOverlaps } from "../../packages/storage/src/knowledge-candidate-overlap.js";
import { copyRows, fixture, seedKnowledge } from "../helpers/repro-fixture.js";

const COMPLETE = { state: "complete" };

// The seed adds one template record next to `total`, so 1,000 seeds 1,001 Knowledge.
function submitDuplicateOfOldest(knowledgeCount: number) {
  const f = fixture();
  const { owner, oldest } = seedKnowledge(f, knowledgeCount - 1, true);
  const request = f.store.requestKnowledgeCandidates(owner.root);
  if (request.outcome !== "knowledge_candidate_request") throw new Error("No candidate request.");
  const input = {
    requestId: request.request.id,
    candidates: [
      {
        sourceSessionId: request.request.sourceSessionIds![0]!,
        kind: oldest.kind as never,
        title: oldest.title,
        body: oldest.body,
        rationale: "Duplicate probe.",
      },
    ],
  };
  const submitted = f.store.submitKnowledgeCandidates(input);
  if (submitted.outcome !== "knowledge_candidates_submitted") throw new Error("Candidates were not accepted.");
  return { f, owner, oldest, input, submitted };
}

const probeScope = (projectId: string) => ({
  projectId,
  requestId: "probe",
  createdAtOrBefore: "9999-12-31T00:00:00.000Z",
});

afterEach(() => vi.restoreAllMocks());

describe("candidate overlap over every record in scope (#659)", () => {
  it.each([1_000, 1_001])("finds the oldest duplicate among %i Knowledge on submit, replay and review", (count) => {
    const { f, owner, oldest, input, submitted } = submitDuplicateOfOldest(count);
    expect(submitted.candidates[0]?.overlaps?.map((overlap) => overlap.id)).toContain(oldest.id);
    expect(submitted.completeness).toEqual(COMPLETE);

    const replayed = f.store.submitKnowledgeCandidates(input);
    if (replayed.outcome !== "knowledge_candidates_submitted") throw new Error("The replay was not accepted.");
    expect(replayed.duplicate).toBe(true);
    expect(replayed.completeness).toEqual(COMPLETE);

    const review = f.store.requestAgentReview({ projectRoot: owner.root, idempotencyKey: "overlap-review" });
    if (review.outcome !== "agent_review_request") throw new Error(`No review request: ${review.outcome}`);
    const context = f.store.getAgentReviewContext({ requestId: review.request.id });
    if (context.outcome !== "agent_review_context") throw new Error(`No review context: ${context.outcome}`);
    const candidate = context.items.find((item) => item.itemKind === "candidate");
    expect(candidate?.overlaps.map((overlap) => overlap.id)).toContain(oldest.id);
    expect(context.completeness).not.toHaveProperty("unresumable");
  });

  it("leaves out the Knowledge the request's own candidate became", () => {
    const { f, owner, oldest, input } = submitDuplicateOfOldest(2);
    f.db
      .prepare("UPDATE knowledge_candidates SET knowledge_id = ? WHERE request_id = ?")
      .run(oldest.id, input.requestId);
    const idsFor = (requestId: string) =>
      findKnowledgeCandidateOverlaps(f.db, { ...probeScope(owner.id), requestId }, [oldest])[0]!.map(({ id }) => id);
    expect(idsFor("another-request")).toContain(oldest.id);
    expect(idsFor(input.requestId)).not.toContain(oldest.id);
  });

  it("finds the oldest duplicate among 1,001 candidates", () => {
    const { f, owner, oldest } = submitDuplicateOfOldest(2);
    const template = f.db.prepare("SELECT * FROM knowledge_candidates LIMIT 1").get() as Record<string, unknown>;
    const add = copyRows(f.db, "knowledge_candidates", template);
    f.db.exec("BEGIN");
    for (let index = 0; index < 1_000; index += 1) {
      add({
        id: `rc-${index}`,
        title: `Unrelated ${index}`,
        body: `Nothing shared ${index}.`,
        created_at: new Date(Date.UTC(2027, 0, 1) + index * 1000).toISOString(),
      });
    }
    f.db.exec("COMMIT");
    f.db.exec("DELETE FROM knowledge");
    const [overlaps] = findKnowledgeCandidateOverlaps(f.db, probeScope(owner.id), [oldest]);
    expect(overlaps!.map((overlap) => overlap.id)).toEqual([template.id]);
  });

  it("keeps the three best matches, by score and then by id, whatever order the rows are read in", () => {
    const f = fixture();
    const { owner, oldest } = seedKnowledge(f, 1, true);
    const template = f.db.prepare("SELECT * FROM knowledge WHERE id = ?").get(oldest.id) as Record<string, unknown>;
    const add = copyRows(f.db, "knowledge", template);
    // One weaker match read before and after the equal ones.
    for (const [id, title] of [
      ["m-weak", "Widget registry note"],
      ["m-d", oldest.title],
      ["m-b", oldest.title],
      ["m-c", oldest.title],
      ["m-a", oldest.title],
    ] as const)
      add({ id, idempotency_key: id, title });
    const [overlaps] = findKnowledgeCandidateOverlaps(f.db, probeScope(owner.id), [oldest]);
    expect(overlaps!.map((overlap) => overlap.id)).toEqual(["m-a", "m-b", "m-c"]);
  });

  it("walks the records in scope without collecting them into an array", () => {
    const f = fixture();
    const { owner, oldest } = seedKnowledge(f, 30, true);
    const prepare = f.db.prepare.bind(f.db);
    let walked = 0;
    vi.spyOn(f.db, "prepare").mockImplementation((sql) => {
      const statement = prepare(sql);
      statement.all = () => {
        throw new Error(`The comparison collected rows: ${sql}`);
      };
      const iterate = statement.iterate.bind(statement);
      statement.iterate = ((...parameters: never[]) => {
        walked += 1;
        return iterate(...parameters);
      }) as typeof statement.iterate;
      return statement;
    });
    const [overlaps] = findKnowledgeCandidateOverlaps(f.db, probeScope(owner.id), [oldest]);
    expect(overlaps!.map((overlap) => overlap.id)).toContain(oldest.id);
    expect(walked).toBe(2);
  });
});
