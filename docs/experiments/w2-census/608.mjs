import { World, accept, done, expectOutcome, note, symptom, tick } from "./lib.mjs";

/** Knowledge an Agent archived in a review, then what `between` does to it, then the overturn from the list. */
function run(between, frozen = false) {
  const w = new World();
  const id = w.record("k", { appliesTo: ["src/hives/**"] });
  w.session("touch", { changedFiles: ["src/hives/one.ts"] });
  tick();
  const requestId = expectOutcome(
    w.store.requestAgentReview({ projectRoot: w.root, idempotencyKey: "review" }),
    "agent_review_request",
  ).request.id;
  tick();
  w.store.submitAgentReviewVerdicts({
    requestId,
    idempotencyKey: "verdict",
    verdicts: [{ itemKind: "knowledge", itemId: id, verdict: "archive", reason: "Fictional." }],
  });
  const set = (status) => w.store.updateKnowledge({ projectRoot: w.root, knowledgeId: id, status });
  between(w, id, (status) => (frozen ? set(status) : (tick(), set(status))));
  if (!frozen) tick();
  const listed = w.store.listAgentReviewedKnowledge({ projectRoot: w.root }).items.find((item) => item.knowledge?.id === id);
  // What the Web sends: the request and the revision its list shows (`useAgentReviewActions.ts`); main ignores both.
  const revision = listed?.knowledgeRevision ?? listed?.revision;
  const history = () => w.history(id).map((h) => h.action);
  const before = history();
  const answer = w.store.overturnAgentReview({
    projectRoot: w.root,
    itemKind: "knowledge",
    itemId: id,
    expectedRequestId: requestId,
    ...(revision === undefined ? {} : { expectedKnowledgeRevision: revision }),
  });
  return { listed, answer, before, after: history(), status: w.knowledge(id).status };
}
const again = (_w, _id, set) => {
  set("active");
  set("archived");
};
const control = run(() => undefined);
accept(1, "control: an archive that stands is restored", [control.answer.reviewedKnowledge?.action, control.status], ["restored", "active"]);
const person = run(again);
note("history before the overturn, newest first", person.before);
symptom("the person's later archive stays", person.status, "archived");
accept(2, "the overturn is taken and answers unchanged", [person.answer.outcome, person.answer.reviewedKnowledge?.action], ["agent_review_overturned", "unchanged"]);
accept(2, "no extra restore is recorded", person.after, person.before);
const instant = run(again, true);
accept(3, "the same in one millisecond", [instant.answer.reviewedKnowledge?.action, instant.status], ["unchanged", "archived"]);
done(608);
