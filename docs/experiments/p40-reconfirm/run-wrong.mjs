// 6. The rows of the brief's test table that random histories cannot see. Each is run right and wrong in one process.
//   node run-wrong.mjs
import { createHash } from "node:crypto";
import { join } from "node:path";
import { Upgraded, check, finish, proto, scratch } from "./proto.mjs";
let n = 0;
const computers = (names) => {
  const root = join(scratch, `wrong-${(n += 1)}`);
  const all = [...names].map((name) => new Upgraded(name, root));
  const id = all[0].project().knowledge();
  for (const one of all.slice(1)) one.import(all[0].export());
  return [id, ...all];
};
const both = (name, wrong, run) => {
  proto.wrong = null;
  const right = run();
  proto.wrong = wrong;
  const bad = run();
  proto.wrong = null;
  check(`${name}: right holds, "${wrong}" fails`, right === true && bad === false, `right ${right}, wrong ${bad}`);
};
both("review takes the convention mark, a confirmation does not bring it back", "mark stays", () => {
  const [id, one] = computers("A");
  one.tick();
  const set = one.store.setKnowledgeConvention({ projectRoot: one.root, knowledgeId: id, confirmed: true });
  if (!one.db.prepare("SELECT convention_confirmed_at AS at FROM knowledge WHERE id = ?").get(id).at) throw new Error(JSON.stringify(set));
  one.confirm(id);
  // Recorded late: the product's own step sees an older contradiction and leaves the mark; only the formula takes it.
  one.session("s", { contradictedKnowledgeIds: [id], completedAt: "2029-12-01T00:00:00.000Z" });
  one.confirm(id);
  return !one.db.prepare("SELECT convention_confirmed_at AS at FROM knowledge WHERE id = ?").get(id).at;
});
both("a seen Session is deleted for good; a computer that still has it takes the confirmation", "deletion rewrites seen", () => {
  const [id, a, c] = computers("AC");
  const s = a.session("s", { contradictedKnowledgeIds: [id] }).session.id;
  c.import(a.export());
  a.confirm(id);
  a.setVoid(s, true);
  a.delete(s);
  // Void travels with the Session row; the file no longer holds it, so C still counts the contradiction.
  c.import(a.export());
  return !c.row(id).review && !a.row(id).review;
});
both("one Session contradicted on two computers, each with its own row; one confirms", "seen holds row IDs", () => {
  const [id, a, b] = computers("AB");
  const s = a.session("s", {}).session.id;
  b.import(a.export());
  a.metadata(s, { contradictedKnowledgeIds: [id] });
  b.metadata(s, { contradictedKnowledgeIds: [id] });
  a.confirm(id);
  const [fromA, fromB] = [a.export(), b.export()];
  a.import(fromB);
  b.import(fromA);
  return !a.row(id).review && !b.row(id).review;
});
both("contradicted, void, confirmed, restored", "void still seen", () => {
  const [id, one] = computers("A");
  const s = one.session("s", { contradictedKnowledgeIds: [id] }).session.id;
  one.setVoid(s, true);
  one.confirm(id);
  one.setVoid(s, false);
  return Boolean(one.row(id).review);
});
both("two computers each confirm what they saw", "one confirmation covers all", () => {
  const [id, a, b] = computers("AB");
  for (const one of [a, b]) one.session(`s${one.name}`, { contradictedKnowledgeIds: [id] }), one.confirm(id);
  const [fromA, fromB] = [a.export(), b.export()];
  a.import(fromB);
  b.import(fromA);
  return !a.row(id).review && !b.row(id).review;
});
both("a file of before the column: its confirmation reads by time", "a missing column of a confirmation is empty", () => {
  const [id, a, b] = computers("AB");
  a.old = b.old = true;
  a.session("s", { contradictedKnowledgeIds: [id] });
  a.confirm(id);
  const file = a.export();
  if (proto.wrong) for (const row of file.tables.knowledge_feedback) if (row.kind === "manual_confirm") row.seen_json = "[]";
  b.old = false;
  b.import(file);
  return !b.row(id).review;
});
{
  const supplement = (idOf) => {
    const [id, a, b] = computers("AB");
    const at = "2029-06-01T00:00:00.000Z";
    for (const one of [a, b]) one.db.prepare("INSERT INTO knowledge_feedback (id, knowledge_id, project_id, session_id, kind, occurred_at) VALUES (?, ?, ?, NULL, 'manual_confirm', ?)").run(idOf(id, at), id, a.projectId, at);
    b.import(a.export());
    return b.confirmations(id).length;
  };
  const fixed = supplement((id, at) => createHash("sha256").update(`${id} ${at}`).digest("hex").slice(0, 32));
  const loose = supplement(() => crypto.randomUUID());
  check("an old confirmation supplemented on two computers is one row with an ID made of (rule, time), two with a random ID", fixed === 1 && loose === 2, `${fixed} ${loose}`);
}
finish();
