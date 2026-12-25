import { World, accept, copyOf, done, note, symptom, tick } from "./lib.mjs";

const w = new World();
const see = (id, world = w) => {
  const item = world.knowledge(id);
  return { confirmed: item.evidence?.confirmed ?? 0, contradicted: item.evidence?.contradicted ?? 0, review: item.review !== undefined };
};
const report = (sessionId, more) => {
  tick();
  return w.store.updateSessionMetadata({ sessionId, projectRoot: w.root, ...more });
};
const DOUBTED = { confirmed: 0, contradicted: 1, review: true };
const CONFIRMED = { confirmed: 1, contradicted: 0, review: false };
const refusedOr = (answer, state, wanted) => (answer.outcome === "updated" ? state : wanted);

const k1 = w.record("k1");
const s1 = w.session("s1", { appliedKnowledgeIds: [k1] });
const first = report(s1, { contradictedKnowledgeIds: [k1] });
symptom("applied, then contradicted: the contradiction is what counts (or the call is refused)", refusedOr(first, see(k1), DOUBTED), DOUBTED);
note("receipt of the opposite report", first.knowledgeFeedback ?? first.outcome);
const k2 = w.record("k2");
const s2 = w.session("s2", { contradictedKnowledgeIds: [k2] });
const second = report(s2, { appliedKnowledgeIds: [k2] });
symptom("contradicted, then applied: the confirmation is what counts (or the call is refused)", refusedOr(second, see(k2), CONFIRMED), CONFIRMED);

const k3 = w.record("k3");
w.session("s3", { appliedKnowledgeIds: [k3] });
w.session("s4", { contradictedKnowledgeIds: [k3] });
accept(3, "two Sessions: both count and the later one asks for a review", see(k3), { confirmed: 1, contradicted: 1, review: true });
const before = w.db.prepare("SELECT COUNT(*) AS n FROM knowledge_feedback").get().n;
report(s1, { contradictedKnowledgeIds: [k1] });
accept(3, "a resend stores no more rows", w.db.prepare("SELECT COUNT(*) AS n FROM knowledge_feedback").get().n, before);
const copy = copyOf(w);
accept(3, "an imported copy reads the same", [see(k1, copy), see(k2, copy), see(k3, copy)], [see(k1), see(k2), see(k3)]);
const rows = w.db.prepare("SELECT kind, COUNT(*) AS n FROM knowledge_feedback WHERE session_id = ? GROUP BY kind").all(s1);
note("stored reports of the Session", rows);
done(623);
