import { World, accept, done, symptom, tick } from "./lib.mjs";

const w = new World();
const OLD = "Prune the fictional trees in winter.";
const AUTO = "Water at dawn in the fictional orchard.";
const REJECTED = "Paint the fictional fence.";
const session = w.session("s", {
  decisions: [OLD, { text: AUTO, origin: "agent_autonomous" }, { text: REJECTED, origin: "agent_autonomous" }],
});
const list = (status = "all") => w.store.listSessionDecisions({ projectRoot: w.root, status }).items;
const of = (text) => list().find((item) => item.text === text);
const ids = [of(OLD).id, of(AUTO).id];
tick();
w.store.reviewSessionDecision({ decisionId: of(REJECTED).id, projectRoot: w.root, reviewStatus: "rejected" });
const rejected = of(REJECTED);
let writes = 0;
const rewrite = (decisions, key = `rewrite-${(writes += 1)}`) => {
  tick();
  return w.store.updateSessionWorkSummary({ sessionId: session, idempotencyKey: key, mode: "patch", workSummary: { decisions } });
};
const NEW = "Rotate the fictional crops.";
const correction = [
  { text: OLD, origin: "agent_autonomous" },
  { text: AUTO, origin: "user_requested" },
  { text: REJECTED, origin: "user_requested" },
  { text: NEW, origin: "agent_autonomous" },
];
rewrite(correction, "correct");
const status = (text) => [of(text).origin, of(text).reviewStatus];
symptom("a default-confirmed decision corrected to autonomous is pending", status(OLD), ["agent_autonomous", "pending"]);
accept(1, "ids stay through the correction", [of(OLD).id, of(AUTO).id], ids);
accept(2, "an unreviewed decision corrected to user requested is confirmed", status(AUTO), ["user_requested", "confirmed"]);
accept(2, "the pending list holds the corrected and the new one", list("pending").map((item) => item.text).sort(), [OLD, NEW].sort());
const review = w.store.requestAgentReview({ projectRoot: w.root, idempotencyKey: "review" });
const context = w.store.getAgentReviewContext({ requestId: review.request.id });
accept(2, "the next Agent review holds both", context.items.map((item) => item.decision?.id ?? item.id).sort(), [of(OLD).id, of(NEW).id].sort());
accept(3, "a verdict stays with its reviewer and time", [of(REJECTED).id, of(REJECTED).reviewStatus, of(REJECTED).reviewedAt], [rejected.id, "rejected", rejected.reviewedAt]);
const before = list();
rewrite(correction, "correct");
accept(3, "resending the same update changes nothing", list(), before);
rewrite([OLD, AUTO, REJECTED, NEW]);
accept(3, "leaving the origin out keeps it", [status(OLD), status(AUTO)], [["agent_autonomous", "pending"], ["user_requested", "confirmed"]]);
done(604);
