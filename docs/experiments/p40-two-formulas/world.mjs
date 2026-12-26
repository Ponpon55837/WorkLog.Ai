// The model of `../p40-import-answer/model.mjs` with formula two joined to its import, and a truth of its own.
//   given   "answer", "flag": as there. "one root": the other candidate, the question of an answer is the whole root (a
//           question once two of its rows are active). "one root, held": the same with the old condition, word for word.
//   group   the formula, off, or a wrong version of it
import { edit } from "./edits.mjs";
import { emptied } from "./emptied.mjs";

globalThis.emptied = (earlier, here, file, after, group) => {
  if (group === "off") return [];
  const links = new Map(after.flatMap((row, i) => (row ? [[i, earlier[i]]] : [])));
  const active = (rows) => new Set(rows.flatMap((row, i) => (row?.[0] ? [i] : [])));
  return emptied({ earlier: links, here: active(here), sent: active(file), after: active(after) }, group);
};
edit({
  "/p40-import-answer/model.mjs": [
    ['given = "answer", choices = false, late = [] })', 'given = "answer", choices = false, late = [], group = "on" })'],
    ["const line = [w, ...up[w], ...down[w]];", `const top = (i) => up[i].at(-1) ?? i;
    const line = given.startsWith("one root") ? earlier.flatMap((_, i) => (top(i) === top(w) ? [i] : [])) : [w, ...up[w], ...down[w]];
    if (given === "one root") { const all = line.filter((z) => own(rows, z)); return all.length > 1 && all.includes(w) ? all : []; }`],
    ['if (given === "answer") others.forEach(bump);', 'if (given === "answer" || given.startsWith("one root")) others.forEach(bump);'],
    ["return { after, listed, held:", "return { after, listed, asked: globalThis.emptied(earlier, rows, file, after, group), held:"],
    // `listed` there is what is still listed when all have stopped; a g is listed once, by the import that empties it.
    ["listed += taken.listed.length + taken.held.length;", "$&\n          asked += taken.asked.length;"],
    ["    let now = state;", "$&\n    let asked = 0;"],
    ["return { state: now, listed };", "return { state: now, listed, asked };"],
    ["  return { search };", "  return { search, edits, take, settle, shown, own, names };"],
  ],
});
export const { makeModel, SHAPES } = await import("../p40-import-answer/model.mjs");

/**
 * Every history up to `depth` steps, breadth first by state. A step: a person's edit, B takes A's file ("A>B"), or two
 * computers take the files both had saved before ("A<>B"). The truth keeps, beside the rows,
 *   word[m]   what the screen of m showed after its person's last edit: a version, none, or no edit yet
 *   met[m]    whether m had every edit made so far; an edit where it had not makes the history a divergent one
 *   told[m]   whether an import on m listed something of g since that person's last edit
 * and never asks the formula what should be listed.
 */
export function histories({ shape, count, start, depth, linear = false, limit = 700_000, ...options }) {
  const model = makeModel({ shape, count, late: [...start].flatMap((each, i) => (each === "-" ? [i] : [])), ...options });
  const { edits, take, settle, shown } = model;
  const some = (rows) => rows.some((_, i) => shown(rows, i));
  const rows = [...start].map((each) => (each === "-" ? null : [Number(each), 1, ...Array(count - 1).fill(0)]));
  const all = [...Array(count).keys()];
  const N = "ABC";
  const say = (node) => (node.from ? `${say(node.from)} ${node.name}` : start);
  const sum = { states: 0, steps: 0, complete: true, "none left, screens": 0, "none left, last words": 0, apart: 0, endless: 0, lists: 0, "one had said none": 0, "also listed row by row": 0, "dark here, listed only elsewhere": 0, "listed again by the same file": 0, "picked, and asked again": 0, "picked, and not the same everywhere": 0, "picked, and none left": 0 };
  const first = {};
  const note = (what, node, extra = "") => {
    sum[what] += 1;
    first[what] ??= say(node) + extra;
  };
  const seen = new Set();
  let level = [{ state: all.map(() => rows), word: all.map(() => "-"), met: all.map(() => true), told: all.map(() => false) }];
  const listing = (node, m, file) => {
    sum.lists += 1;
    first.lists ??= say(node);
    if (node.word.includes("0")) note("one had said none", node);
    const { state, rowsListed } = node;
    if (rowsListed.includes(m)) note("also listed row by row", node);
    if (take(state[m], file, m).asked.length > 0) note("listed again by the same file", node);
    // The person makes one version active, as any edit; then all take all.
    for (const [pick, after] of edits(state[m], m)) {
      if (!pick.startsWith("+")) continue;
      const end = settle(state.with(m, after));
      const views = new Set(end.state.map((each) => each.map((_, i) => Number(Boolean(each[i]) && shown(each, i))).join("")));
      const word = ` then ${N[m]}${pick}`;
      if (end.asked > 0) note("picked, and asked again", node, word);
      if (end.endless || (views.size > 1 && end.listed === 0)) note("picked, and not the same everywhere", node, word);
      if (!end.state.some(some) && end.listed + end.asked === 0) note("picked, and none left", node, word);
    }
  };
  for (; sum.steps <= depth && level.length > 0; sum.steps += 1) {
    const next = [];
    for (const node of level) {
      const { state, word, met, told } = node;
      const key = JSON.stringify([state, word, linear ? met : 0, told]);
      if (seen.has(key)) continue;
      seen.add(key);
      if ((sum.states += 1) > limit) {
        sum.complete = false;
        return { ...sum, first };
      }
      for (const [m, file] of node.asked ?? []) listing(node, m, file);
      if (node.dark) note("dark here, listed only elsewhere", node);
      const end = settle(state);
      if (end.endless) note("endless", node);
      const quiet = end.listed + end.asked === 0 && !told.includes(true);
      if (quiet && !end.state.some(some)) {
        if (state.every(some)) note("none left, screens", node);
        if (word.includes("1") && !word.includes("0")) note("none left, last words", node);
      }
      if (end.listed === 0 && new Set(end.state.map((each) => each.map((_, i) => Number(Boolean(each[i]) && shown(each, i))).join(""))).size > 1) note("apart", node);
      if (sum.steps === depth) continue;
      for (const m of all) {
        if (!linear || met[m])
          for (const [name, after] of edits(state[m], m))
            next.push({ from: node, name: N[m] + name, state: state.with(m, after), word: word.with(m, some(after) ? "1" : "0"), met: linear ? all.map((each) => each === m) : met, told: told.with(m, false) });
        for (const from of all) {
          if (from === m) continue;
          const one = take(state[m], state[from], m);
          next.push({ from: node, name: `${N[from]}>${N[m]}`, state: state.with(m, one.after), word, met: met.with(m, met[m] || met[from]), told: one.asked.length ? told.with(m, true) : told, dark: some(state[m]) && !some(one.after) && one.asked.length === 0 && told[from], asked: one.asked.length ? [[m, state[from]]] : [], rowsListed: one.listed.length ? [m] : [] });
          if (from < m) {
            const other = take(state[from], state[m], from);
            const both = met[m] || met[from];
            next.push({ from: node, name: `${N[from]}<>${N[m]}`, state: state.with(m, one.after).with(from, other.after), word, met: met.with(m, both).with(from, both), told: told.with(m, told[m] || one.asked.length > 0).with(from, told[from] || other.asked.length > 0), asked: [...(one.asked.length ? [[m, state[from]]] : []), ...(other.asked.length ? [[from, state[m]]] : [])], rowsListed: [...(one.listed.length ? [m] : []), ...(other.listed.length ? [from] : [])] });
          }
        }
      }
    }
    level = next;
  }
  sum.steps -= 1;
  return { ...sum, first };
}

/**
 * The same histories under several designs, word by word: a step is taken only where every design allows it. No state is
 * merged, so the counts are of histories. `designs`: name -> options. Calls `see(name, history, linear, end)` at each.
 */
export function together({ shape, count, start, depth, designs }, see) {
  const late = [...start].flatMap((each, i) => (each === "-" ? [i] : []));
  const models = Object.entries(designs).map(([name, options]) => [name, makeModel({ shape, count, late, ...options })]);
  const rows = [...start].map((each) => (each === "-" ? null : [Number(each), 1, ...Array(count - 1).fill(0)]));
  const all = [...Array(count).keys()];
  const N = "ABC";
  const walk = (states, asked, met, linear, words) => {
    states.forEach((state, at) => {
      const [name, { settle, shown }] = models[at];
      const some = (each) => each.some((_, i) => shown(each, i));
      const end = settle(state);
      see(name, words, linear, { asks: asked[at] || end.listed + end.asked > 0, noneLeft: state.every(some) && !end.state.some(some) });
    });
    if (words.length > depth) return;
    for (const m of all) {
      const options = states.map((state, at) => new Map(models[at][1].edits(state[m], m)));
      for (const name of options[0].keys())
        if (options.every((each) => each.has(name))) walk(states.map((state, at) => state.with(m, options[at].get(name))), asked, all.map((each) => each === m), linear && met[m], [...words, N[m] + name]);
      for (const from of all) {
        const name = `${N[from]}>${N[m]}`;
        if (from === m || words.at(-1) === name) continue;
        const taken = states.map((state, at) => models[at][1].take(state[m], state[from], m));
        walk(states.map((state, at) => state.with(m, taken[at].after)), asked.map((each, at) => each || taken[at].asked.length > 0), met.with(m, met[m] || met[from]), linear, [...words, name]);
      }
    }
  };
  walk(models.map(() => all.map(() => rows)), models.map(() => false), all.map(() => true), true, [start]);
}
