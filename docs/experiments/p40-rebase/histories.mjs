// 一段隨機歷史：種子決定全部。操作的比重寫在這裡；`only` 讓窮舉與改壞的式子只用需要的那些。
import { DELETIONS, OPERATIONS, pick, seed } from "./operations.mjs";
import { clock, random, World } from "./world.mjs";

const LOCAL = Object.keys(OPERATIONS);
export const done = new Map();
const count = (name) => done.set(name, (done.get(name) ?? 0) + 1);

export function history(seedNumber, computers, steps, { settle = true, weights = {} } = {}) {
  clock.now = Date.UTC(2030, 0, 1);
  const below = random(seedNumber);
  const skew = pick([0, 86_400_000, -86_400_000], below);
  const ownProjects = below(4) === 0;
  const world = new World(`h${seedNumber}`, computers, { skew, ownProjects });
  const { machines } = world;
  const W = {
    edit: 46,
    exchange: 22,
    stale: 8,
    reverse: 6,
    choose: 8,
    remove: 5,
    "remove project": 1,
    back: 2,
    backup: 2,
    restore: 1,
    legacy: 2,
    project: 2,
    ...weights,
  };
  const bag = Object.entries(W).flatMap(([name, n]) => Array(n).fill(name));
  const files = [];
  try {
    seed(world);
    for (const other of machines.slice(1)) {
      world.import(other, world.export(machines[0]));
      for (const label of ["P", "Q"]) other.store.updateProject(world.project(other, label).id, { status: "tracked" });
    }
    files.push(world.export(machines[0]));
    for (let step = 1; step <= steps; step += 1) {
      const m = pick(machines, below);
      const other = pick(
        machines.filter((each) => each !== m),
        below,
      );
      let act = pick(bag, below);
      const roots = Object.fromEntries(
        ["P", "Q"].map((label) => [label, world.project(m, label)?.root]).filter(([, root]) => root),
      );
      const context = { step, below, name: m.name, roots };
      if (act === "choose" && m.listed.size === 0) act = "exchange";
      let label = act;
      if (act === "edit") {
        label = pick(LOCAL, below);
        world.log.push(`${m.name}: ${label}`);
        world.edit(m, (store) => attempt(() => OPERATIONS[label](store, context)));
      } else if (act === "remove") {
        label = pick(["delete session", "delete session", "delete page", "delete report"], below);
        world.log.push(`${m.name}: ${label}`);
        world.edit(m, (store) => attempt(() => DELETIONS[label](store, context)), { deletes: "alone" });
      } else if (act === "remove project") {
        const project = world.project(m, "Q");
        world.log.push(`${m.name}: ${label}`);
        if (project)
          world.edit(m, (store) => store.deleteProject(project.id, project.name), { deletes: `project ${project.id}` });
      } else if (act === "back") {
        const project = [...m.truth.gone].find(([, why]) => why.startsWith("project "))?.[1].slice(8);
        const file = files.findLast(
          (each) => !each.legacy && each.bundle.tables.projects.some(({ id }) => id === project),
        );
        world.log.push(`${m.name}: ${label} ${file?.from}`);
        if (file && !world.project(m, "Q")) {
          world.takeBack(m, file, project);
          const taken = world.project(m, "Q");
          if (taken) m.store.updateProject(taken.id, { status: "tracked" });
        } else label = "nothing to take back";
      } else if (act === "backup") {
        world.log.push(`${m.name}: ${label}`);
        world.backup(m);
      } else if (act === "restore") {
        world.log.push(`${m.name}: ${label}`);
        if (m.backups.length > 0) world.restore(m, pick(m.backups, below));
        else label = "nothing to restore";
      } else if (act === "project") {
        const project = world.project(m, "P");
        world.log.push(`${m.name}: ${label}`);
        m.store.updateProject(project.id, { name: `Fictional P ${step}` });
      } else {
        const file = act === "stale" ? pick(files, below) : world.export(other, { legacy: act === "legacy" });
        const strategy = below(10) === 0 ? "merge" : "newer-wins";
        world.log.push(`${m.name}: ${label} ${file.from}${strategy === "merge" ? " merge" : ""}`);
        if (act === "choose") {
          const listed = world.import(m, file, { strategy });
          const choices = new Map(
            [...listed.keys()].filter(() => below(3) > 0).map((key) => [key, pick(["file", "local"], below)]),
          );
          if (choices.size > 0) world.import(m, file, { strategy, choices, again: true });
        } else world.import(m, file, { strategy, again: below(4) === 0 });
        if (act === "reverse") world.import(other, world.export(m), { strategy });
        if (files.length < 12 || below(3) === 0)
          files.splice(files.length < 12 ? files.length : below(12), files.length < 12 ? 0 : 1, file);
      }
      count(label);
    }
    if (settle) {
      const end = world.settle();
      world.rounds = end.rounds;
      world.compare(end);
    }
  } catch (error) {
    if (process.env.THROW) throw error;
    world.fault("the script stopped", `${error.stack.split("\n").slice(0, 4).join(" | ")}`);
  }
  world.close();
  return world;
}
/** 產品拒絕的操作不算；其他錯誤要停下來。 */
export const refused = new Map();
function attempt(run) {
  try {
    const result = run();
    const outcome = result?.outcome ?? (result ? "done" : "nothing there");
    refused.set(outcome, (refused.get(outcome) ?? 0) + 1);
    return result;
  } catch (error) {
    if (error instanceof TypeError || error instanceof ReferenceError || /constraint|SQL/i.test(error.message))
      throw error;
    const text = `refused: ${error.message.slice(0, 60)}`;
    refused.set(text, (refused.get(text) ?? 0) + 1);
    return undefined;
  }
}
