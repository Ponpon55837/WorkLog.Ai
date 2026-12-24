// The first recompute after an upgrade. Histories are made by the product as built (no prototype, no column); then the
// formula reads its rows with every confirmation NULL and is compared with the three columns the product stored.
//   node run-upgrade.mjs [seed] [histories]
import { join } from "node:path";
import { derive } from "./formula.mjs";
import { Computer, clock, iso, scratch } from "./world.mjs";

const valid = (db, id) => db.prepare(`SELECT f.id, f.session_id AS session, f.kind, f.occurred_at AS at, NULL AS seen FROM knowledge_feedback f LEFT JOIN sessions s ON s.id = f.session_id WHERE f.knowledge_id = ? AND f.reversed_at IS NULL AND (f.session_id IS NULL OR (s.id IS NOT NULL AND s.voided_at IS NULL))`).all(id);
const compare = (one, id) => {
  const now = one.row(id);
  const next = derive(valid(one.db, id));
  const who = (text) => (text ? JSON.parse(text).sessionId : null);
  const parts = [];
  if (!now.review && next.review) parts.push("enters review");
  if (now.review && !next.review) parts.push("leaves review");
  if (now.review && next.review && who(now.review) !== who(next.review)) parts.push("names another Session");
  if (now.at !== next.at || now.session !== next.session) parts.push("last confirmed changes");
  return parts.join(" + ") || "same";
};
let n = 0;
const start = () => {
  const one = new Computer("A", join(scratch, `up-${(n += 1)}`)).project();
  return [one, one.knowledge()];
};
const said = (name, one, id) => (console.log(`${name}: ${compare(one, id)}`), one.close());
{
  const [one, id] = start();
  const s = one.session("s", { appliedKnowledgeIds: [id] }).session.id;
  one.metadata(s, { contradictedKnowledgeIds: [id] });
  said("same Session applied, then contradicted, nobody confirmed", one, id);
}
{
  const [one, id] = start();
  const s = one.session("s", { appliedKnowledgeIds: [id] }).session.id;
  one.metadata(s, { contradictedKnowledgeIds: [id] });
  one.confirm(id);
  said("the same, then a person confirmed", one, id);
}
{
  const [one, id] = start();
  const s = one.session("s", { contradictedKnowledgeIds: [id] }).session.id;
  one.setVoid(s, true);
  said("contradicted, then the Session voided", one, id);
}
{
  const [one, id] = start();
  one.session("s", { contradictedKnowledgeIds: [id], completedAt: iso(clock.now + 3_600_000) });
  one.confirm(id);
  said("contradicted by a Session whose completion is ahead of this clock, then a person confirmed", one, id);
}
const [seed = 1, histories = 60] = process.argv.slice(2).map(Number);
let state = seed >>> 0;
const random = (below) => {
  state = (state + 0x6d2b79f5) >>> 0;
  let t = Math.imul(state ^ (state >>> 15), state | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) % below;
};
const pick = (list) => list[random(list.length)];
// plain: every Session reports once and finishes now; one computer; nothing voided. all: everything, two computers.
for (const kind of ["plain", "void", "both", "two computers"]) {
  const tally = {};
  for (let h = 0; h < histories; h += 1) {
    const root = join(scratch, `r-${kind}-${h}`);
    const all = [new Computer("A", root).project()];
    const id = all[0].knowledge();
    if (kind === "two computers") all.push(new Computer("B", root)), all[1].import(all[0].export());
    for (let i = 0; i < 10; i += 1) {
      const one = pick(all);
      const sessions = one.db.prepare("SELECT id, voided_at AS voided FROM sessions").all();
      const word = pick(["applied", "contradicted", "contradicted", "confirm", ...(kind === "void" ? ["void"] : []), ...(kind === "both" ? ["more"] : []), ...(kind === "two computers" ? ["import", "import"] : [])]);
      if (word === "applied" || word === "contradicted") one.session(`${h}-${i}`, { [`${word}KnowledgeIds`]: [id] });
      else if (word === "confirm") one.confirm(id);
      else if (word === "void" && sessions.length) { const each = pick(sessions); one.setVoid(each.id, !each.voided); }
      else if (word === "more" && sessions.length) one.metadata(pick(sessions).id, { [`${pick(["applied", "contradicted"])}KnowledgeIds`]: [id] });
      else if (word === "import") one.import(all.find((each) => each !== one).export());
    }
    for (const one of all) { const found = compare(one, id); tally[found] = (tally[found] ?? 0) + 1; one.close(); }
  }
  console.log(`${kind}, ${histories} histories: ${JSON.stringify(tally)}`);
}
