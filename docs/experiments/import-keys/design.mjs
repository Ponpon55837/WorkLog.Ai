// Every history of at most N steps over three computers, for the design made after model.mjs (#659): an arriving
// Session is keyed by its own id and keeps the file's key beside it, and a finalize asks when its key does not name one
// record of this computer.
//
//   node docs/experiments/import-keys/design.mjs [steps=6]            the rules
//   node docs/experiments/import-keys/design.mjs [steps=6] proposed   the rules whose name begins so
//   node docs/experiments/import-keys/design.mjs [steps=6] planted    the proposed rule with one error at a time
//
// A state is one database per computer and the calls made. A row is { id, project, key, first, open, text, print }:
// `first` is the key of the call that made it when `key` is not, `text` the work it was last written from, `print` the
// call last stored in it by this computer. Work a is made on A, work b on B; both Agents choose the key "k".
//
// The Agent is part of the model, because a question is only as good as what follows it. It knows which work is its
// own, and it answers a question at once: it names its own record if that is offered, stops if its record was deleted,
// else takes a new key. Two worse Agents measure what a misread question costs.

import { report } from "./search.mjs";

const KEY = "k";
const ASKED_AFTER_UPGRADE = "a repeat is asked (stored by the old version)";
const AFTER_OLD_DELETION = "broken after a deletion by the old version, which kept no key";
const COMPUTERS = ["A", "B", "C"];
const HOME = { a: "A", b: "B" };

const DESIGN = { set: true, migrates: true };
const PROPOSED = { ...DESIGN, addressed: true, replayFirst: true, ownByKey: true, deletedById: true, proof: true };

const RULES = {
  "local key first": {},
  "candidates, no upgrade step": { set: true },
  "candidates (the design)": DESIGN,
  "candidates + replay first": { ...DESIGN, replayFirst: true },
  proposed: PROPOSED,
};

/** The proposed rule without one of its parts, or with one line of it wrong. */
const PLANTED = {
  "an imported key is the bare id": { ...PROPOSED, addressed: false },
  "a repeat is not looked for first": { ...PROPOSED, replayFirst: false },
  "a row counts as this computer's by its print": { ...PROPOSED, ownByKey: false },
  "a deletion is not found by the id": { ...PROPOSED, deletedById: false },
  "the upgrade leaves imported rows": { ...PROPOSED, migrates: false },
  "the upgrade re-keys a database that never imported": { ...PROPOSED, proof: false },
  "the first key is not looked at": { ...PROPOSED, blindToFirst: true },
  "a deletion is not a candidate": { ...PROPOSED, blindToDeleted: true },
  "one imported candidate is taken over": { ...PROPOSED, takesOver: true },
  "a file carries the present key": { ...PROPOSED, exportsPresentKey: true },
  "an arriving key yields only when taken": { ...PROPOSED, yields: true },
};

const addressOf = (rule, id) => (rule.addressed ? `record:${id}` : id);
const inIdOrder = (left, right) => (left.id < right.id ? -1 : 1);
const firstKeyOf = (row) => row.first ?? row.key;
const printOf = ({ work, open }) => `${work} ${open ? "open" : "done"}`;
const isOwnWork = (id, work) => id.startsWith(work);

const emptyDatabase = (old) => ({ rows: [], deleted: [], ...(old ? { old: true } : {}) });
const withRow = (database, row) => ({
  ...database,
  rows: [...database.rows.filter(({ id }) => id !== row.id), row].sort(inIdOrder),
});

// --- finalize -------------------------------------------------------------------------------------------------------

/** What a call is to one record: the same call, one that writes an open record again, or another one. */
function verdict(database, row, call) {
  const print = printOf(call);
  if (row.print === print) return { database, outcome: "repeat", id: row.id };
  if (!row.open) return { database, outcome: "differs", id: row.id, candidates: [row] };
  const written = { ...row, open: call.open, text: call.work, ...(database.old ? {} : { print }) };
  return { database: withRow(database, written), outcome: "stored", id: row.id };
}

function make(database, { key, work, open, project, computer }) {
  if (database.rows.some((row) => row.key === key)) return { database, outcome: "taken" };
  const id = `${work}@${computer}${key === KEY ? "" : "'"}`;
  if (database.rows.some((row) => row.id === id)) return { database, outcome: "taken" };
  const row = { id, project, key, open, text: work, ...(database.old ? {} : { print: printOf({ work, open }) }) };
  return { database: withRow(database, row), outcome: "made", id };
}

/** The record a key names by address, whether it is here, deleted, or neither. */
function addressed(rule, database, call) {
  const isNamed = ({ id, project }) => addressOf(rule, id) === call.key && project === call.project;
  const row = database.rows.find(isNamed);
  if (row) return verdict(database, row, call);
  if (rule.deletedById && database.deleted.some(isNamed)) return { database, outcome: "deleted" };
  if (rule.addressed && call.key.startsWith("record:")) return { database, outcome: "absent" };
  return undefined;
}

/** S(k): the records and the deletions of the project that a call under the key made, here or elsewhere. */
function candidatesOf(rule, database, { key, project }) {
  const rows = database.rows.filter(
    (row) => row.project === project && (row.key === key || (!rule.blindToFirst && row.first === key)),
  );
  const gone = database.deleted.filter((record) => record.project === project && record.keys.includes(key));
  return { rows, gone: rule.blindToDeleted ? [] : gone };
}

function byCandidates(rule, database, call) {
  const { rows, gone } = candidatesOf(rule, database, call);
  const same = rule.replayFirst && rows.find((row) => row.print === printOf(call));
  if (same) return { database, outcome: "repeat", id: same.id };
  if (rows.length + gone.length === 0) return make(database, call);
  const [only] = rows;
  const isOwn = rows.length === 1 && (rule.takesOver || (rule.ownByKey ? only.key === call.key : only.print));
  if (isOwn && gone.length === 0) return verdict(database, only, call);
  return { database, outcome: "asked", candidates: rows, gone };
}

function byLocalKey(rule, database, call) {
  const { rows, gone } = candidatesOf(rule, database, call);
  const held = rows.find((row) => row.key === call.key);
  if (held) return verdict(database, held, call);
  if (gone.length > 0) return { database, outcome: "deleted" };
  return rows.length > 0 ? { database, outcome: "asked", candidates: rows, gone } : make(database, call);
}

function finalizeOld(database, call) {
  const held = database.rows.find((row) => row.key === call.key);
  if (!held) return make(database, call);
  return held.project === call.project ? verdict(database, held, call) : { database, outcome: "taken" };
}

function finalize(rule, database, call) {
  if (database.old) return finalizeOld(database, call);
  return addressed(rule, database, call) ?? (rule.set ? byCandidates : byLocalKey)(rule, database, call);
}

// --- files, deletions, the upgrade ----------------------------------------------------------------------------------

function exportOf(rule, database) {
  const { rows, old } = database;
  return rows.map(({ id, project, key, first, open, text }) => ({
    id,
    project,
    key: old || rule.exportsPresentKey ? key : (first ?? key),
    open,
    text,
  }));
}

function arrivingKeys(rule, database, sent) {
  if (database.old) return { key: sent.key };
  if (rule.yields && !database.rows.some((row) => row.key === sent.key)) return { key: sent.key };
  const key = addressOf(rule, sent.id);
  return sent.key === key ? { key } : { key, first: sent.key };
}

/** An import under "newer-wins": a finished copy replaces an open one; the keys and the print of a row here stay. */
function importFile(rule, database, file) {
  let after = database;
  for (const sent of file) {
    if (database.deleted.some(({ id }) => id === sent.id)) continue;
    const here = after.rows.find(({ id }) => id === sent.id);
    if (here) {
      if (here.open && !sent.open) after = withRow(after, { ...here, open: false, text: sent.text });
      continue;
    }
    const arrived = { ...sent, ...arrivingKeys(rule, after, sent) };
    if (!after.rows.some((row) => row.key === arrived.key)) after = withRow(after, arrived);
  }
  // The audit of an import says how many Sessions it added.
  return database.old && after.rows.length > database.rows.length ? { ...after, imported: true } : after;
}

/** An older version leaves the id of a deleted record and not its keys. */
function deleteRow(database, row) {
  const keys = database.old ? [] : [...new Set([row.key, firstKeyOf(row)])];
  const deleted = [...database.deleted, { id: row.id, project: row.project, keys }].sort(inIdOrder);
  return { ...database, rows: database.rows.filter(({ id }) => id !== row.id), deleted };
}

/** A row without a print whose key is not its address is taken for an imported one, unless no import ever added one. */
function upgrade(rule, { rows, deleted, imported }) {
  const kept = { deleted, ...(imported ? { imported } : {}) };
  if (!rule.migrates || (rule.proof && !imported)) return { ...kept, rows };
  return { ...kept, rows: rows.map((row) => ({ ...row, key: addressOf(rule, row.id), first: row.key })) };
}

// --- the Agent ------------------------------------------------------------------------------------------------------

/** What each Agent does with a record it is told of: name it, stop, or take a new key. */
const ANSWERS = {
  right: ({ candidates = [], gone = [] }, work) =>
    candidates.find(({ id }) => isOwnWork(id, work)) ?? (gone.some(({ id }) => isOwnWork(id, work)) ? "stop" : "new"),
  "always a new key": () => "new",
  "always the first record": ({ candidates = [] }) => candidates[0] ?? "stop",
};

/** One call with what the Agent does after its answer: the result it ends with, the key it ends with, the claims. */
function callAndAnswer(rule, answer, database, call) {
  const first = finalize(rule, database, call);
  const asked = first.outcome === "asked" ? ["asked"] : [];
  if (!["asked", "differs", "taken"].includes(first.outcome)) return { ...first, key: call.key, claims: [] };
  const chosen = answer(first, call.work);
  if (chosen === "stop") return { ...first, outcome: "stopped", key: call.key, claims: asked };
  if (first.outcome === "differs" && chosen !== "new") return { ...first, key: call.key, claims: [] };
  const key = chosen === "new" ? `${KEY}-${call.work}-${call.computer}` : addressOf(rule, chosen.id);
  const second = finalize(rule, database, { ...call, key });
  const noWayOn = second.outcome === "asked" || (chosen !== "new" && second.id !== chosen.id);
  return { ...second, key, claims: noWayOn ? [...asked, "the answer to the question is not taken"] : asked };
}

/**
 * What a finished call did to the work: it wrote into another one, or made a second record of its own. What the old
 * version did is not held against a rule.
 */
function callClaims(before, result, work) {
  if (before.old) return [];
  if (result.outcome === "stored" && !isOwnWork(result.id, work)) return ["mixed with another work"];
  if (result.outcome === "repeat" && !isOwnWork(result.id, work)) return ["answered with another work's record"];
  if (result.outcome === "absent" && before.deleted.some(({ id }) => isOwnWork(id, work))) {
    return ["a deleted record is told as one that is not here"];
  }
  if (result.outcome !== "made") return [];
  if (before.rows.some(({ id }) => isOwnWork(id, work))) return ["second record of one work"];
  return before.deleted.some(({ id }) => isOwnWork(id, work)) ? ["deleted work made again"] : [];
}

const isStoredAsItsOwn = ({ outcome, id, work }) =>
  ["made", "stored", "repeat"].includes(outcome) && isOwnWork(id, work);

/** The call that made the record of a work at its home; none where the old version wrote it into another record. */
const madeAtHome = (state, work) =>
  state.calls.find((call) => call.work === work && call.computer === HOME[work] && isStoredAsItsOwn(call));

/**
 * The key an Agent sends. At home the one its work ended with. Elsewhere the key it was given, or, if it reads the
 * record first, the one the record shows; "ahead" sends the address even where the file has not come yet.
 */
function keyOf(rule, agent, state, { work, computer }) {
  const { id: made, key: given } = madeAtHome(state, work) ?? { key: KEY };
  const { rows, old } = state.databases[computer];
  if (computer === HOME[work] || old || agent.sends === "the key") return given;
  const row = rows.find(({ id }) => id === made);
  if (agent.sends === "ahead" || !row) return addressOf(rule, made);
  return row.key;
}

/** Whether a work can make a call here: at home a start once and a finish; elsewhere to go on with an open record. */
function canCall(agent, state, { work, computer, open }) {
  if (computer === HOME[work]) return !open || !state.calls.some((call) => call.work === work);
  const made = madeAtHome(state, work);
  if (!made) return false;
  const { rows, deleted, old } = state.databases[computer];
  if (agent.sends === "ahead") return !old;
  const goesOn = rows.some((row) => row.id === made.id && row.open);
  return goesOn || (!open && deleted.some(({ id }) => id === made.id));
}

// --- the steps ------------------------------------------------------------------------------------------------------

const CALLS = [...COMPUTERS.map((computer) => ({ work: "a", computer })), { work: "b", computer: "B" }].flatMap(
  (call) => [true, false].map((open) => ({ ...call, open })),
);

const withDatabase = (state, computer, database, calls = state.calls) => ({
  databases: { ...state.databases, [computer]: database },
  calls,
});

function* firstCalls(rule, agent, projects, state) {
  for (const call of CALLS) {
    const { work, computer, open } = call;
    const label = `${open ? "start" : "finish"} ${work} on ${computer}`;
    if (state.calls.some((made) => made.label === label) || !canCall(agent, state, call)) continue;
    const before = state.databases[computer];
    const sent = { ...call, project: projects[work], key: keyOf(rule, agent, state, call) };
    const result = callAndAnswer(rule, ANSWERS[agent.answers], before, sent);
    const { outcome, id, key } = result;
    const calls = [...state.calls, { label, work, computer, open, outcome, id, key }];
    const claims = [...result.claims, ...callClaims(before, result, work)];
    calls.sort((left, right) => (left.label < right.label ? -1 : 1));
    yield [label, withDatabase(state, computer, result.database, calls), claims];
  }
}

/** What a question to a call sent again is, where this computer stored that very call: today it is answered. */
function repeatAsked({ rows, deleted, imported }, row, call) {
  const keysHere = [...rows.map(firstKeyOf), ...deleted.flatMap(({ keys }) => keys)];
  const isAlone = keysHere.filter((key) => key === firstKeyOf(row)).length === 1;
  if (!row.print && !imported && isAlone) return "a repeat is asked where nothing was ever imported";
  if (!row.print && isOwnWork(row.text, call.work) && row.open === call.open) return ASKED_AFTER_UPGRADE;
  return row.print === printOf(call) ? "a repeat is asked" : "asked";
}

/** A call that was stored is sent again as it was, on its computer or on another one that knows the record. */
function* resentCalls(rule, agent, projects, state) {
  for (const call of state.calls.filter(isStoredAsItsOwn)) {
    for (const computer of COMPUTERS) {
      const before = state.databases[computer];
      const isKnown = [...before.rows, ...before.deleted].some(({ id }) => id === call.id);
      const isMade = computer === call.computer;
      if (before.old || !isKnown) continue;
      const sent = { ...call, computer, project: projects[call.work] };
      const result = callAndAnswer(rule, ANSWERS[agent.answers], before, sent);
      const row = before.rows.find(({ id }) => id === call.id);
      const claims = [
        ...result.claims.map((claim) => (claim === "asked" && isMade && row ? repeatAsked(before, row, call) : claim)),
        ...callClaims(before, result, call.work),
      ];
      yield [`resend on ${computer}: ${call.label}`, withDatabase(state, computer, result.database), claims];
    }
  }
}

function* importSteps(rule, state) {
  for (const from of COMPUTERS) {
    const file = exportOf(rule, state.databases[from]);
    for (const into of COMPUTERS.filter((computer) => computer !== from)) {
      const before = state.databases[into];
      if (file.length === 0 || (before.old && !state.databases[from].old)) continue;
      const after = importFile(rule, before, file);
      const isDeleted = (sent) => before.deleted.some(({ id }) => id === sent.id);
      const isLost = (sent) => !isDeleted(sent) && !after.rows.some(({ id }) => id === sent.id);
      yield [
        `import ${from} -> ${into}`,
        withDatabase(state, into, after),
        !before.old && file.some(isLost) ? ["row lost"] : [],
      ];
    }
  }
}

function* otherSteps(rule, state) {
  for (const computer of COMPUTERS) {
    const database = state.databases[computer];
    if (database.old) yield [`upgrade ${computer}`, withDatabase(state, computer, upgrade(rule, database)), []];
    for (const row of database.rows) {
      yield [`delete ${row.id} on ${computer}`, withDatabase(state, computer, deleteRow(database, row)), []];
    }
  }
}

/** What each row's first key is after the files of A and B came to C in either order: it may not differ. */
function orderClaims(rule, { databases: { A, B } }) {
  const inOrder = (...from) =>
    from.reduce((database, each) => importFile(rule, database, exportOf(rule, each)), emptyDatabase());
  const [ab, ba] = [inOrder(A, B), inOrder(B, A)].map(({ rows }) => rows.map((row) => [row.id, row.key, row.first]));
  return JSON.stringify(ab) === JSON.stringify(ba) ? [] : ["import order changes the rows or their keys"];
}

function* stepsOf(rule, agent, projects, state) {
  yield* firstCalls(rule, agent, projects, state);
  yield* resentCalls(rule, agent, projects, state);
  yield* importSteps(rule, state);
  yield* otherSteps(rule, state);
}

function modelOf(rule, agent, projects, old) {
  return {
    start: { databases: { A: emptyDatabase(old), B: emptyDatabase(old), C: emptyDatabase() }, calls: [] },
    *steps(state) {
      const isLeftWithoutKey = Object.values(state.databases).some(({ deleted }) =>
        deleted.some(({ keys }) => !keys.length),
      );
      const told = (claim) => (isLeftWithoutKey && !COSTS.includes(claim) ? AFTER_OLD_DELETION : claim);
      for (const [label, next, claims] of stepsOf(rule, agent, projects, state)) yield [label, next, claims.map(told)];
    },
    claimsOf: (state) => orderClaims(rule, state),
  };
}

// --- the runs -------------------------------------------------------------------------------------------------------

const PROJECTS = { "one project": { a: "p", b: "p" }, "two projects": { a: "p", b: "q" } };
const AGENTS = ["the key", "what the record shows", "ahead"].map((sends) => ({ sends, answers: "right" }));
const WORSE = Object.keys(ANSWERS)
  .slice(1)
  .map((answers) => ({ sends: "the key", answers }));
/** Not broken claims: what the rule costs, and what no rule here can know. */
const COSTS = ["asked", ASKED_AFTER_UPGRADE, AFTER_OLD_DELETION];

const limit = Number(process.argv[2] ?? 6);
const only = process.argv[3] ?? "";
const isPlanted = only === "planted";
const chosen = isPlanted
  ? PLANTED
  : Object.fromEntries(Object.entries(RULES).filter(([name]) => name.startsWith(only)));
let survived = 0;
for (const [name, rule] of Object.entries(chosen)) {
  const red = new Set();
  for (const agent of name === "proposed" ? [...AGENTS, ...WORSE] : AGENTS) {
    for (const [where, projects] of Object.entries(PROJECTS)) {
      for (const old of [false, true]) {
        const title = `${name} | sends ${agent.sends}, answers ${agent.answers} | ${where}${old ? ", upgraded" : ""}`;
        const broken = report(title, modelOf(rule, agent, projects, old), limit);
        for (const claim of broken.keys()) if (!COSTS.includes(claim)) red.add(claim);
      }
    }
  }
  const isClean = red.size === 0;
  if (isClean) survived += 1;
  if (isPlanted) console.log(`\n== ${name}: ${isClean ? "NOT CAUGHT" : `red (${[...red].join(", ")})`}`);
}
if (isPlanted) console.log(`\n${Object.keys(PLANTED).length - survived} of ${Object.keys(PLANTED).length} caught`);
