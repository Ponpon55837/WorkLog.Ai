// Replays a history in the model's words on the product: "A+O" B brings back or writes, "A-O"/"AxO" archives, "A>B" B
// takes A's file, "A>B(N:file)" with a person's choice, "AbO" edits the text, "A*O" confirms. `start`: one character a row, 0, 1 or -.
import { history } from "./lab.mjs";
import { SHAPES } from "./model.mjs";
import { RULES } from "./rule.mjs";

const { World } = await import("../p40-import-rule/truth.mjs");
let made = 0;
const said = (result) => {
  if (!["knowledge_updated", "knowledge_unchanged", "knowledge_recorded"].includes(result?.outcome)) throw new Error(JSON.stringify(result).slice(0, 300));
  return result;
};

export function chainWorld(shape, start, { count = 2, rule = "answer", ...options } = {}) {
  const { earlier, names } = SHAPES[shape];
  history.useClock();
  const world = new World(`replay-${(made += 1)}`, count, { rule: RULES[rule], ...options });
  const [first] = world.machines;
  const find = (machine, name) => machine.store.db.prepare("SELECT id, status, status_overridden AS flag FROM knowledge WHERE title = ?").get(name);
  const add = (machine, name, supersedesId) =>
    world.edit(machine, (store) => said(store.recordKnowledge({ projectRoot: world.root, idempotencyKey: `${name}${machine.name}`, kind: "gotcha", title: name, body: `Body of ${name}.`, ...(supersedesId ? { supersedesId } : {}) })));
  const change = (machine, name, fields) => world.edit(machine, (store) => said(store.updateKnowledge({ projectRoot: world.root, knowledgeId: find(machine, name).id, ...fields })));
  const before = (name) => (earlier[names.indexOf(name)] === null ? undefined : names[earlier[names.indexOf(name)]]);
  const put = (machine, name) => (find(machine, name) ? change(machine, name, { status: "active" }) : add(machine, name, before(name) && find(machine, before(name)).id));
  const rows = [...names].filter((_, i) => start[i] !== "-");
  rows.forEach((name) => put(first, name));
  for (const name of rows.toReversed()) if (start[names.indexOf(name)] === "0") change(first, name, { status: "archived" });
  rows.forEach((name) => start[names.indexOf(name)] === "1" && put(first, name));
  world.share();
  const view = (machine) => [...names].map((name) => { const row = find(machine, name); return row ? (row.flag ? "h" : Number(row.status === "active")) : "-"; }).join("");
  const step = (word) => {
    const take = /^([ABC])>([ABC])(?:\((.*)\))?$/.exec(word);
    const of = (letter) => world.machines["ABC".indexOf(letter)];
    if (take) {
      const picks = new Map((take[3] ?? "").split(",").filter(Boolean).map((each) => [`knowledge ${find(of(take[1]), each.split(":")[0]).id}`, each.split(":")[1]]));
      return world.import(of(take[2]), world.export(of(take[1])), picks);
    }
    const [, letter, act, name] = /^([ABC])([-+x*b])(\w+)$/.exec(word);
    return act === "+" ? put(of(letter), name) : change(of(letter), name, act === "b" ? { body: `Edited after ${world.imports}.` } : act === "*" ? { confirm: true } : { status: "archived" });
  };
  return { world, find, change, add, view, step, views: () => world.machines.map(view).join(" ") };
}

/** The whole history, then every file to every computer until nothing changes. */
export function replay(shape, count, rule, text, options) {
  const [start, ...steps] = text.split(" ");
  const chain = chainWorld(shape, start, { count, rule, ...options });
  steps.forEach(chain.step);
  const before = chain.views();
  const { world } = chain;
  const report = world.report();
  const after = chain.views();
  const listed = world.machines.reduce((n, machine) => n + machine.listed.size, 0);
  world.close();
  const some = (views, every) => views.split(" ")[every ? "every" : "some"]((each) => each.includes("1"));
  const fault = listed > 0 ? undefined : some(before, true) && !some(after) ? "none left" : new Set(after.split(" ")).size > 1 ? "apart" : undefined;
  return { rule, before, after, listed, fault, silent: report.silent, later: report.later, twoActive: report.twoActive };
}
