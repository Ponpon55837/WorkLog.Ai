// Formula one on the product: directed histories, then each wrong version, which must turn the scene named beside it red.
//   node run-settle-scenes.mjs
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import "./settle.mjs";

const { Upgraded, check, clock, finish, iso, scratch } = await import("../p40-reconfirm/proto.mjs");
const WRONG = process.env.WRONG;
let n = 0;
const computers = (names) => {
  const root = join(scratch, `scene-${(n += 1)}`);
  const all = [...names].map((name) => new Upgraded(name, root));
  const id = all[0].project().knowledge();
  for (const one of all.slice(1)) one.import(all[0].export());
  return [id, ...all];
};
const against = (id, more = {}) => ({ contradictedKnowledgeIds: [id], ...more });
const used = (id, more = {}) => ({ appliedKnowledgeIds: [id], ...more });
const asks = (id, ...all) => all.map((one) => (one.row(id).review ? "asks" : "quiet")).join(" ");
const swap = (a, b) => {
  const [fromA, fromB] = [a.export(), b.export()];
  a.import(fromB);
  b.import(fromA);
};
const lists = (one, id) => JSON.stringify(one.db.prepare("SELECT * FROM knowledge_feedback WHERE knowledge_id = ? ORDER BY id").all(id));

const SCENES = {
  "a Session of the other computer, finished later, never had the contradiction": () => {
    const [id, a, b] = computers("AB");
    a.session("s1", against(id));
    b.session("s2", used(id));
    swap(a, b);
    return [asks(id, a, b), "asks asks"];
  },
  "a Session on the computer that has it": () => {
    const [id, a, b] = computers("AB");
    a.session("s1", against(id));
    b.import(a.export());
    b.session("s2", used(id));
    const before = asks(id, b);
    a.import(b.export());
    return [`${before} | ${asks(id, a, b)}`, "quiet | quiet quiet"];
  },
  "... also when that Session finished before the contradicting one": () => {
    const [id, a] = computers("A");
    const early = iso(clock.now);
    a.session("s1", against(id));
    a.session("s2", used(id, { completedAt: early }));
    return [asks(id, a), "quiet"];
  },
  "used, then confirmed, then the use is void: the person had seen it too": () => {
    const [id, a, b] = computers("AB");
    a.session("s1", against(id));
    const s2 = a.session("s2", used(id)).session.id;
    a.confirm(id);
    a.setVoid(s2, true);
    b.import(a.export());
    return [asks(id, a, b), "quiet quiet"];
  },
  "the use is void, then restored": () => {
    const [id, a] = computers("A");
    a.session("s1", against(id));
    const s2 = a.session("s2", used(id)).session.id;
    const seen = [asks(id, a)];
    a.setVoid(s2, true);
    seen.push(asks(id, a));
    a.setVoid(s2, false);
    seen.push(asks(id, a));
    return [seen.join(", "), "quiet, asks, quiet"];
  },
  "one Session used it, then contradicts it; void and restored": () => {
    const [id, a] = computers("A");
    const s = a.session("s1", used(id)).session.id;
    a.metadata(s, against(id));
    const seen = [asks(id, a)];
    a.setVoid(s, true);
    seen.push(asks(id, a));
    a.setVoid(s, false);
    seen.push(asks(id, a));
    return [seen.join(", "), "asks, quiet, asks"];
  },
  "one Session contradicts it, then reports it used: its own report settles nothing": () => {
    const [id, a] = computers("A");
    const s = a.session("s1", against(id)).session.id;
    a.metadata(s, used(id));
    return [asks(id, a), "asks"];
  },
  "one Session reported used on two computers, one of which had the contradiction": () => {
    const [id, a, b] = computers("AB");
    const s = a.session("s1", {}).session.id;
    b.import(a.export());
    b.session("s2", against(id));
    a.metadata(s, used(id));
    b.metadata(s, used(id));
    swap(a, b);
    swap(a, b);
    return [asks(id, a, b), "quiet quiet"];
  },
  "a use from before the upgrade reads by time": () => {
    const [id, a, b] = computers("AB");
    a.old = b.old = true;
    a.session("s1", against(id));
    a.session("s2", used(id));
    const before = asks(id, a);
    b.old = false;
    b.import(a.export());
    return [`${before} | ${asks(id, b)}`, "quiet | quiet"];
  },
  "three computers, two orders, the same file again": () => {
    const run = (order) => {
      const [id, ...all] = computers("ABC");
      const [a, b, c] = all;
      a.session("s1", against(id));
      b.import(a.export());
      b.session("s2", used(id));
      c.session("s3", against(id));
      const files = [a, b, c].map((one) => one.export());
      for (const at of order) for (const one of all) if (one !== all[at]) one.import(files[at]);
      const past = lists(c, id);
      c.import(files[order[2]]);
      return `${asks(id, ...all)}, again ${past === lists(c, id) ? "nothing" : "a write"}, open ${JSON.parse(a.row(id).review)?.sessionId === a.db.prepare("SELECT id FROM sessions WHERE title = 'Session s3'").get().id ? "s3" : "other"}`;
    };
    return [`${run([0, 1, 2])} | ${run([2, 1, 0])}`, "asks asks asks, again nothing, open s3 | asks asks asks, again nothing, open s3"];
  },
};
for (const [name, run] of Object.entries(SCENES)) {
  const [saw, wanted] = run();
  check(name, saw === wanted, `saw ${saw}, wanted ${wanted}`);
}

const CAUGHT = {
  "uses compare times": "a Session of the other computer, finished later, never had the contradiction",
  "a use settles nothing": "a Session on the computer that has it",
  "only the unsettled are recorded": "used, then confirmed, then the use is void: the person had seen it too",
  "the first list stays": "one Session reported used on two computers, one of which had the contradiction",
  "a Session's own use settles": "one Session contradicts it, then reports it used: its own report settles nothing",
  "NULL is the empty set": "a use from before the upgrade reads by time",
};
if (!WRONG) {
  // What a Session is shown of the contradictions, and what happens to one that arrives after it read the rule.
  const [id, a, b] = computers("AB");
  a.session("s1", against(id));
  a.session("s2", against(id));
  const shown = JSON.stringify(a.store.getContext(a.root));
  const known = a.db.prepare("SELECT id FROM sessions WHERE title IN ('Session s1', 'Session s2')").all().filter((row) => new RegExp(`review[^}]*${row.id}`).test(shown)).length;
  const item = a.store.searchKnowledge({ projectRoot: a.root, status: "active", limit: 10 }).items[0];
  console.log(`    two contradictions; the context says needsReview ${shown.includes('"needsReview":true')} and names ${known}; the Knowledge list names ${item.review?.sessionId ? 1 : 0}`);
  check("a reader is not given which contradictions there are", known === 0);
  const [id2, c, d] = computers("AB");
  d.session("s1", against(id2));
  const read = JSON.stringify(c.store.getContext(c.root)).includes('"needsReview":true');
  c.import(d.export()); // arrives while the Session works
  c.session("s2", used(id2));
  d.import(c.export());
  check("COUNTEREXAMPLE a contradiction that arrives after the Session read the rule is settled by its report, on both computers", !read && asks(id2, c, d) === "quiet quiet", asks(id2, c, d));
  b.close();
  console.log("--- wrong versions");
  for (const [wrong, scene] of Object.entries(CAUGHT)) {
    const { stdout } = spawnSync(process.execPath, [fileURLToPath(import.meta.url)], { env: { ...process.env, WRONG: wrong }, encoding: "utf8" });
    check(`caught: ${wrong}, by "${scene}"`, stdout.includes(`BAD ${scene}\n`), stdout.slice(0, 400));
  }
}
finish();
