// What design.mjs leaves out: the other rows with an idempotency key, the diagrams of a finalize and the handoff files.
//
//   node docs/experiments/import-keys/tables.mjs [steps=7]            the rules
//   node docs/experiments/import-keys/tables.mjs [steps=7] planted    each rule with one error at a time
//
// Three models, each over every history of at most N steps on three computers:
//
//   rows      one call per computer under the key "k", and files. `compares` says whether a call tells its content from
//             the content of the row its key holds (Knowledge, text updates, page versions, submissions, attached
//             diagrams) or only the project (requests), where an answer from another computer's row is a wrong one.
//   diagrams  one record started on A, completed anywhere, each completion with a text and a set of diagrams.
//   handoffs  one file imported from its folder on each computer; what is offered must be importable.

import { report } from "./search.mjs";

const COMPUTERS = ["A", "B", "C"];
const KEY = "k";
const addressOf = (id) => `record:${id}`;
const inIdOrder = (left, right) => (left.id < right.id ? -1 : 1);
const everywhere = (value) => Object.fromEntries(COMPUTERS.map((computer) => [computer, value]));

function* filesBetween(databases) {
  for (const from of COMPUTERS) for (const into of COMPUTERS) if (from !== into) yield [from, into, databases[from]];
}

// --- rows -----------------------------------------------------------------------------------------------------------

function callRow(rule, rows, computer, content) {
  const held = rows.find(({ key }) => key === KEY);
  if (held) return { rows, answer: !rule.compares || held.content === content ? held.id : "refused" };
  const id = `row@${computer}`;
  if (rows.some((row) => row.id === id)) return { rows, answer: "refused" };
  return { rows: [...rows, { id, key: KEY, content }].sort(inIdOrder), answer: id };
}

/** These rows keep no first key: a file carries the key the row has. */
function arrivingKey(rule, rows, { id, key }) {
  if (rule.keepsFileKey) return key;
  return rule.always || rows.some((other) => other.key === key) ? addressOf(id) : key;
}

function bringRows(rule, rows, file) {
  let after = rows;
  for (const row of file) {
    const here = after.find(({ id }) => id === row.id);
    if (here && !rule.overwritesKey) continue;
    const others = after.filter(({ id }) => id !== row.id);
    const key = arrivingKey(rule, others, row);
    if (others.some((other) => other.key === key)) continue;
    after = [...others, { ...row, key }].sort(inIdOrder);
  }
  return after;
}

const rowModel = (rule) => ({
  start: { databases: everywhere([]), made: {} },
  *steps({ databases, made }) {
    for (const computer of COMPUTERS) {
      for (const content of ["one", computer]) {
        const { rows, answer } = callRow(rule, databases[computer], computer, content);
        const isOwn = answer === `row@${computer}`;
        const answered = rows.find(({ id }) => id === answer);
        const isResent = made[computer] === content;
        const claims = [
          ...(answered && !isOwn && !rule.compares ? ["answered with another computer's request"] : []),
          ...(answered && answered.content !== content && rule.compares ? ["mixed with another row"] : []),
          ...(isResent && !isOwn ? ["a call sent again does not find its own row"] : []),
        ];
        const next = isOwn && !made[computer] ? { ...made, [computer]: content } : made;
        yield [`call ${content} on ${computer}`, { databases: { ...databases, [computer]: rows }, made: next }, claims];
      }
    }
    for (const [from, into, file] of filesBetween(databases)) {
      if (file.length === 0) continue;
      const rows = bringRows(rule, databases[into], file);
      const isLost = file.some(({ id }) => !rows.some((row) => row.id === id));
      const next = { databases: { ...databases, [into]: rows }, made };
      yield [`import ${from} -> ${into}`, next, isLost ? ["row lost"] : []];
    }
  },
  claimsOf: ({ databases: { A, B } }) => {
    const ids = (...files) => files.reduce((rows, file) => bringRows(rule, rows, file), []).map(({ id }) => id);
    return `${ids(A, B)}` === `${ids(B, A)}` ? [] : ["import order changes the rows"];
  },
});

// --- diagrams -------------------------------------------------------------------------------------------------------

// A record is { text, at, set, attached }: `set` are the diagrams of the finalize that wrote the text, by the key each
// has, `at` the time of the text. Each completion has its own number of diagrams, so a mixed set shows.
const COUNTS = { A: 2, B: 0, C: 1 };
const startRecord = { text: "start", at: 0, set: [], attached: [] };
const setOf = (rule, computer) =>
  Array.from({ length: COUNTS[computer] }, (_, index) => ({
    key: `${rule.keyedByCall && computer !== "A" ? "record:s" : KEY}:diagram:${index}`,
    of: computer,
  }));

const isOfFinalize = ({ key }) => key.startsWith(`${KEY}:diagram:`);

function bringRecord(rule, here, file) {
  if (!here) return file;
  const attached = [...new Set([...here.attached, ...file.attached])].sort();
  const [winner, other] = file.at > here.at ? [file, here] : [here, file];
  if (!rule.wholeSet) {
    const taken = new Set(here.set.map(({ key }) => key));
    return { ...winner, set: [...here.set, ...file.set.filter(({ key }) => !taken.has(key))], attached };
  }
  const stray = other.set.filter((diagram) => !isOfFinalize(diagram) && !winner.set.some(({ key }) => key === diagram.key));
  return { ...winner, set: [...winner.set, ...stray], attached: rule.dropsAttached ? winner.attached : attached };
}

const diagramModel = (rule) => ({
  start: { databases: { A: startRecord }, at: 1 },
  *steps({ databases, at }) {
    for (const computer of COMPUTERS) {
      const here = databases[computer];
      if (!here) continue;
      if (here.text === "start") {
        const done = { ...here, text: computer, at, set: setOf(rule, computer) };
        yield [`complete on ${computer}`, { databases: { ...databases, [computer]: done }, at: at + 1 }, []];
      }
      if (!here.attached.includes(computer)) {
        const more = { ...here, attached: [...here.attached, computer].sort() };
        yield [`attach on ${computer}`, { databases: { ...databases, [computer]: more }, at }, []];
      }
    }
    for (const from of COMPUTERS) {
      for (const into of COMPUTERS) {
        if (from === into || !databases[from]) continue;
        const after = bringRecord(rule, databases[into], databases[from]);
        const lost = [...(databases[into]?.attached ?? []), ...databases[from].attached].some(
          (one) => !after.attached.includes(one),
        );
        const next = { databases: { ...databases, [into]: after }, at };
        yield [`import ${from} -> ${into}`, next, lost ? ["an attached diagram is lost"] : []];
      }
    }
  },
  claimsOf: ({ databases }) =>
    Object.values(databases).some(({ text, set }) => {
      const expected = COUNTS[text] ?? 0;
      return set.length !== expected || set.some(({ of }) => of !== text);
    })
      ? ["the diagrams are not those of the text"]
      : [],
});

// --- handoffs -------------------------------------------------------------------------------------------------------

const offered = (rule, { rows, deleted }) => {
  if (rows.some(({ key, first }) => key === KEY || (first === KEY && !rule.blindToFirst))) return "imported";
  return deleted.length > 0 && !rule.blindToDeleted ? "deleted" : "eligible";
};
const isKeyFree = ({ rows, deleted }) => deleted.length === 0 && !rows.some((row) => (row.first ?? row.key) === KEY);

const handoffModel = (rule) => ({
  start: { databases: everywhere({ rows: [], deleted: [] }) },
  *steps({ databases }) {
    for (const computer of COMPUTERS) {
      const here = databases[computer];
      const set = (database) => ({ databases: { ...databases, [computer]: database } });
      const answer = offered(rule, here);
      if (answer === "eligible") {
        const row = { id: `h@${computer}`, key: KEY };
        const after = isKeyFree(here) ? { ...here, rows: [...here.rows, row].sort(inIdOrder) } : here;
        yield [`import the file on ${computer}`, set(after), isKeyFree(here) ? [] : ["offered, then import_failed"]];
      }
      for (const row of here.rows) {
        const rows = here.rows.filter(({ id }) => id !== row.id);
        yield [`delete ${row.id} on ${computer}`, set({ rows, deleted: [...here.deleted, row.id].sort() }), []];
      }
    }
    for (const [from, into, file] of filesBetween(databases)) {
      const here = databases[into];
      const isNew = ({ id }) => !here.deleted.includes(id) && !here.rows.some((row) => row.id === id);
      const come = file.rows.filter(isNew).map(({ id }) => ({ id, key: addressOf(id), first: KEY }));
      if (come.length === 0) continue;
      const after = { ...here, rows: [...here.rows, ...come].sort(inIdOrder) };
      yield [`import ${from} -> ${into}`, { databases: { ...databases, [into]: after } }, []];
    }
  },
  claimsOf: () => [],
});

// --- the runs -------------------------------------------------------------------------------------------------------

const CONTENT = { compares: true };
const REQUEST = { compares: false, always: true };
const MODELS = {
  proposed: {
    "rows that compare content, a taken key yields": rowModel(CONTENT),
    "requests, always their own key": rowModel(REQUEST),
    "diagrams follow the winning text": diagramModel({ wholeSet: true }),
    "a handoff is looked up by the first key too": handoffModel({}),
  },
  planted: {
    "today: a file's key is kept": rowModel({ ...CONTENT, keepsFileKey: true }),
    "an update takes the file's key": rowModel({ ...CONTENT, overwritesKey: true }),
    "requests yield only when taken": rowModel({ ...REQUEST, always: false }),
    "today: diagrams are joined by key": diagramModel({}),
    "a completion elsewhere keys its diagrams by its call": diagramModel({ wholeSet: true, keyedByCall: true }),
    "attached diagrams follow the text too": diagramModel({ wholeSet: true, dropsAttached: true }),
    "a handoff is looked up by the present key": handoffModel({ blindToFirst: true }),
    "a deleted handoff is offered again": handoffModel({ blindToDeleted: true }),
  },
};

const limit = Number(process.argv[2] ?? 7);
const chosen = process.argv[3] === "planted" ? "planted" : "proposed";
let broken = 0;
for (const [name, model] of Object.entries(MODELS[chosen])) if (report(name, model, limit).size > 0) broken += 1;
console.log(`\n${chosen}: ${broken} of ${Object.keys(MODELS[chosen]).length} broken`);
