import { World, accept, done, note, symptom, tick } from "./lib.mjs";

const w = new World();
const text = (pr, tail = "再驗證上線流程") => `等 GitHub PR #${pr} 合併後${tail}`;
const list = (status) => w.store.listOutstandingItems({ projectId: w.project.id, status, pageSize: 50 }).items;
const pending = () => list("pending");
const closed = () => [...list("completed"), ...list("not_needed")];
const rewrite = (sessionId, key, nextSteps) => {
  tick();
  return w.store.updateSessionWorkSummary({ sessionId, idempotencyKey: key, mode: "patch", workSummary: { nextSteps } });
};
const source = w.session("source", { nextSteps: [text(123)] });
const old = pending()[0].id;
const receipt = rewrite(source, "swap", [text(124)]);
symptom("#124 is another item than #123", pending().map((item) => [item.text, item.id === old]), [[text(124), false]]);
note("receipt", receipt.outstandingItems);
accept(1, "the receipt does not say reworded", JSON.stringify(receipt.outstandingItems ?? {}).includes(old), false);
accept(1, "the old item is kept, closed", closed().map((item) => item.text), [text(123)]);
const later = w.session("later");
tick();
w.store.resolveOutstandingItems({ sessionId: later, resolvedOutstandingItemIds: [old] });
accept(2, "closing the id of #123 leaves #124 pending", pending().map((item) => item.text), [text(124)]);
const current = pending()[0]?.id;
if (current) w.store.resolveOutstandingItems({ sessionId: later, resolvedOutstandingItemIds: [current] });
accept(2, "#124 closes by its own id", current !== undefined && current !== old && pending().length === 0, true);

const control = w.session("control", { nextSteps: [text(223)] });
const controlId = pending()[0].id;
rewrite(control, "words", [text(223, "，確認上線流程")]);
accept(3, "the same PR in other words keeps its id", pending().map((item) => item.id), [controlId]);
done(607);
