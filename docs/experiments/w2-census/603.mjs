import { World, accept, copyOf, done, symptom, tick } from "./lib.mjs";

const w = new World();
const k = w.record("k", { appliesTo: ["src/fixture.ts"] });
const other = w.record("other");
const control = w.record("control");
tick();
w.store.updateKnowledge({ projectRoot: w.root, knowledgeId: control, confirm: true });
const a = w.session("a", { changedFiles: ["src/fixture.ts"] });
const see = (world = w) => {
  const item = world.knowledge(k);
  const doubted = world.knowledge(other);
  return {
    stale: item.possiblyStale?.sessionId ?? null,
    confirmed: item.evidence?.confirmed ?? 0,
    confirmedBy: item.lastConfirmedSessionId ?? null,
    contradicted: doubted.evidence?.contradicted ?? 0,
    review: doubted.review?.reason ?? null,
  };
};
const start = see();
const b = w.session("b", { appliedKnowledgeIds: [k], contradictedKnowledgeIds: [other] });
const reported = see();
w.void(b);
const voided = see();
symptom("voiding B gives the state before B back", voided, start);
accept(1, "the confirmation of B leaves the count and the last confirmation", [voided.confirmed, voided.confirmedBy], [0, null]);
accept(1, "possiblyStale points at A again", voided.stale, a);
accept(1, "an independent manual confirmation stays", w.knowledge(control).evidence?.confirmed, 1);
accept(2, "the contradiction of B leaves the count and the review", [voided.contradicted, voided.review], [0, null]);
accept(
  2,
  "the report rows stay for the audit",
  w.db.prepare("SELECT COUNT(*) AS n FROM knowledge_feedback WHERE session_id = ?").get(b).n,
  2,
);
const forAgent = w.store.searchKnowledgeForAgent({ projectRoot: w.root, limit: 50 });
const agentItem = forAgent.items?.find((item) => item.id === k);
accept(3, "the Agent search says what the list should say", [agentItem?.possiblyStale?.sessionId ?? null, agentItem?.evidence?.confirmed ?? 0], [a, 0]);
const copy = copyOf(w);
accept(3, "an imported copy reads as the void did", see(copy), start);
w.void(b, false);
accept(3, "restoring B counts its reports again", see(), reported);
const second = w.session("second", { appliedKnowledgeIds: [k] });
w.void(second);
accept(1, "with B still valid, voiding a later report falls back to B", see().confirmedBy, b);
done(603);
