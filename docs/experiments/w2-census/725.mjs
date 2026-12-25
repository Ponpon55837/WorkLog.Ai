import { World, accept, done, note, symptom, tick } from "./lib.mjs";

const RELATED = "src/rule-0.ts";
const attention = (w, kind, view) => w.store.getAttention({ projectId: w.project.id, kind, ...(view ? { view } : {}) });
const counts = (w, kind) => [attention(w, kind).items.length, attention(w, kind, "suppressed").items.length];
const act = (w, kind, action = "hide") => {
  tick();
  const item = attention(w, kind).items[0];
  w.store.updateAttentionPreference({
    projectId: w.project.id,
    kind,
    sourceId: item.sourceId,
    sourceRevision: item.sourceRevision,
    expectedRevision: item.preference?.revision ?? 0,
    action,
  });
};
const HIDDEN = [0, 1];
const SHOWN = [1, 0];
function stale(action) {
  const w = new World();
  const k = w.record("k", { appliesTo: [RELATED] });
  w.session("touch", { changedFiles: [RELATED] });
  act(w, "knowledge", action);
  return { w, k };
}
const unrelated = (w, key = "unrelated") => w.session(key, { changedFiles: ["docs/other.md"] });
for (const action of ["hide", "snooze"]) {
  const { w } = stale(action);
  accept(1, `${action}: applies at once`, counts(w, "knowledge"), HIDDEN);
  unrelated(w);
  symptom(`${action}: an unrelated Session leaves it so`, counts(w, "knowledge"), HIDDEN);
}
{
  const { w } = stale();
  w.session("again", { changedFiles: [RELATED] });
  accept(2, "a Session that touches the scope brings it back", counts(w, "knowledge"), SHOWN);
}
{
  const { w, k } = stale();
  tick();
  w.store.updateKnowledge({ projectRoot: w.root, knowledgeId: k, body: "Another body." });
  accept(3, "a changed record brings it back", counts(w, "knowledge")[1], 0);
}
{
  const { w } = stale("snooze");
  tick(8 * 24 * 60 * 60 * 1000);
  accept(1, "a snooze ends when it is due", counts(w, "knowledge"), SHOWN);
}

/** Hide one item of `kind`, then store an unrelated Session. */
function other(kind, make) {
  const w = new World();
  make(w);
  const before = counts(w, kind);
  if (before[0] !== 1) {
    note(`${kind}: no single item to hide`, before);
    accept(5, `${kind}: one item to hide`, before[0], 1);
    return;
  }
  act(w, kind);
  unrelated(w);
  accept(5, `${kind}: an unrelated Session leaves it hidden`, counts(w, kind)[1], 1);
}
other("knowledge", (w) => {
  const k = w.record("doubted");
  w.session("against", { contradictedKnowledgeIds: [k] });
});
other("knowledge_page", (w) => {
  tick();
  w.store.requestKnowledgePageUpdate({ projectRoot: w.root, slug: "architecture" });
});
{
  // A page whose cited source was corrected, hidden, then a Session that shares nothing with it.
  const w = new World();
  const source = w.session("cited", { changedFiles: ["src/a.ts"] });
  const query = { projectRoot: w.root, slug: "architecture" };
  tick();
  w.store.requestKnowledgePageUpdate(query);
  tick();
  const { reviewToken } = w.store.getKnowledgePageContext(query);
  tick();
  const sections = [{ heading: "One", content: "Settled.", sourceSessionIds: [source] }];
  w.store.saveKnowledgePage({ ...query, idempotencyKey: "v1", sections, reviewToken });
  tick();
  w.store.requestKnowledgePageUpdate(query);
  act(w, "knowledge_page");
  accept(5, "knowledge_page, saved and requested again: hidden", counts(w, "knowledge_page"), HIDDEN);
  unrelated(w);
  accept(5, "knowledge_page, saved and requested again: an unrelated Session leaves it hidden", counts(w, "knowledge_page"), HIDDEN);
}
other("decision", (w) => w.session("d", { decisions: [{ text: "Paint the fence.", origin: "agent_autonomous" }] }));
other("outstanding", (w) => w.session("o", { nextSteps: ["Check the fictional gate."] }));
other("metadata", (w) => w.session("m", { verification: undefined }));
other("synthesis", (w) => {
  w.session("r", { completedAt: "2029-12-20T08:00:00.000Z" });
  w.store.createReportSynthesisRequest({ period: "day", date: "2029-12-20", timeZone: "UTC", projectId: w.project.id });
});
other("backfill", (w) => {
  w.session("r", { verification: undefined });
  tick();
  w.store.createMetadataBackfillRequest({ projectId: w.project.id });
});
done(725);
