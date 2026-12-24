// The histories of the last round (`../p40-version-vector`: six directed ones, random ones, and those around an upgrade)
// under this round's rule and truth.
import { cases, content, history, lib, versions } from "./lab.mjs";
import { walkedOf } from "./chains.mjs";
import { World } from "./truth.mjs";
import { RULES } from "./rule.mjs";

const { FOLLOWED, OPERATIONS, random, seedRows, useClock } = history;
const optionsOf = ({ rule = "told", strategy, off, wrong }) => ({ rule: RULES[rule], strategy, off, wrong });
let made = 0;
const nameOf = (job) => `${job.kind}-${(made += 1)}`;
const flat = ({ faults, walked, ...report }) => ({
  ...report,
  first: faults.find(({ told }) => !told) ?? faults[0],
  walked: walkedOf(walked),
});

const noteOf = (world, title) => world.machines[0].store.db.prepare("SELECT id FROM knowledge WHERE title = ?").get(title).id;
const set = (world, machine, knowledgeId, fields) => world.edit(machine, (store) => lib.expect(store.updateKnowledge({ projectRoot: world.root, knowledgeId, ...fields }), "knowledge_updated"));
const replace = (world, extra = {}) => {
  const old = noteOf(world, "note-1");
  const { id } = world.edit(world.machines[0], (store) => lib.knowledge({ store, root: world.root }, "replacement", { supersedesId: old, ...extra }));
  return { old, id };
};
const giveAll = (world) => world.machines.slice(1).forEach((other) => world.import(other, world.export(world.machines[0])));
export const OWN = {
  /** No row diverges: both are archived, then A brings the old one back and B its replacement. */
  bothBroughtBack(world) {
    const [a, b] = world.machines;
    const { old, id } = replace(world);
    set(world, a, id, { status: "archived" });
    giveAll(world);
    set(world, a, old, { status: "active" });
    set(world, b, id, { status: "active" });
    const file = world.export(a);
    world.import(a, world.export(b));
    world.import(b, file);
  },
  /**
   * One blocked row makes the next one: B knows that N's confirmation was withdrawn, so N of the file is not taken and
   * stays active here, and only then is O of the file behind an active row. The withdrawal is written by hand: through
   * the product it also changes N on B, and N would diverge.
   */
  blockedInTurn(world) {
    const [a, ...others] = world.machines;
    const { old, id } = replace(world);
    set(world, a, id, { confirm: true });
    giveAll(world);
    set(world, a, id, { status: "archived" });
    set(world, a, old, { status: "active" });
    for (const { store } of others) store.db.prepare("UPDATE knowledge_feedback SET reversed_at = ? WHERE knowledge_id = ? AND kind = 'manual_confirm'").run(new Date().toISOString(), id);
    giveAll(world);
  },
};
/** The product alone, by its times: a row of each table that only has a later write time in the file. */
function timeOnly() {
  const world = new World(nameOf({ kind: "time" }), 2, {});
  seedRows(world);
  world.share();
  const [a, b] = world.machines;
  const times = { sessions: "content_updated_at", session_decisions: "reviewed_at" };
  const ids = content.TABLES.map((table) => {
    const { id } = a.store.db.prepare(`SELECT id FROM ${table} ORDER BY id LIMIT 1`).get();
    for (const { store } of table === "session_decisions" ? [a, b] : []) store.db.prepare("UPDATE session_decisions SET review_status = 'rejected', reviewed_by = 'user', reviewed_at = '2031-01-01T00:00:00.000Z' WHERE id = ?").run(id);
    a.store.db.prepare(`UPDATE ${table} SET ${times[table] ?? "updated_at"} = '2031-01-02T00:00:00.000Z' WHERE id = ?`).run(id);
    return [table, id];
  });
  const same = ids.every(([table, id]) => [a, b].map(({ store }) => versions.contentsOf(store.db).get(`${table} ${id}`)).every((each, _, [first]) => each === first));
  if (!same) throw new Error("The content is not equal.");
  const { conflictDetails } = b.store.importProjectData({ bundle: a.store.exportProjectData({ type: "all" }), strategy: "merge" });
  const listed = ids.filter(([table, id]) => conflictDetails.some((each) => each.table === table && each.id === id)).map(([table]) => table);
  world.close();
  return { timeOnly: listed };
}

export function runDirected(job) {
  useClock();
  if (job.name === "timeOnly") return timeOnly();
  const world = new World(nameOf(job), job.count, optionsOf(job));
  seedRows(world);
  world.share();
  (cases.CASES[job.name] ?? OWN[job.name])(world);
  const report = flat(world.report());
  world.close();
  return report;
}

/** The random histories of the last round: the same seeds, steps and clocks. */
export function runRandom(job) {
  const { count, seed, steps, skew, followed } = job;
  useClock();
  const world = new World(nameOf(job), count, { ...optionsOf(job), skew });
  const names = followed ? FOLLOWED : Object.keys(OPERATIONS);
  seedRows(world);
  world.share();
  const below = random(seed * 100 + count);
  const pick = (list) => list[below(list.length)];
  const files = [];
  for (let step = 1; step <= steps; step += 1) {
    const machine = pick(world.machines);
    const other = pick(world.machines.filter((each) => each !== machine));
    if (below(4) === 0) {
      if (below(4) !== 0 || files.length === 0) files.push(world.export(other));
      world.import(machine, below(4) === 0 ? pick(files) : files.at(-1));
      continue;
    }
    const input = { step, below, root: world.root, projectId: world.projectId, name: machine.name };
    const name = pick(names);
    world.edit(machine, (store) => OPERATIONS[name](store, input));
  }
  const report = flat(world.report());
  world.close();
  return report;
}

/** What an old row starts with: nothing, or one edit of the computer it is on. */
export const STARTS = { empty: () => ({}), own: (replica) => ({ [replica]: 1 }), shared: () => ({ old: 1 }) };

/** One note before the upgrade (`past`) and after it (`next`); the letters are those of `runUpgrade` of the last round. */
export function runUpgrade(job) {
  const { past, next, start } = job;
  useClock();
  const world = new World(nameOf(job), 2, optionsOf(job));
  const [a, b] = world.machines;
  const { id } = world.edit(a, (store) => lib.knowledge({ store, root: world.root }, "note"));
  world.share();
  let steps = 0;
  let old;
  const take = (step, when) => {
    if (step === "a" || step === "b") {
      const text = `Text ${step} ${when} ${(steps += 1)}.`;
      world.edit(step === "a" ? a : b, (store) => lib.expect(store.updateKnowledge({ projectRoot: world.root, knowledgeId: id, body: text }), "knowledge_updated"));
    } else if (step === "<") world.import(a, world.export(b));
    else if (step === ">") world.import(b, world.export(a));
    else world.import(b, old);
  };
  // Before the upgrade the product decides by time; what it loses is not this rule's.
  world.options.asProduct = true;
  for (const step of past) take(step, "before");
  world.options.asProduct = false;
  // A file from before the upgrade has no vectors, whatever the rows start with.
  old = { ...world.export(a), vectors: new Map() };
  for (const { store, name } of world.machines)
    for (const [key] of versions.vectorsOf(store.db)) versions.write(store.db, ...key.split(" "), STARTS[start](name));
  for (const list of [world.faults, world.lists]) list.length = 0;
  if (job.emptyDecides) world.options.decision = { emptyIsUnknown: false };
  for (const step of next) take(step, "after");
  const report = flat(world.report());
  world.close();
  return report;
}
