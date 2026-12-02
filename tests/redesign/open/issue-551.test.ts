// Reproduction of #551, written only against calls that exist on the base ref (3028c80a); it states what the fix promises.
import { describe, expect, it } from "vitest";
import { fixture, partialOf, seedKnowledge } from "../../helpers/repro-fixture.js";

describe("#551", () => {
  it("#551: the candidate overlap check finds the oldest duplicate or says it is partial", () => {
    const f = fixture();
    const { owner, oldest } = seedKnowledge(f, 1001, true);
    const request = f.store.requestKnowledgeCandidates(owner.root);
    if (request.outcome !== "knowledge_candidate_request") throw new Error("No candidate request.");
    const submitted = f.store.submitKnowledgeCandidates({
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
    });
    if (submitted.outcome !== "knowledge_candidates_submitted") throw new Error("Candidates were not accepted.");
    const overlaps = submitted.candidates[0]?.overlaps ?? [];
    expect(
      overlaps.some((overlap) => overlap.id === oldest.id) ||
        partialOf(submitted.candidates[0]) ||
        partialOf(submitted),
    ).toBe(true);
  });
});
