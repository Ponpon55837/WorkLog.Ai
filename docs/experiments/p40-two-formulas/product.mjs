// The product lab and the replay tools of `../p40-import-answer/` with formula two joined to every import. Rules, beside
// those of that round: "answer + formula" and "formula" (the flag of held rows alone, without the step that gives an
// answer to the other rows of its question).
import { edit } from "./edits.mjs";
import { activeNow, groupsEmptied } from "./groups.mjs";

export const WHY = "no version left";
globalThis.groups = {
  wrong: undefined,
  read: 0,
  start: (rule, { store }, { bundle }) => (rule?.group ? activeNow(store.db, bundle.tables.knowledge.map(({ id }) => id)) : undefined),
  finish(was, { store }, { bundle }, { listed }) {
    if (!was) return [];
    const sent = new Set(bundle.tables.knowledge.filter(({ status }) => status === "active").map(({ id }) => id));
    const { groups, read } = groupsEmptied(store.db, was, sent, globalThis.groups.wrong);
    globalThis.groups.read = read;
    for (const g of groups) for (const id of g) if (was.has(id) || sent.has(id)) listed.set(`knowledge ${id}`, { why: WHY, cause: [], also: listed.get(`knowledge ${id}`)?.why });
    return groups;
  },
};
const told = (world) => `${world}.lists.filter(({ why }) => why === ${JSON.stringify(WHY)})`;
edit({
  "/p40-import-answer/rule.mjs": [
    ['"answer, silent":', '"answer + formula": { flag: true, pending: true, answers: true, group: true }, formula: { flag: true, pending: true, group: true }, $&'],
    ["  const outcome = run();", "  const was = globalThis.groups.start(options.rule, machine, file);\n$&\n  outcome.groups = globalThis.groups.finish(was, machine, file, outcome);"],
  ],
  // Those tools count what is listed when all have stopped. A g is listed once, so it is counted from every import.
  "/p40-import-answer/replay.mjs": [["const listed = world.machines.reduce((n, machine) => n + machine.listed.size, 0);", `const groups = ${told("world")}.length;\n  const listed = groups + world.machines.reduce((n, machine) => n + machine.listed.size, 0);`], ["return { rule, before,", "return { groups, rule, before,"]],
  "/p40-import-answer/worker.mjs": [
    ["const read = (world) => world.machines.map(({ store, listed }) => {", `const read = (world) => world.machines.map(({ store, listed }) => {\n    const told = new Set(${told("world")}.map(({ key }) => key));`],
    ["one.listed || Boolean(listed?.has(`knowledge ${id}`))", "$& || told.has(`knowledge ${id}`)"],
  ],
  "/p40-import-answer/pool.mjs": [['new URL("./worker.mjs", import.meta.url)', 'new URL("../p40-two-formulas/product-worker.mjs", import.meta.url)']],
});
