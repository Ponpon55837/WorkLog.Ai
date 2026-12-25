// Every history of `hide` or `snooze` and then up to DEPTH more letters, for every reminder kind, on the real stores and
// against truth.mjs. "upgrade" is a letter: what precedes it is written by the base build, the file is then opened by
// the patched one; "upgrade-paused" is the same with the project paused meanwhile. The hidden state, the number of
// undetermined records and the existence of the reminder are compared after every letter on the patched build.
//   node run-model.mjs [depth] [part/parts]
import { rmSync } from "node:fs";
import process from "node:process";
import { join } from "node:path";
import { base, DAY, folder, mutant, open, patched, Project, tick } from "./world.mjs";
import { KINDS } from "./kinds.mjs";

const DEPTH = Number(process.argv[2] ?? 2);
const [part, parts] = (process.argv[3] ?? "1/1").split("/").map(Number);
const FIRST_FAILURE_ONLY = Boolean(mutant);
const FIRST = ["hide", "snooze"];
const UPGRADES = ["upgrade", "upgrade-paused"];
const PER_STORE = 60;

function histories({ letters }) {
  const all = [];
  const grow = (word) => {
    if (word.length === DEPTH + 1) return all.push(word);
    const upgraded = word.some((letter) => UPGRADES.includes(letter));
    for (const letter of [...letters, ...(upgraded ? [] : UPGRADES)]) grow([...word, letter]);
  };
  for (const letter of FIRST) grow([letter]);
  return all;
}

let states = 0;
let checks = 0;
let skipped = 0;
const failures = [];

function put(run, action) {
  const { p, kind, sourceId, truth } = run;
  if (!truth.exists()) return false;
  p.prefer(kind, sourceId, action);
  const { snoozed_until: until } = p.store.db
    .prepare("SELECT snoozed_until FROM attention_preferences WHERE project_id = ? AND kind = ? AND source_id = ?")
    .get(p.id, kind, sourceId);
  truth.put(action === "snooze" ? Date.parse(until) : Infinity);
  return true;
}

/** The file of a machine that put the same reminder away later, over records this one has not seen. */
function importOther({ p, kind, sourceId }) {
  const bundle = p.export();
  const rows = bundle.tables.attention_preferences;
  const row = rows.find((candidate) => candidate.kind === kind && candidate.source_id === sourceId);
  if (row) {
    row.revision += 1;
    row.updated_at = new Date(tick()).toISOString();
    row.source_revision = "f".repeat(64);
  }
  p.import(bundle);
}

/** Whether the letter can happen here; a history with one that cannot says nothing and is not counted. */
function apply(run, letter) {
  const { p, truth, definition } = run;
  switch (letter) {
    case "hide":
    case "snooze":
      return put(run, letter);
    case "expire":
      tick(8 * DAY);
      return true;
    case "unrelated":
      p.session();
      return true;
    case "undetermined":
      definition.undetermined(p);
      truth.untold += 1;
      return true;
    case "related":
    case "conflict":
      truth.arrived(definition[letter](p, run));
      return true;
    case "touch": {
      const seen = truth.newest();
      if (!seen) return false;
      p.retitle(seen);
      return true;
    }
    case "void": {
      const seen = truth.newest();
      if (!seen) return false;
      truth.void(seen);
      p.void(seen, true);
      return true;
    }
    case "restore":
      if (truth.voided.length === 0) return false;
      p.void(truth.restore(), false);
      return true;
    case "rewrite":
      if (!truth.exists()) return false;
      definition.rewrite(p, run);
      if (definition.checks) truth.checked();
      else truth.rewritten();
      return true;
    case "import":
      importOther(run);
      return true;
  }
  throw new Error(`Unknown letter ${letter}`);
}

function check(run, word, at) {
  const { p, kind, sourceId, truth } = run;
  const item = p.item(kind, sourceId);
  const now = tick(0);
  const wanted = truth.exists() ? (truth.hidden(now) ? "hidden" : "shown") : "gone";
  const got = item ? (item.hidden ? "hidden" : "shown") : "gone";
  const untold = item?.undetermined ?? 0;
  checks += 1;
  if (at === word.length - 1 || run.fresh(at)) states += 1;
  if (wanted === got && (got === "gone" || untold === truth.untold)) return true;
  failures.push(
    `${run.name}：${word.slice(0, at + 1).join(" → ")}｜真值 ${wanted}(${truth.untold})，實際 ${got}(${untold})`,
  );
  return false;
}

function play(run, from, to, checked) {
  for (let at = from; at < to; at += 1) {
    if (!apply(run, run.word[at])) {
      skipped += 1;
      return false;
    }
    if (checked && !check(run, run.word, at)) return false;
  }
  return true;
}

const seenStates = new Set();
function start(store, name, definition, word, number) {
  const p = new Project(store, `Apiary ${number}`);
  const run = { p, name, definition, word, ...definition.setup(p) };
  run.fresh = (at) => {
    const key = `${name}|${word.slice(0, at + 1).join()}`;
    if (at === word.length - 1 || seenStates.has(key)) return false;
    seenStates.add(key);
    return true;
  };
  return run;
}

const work = Object.entries(KINDS).flatMap(([name, definition]) =>
  histories(definition).map((word) => ({ name, definition, word })),
);
const mine = work.filter((_, index) => index % parts === part - 1);
const cut = ({ word }) => word.findIndex((letter) => UPGRADES.includes(letter));

function batches(list) {
  const groups = [];
  for (let at = 0; at < list.length; at += PER_STORE) groups.push(list.slice(at, at + PER_STORE));
  return groups;
}

const done = () => FIRST_FAILURE_ONLY && failures.length > 0;
for (const batch of batches(mine.filter((entry) => cut(entry) < 0))) {
  if (done()) break;
  const path = join(folder("machine"), "work.db");
  const store = open(patched, path);
  batch.forEach(({ name, definition, word }, number) => {
    if (!done()) play(start(store, name, definition, word, number), 0, word.length, true);
  });
  store.close();
  rmSync(path, { force: true });
}
for (const batch of batches(mine.filter((entry) => cut(entry) >= 0))) {
  if (done()) break;
  const path = join(folder("machine"), "work.db");
  const old = open(base, path);
  const runs = batch.flatMap((entry, number) => {
    const run = start(old, entry.name, entry.definition, entry.word, number);
    run.cut = cut(entry);
    return play(run, 0, run.cut, false) ? [run] : [];
  });
  // What the base build shows at the upgrade is the fact the upgrade has to keep.
  for (const run of runs) {
    run.truth.upgraded(run.p.item(run.kind, run.sourceId)?.hidden === true);
    if (run.word[run.cut] === "upgrade-paused") old.updateProject(run.p.id, { status: "paused" });
  }
  old.close();
  const store = open(patched, path);
  for (const run of runs) {
    if (done()) break;
    run.p.store = store;
    if (run.word[run.cut] === "upgrade-paused") store.updateProject(run.p.id, { status: "tracked" });
    if (check(run, run.word, run.cut)) play(run, run.cut + 1, run.word.length, true);
  }
  store.close();
  rmSync(path, { force: true });
}

console.log(
  JSON.stringify({
    histories: mine.length,
    skipped,
    states,
    checks,
    failures: failures.length,
    examples: failures.slice(0, 12),
  }),
);
