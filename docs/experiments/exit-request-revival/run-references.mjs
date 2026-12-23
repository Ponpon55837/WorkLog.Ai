// node docs/experiments/exit-request-revival/run-references.mjs
// The rows that cite a request. First the list: every foreign key of the product's schema that leads to a request, or to
// a row that goes with one, has a rule in references.mjs. Then the rule for the reviewed rows, over every reachable state
// of two machines: times are kept as ranks, so the states are finite and all are visited. Then the rule broken, one way
// at a time: each must turn the property it protects red.
import { ProductMachine } from "../exit-open-requests/world.mjs";
import { bringReviewed, REFERENCE_RULES, REFERENCES, sameVerdict } from "./references.mjs";
import { at, Report } from "./report.mjs";
import { TABLES } from "./tables.mjs";
import { same } from "./truth.mjs";

const report = new Report("references");
const REQUEST = "r";

const PROPERTIES = {
  taken: "a file's row is never refused for its request",
  kept: "within one verdict no import empties the reference",
  held: "a reference is only to a request that is here",
  "of-its-verdict": "a verdict of a person has no reference",
  unchanged: "merge changes no row that is here",
  repeats: "the same file again writes nothing",
  attached: "once the request is closed, there, back and there leaves both rows equal and the Agent's verdict with it",
};

listed();
/** Which local steps a reviewed row has. No call of today's product changes another column of a reviewed candidate. */
const STEPS = ["review", "complete", "cancel", "undo", "person"];
const KINDS = {
  "decision, or a candidate whose other columns could change": [...STEPS, "edit"],
  "candidate, with the calls of today": STEPS,
};
for (const [kind, steps] of Object.entries(KINDS)) {
  const { found, states, late } = explore(REFERENCE_RULES, steps);
  for (const property of Object.keys(PROPERTIES)) {
    report.check(`${kind}: ${PROPERTIES[property]}`, !found[property], found[property]);
  }
  console.log(`  ${states} states of two machines; ${late} need the third file (there, back, there) to agree`);
}

const MUTANTS = {
  "a row without its request is a conflict": [
    { takes: (row, available) => row.ref === null || available(row.ref) },
    "taken",
  ],
  "the way back empties the reference here": [
    { ref: (_local, row, available) => (available(row.ref) ? row.ref : null) },
    "kept",
  ],
  "an empty reference is not set again": [{ fills: () => false }, "attached"],
  "the reference here outlives its verdict": [
    { ref: (local, row, available) => (available(row.ref) ? row.ref : (local?.ref ?? null)) },
    "of-its-verdict",
  ],
  "the reference is taken though its request is not here": [{ ref: (_local, row) => row.ref }, "held"],
};
for (const [name, [change, property]] of Object.entries(MUTANTS)) {
  at(name);
  const { found } = explore({ ...REFERENCE_RULES, ...change }, Object.values(KINDS)[0]);
  console.log(`\n${name}\n  red: ${Object.keys(found).join(", ") || "nothing"}\n  ${found[property]}`);
  report.check(`mutant, ${name}`, found[property] !== undefined, Object.keys(found));
}
report.finish();

/** The foreign keys of the schema against REFERENCES, and the columns that name a request without one. */
function listed() {
  at("the foreign keys");
  const machine = new ProductMachine();
  const { db } = machine;
  const tables = db
    .prepare("SELECT name FROM sqlite_schema WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name")
    .all()
    .map(({ name }) => name);
  const keys = tables.flatMap((table) =>
    db
      .prepare(
        `SELECT "from" AS "column", "table" AS parent, "to" AS target, on_delete AS onDelete FROM pragma_foreign_key_list(?)`,
      )
      .all(table)
      // A key of several columns has one row for each; the one of the id says which row is cited.
      .filter(({ target }) => target === "id")
      .map(({ column, parent, onDelete }) => ({ table, column, parent, onDelete })),
  );
  const along = REFERENCES.filter(({ rule }) => rule === "goes along").map(({ table }) => table);
  const parents = new Set([...Object.values(TABLES).map(({ table }) => table), ...along]);
  const text = ({ table, column, parent, onDelete }) => `${table}.${column} -> ${parent} ON DELETE ${onDelete}`;
  const found = keys.filter(({ parent }) => parents.has(parent)).map(text);
  const known = REFERENCES.map(text);
  for (const reference of REFERENCES) {
    const name = text(reference);
    report.check(`${name}: ${reference.rule}`, found.includes(name), "not in the schema");
  }
  const unknown = found.filter((name) => !known.includes(name));
  report.check("no other foreign key leads to a request", unknown.length === 0, unknown);
  const named = tables.flatMap((table) =>
    db
      .prepare("SELECT name FROM pragma_table_info(?)")
      .all(table)
      .filter(({ name }) => name.endsWith("request_id"))
      .map(({ name }) => `${table}.${name}`),
  );
  const loose = named.filter((name) => !REFERENCES.some(({ table, column }) => `${table}.${column}` === name));
  report.check("no column names a request without a foreign key", loose.length === 0, loose);
  machine.close();
}

/** Every state two machines reach. -> the shortest path to a breach, per property. */
function explore(rules, steps) {
  const pending = { status: "pending", at: 0, by: null, knowledge: null, ref: null, other: 0 };
  const starts = [undefined, pending].map((b) => ({ a: { row: pending, request: "open" }, b: { row: b } }));
  const seen = new Set();
  const queue = [];
  const found = {};
  let late = 0;
  const visit = (state, path) => {
    const ranked = rank(state);
    const key = JSON.stringify(ranked);
    if (seen.has(key)) return;
    seen.add(key);
    queue.push([ranked, path]);
  };
  const breach = (property, path) => (found[property] ??= path.join(", "));
  starts.forEach((state, index) => visit(state, [index === 0 ? "only on a" : "on both"]));

  for (let head = 0; head < queue.length; head += 1) {
    const [state, path] = queue[head];
    if (head % 1000 === 0) at(`state ${head}`);
    for (const [name, next] of localSteps(state, steps)) visit(next, [...path, name]);
    for (const [from, to] of ["ab", "ba"]) {
      for (const strategy of ["newer-wins", "merge"]) {
        if (!state[from].row) continue;
        const way = [...path, `${from} -> ${to} ${strategy}`];
        const [next, answer] = bring(state, from, to, strategy, rules);
        const [before, after] = [state[to].row, next[to].row];
        if (strategy === "newer-wins" ? answer === "conflict" : !after) breach("taken", way);
        if (before && before.ref !== null && sameVerdict(before, after) && after.ref !== before.ref)
          breach("kept", way);
        if (after && after.ref !== null && !next[to].request) breach("held", way);
        if (after && after.ref !== null && after.by !== "agent") breach("of-its-verdict", way);
        if (strategy === "merge" && before && !same(before, after)) breach("unchanged", way);
        if (!same(bring(next, from, to, strategy, rules)[0], next)) breach("repeats", way);
        visit(next, way);
      }
    }
    if (state.a.request !== "open") {
      const trip = ["ab", "ba", "ab"].reduce(
        (states, [from, to]) => [...states, bring(states.at(-1), from, to, "newer-wins", rules)[0]],
        [state],
      );
      const agree = ({ a, b }) => same(a.row, b.row) && (a.row.by !== "agent" || a.row.ref === REQUEST);
      if (!agree(trip[3])) breach("attached", [...path, "a -> b, b -> a, a -> b"]);
      else if (!agree(trip[2])) late += 1;
    }
  }
  return { found, states: queue.length, late };
}

/** The steps of each machine. The request is the work of a; b has it once a file brings it closed. */
function localSteps({ a, b }, names) {
  const now = 1 + Math.max(...[a, b].flatMap(({ row }) => (row ? [row.at, row.other] : [])));
  const on = (machine, change, request) => ({
    ...machine,
    row: { ...machine.row, ...change },
    ...(request && { request }),
  });
  const verdict = (by, ref) => ({ status: by === null ? "pending" : "confirmed", at: now, by, ref });
  const steps = [];
  if (a.request === "open") {
    if (a.row.status === "pending") steps.push(["review", "a reviews", { a: on(a, verdict("agent", REQUEST)), b }]);
    steps.push(["complete", "a completes", { a: { ...a, request: "completed" }, b }]);
    steps.push(["cancel", "a cancels", { a: { ...a, request: "cancelled" }, b }]);
  }
  for (const side of ["a", "b"]) {
    const [machine, rest] = side === "a" ? [a, { b }] : [b, { a }];
    if (!machine.row) continue;
    const add = (name, text, change) => steps.push([name, `${side} ${text}`, { ...rest, [side]: on(machine, change) }]);
    add("edit", "changes another column", { other: now });
    add("person", "decides again by hand", verdict("user", null));
    if (machine.row.by === "agent") add("undo", "takes the verdict back", verdict(null, null));
  }
  return steps.filter(([name]) => names.includes(name)).map(([, text, next]) => [text, next]);
}

/** One file. The request goes with it only when closed; the time of the verdict orders two copies, then the rest. */
function bring(state, from, to, strategy, rules) {
  const [source, target] = [state[from], state[to]];
  const carried = source.request && source.request !== "open" ? source.request : undefined;
  const request = target.request ?? carried;
  const how = {
    strategy,
    available: (id) => id !== null && request !== undefined,
    newer: (left, right) => left.at > right.at || (left.at === right.at && left.other > right.other),
  };
  const [row, answer] = bringReviewed(target.row, source.row, how, rules);
  return [{ ...state, [to]: { row, ...(request && { request }) } }, answer];
}

/** The same state with each time as its place among the times: two states that differ in the clock alone are one. */
function rank({ a, b }) {
  const rows = [a, b].flatMap(({ row }) => (row ? [row] : []));
  const times = [...new Set([0, ...rows.flatMap((row) => [row.at, row.other])])].sort((x, y) => x - y);
  const of = ({ row, request }) => ({
    ...(row && { row: { ...row, at: times.indexOf(row.at), other: times.indexOf(row.other) } }),
    ...(request && { request }),
  });
  return { a: of(a), b: of(b) };
}
