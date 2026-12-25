import { World, accept, done, symptom, tick } from "./lib.mjs";

function run(from) {
  const w = new World();
  const a = w.session("a");
  const c = w.session("c", { verification: { status: "in_progress" } });
  tick();
  const [sessionId, relatedSessionId] = from === "c" ? [c, a] : [a, c];
  w.store.linkSessions({ sessionId, relatedSessionId, relation: "related", linked: true }, "web");
  const original = w.db.prepare("SELECT id FROM session_links").get().id;
  const finish = () => w.finalize("c", { parentSessionId: a });
  const finished = finish();
  const links = (id) => w.store.getSessionDetail(id).links;
  const listOf = (value) => (Array.isArray(value) ? value : value.items).map((link) => link.relation).sort();
  const state = () => ({
    exported: w.export().tables.session_links.filter((row) => !row.removed_at).length,
    c: listOf(links(c)),
    a: listOf(links(a)),
  });
  const result = state();
  finish();
  return { w, a, c, original, inPlace: finished.session.id === c, result, resent: state() };
}
const wanted = { exported: 1, c: ["continues"], a: ["continued_by"] };
const forward = run("c");
accept(1, "linked from C: one link, C continues A", forward.result, wanted);
const backward = run("a");
symptom("linked from A: one link, C continues A", backward.result, wanted);
accept(2, "a resend adds nothing", backward.resent, backward.result);
accept(2, "both were completed in place", [forward.inPlace, backward.inPlace], [true, true]);
{
  const { w, a, c } = forward;
  tick();
  w.store.linkSessions({ sessionId: c, relatedSessionId: a, relation: "related", linked: true }, "web");
  const live = w.export().tables.session_links.filter((row) => !row.removed_at);
  accept(3, "a person can turn it back to related", live.map((row) => row.relation), ["related"]);
  tick();
  w.store.linkSessions({ sessionId: c, relatedSessionId: a, relation: "related", linked: false }, "web");
  accept(3, "and remove it", w.export().tables.session_links.filter((row) => !row.removed_at).length, 0);
}
done(613);
