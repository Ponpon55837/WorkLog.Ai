// Directed cases on the prototype: what the formula does where the brief's text is silent or claims something.
// A line COUNTEREXAMPLE holds when the counterexample is still there.
//   node run-gaps.mjs
import { join } from "node:path";
import { Upgraded, check, clock, finish, iso, proto, scratch } from "./proto.mjs";

let n = 0;
const pair = (count = 1) => {
  const root = join(scratch, `gap-${(n += 1)}`);
  const one = new Upgraded("A", root).project();
  const id = one.knowledge();
  const others = Array.from({ length: count - 1 }, (_, i) => new Upgraded("BC"[i], root));
  for (const other of others) other.import(one.export());
  return [id, one, ...others];
};
const asks = (one, id) => Boolean(one.row(id).review);
const names = (one, id) => (one.row(id).review ? JSON.parse(one.row(id).review).sessionId : null);
const against = (id, more = {}) => ({ contradictedKnowledgeIds: [id], ...more });

console.log("--- the three histories of the brief, with the formula");
{
  const [id, one] = pair();
  const s = one.session("s", { appliedKnowledgeIds: [id] }).session.id;
  one.confirm(id);
  one.metadata(s, against(id));
  const asked = asks(one, id);
  one.confirm(id);
  check("(a) applied, confirmed, the same Session contradicts: asks, and a confirmation leaves", asked && !asks(one, id));
}
{
  const [id, one] = pair();
  const early = iso(clock.now);
  one.tick();
  one.confirm(id);
  one.session("s", against(id, { completedAt: early }));
  check("(b) confirmed, then an earlier Session is recorded: asks", asks(one, id));
}
{
  const [id, one] = pair();
  const s = one.session("s", against(id)).session.id;
  one.setVoid(s, true);
  one.confirm(id);
  one.setVoid(s, false);
  check("(c) void, confirmed, restored: asks", asks(one, id));
  one.confirm(id);
  one.setVoid(s, true);
  one.setVoid(s, false);
  check("(c') confirmed, void, restored: does not ask", !asks(one, id));
}

console.log("--- what was on the page is not what is recorded as seen");
{
  const [id, one] = pair();
  one.session("s1", against(id));
  const page = one.row(id);
  const s2 = one.session("s2", against(id)).session.id;
  const same = one.row(id).updated === page.updated;
  one.confirm(id);
  check(`COUNTEREXAMPLE web/MCP confirm: a contradiction recorded after the page was read is written into seen_json (row version unchanged: ${same})`, !asks(one, id) && one.confirmations(id)[0].seen.includes(s2));
}
{
  const [id, one] = pair();
  const early = iso(clock.now);
  one.session("s1", against(id));
  one.tick();
  const { request } = one.store.requestAgentReview({ projectRoot: one.root, idempotencyKey: "r" });
  one.store.getAgentReviewContext({ requestId: request.id });
  const s2 = one.session("s2", against(id, { completedAt: early })).session.id;
  one.tick();
  const { results } = one.store.submitAgentReviewVerdicts({ requestId: request.id, idempotencyKey: "v", verdicts: [{ itemKind: "knowledge", itemId: id, verdict: "confirm", reason: "Fictional check." }] });
  check("COUNTEREXAMPLE Agent review: the verdict passes the fingerprint and records an unseen, earlier contradiction as seen", results[0].outcome === "applied" && !asks(one, id) && one.confirmations(id)[0].seen.includes(s2));
}
{
  const [id, a, b] = pair(2);
  a.session("s1", against(id));
  const s2 = b.session("s2", against(id)).session.id;
  a.import(b.export()); // arrives between the page and the button
  a.confirm(id);
  b.import(a.export());
  check("COUNTEREXAMPLE ... and the false record travels: the computer that wrote the contradiction stops asking too", !asks(b, id) && b.confirmations(id)[0].seen.includes(s2));
}

{
  const [id, one] = pair();
  const s1 = one.session("s1", against(id)).session.id;
  const s2 = one.session("s2", against(id)).session.id;
  proto.shown = [s1];
  one.confirm(id);
  proto.shown = undefined;
  const left = names(one, id) === s2;
  one.confirm(id);
  check("FIX the write records only what the reader was given: still asks about the other, and the next confirmation leaves", left && !asks(one, id));
}

console.log("--- one Session speaks twice");
{
  const [id, one] = pair();
  const s = one.session("s", against(id)).session.id;
  one.confirm(id);
  const answer = one.metadata(s, against(id, { completedAtNow: true }));
  check(`LIMIT the same Session contradicts again after the confirmation: not asked (answer ${JSON.stringify(answer.knowledgeFeedback)})`, !asks(one, id));
}

console.log("--- a file of the new format whose confirmation lost the column");
for (const strategy of ["merge", "newer-wins"]) {
  const [id, a, b] = pair(2);
  a.session("s1", against(id));
  a.confirm(id);
  b.import(a.export());
  const file = a.export();
  for (const row of file.tables.knowledge_feedback) delete row.seen_json;
  const result = b.import(file, strategy);
  console.log(`    ${strategy}: conflicts ${JSON.stringify(result.conflicts?.length ?? result.conflictCount ?? result.preview?.conflicts?.length)}, seen kept ${b.confirmations(id)[0].seen !== null}, asks ${asks(b, id)}`);
}
for (const text of ["{not JSON", "{}", "[1]"]) {
  const [id, a, b] = pair(2);
  a.session("s1", against(id));
  a.confirm(id);
  const file = a.export();
  file.tables.knowledge_feedback.find((row) => row.kind === "manual_confirm").seen_json = text;
  let outcome = "imported";
  try {
    b.import(file);
  } catch (error) {
    outcome = `refused: ${error.name} ${error.message.slice(0, 80)}`;
  }
  console.log(`    seen_json ${text}: ${outcome}`);
}

console.log("--- the existing columns: histories 1 and 2 of the brief as they lie on computer A");
{
  const build = (first) => {
    const [id, a, b] = pair(2);
    const [s1, s2] = first ? [a.session("s1", against(id)), a.session("s2", against(id))] : [b.session("s1", against(id)), a.session("s2", against(id))];
    a.confirm(id);
    if (!first) a.import(b.export());
    const audits = a.db.prepare("SELECT f.kind, f.session_id AS s, k.sequence, json_extract(k.before_json, '$.review.sessionId') AS shown FROM knowledge_feedback f JOIN knowledge_audit k ON k.id = f.id WHERE f.knowledge_id = ? ORDER BY f.occurred_at").all(id);
    const label = new Map([[s1.session.id, "S1"], [s2.session.id, "S2"]]);
    return { asks: asks(a, id), audits: audits.map((x) => `${x.kind}${x.s ? ` ${label.get(x.s)}` : ""}: sequence ${x.sequence}`).join("; ") };
  };
  const [one, two] = [build(true), build(false)];
  console.log(`    1: ${one.audits}  asks ${one.asks}\n    2: ${two.audits}  asks ${two.asks}`);
  check("the two are NOT alike in every existing column: the exported audit step numbers differ", one.audits !== two.audits && !one.asks && two.asks);
}
{
  // The audit row of a confirmation has its ID, is exported, and nothing deletes it. Can it carry the list?
  const [id, a, b] = pair(2);
  const s1 = a.session("s1", against(id)).session.id;
  a.confirm(id);
  const [{ id: c }] = a.confirmations(id);
  a.db.prepare("UPDATE knowledge_audit SET after_json = json_set(after_json, '$.contradictionsSeen', json(?)) WHERE id = ?").run(JSON.stringify([s1]), c);
  b.import(a.export());
  const arrived = b.db.prepare("SELECT json_extract(after_json, '$.contradictionsSeen') AS seen FROM knowledge_audit WHERE id = ?").get(c)?.seen;
  check("a list in the confirmation's own audit row survives export and import: no new column is needed to carry it", arrived === JSON.stringify([s1]));
}
finish();
