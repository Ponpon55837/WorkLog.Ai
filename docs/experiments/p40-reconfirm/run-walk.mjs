// 3. Random histories through the product's own writes, export and import, against a truth that never reads
// `seen_json`: it keeps, per computer, the facts that computer has met, and for each confirmation the contradictions
// that computer had met and not void at that moment.
//   node run-walk.mjs <seed> <steps> [computers]          WRONG=<name> runs a wrong version
import { join } from "node:path";
import { Upgraded, clock, iso, proto, scratch } from "./proto.mjs";

const [seed = 1, steps = 1000, count = 2] = process.argv.slice(2).map(Number);
let state = seed >>> 0;
const random = (below) => {
  state = (state + 0x6d2b79f5) >>> 0;
  let t = Math.imul(state ^ (state >>> 15), state | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) % below;
};
const pick = (list) => list[random(list.length)];
const stats = { steps: 0, histories: 0, imports: 0, again: 0, stale: 0, oldFiles: 0, deleted: 0, withdrawn: 0, confirms: 0, legacy: 0, asked: 0, compared: 0, inputsApart: 0 };
const wrongs = [];

/** The truth. facts: Map key -> { type, k, s, at } ; a confirmation carries `met`, a withdrawal names one. */
const present = (one) => new Map(one.db.prepare("SELECT id, voided_at AS voided FROM sessions").all().map(({ id, voided }) => [id, !voided]));
function truth(one, k) {
  const alive = present(one);
  const facts = [...one.facts.values()].filter((fact) => fact.k === k && (!fact.s || alive.get(fact.s)));
  const gone = new Set(facts.filter(({ type }) => type === "withdraw").map(({ of }) => of));
  const no = new Map(facts.filter(({ type }) => type === "contradicted").map((fact) => [fact.s, fact.at]));
  const confirms = facts.filter((fact) => fact.type === "confirm" && !gone.has(fact.id));
  const uses = facts.filter((fact) => fact.type === "applied" && !no.has(fact.s));
  const open = [...no].filter(([s, at]) => !confirms.some((c) => (c.met ? c.met.has(s) : at <= c.at)) && !uses.some((use) => use.at >= at));
  open.sort(([s, at], [t, bt]) => (at === bt ? (s < t ? -1 : 1) : at > bt ? -1 : 1));
  const good = [...confirms, ...uses].map(({ at }) => at).sort().at(-1) ?? null;
  return { review: open[0]?.[0] ?? null, at: good };
}
const met = (one, k) => {
  const alive = present(one);
  return new Set([...one.facts.values()].filter((fact) => fact.type === "contradicted" && fact.k === k && alive.get(fact.s)).map(({ s }) => s));
};
const add = (one, key, fact) => {
  const was = one.facts.get(key);
  if (!was || fact.at < was.at) one.facts.set(key, fact);
};

function history(h) {
  const root = join(scratch, `walk-${h}`);
  const old = random(3) === 0;
  const all = "ABC".slice(0, count).split("").map((name, i) => new Upgraded(name, root, { old, skew: i === 1 && random(2) ? (random(2) ? 1 : -1) * 7_200_000 : 0 }));
  const [first] = all;
  first.project();
  const items = [first.knowledge("one"), first.knowledge("two")];
  for (const one of all) Object.assign(one, { facts: new Map(), log: [] });
  const base = first.export();
  for (const one of all.slice(1)) one.import(base);
  const files = [];
  const log = [];
  const compare = (one, word) => {
    for (const k of items) {
      const row = one.row(k);
      const want = truth(one, k);
      const has = row.review ? JSON.parse(row.review).sessionId : null;
      stats.compared += 1;
      if (want.review) stats.asked += 1;
      if (has !== want.review || row.at !== want.at) {
        wrongs.push({ h, step: log.length, one: one.name, word, has, want: want.review, at: [row.at, want.at] });
        return false;
      }
    }
    return true;
  };
  const save = (one) => {
    const file = { bundle: one.export(), facts: new Map(one.facts), old: one.old, from: one.name };
    files.push(file);
    return file;
  };
  const take = (one, file, strategy = pick(["newer-wins", "merge", "newer-wins"])) => {
    if (one.old && !file.old) return false; // The product refuses a file of a newer schema.
    one.import(file.bundle, strategy);
    const alive = present(one);
    for (const [key, fact] of file.facts) add(one, key, fact);
    for (const [key, fact] of one.facts) if (fact.s && !alive.has(fact.s)) one.facts.delete(key);
    stats.imports += 1;
    if (file.old) stats.oldFiles += 1;
    return true;
  };
  for (let i = 0; i < 25; i += 1) {
    stats.steps += 1;
    const one = pick(all);
    const k = pick(items);
    const sessions = [...present(one)];
    const live = sessions.filter(([, on]) => on).map(([id]) => id);
    let word = pick(["new", "new", "new", "more", "more", "confirm", "confirm", "confirm", "void", "void", "withdraw", "import", "import", "import", "import", "import", "again", "stale", "delete", "upgrade"]);
    const report = (s, kind, at) => add(one, `${kind} ${k} ${s}`, { type: kind, k, s, at });
    const field = (kind) => ({ [`${kind}KnowledgeIds`]: [k] });
    if (word === "new") {
      const kind = pick(["applied", "contradicted", "contradicted"]);
      const { session } = one.session(`s-${h}-${i}`, { ...field(kind), ...(random(3) === 0 ? { completedAt: iso(clock.now + one.skew - random(20) * 60_000) } : {}) });
      report(session.id, kind, session.completedAt);
    } else if (word === "more" && live.length) {
      const s = pick(live);
      const kind = pick(["applied", "contradicted", "contradicted"]);
      const now = random(3) === 0;
      const result = one.metadata(s, { ...field(kind), ...(now ? { completedAtNow: true } : {}) });
      if (result.outcome !== "updated") throw new Error(JSON.stringify(result).slice(0, 300));
      if (!one.facts.has(`${kind} ${k} ${s}`)) report(s, kind, one.db.prepare("SELECT completed_at AS at FROM sessions WHERE id = ?").get(s).at);
    } else if (word === "confirm") {
      const seen = met(one, k);
      one.confirm(k);
      const { id, at } = one.db.prepare("SELECT id, occurred_at AS at FROM knowledge_feedback WHERE kind = 'manual_confirm' ORDER BY rowid DESC LIMIT 1").get();
      one.facts.set(`confirm ${id}`, { type: "confirm", id, k, at, met: one.old ? undefined : seen });
      stats[one.old ? "legacy" : "confirms"] += 1;
      if (!one.old && one.row(k).review) wrongs.push({ h, word: "a confirmation did not leave review" });
    } else if (word === "void" && sessions.length) {
      const [s, on] = pick(sessions);
      one.setVoid(s, on);
    } else if (word === "withdraw") {
      const [last] = one.confirmations(k).filter(({ reversed }) => !reversed).slice(-1);
      if (last && one.withdraw(k, last.at)?.withdrawn) {
        one.facts.set(`withdraw ${last.id}`, { type: "withdraw", of: last.id, k, at: iso(clock.now) });
        stats.withdrawn += 1;
      }
    } else if (word === "import") {
      const from = pick(all.filter((other) => other !== one));
      take(one, save(from));
      word += ` ${from.name}`;
    } else if (word === "again" && files.length) {
      const file = files.at(-1);
      const to = pick(all);
      const how = pick(["newer-wins", "merge"]);
      if (take(to, file, how)) {
        const rows = JSON.stringify([to.db.prepare("SELECT * FROM knowledge_feedback ORDER BY id").all(), items.map((id) => to.row(id))]);
        proto.changed = 0;
        take(to, file, how);
        stats.again += 1;
        if (proto.changed || rows !== JSON.stringify([to.db.prepare("SELECT * FROM knowledge_feedback ORDER BY id").all(), items.map((id) => to.row(id))])) wrongs.push({ h, word: "the same file again wrote", how, changed: proto.changed, was: rows, is: JSON.stringify([to.db.prepare("SELECT * FROM knowledge_feedback ORDER BY id").all(), items.map((id) => to.row(id))]) });
        if (!compare(to, word)) break;
      }
    } else if (word === "stale" && files.length) {
      take(one, pick(files));
      stats.stale += 1;
    } else if (word === "delete" && sessions.length && random(2) === 0) {
      const [s, on] = pick(sessions);
      if (on) one.setVoid(s, true);
      one.delete(s);
      for (const [key, fact] of one.facts) if (fact.s === s) one.facts.delete(key);
      stats.deleted += 1;
    } else if (word === "upgrade" && one.old) one.old = false;
    log.push(`${one.name}:${word}`);
    if (!compare(one, word)) break;
  }
  // Everything to everybody until nothing moves, each computer in its own order: one answer.
  for (const one of all) one.old = false;
  for (let round = 0; round < 3; round += 1) for (const one of round % 2 ? all.toReversed() : all) for (const from of all) if (from !== one) take(one, save(from), "newer-wins");
  const answers = all.map((one) => JSON.stringify(items.map((id) => { const { at, session, review } = one.row(id); return { at, session, review }; })));
  // A deletion is of one computer: the others bring the Session back, so the answers agree all the same.
  // Which Sessions are void is the Session merge's own answer; where that ends apart, the reports cannot agree.
  const inputs = all.map((one) => JSON.stringify([[...present(one)].sort(), one.db.prepare("SELECT session_id, kind, occurred_at, reversed_at, seen_json FROM knowledge_feedback ORDER BY 1, 2, 3").all()]));
  if (new Set(inputs).size > 1) {
    stats.inputsApart += 1;
    if (process.env.APART) console.log(h, log.join(" "), "\n", inputs.map((each) => each.slice(0, 3000)).join("\n "));
  }
  else if (new Set(answers).size > 1) wrongs.push({ h, word: "the computers end apart", answers, log: log.join(" ") });
  for (const one of all) compare(one, "end"), one.close();
  stats.histories += 1;
}
while (stats.steps < steps) history(stats.histories);
console.log(JSON.stringify({ seed, count, wrong: proto.wrong, ...stats, wrongs: wrongs.length }));
for (const each of wrongs.slice(0, 3)) console.log("   ", JSON.stringify(each).slice(0, 500));
process.exitCode = wrongs.length ? 1 : 0;
