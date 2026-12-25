import { World, accept, done, expectOutcome, symptom, tick } from "./lib.mjs";

function setup() {
  const w = new World();
  const [a, b] = ["a", "b"].map((key) =>
    w.session(key, {
      handoffContent: `# Handoff\n## Gotcha\nFictional failure ${key} and its fix.`,
      decisions: [`Decided ${key}.`],
    }),
  );
  tick();
  const requestId = expectOutcome(w.store.requestKnowledgeCandidates(w.root), "knowledge_candidate_request").request.id;
  const candidate = (sourceSessionId, title) => ({
    sourceSessionId,
    kind: "gotcha",
    title,
    body: `${title} body.`,
    rationale: "Reusable.",
  });
  const submit = (candidates) => {
    tick();
    return w.store.submitKnowledgeCandidates({ requestId, candidates });
  };
  const listed = (status) => w.store.listKnowledgeCandidates({ projectRoot: w.root, status }).items;
  return { w, a, b, candidate, submit, listed };
}

{
  const { w, a, b, candidate, submit } = setup();
  w.void(a);
  const result = submit([candidate(a, "Frost"), candidate(b, "Mould")]);
  symptom("before submission: no candidate of the voided source is stored", result.candidates?.map((c) => c.title), ["Mould"]);
  accept(1, "the answer names the one it left out", result.skippedCandidates?.map((s) => [s.candidateIndex, s.sourceSessionId]), [[0, a]]);
}
{
  const { w, a, b, candidate, submit, listed } = setup();
  const [frost, mould] = submit([candidate(a, "Frost"), candidate(b, "Mould")]).candidates;
  w.void(a);
  tick();
  const refused = w.store.decideKnowledgeCandidate({ candidateId: frost.id, decision: "accept" });
  symptom("by hand: accepting it writes no active Knowledge", w.activeIds().length, 0);
  accept(2, "the candidate stays proposed", listed("proposed").map((c) => c.id).includes(frost.id), true);
  accept(2, "the answer gives a reason", typeof refused.reason, "string");
  w.store.decideKnowledgeCandidate({ candidateId: mould.id, decision: "accept" });
  accept(3, "a live source is accepted", w.activeIds().length, 1);
  w.void(a, false);
  tick();
  w.store.decideKnowledgeCandidate({ candidateId: frost.id, decision: "accept" });
  w.store.decideKnowledgeCandidate({ candidateId: frost.id, decision: "accept" });
  accept(3, "after a restore it is accepted once", w.activeIds().length, 2);
}
{
  const { w, a, b, candidate, submit, listed } = setup();
  const [frost, mould] = submit([candidate(a, "Frost"), candidate(b, "Mould")]).candidates;
  tick();
  const review = w.store.requestAgentReview({ projectRoot: w.root, idempotencyKey: "review" }).request.id;
  w.void(a);
  const verdicts = [frost, mould].map(({ id }) => ({ itemKind: "candidate", itemId: id, verdict: "accept", reason: "Fictional." }));
  tick();
  const result = w.store.submitAgentReviewVerdicts({ requestId: review, idempotencyKey: "verdicts", verdicts });
  symptom(
    "Agent review: only the live source's candidate becomes Knowledge",
    w.store.searchKnowledge({ projectRoot: w.root, status: "active" }).items.map((item) => item.title),
    ["Mould"],
  );
  accept(2, "the candidate is not marked accepted", listed("accepted").map((c) => c.id), [mould.id]);
  accept(2, "the verdict says it was not applied", result.results?.find((r) => r.itemId === frost.id)?.outcome === "applied", false);
}
done(605);
