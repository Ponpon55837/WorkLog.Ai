// Replaced and replacing items: short random histories of one chain on both computers, then one press for all.
//   node run-chains.mjs [seeds=60] [from=1]
import { bulk, inQuestion, lib, questionsOf } from "./bulk.mjs";
import * as lab from "./bulk.mjs";
import { fork, settled } from "./apart.mjs";
import { clock, fileOf, on, pair, random } from "./use.mjs";

const { check, finish } = lib;
const given = (name, otherwise) => Number(process.argv.slice(2).find((each) => each.startsWith(`${name}=`))?.split("=")[1] ?? otherwise);
const [seeds, from] = [given("seeds", 60), given("from", 1)];
const MOMENT = Date.UTC(2031, 0, 1);
const run = (how) => (machine, file, choices) => ((clock.now = MOMENT), on(machine), lab[how](machine, file, choices));
const [apply, preview] = [run("apply"), run("preview")];
const NONE = "no version left";
const none = (listed) => [...listed].filter(([, { why }]) => why === NONE).map(([key]) => key);
const active = (machine, ids) => ids.filter((id) => machine.store.db.prepare("SELECT 1 FROM knowledge WHERE id = ? AND status = 'active'").get(id));

const sum = { asking: 0, questions: 0, joined: 0, heldAfter: 0, opened: 0, openedUntold: 0, order: 0, spread: 0, open: 0, back: 0, apart: 0, halves: 0, halfOpen: 0 };
const first = {};
const [empty] = [pair({ sessions: 2 })];
for (let seed = from; seed < from + seeds; seed += 1) {
  const r = random(seed * 31 + 5);
  const [a, b] = empty.map((machine) => fork(machine));
  const said = [];
  const ids = [];
  on(a);
  for (let n = 0; n < 3; n += 1) ids.push(lib.knowledge(a, `s${seed}-${n}`, n > 0 ? { supersedesId: ids[n - 1] } : {}).id);
  apply(b, fileOf(a));
  for (const machine of [a, b]) {
    on(machine);
    for (let n = 1 + Math.trunc(r() * 4); n > 0; n -= 1) {
      const at = Math.trunc(r() * 3);
      const what = r() < 0.75 ? (r() < 0.5 ? "active" : "archived") : "text";
      machine.store.updateKnowledge({ projectRoot: machine.root, knowledgeId: ids[at], ...(what === "text" ? { body: `${machine.name} ${n}.` } : { status: what }) });
      said.push(`${machine.name}:${at}${what}`);
    }
  }
  const file = fileOf(a);
  const { listed } = preview(b, file);
  const keys = inQuestion(listed);
  if (keys.length > 0) {
    sum.asking += 1;
    const questions = questionsOf(b.store.db, file, keys);
    sum.questions += questions.length;
    if (questions.some((each) => each.length > 1)) sum.joined += 1;
    const note = (what) => ((sum[what] += 1), (first[what] ??= said.join(" ")));
    for (const side of ["file", "local"]) {
      const all = bulk(keys, side);
      const seen = preview(b, file, all).listed;
      const once = fork(b);
      const done = apply(once, file, all).listed;
      if (none(done).some((key) => none(listed).includes(key) === false)) note("opened");
      if (JSON.stringify(none(done).sort()) !== JSON.stringify(none(seen).sort())) note("openedUntold");
      if ([...done.values()].some(({ why }) => why === "held by an active replacement")) note("heldAfter");
      if (inQuestion(done).length > 0) note("open");
      // One row at a time, each in an import of its own, in any order.
      const spread = fork(b);
      for (const key of [...keys].sort(() => r() - 0.5)) apply(spread, file, new Map([[key, side]]));
      if (settled(spread.store.db) !== settled(once.store.db)) note("spread");
      const other = fork(a);
      if (inQuestion(apply(other, fileOf(once)).listed).length > 0) note("back");
      if (active(once, ids).join() !== active(other, ids).join()) note("apart");
      for (const machine of [once, spread, other]) machine.store.close();
    }
  }
  for (const machine of [a, b]) machine.store.close();
}
console.log(`${seeds} chains of three; ${sum.asking} with something in question, ${sum.questions} questions, ${sum.joined} chains with a question of more than one row`);
console.log(`after one press: a row listed as held ${sum.heldAfter} (first: ${first.heldAfter}); "${NONE}" opened by the press ${sum.opened} (first: ${first.opened})`);
check("what the press opens is in the preview made with the answers", sum.openedUntold === 0, first.openedUntold);
check("the same row by row, each in its own import, in any order", sum.spread === 0, `${sum.spread}, first: ${first.spread}`);
check("nothing of S is left open", sum.open === 0, `${sum.open}, first: ${first.open}`);
check("the other computer is asked nothing", sum.back === 0, `${sum.back}, first: ${first.back}`);
check("both show the same items", sum.apart === 0, `${sum.apart}, first: ${first.apart}`);
finish();
