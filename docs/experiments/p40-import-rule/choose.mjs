// A person's choice for a listed row, in the same import: short histories, each run until no file writes anything.
import { history, lib, versions } from "./lab.mjs";
import { World } from "./truth.mjs";
import { PICKS, RULES } from "./rule.mjs";

const { seedRows, useClock } = history;
const idOf = (world, title) => world.machines[0].store.db.prepare("SELECT id FROM knowledge WHERE title = ?").get(title).id;
const body = (world, machine, id, text) => world.edit(machine, (store) => lib.expect(store.updateKnowledge({ projectRoot: world.root, knowledgeId: id, body: text }), "knowledge_updated"));
const status = (world, machine, id, value) => world.edit(machine, (store) => lib.expect(store.updateKnowledge({ projectRoot: world.root, knowledgeId: id, status: value }), "knowledge_updated"));
const only = (side, ...ids) => new Map(ids.map((id) => [`knowledge ${id}`, side]));

/** Every computer changed the same note; every file is from before any choice. */
function split(world) {
  const id = idOf(world, "note-1");
  for (const machine of world.machines) body(world, machine, id, `Text ${machine.name}.`);
  return { id, files: Object.fromEntries(world.machines.map((machine) => [machine.name, world.export(machine)])) };
}
/** N replaced O on both; A brought O back and archived N while B edited N (the hole of the last round). */
function replaced(world) {
  const [a, b] = world.machines;
  const old = idOf(world, "note-1");
  const { id } = world.edit(a, (store) => lib.knowledge({ store, root: world.root }, "replacement", { supersedesId: old }));
  for (const other of world.machines.slice(1)) world.import(other, world.export(a));
  status(world, a, id, "archived");
  status(world, a, old, "active");
  body(world, b, id, "Edited on B.");
  return { old, id };
}
const show = (world, ...ids) => ids.map((id) => world.machines.map((machine) => {
  const row = machine.store.db.prepare("SELECT body, status FROM knowledge WHERE id = ?").get(id);
  return `${machine.name}: ${row.status}, "${row.body}" ${JSON.stringify(versions.read(machine.store.db, "knowledge", id))}`;
}).join(" | "));

export const SCENES = {
  "both pick A's": { count: 2, run(world) {
    const [a, b] = world.machines;
    const { id, files } = split(world);
    world.import(a, files.B, only("local", id));
    world.import(b, files.A, only("file", id));
    return [id];
  } },
  "each picks the other's": { count: 2, again: true, run(world) {
    const [a, b] = world.machines;
    const { id, files } = split(world);
    world.import(a, files.B, only("file", id));
    world.import(b, files.A, only("file", id));
    return [id];
  } },
  "each keeps its own": { count: 2, again: true, run(world) {
    const [a, b] = world.machines;
    const { id, files } = split(world);
    world.import(a, files.B, only("local", id));
    world.import(b, files.A, only("local", id));
    return [id];
  } },
  "one of three picks for all": { count: 3, run(world) {
    const [a] = world.machines;
    const { id, files } = split(world);
    world.import(a, files.B, only("local", id));
    world.import(a, files.C, only("file", id));
    return [id];
  } },
  "all three pick, each another": { count: 3, again: true, run(world) {
    const { id, files } = split(world);
    world.machines.forEach((machine, at) => world.import(machine, files["ABC"[(at + 1) % 3]], only("file", id)));
    return [id];
  } },
  "picked, then each edits again": { count: 2, again: true, run(world) {
    const [a, b] = world.machines;
    const { id, files } = split(world);
    world.import(a, files.B, only("file", id));
    body(world, a, id, "A again.");
    body(world, b, id, "B again.");
    return [id];
  } },
  "picked and exchanged, then one edits": { count: 2, run(world) {
    const [a, b] = world.machines;
    const { id, files } = split(world);
    world.import(a, files.B, only("file", id));
    world.import(b, world.export(a));
    body(world, b, id, "B again.");
    return [id];
  } },
  "picked, then the same file again": { count: 2, run(world) {
    const [a] = world.machines;
    const { id, files } = split(world);
    const same = ["file", "local"].map((side) => {
      if (side === "local") for (const machine of world.machines) body(world, machine, id, `${machine.name} once more.`);
      const file = side === "file" ? files.B : world.export(world.machines[1]);
      world.import(a, file, only(side, id));
      const before = world.state();
      const listed = world.import(a, file, new Map()).size;
      return listed === 0 && world.state() === before && a.outcome.result.changed === false;
    });
    world.sameFile = same.every(Boolean);
    return [id];
  } },
  "O back, N edited: N from the file": { count: 2, run(world) {
    const { old, id } = replaced(world);
    world.import(world.machines[1], world.export(world.machines[0]), only("file", id));
    return [old, id];
  } },
  "O back, N edited: N kept": { count: 2, run(world) {
    const { old, id } = replaced(world);
    world.import(world.machines[1], world.export(world.machines[0]), only("local", id));
    return [old, id];
  } },
  "O back, N edited: O and N kept": { count: 2, run(world) {
    const { old, id } = replaced(world);
    world.import(world.machines[1], world.export(world.machines[0]), only("local", old, id));
    return [old, id];
  } },
  "O back, N edited: only O from the file": { count: 2, run(world) {
    const { old, id } = replaced(world);
    world.import(world.machines[1], world.export(world.machines[0]), only("file", old));
    return [old, id];
  } },
};

/** In `merge` a person also takes what is only newer in the file: nothing else would ever cross. */
const newerOnly = (listed) => new Map([...listed].filter(([, { why }]) => why === "newer in the file").map(([key]) => [key, "file"]));

export function runChoice({ scene, rule, strategy, wrong }) {
  useClock();
  const { count, run, again } = SCENES[scene];
  const world = new World(`choose-${scene.replace(/\W/g, "")}-${rule}-${strategy}-${wrong ? "wrong" : ""}`, count, { rule: RULES[rule], strategy, wrong });
  seedRows(world);
  world.share();
  const rows = run(world);
  if (strategy === "merge") world.options.pick = newerOnly;
  const explicit = world.chosen;
  const first = world.settle();
  const openAfter = [...new Set([...first.listed.values()].flatMap((each) => [...each.keys()]))].length;
  const middle = show(world, ...rows);
  let extra = 0;
  let second;
  // Whoever is asked again answers once, on one computer: what is here stays.
  if (openAfter > 0) {
    const [a, ...others] = world.machines;
    for (const other of others) {
      const answers = PICKS.local(world.preview(a, world.export(other)));
      extra += answers.size > 0 ? 1 : 0;
      world.import(a, world.export(other), answers);
    }
    second = world.settle();
  }
  const end = world.compare((second ?? first).listed);
  const last = [...new Set([...(second ?? first).listed.values()].flatMap((each) => [...each.keys()]))].length;
  const texts = rows.map((id) => new Set(world.machines.map(({ store }) => JSON.stringify(store.db.prepare("SELECT body, status FROM knowledge WHERE id = ?").get(id)))).size);
  const answer = {
    explicit, rounds: first.rounds, openAfter, extra, roundsAfter: second?.rounds, last, same: texts.every((n) => n === 1), middle, end: show(world, ...rows),
    silent: world.faults.filter(({ told }) => !told).length, later: world.faults.filter(({ told }) => told).length, first: world.faults[0], again: Boolean(again), sameFile: world.sameFile, split: end["other content, not listed"], twoActive: world.twoActive().reduce((n, each) => n + each, 0),
  };
  world.close();
  return answer;
}
