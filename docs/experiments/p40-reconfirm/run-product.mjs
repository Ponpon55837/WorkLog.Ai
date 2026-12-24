// 1. The three histories of the brief, and the ones beside them, on the product as built. No prototype is loaded.
//   WL_ROOT=<checkout> node run-product.mjs
import { Computer, clock, iso, scratch } from "./world.mjs";
import { join } from "node:path";

let n = 0;
const start = () => {
  const one = new Computer("A", join(scratch, `work-${(n += 1)}`)).project();
  return [one, one.knowledge()];
};
const show = (name, one, id, said) => {
  const { at, session, review } = one.row(id);
  const kinds = one.reports(id).map((each) => each.kind).join(", ");
  console.log(`${name}\n    reports: ${kinds}\n    review: ${review ? "YES" : "no"}   shown: ${JSON.stringify(one.asks(id))}   last confirmed ${at ?? "-"} by ${session ? "a Session" : at ? "a person" : "-"}${said ? `\n    ${said}` : ""}`);
  one.close();
};
const warned = (result) => `answer to the Agent: ${result.outcome} ${JSON.stringify(result.knowledgeFeedback ?? result.warnings ?? null)}`;

{
  const [one, id] = start();
  const s = one.session("s1", { appliedKnowledgeIds: [id] }).session.id;
  const said = one.metadata(s, { contradictedKnowledgeIds: [id] });
  show("(a0) applied -> the same Session contradicts (nobody confirmed)", one, id, warned(said));
}
{
  const [one, id] = start();
  const s = one.session("s1", { appliedKnowledgeIds: [id] }).session.id;
  one.confirm(id);
  const said = one.metadata(s, { contradictedKnowledgeIds: [id] });
  show("(a) applied -> a person confirms -> the same Session contradicts", one, id, warned(said));
}
{
  const [one, id] = start();
  const s = one.session("s1", { appliedKnowledgeIds: [id] }).session.id;
  one.confirm(id);
  const said = one.metadata(s, { contradictedKnowledgeIds: [id], completedAtNow: true });
  show("(a') the same, and the Session's completion moves to now", one, id, warned(said));
}
{
  const [one, id] = start();
  const early = iso(clock.now);
  one.tick();
  one.confirm(id);
  const said = one.session("s1", { completedAt: early, contradictedKnowledgeIds: [id] });
  show("(b) a person confirms -> a Session that finished earlier is recorded, contradicted", one, id, warned(said));
}
{
  const [one, id] = start();
  const s = one.session("s1", { contradictedKnowledgeIds: [id] }).session.id;
  one.setVoid(s, true);
  const between = one.row(id).review;
  one.confirm(id);
  one.setVoid(s, false);
  show("(c) contradicted -> void -> a person confirms -> restore", one, id, `while void: review ${between ? "YES" : "no"}`);
}
{
  const [one, id] = start();
  const s = one.session("s1", { contradictedKnowledgeIds: [id] }).session.id;
  one.setVoid(s, true);
  show("(c0) contradicted -> void: the source no longer counts", one, id);
}
{
  // The page was read with one contradiction; a second is recorded; then the button is pressed.
  const [one, id] = start();
  one.session("s1", { contradictedKnowledgeIds: [id] });
  const page = one.row(id);
  one.session("s2", { contradictedKnowledgeIds: [id] });
  const moved = one.row(id).updated !== page.updated;
  one.confirm(id);
  show("(d) page read -> another contradiction -> the page's confirm button", one, id, `the row moved after the page was read: ${moved}; the write took no version`);
}
for (const older of [false, true]) {
  // An open Agent review, then a contradiction whose completion is later or earlier than the one shown.
  const [one, id] = start();
  const early = iso(clock.now);
  one.session("s1", { contradictedKnowledgeIds: [id] });
  one.tick();
  const { request } = one.store.requestAgentReview({ projectRoot: one.root, idempotencyKey: "r1" });
  one.store.getAgentReviewContext({ requestId: request.id });
  one.session("s2", { contradictedKnowledgeIds: [id], ...(older ? { completedAt: early } : {}) });
  one.tick();
  const said = one.store.submitAgentReviewVerdicts({ requestId: request.id, idempotencyKey: "v1", verdicts: [{ itemKind: "knowledge", itemId: id, verdict: "confirm", reason: "Fictional check." }] });
  show(`(e) Agent reads the review -> a contradiction finished ${older ? "EARLIER" : "later"} than the shown one -> verdict confirm`, one, id, `verdict: ${JSON.stringify(said.results ?? said)}`);
}
