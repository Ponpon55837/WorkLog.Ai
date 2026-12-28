// Every history of at most N steps over two computers and an empty one, for each rule of what a key an import brings
// becomes (#659). Breadth first over whole states, so the first history that breaks a claim is a shortest one.
//
//   node docs/experiments/import-keys/model.mjs [steps=6]
//
// A state is one database per computer: rows { id, project, name, key, own, open, text }, the ids and the keys of
// deleted rows, and the calls made. Work a is done on A, work b on B; both Agents choose the key "k". Work a can also
// be finished on another computer, which is what the documentation offers for a start record.

import { performance } from "node:perf_hooks";

const KEY = "k";
const COMPUTERS = ["A", "B", "C"];
const HOME = { a: "A", b: "B" };

/** What the rules differ in; everything else of the model is one code path. */
const RULES = {
  // The product today, with the deletion rule as decided: a deleted key refuses an arriving row too.
  "global (today)": { arrive: (r) => r.key, scope: () => "", keyBlocksImport: true },
  "project + key": { arrive: (r) => r.key, scope: (r) => r.project, keyBlocksImport: true },
  "own id": { arrive: (r) => r.id, scope: () => "" },
  "own id, rows here too": { arrive: (r) => r.id, scope: () => "", rekeysHeld: true },
  "yield, deleted key refuses": { arrive: (r, free) => (free ? r.key : r.id), scope: () => "", keyBlocksImport: true },
  yield: { arrive: (r, free) => (free ? r.key : r.id), scope: () => "" },
  "yield + name": { arrive: (r, free) => (free ? r.name : r.id), scope: () => "", named: true },
  "own id + name": { arrive: (r) => r.id, scope: () => "", named: true, byName: true },
  "own id, takeover names the record": { arrive: (r) => r.id, scope: () => "", takeoverById: true },
  "source + project + key": { arrive: (r) => r.key, scope: (r) => `${r.source} ${r.project}`, bySource: true },
  "source + project + key + takeover": {
    arrive: (r) => r.key,
    scope: (r) => `${r.source} ${r.project}`,
    bySource: true,
    takeover: true,
  },
};

const emptyDatabase = () => ({ rows: [], deletedIds: [], deletedKeys: [] });
const inIdOrder = (left, right) => (left.id < right.id ? -1 : 1);

function holderOf(rule, database, row) {
  return database.rows.find((held) => held.key === row.key && rule.scope(held) === rule.scope(row));
}

/** The row a call under KEY means on this computer, or why it is refused. */
function meant(rule, database, computer, project) {
  if (rule.bySource) {
    const own = holderOf(rule, database, { key: KEY, source: computer, project });
    if (own) return { row: own };
    const started = database.rows.filter((row) => row.key === KEY && row.project === project && row.open);
    return rule.takeover && started.length === 1 ? { row: started[0] } : {};
  }
  const held = holderOf(rule, database, { key: KEY, project });
  if (!held && rule.byName && !database.deletedKeys.includes(`${project} ${KEY}`)) {
    const named = database.rows.filter((row) => row.name === KEY && row.project === project);
    return named.length > 1 ? { refused: true } : { row: named[0] };
  }
  if (!held) return {};
  if (held.project !== project) return { refused: true };
  const sameName = database.rows.filter((row) => row.name === KEY).length;
  if (rule.named && !held.own && held.open && sameName > 1) return { refused: true };
  return { row: held };
}

/** One finalize call: -> { database, outcome, id }. A record's text is the work it was written from. */
function finalize(rule, database, computer, { work, open, project }) {
  const byId = rule.takeoverById && computer !== HOME[work];
  if (byId && database.deletedIds.includes("a@A")) return { database, outcome: "deleted" };
  const { row, refused } = byId
    ? { row: database.rows.find(({ id }) => id === "a@A") }
    : meant(rule, database, computer, project);
  if (refused) return { database, outcome: "refused" };
  if (!row) {
    if (database.deletedKeys.includes(`${project} ${KEY}`)) return { database, outcome: "deleted" };
    const id = `${work}@${computer}`;
    if (database.rows.some((held) => held.id === id)) return { database, outcome: "refused" };
    const made = { id, project, name: KEY, key: KEY, source: computer, own: true, open, text: work };
    return { database: { ...database, rows: [...database.rows, made].sort(inIdOrder) }, outcome: "made", id };
  }
  if (row.open && !open) {
    const rows = database.rows.map((held) => (held === row ? { ...held, open: false, text: work } : held));
    return { database: { ...database, rows }, outcome: "completed", id: row.id };
  }
  if (row.own && row.text === work && row.open === open) return { database, outcome: "repeat", id: row.id };
  return { database, outcome: "refused", id: row.id };
}

/** An import under "newer-wins": a finished copy replaces an open one, the key and the origin here stay. */
function importFile(rule, database, file) {
  const rows = [...database.rows];
  for (const sent of file) {
    if (database.deletedIds.includes(sent.id)) continue;
    if (rule.keyBlocksImport && database.deletedKeys.includes(`${sent.project} ${sent.key}`)) continue;
    const at = rows.findIndex((held) => held.id === sent.id);
    if (at >= 0) {
      if (rows[at].open && !sent.open) rows[at] = { ...rows[at], open: false, text: sent.text };
      if (rule.rekeysHeld) rows[at] = { ...rows[at], key: sent.id };
      continue;
    }
    const asked = rule.named ? { ...sent, key: sent.name } : sent;
    const free =
      holderOf(rule, { rows }, asked) === undefined && !database.deletedKeys.includes(`${sent.project} ${asked.key}`);
    const arrived = { ...sent, own: false, key: rule.arrive(sent, free) };
    if (holderOf(rule, { rows }, arrived) === undefined) rows.push(arrived);
  }
  return { ...database, rows: rows.sort(inIdOrder) };
}

function deleteRow(rule, database, id) {
  const row = database.rows.find((held) => held.id === id);
  const key = rule.named ? row.name : row.key;
  return {
    rows: database.rows.filter((held) => held !== row),
    deletedIds: [...database.deletedIds, id].sort(),
    deletedKeys: [...new Set([...database.deletedKeys, `${row.project} ${key}`])].sort(),
  };
}

const idsOf = (database) => database.rows.map(({ id }) => id).join();

/** The claims about one import: every row sent is here, unless this computer deleted that very row. */
function lostRows(before, after, file) {
  return file.filter(({ id }) => !before.deletedIds.includes(id) && !after.rows.some((row) => row.id === id));
}

/** The next states: [label, state, the claims this step breaks]. */
function* steps(rule, projects, state) {
  const withDatabase = (computer, database, calls = state.calls) => ({
    databases: { ...state.databases, [computer]: database },
    calls,
  });
  for (const work of ["a", "b"]) {
    for (const computer of work === "a" ? COMPUTERS : ["B"]) {
      for (const open of [true, false]) {
        const label = `${open ? "start" : "finish"} ${work} on ${computer}`;
        const call = state.calls.find((made) => made.label === label);
        const database = state.databases[computer];
        // Work a is finished elsewhere only where its start record arrived, or was deleted after it did.
        const started = database.rows.some((row) => row.id === "a@A" && row.open);
        const deleted = database.deletedIds.includes("a@A");
        if (computer !== HOME[work] && (open || !(started || deleted)) && !call) continue;
        if (!call && open && state.calls.some((made) => made.work === work)) continue;
        const result = finalize(rule, database, computer, { work, open, project: projects[work] });
        const broken = [];
        if (!call) {
          const claim = firstCallClaim(database, result, { work, computer, project: projects[work] });
          if (claim) broken.push(claim);
          const made = { label, work, id: result.id, outcome: result.outcome };
          const calls = [...state.calls, made].sort((l, r) => (l.label < r.label ? -1 : 1));
          yield [label, withDatabase(computer, result.database, calls), broken];
          continue;
        }
        if (call.outcome === "refused" || call.outcome === "deleted") continue;
        // A call sent again makes no row, whatever happened in between.
        if (result.outcome === "made") {
          broken.push(database.deletedIds.includes(call.id) ? "deleted work made again" : "resend made a second row");
        } else if (result.id && result.id !== call.id) broken.push("resend reached another record");
        yield [`resend: ${label}`, withDatabase(computer, result.database), broken];
      }
    }
  }
  for (const from of COMPUTERS) {
    const file = state.databases[from].rows;
    if (file.length === 0) continue;
    for (const into of COMPUTERS) {
      if (into === from) continue;
      const before = state.databases[into];
      const after = importFile(rule, before, file);
      yield [`import ${from} -> ${into}`, withDatabase(into, after), lostRows(before, after, file).map(() => "row lost")];
    }
  }
  for (const computer of COMPUTERS) {
    for (const { id } of state.databases[computer].rows) {
      yield [`delete ${id} on ${computer}`, withDatabase(computer, deleteRow(rule, state.databases[computer], id)), []];
    }
  }
}

/**
 * What a first call broke. "(ambiguous)" marks the histories a call cannot be told apart in: this computer has its own
 * row under the key, or exactly one imported row of the call's project, and the call carries the key and nothing else.
 */
function firstCallClaim(database, result, { work, computer, project }) {
  const named = database.rows.filter((row) => row.name === KEY && row.project === project);
  const ambiguous = named.some((row) => row.own) || named.length === 1 ? " (ambiguous)" : "";
  const elsewhere = computer !== HOME[work];
  if (result.outcome === "completed" && !result.id.startsWith(work)) return `mixed with another work${ambiguous}`;
  if (result.outcome === "refused") {
    if (result.id?.startsWith(work)) return undefined;
    return `call refused${ambiguous || (named.length > 1 ? " (two records of the name)" : "")}`;
  }
  if (elsewhere && result.outcome === "made" && database.deletedIds.includes("a@A")) return "deleted work made again";
  if (elsewhere && result.outcome === "made") return "start record left open, second row made";
  return undefined;
}

/** The files of A and B, brought to a copy of the empty computer in both orders, leave the same rows. */
function orderMatters(rule, { databases: { A, B } }) {
  const inOrder = (first, second) =>
    idsOf(importFile(rule, importFile(rule, emptyDatabase(), first.rows), second.rows));
  return inOrder(A, B) !== inOrder(B, A);
}

function explore(rule, projects, limit) {
  const start = { databases: { A: emptyDatabase(), B: emptyDatabase(), C: emptyDatabase() }, calls: [] };
  const seen = new Set([JSON.stringify(start)]);
  const broken = new Map();
  let transitions = 0;
  const note = (claim, path) => {
    const known = broken.get(claim);
    if (known) known.count += 1;
    else broken.set(claim, { count: 1, path });
  };
  let frontier = [{ state: start, path: [] }];
  for (let step = 1; step <= limit; step += 1) {
    const next = [];
    for (const { state, path } of frontier) {
      for (const [label, after, claims] of steps(rule, projects, state)) {
        transitions += 1;
        const taken = [...path, label];
        for (const claim of claims) note(claim, taken);
        const key = JSON.stringify(after);
        if (seen.has(key)) continue;
        seen.add(key);
        if (orderMatters(rule, after)) note("import order changes the rows", taken);
        if (step < limit) next.push({ state: after, path: taken });
      }
    }
    frontier = next;
  }
  return { states: seen.size, transitions, broken };
}

const limit = Number(process.argv[2] ?? 6);
for (const [where, projects] of [
  ["one project", { a: "p", b: "p" }],
  ["two projects", { a: "p", b: "q" }],
]) {
  for (const [name, rule] of Object.entries(RULES)) {
    const began = performance.now();
    const { states, transitions, broken } = explore(rule, projects, limit);
    const seconds = ((performance.now() - began) / 1000).toFixed(1);
    console.log(`\n${where} | ${name} | steps ${limit}, states ${states}, transitions ${transitions}, ${seconds}s`);
    if (broken.size === 0) console.log("  0 broken");
    for (const [claim, { count, path }] of broken) console.log(`  ${claim}: ${count}  shortest: ${path.join("; ")}`);
  }
}
