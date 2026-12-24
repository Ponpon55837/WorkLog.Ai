// One share of the histories of `run-moments.mjs` and `run-empty.mjs`.
import { parentPort, workerData } from "node:worker_threads";
import { runCase, runUpgrade } from "./cases.mjs";
import { FOLLOWED, OPERATIONS, World, random, seedRows, useClock } from "./history.mjs";

useClock();
for (const each of workerData.upgrades ?? []) parentPort.postMessage(runUpgrade(each));
for (const { label, name, mode, count, options } of workerData.cases ?? []) parentPort.postMessage({ label, name, mode, count, ...runCase(name, mode, count, options) });
for (const { mode, count, seed, steps, skew, followed } of workerData.runs ?? []) {
  const names = followed ? FOLLOWED : Object.keys(OPERATIONS);
  const world = new World(`run-${mode}-${count}-${seed}-${followed}`, count, mode, { skew });
  const outcomes = {};
  seedRows(world);
  world.share();
  const below = random(seed * 100 + count);
  const files = [];
  const pick = (list) => list[below(list.length)];
  for (let step = 1; step <= steps; step += 1) {
    const machine = pick(world.machines);
    const other = pick(world.machines.filter((each) => each !== machine));
    if (below(4) === 0) {
      // Any file made so far, this computer's own included, or a fresh one.
      if (below(4) !== 0 || files.length === 0) files.push(world.export(other));
      world.import(machine, below(4) === 0 ? pick(files) : files.at(-1));
      continue;
    }
    const name = pick(names);
    const input = { step, below, root: world.root, projectId: world.projectId, name: machine.name };
    const result = world.edit(machine, (store) => OPERATIONS[name](store, input));
    const outcome = `${name}: ${result?.outcome ?? (result?.withdrawn === false ? "nothing to withdraw" : "done")}`;
    outcomes[outcome] = (outcomes[outcome] ?? 0) + 1;
  }
  const { rounds, listed } = world.settle();
  const { columns, ...end } = world.compare(listed);
  parentPort.postMessage({ mode, count, seed, rounds, imports: world.imports, end, columns: Object.fromEntries(columns), found: Object.fromEntries(Object.entries(world.found).map(([kind, set]) => [kind, [...set]])), followed, outcomes });
  world.close();
}
