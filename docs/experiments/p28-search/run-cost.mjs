/*
 * node run-cost.mjs [part ...] : milliseconds on this machine and VM steps (exact) of the prototype and of today's index
 * on the same rows. It needs Node 26 (`StatementSync.stat`). Each part is a process of its own, one at a time: times are compared.
 */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { rmSync } from "node:fs";
import { performance } from "node:perf_hooks";
import { StatementSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { resetProjection } from "../../../packages/storage/dist/projector/projector.js";
import { SearchRepository } from "../../../packages/storage/dist/search-repository.js";
import { runImmediateTransaction } from "../../../packages/storage/dist/sqlite-transaction.js";
import { createSearch } from "./projection.mjs";
import { createReaders } from "./readers.mjs";
import { all, open, settle, slice, WORDS } from "./world.mjs";

let counting = false;
let steps = 0;
for (const name of ["run", "get", "all"]) {
  const act = StatementSync.prototype[name];
  StatementSync.prototype[name] = function (...values) {
    if (!counting) return act.apply(this, values);
    const before = this.stat("vmStep");
    try {
      return act.apply(this, values);
    } finally {
      steps += this.stat("vmStep") - before;
    }
  };
}
const { iterate } = StatementSync.prototype;
StatementSync.prototype.iterate = function* (...values) {
  const before = counting && this.stat("vmStep");
  try {
    yield* iterate.apply(this, values);
  } finally {
    if (counting) steps += this.stat("vmStep") - before;
  }
};
const timed = (act) => {
  const started = performance.now();
  act();
  return performance.now() - started;
};
const median = (act, n = 7) => Array.from({ length: n }, () => timed(act)).sort((a, b) => a - b)[n >> 1];
const counted = (act) => {
  [counting, steps] = [true, 0];
  try {
    act();
  } finally {
    counting = false;
  }
  return steps;
};
const n_ = (n) => Math.round(n).toLocaleString("en-US");
const ms = (n) => `${n < 10 ? n.toFixed(2) : n_(n)} ms`;

const FILLER = Array.from({ length: 4_000 }, (_, i) => `w${(i * 7919) % 4_000}`);
/** Sessions s<from>..: about eight chunks of 100 words; one Knowledge record for each four Sessions. */
function seed(db, from, count, { project = "p", every = 4 } = {}) {
  const text = (i, k, n) => Array.from({ length: n }, (_, j) => ((i + j + k) % 9 === 0 ? WORDS[(i * 3 + j + k) % WORDS.length] : FILLER[(i * 31 + j * 17 + k * 101) % FILLER.length])).join(" ");
  const session = db.prepare(`INSERT INTO sessions (id, project_id, idempotency_key, title, summary, status, completed_at, created_at, updated_at, work_summary_json, changed_files_json, git_branch)
    VALUES (?1, ?2, ?1, ?3, ?4, 'finalized', ?5, ?5, ?5, ?6, ?7, 'main')`);
  const event = db.prepare("INSERT INTO work_events (id, session_id, type, summary, occurred_at) VALUES (?1, ?2, 'note', ?3, ?4)");
  const knowledge = db.prepare(`INSERT INTO knowledge (id, project_id, idempotency_key, kind, title, body, created_at, updated_at, references_json, tags_json)
    VALUES (?1, ?2, ?1, 'decision', ?3, ?4, ?5, ?5, ?6, '["tag"]')`);
  runImmediateTransaction(db, () => {
    db.prepare("INSERT OR IGNORE INTO projects (id, name, root_path, status, created_at, updated_at) VALUES (?1, ?1, '/synthetic/' || ?1, 'tracked', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z')").run(project);
    for (let i = from; i < from + count; i += 1) {
      const at = new Date(Date.UTC(2026, 0, 1) + i * 600_000).toISOString();
      const files = JSON.stringify([0, 1, 2, 3].map((k) => `src/m${(i + k) % 40}/file-${(i * 4 + k) % 2_000}.ts`));
      session.run(`s${i}`, project, text(i, 0, 8), text(i, 1, 60), at, JSON.stringify({ outcomes: [text(i, 2, 40)], decisions: [text(i, 3, 30)], nextSteps: [text(i, 4, 20)] }), files);
      event.run(`e${i}`, `s${i}`, text(i, 5, 20), at);
      if (i % every === 0) knowledge.run(`k${i}`, project, text(i, 6, 8), text(i, 7, 80), at, files);
    }
  });
}
const size = (db, prefix) =>
  Object.fromEntries(["chunks", "paths", "fts"].map((name) => [name, all(db, `SELECT COALESCE(SUM(pgsize), 0) AS n FROM dbstat WHERE name LIKE '%${prefix}_${name}%'`)[0].n]));
const mb = (n) => `${(n / 2 ** 20).toFixed(2)} MB`;
const QUERIES = { word: "alpha", "two words": "search index", Chinese: "查詢索引", "no match": "nothingmatches", "error text": "SQLITE_BUSY database is locked" };

function world({ W = 12 } = {}) {
  const projection = createSearch({ W });
  return { ...open(), projection };
}
/** Today's own maintenance off: its triggers write a dirty row for each fact, which the prototype does not need. */
const slices = (w, maxEntities = 500) => {
  let longest = 0;
  const total = timed(() => {
    for (let i = 0; i < 100_000; i += 1) {
      let units = 0;
      longest = Math.max(longest, timed(() => (units += slice(w.db, w.projection, "changes", maxEntities))));
      longest = Math.max(longest, timed(() => (units += slice(w.db, w.projection, "walk", maxEntities))));
      if (all(w.db, "SELECT 1 FROM projection_walks").length === 0 && units === 0) return;
    }
  });
  return { total, longest };
};

const whole = (n) => (w) => {
  const { db, projection } = w;
  const today = new SearchRepository(db);
  seed(db, 0, n);
  today.syncIndex();
  const old = median(() => today.rebuildIndex(), n > 5_000 ? 1 : 3);
  const first = slices(w);
  const reset = timed(() => runImmediateTransaction(db, () => (resetProjection(db, projection), db.exec("SELECT 1"))));
  const again = n > 5_000 ? undefined : slices(w);
  if (!again) settle(db, projection);
  const documents = n + Math.ceil(n / 4);
  console.log(`  ${n_(documents)} documents, ${n_(all(db, "SELECT COUNT(*) AS n FROM p28_search_chunks")[0].n)} chunks`);
  console.log(`  full rebuild: today ${ms(old)}; prototype, first build ${ms(first.total)} (longest slice of 500: ${ms(first.longest)}); emptying ${ms(reset)}${again ? `, again ${ms(again.total)}` : ''}`);
  const [a, b] = [size(db, "p28_search"), size(db, "search")];
  for (const name of ["chunks", "paths", "fts"]) console.log(`  ${name}: prototype ${mb(a[name])}, today ${mb(b[name] - a[name])}`);
  const readers = createReaders(db, { projection, catchUp: { budgetMs: 50, maxEntities: 50 } });
  for (const [kind, ask] of [["recall", (q) => (index) => index.recall({ q, limit: 10 })], ["Knowledge", (q) => (index) => index.rankKnowledge({ q, status: "active", limit: 10 })], ["related work", (q) => (index) => index.recall({ q, projectId: "p", types: ["session"], limit: 20 })]])
    for (const [name, q] of Object.entries(QUERIES)) {
      const act = ask(q);
      console.log(`  ${kind}, ${name}: today ${ms(median(() => act(today)))}, ${n_(counted(() => act(today)))} steps; prototype ${ms(median(() => act(readers)))}, ${n_(counted(() => act(readers)))} steps`);
    }
  const byPath = (index) => index.recall({ paths: ["src/m1/file-1.ts"], limit: 10 });
  console.log(`  recall by path: today ${ms(median(() => byPath(today)))}, ${n_(counted(() => byPath(today)))} steps; prototype ${ms(median(() => byPath(readers)))}, ${n_(counted(() => byPath(readers)))} steps`);
  // One document changed: a word of the title; and a new one.
  let serial = 0;
  const edit = db.prepare("UPDATE sessions SET title = ? WHERE id = ?");
  const one = (act, sync) => {
    const times = [];
    for (let i = 0; i < 21; i += 1) {
      act((serial += 1));
      times.push(timed(sync));
    }
    return times.sort((a, b) => a - b)[10];
  };
  const change = (i) => void edit.run(`Synthetic title ${i}`, `s${(i * 37) % n}`);
  const added = (i) => seed(db, n + i, 1);
  for (const [name, act] of [["one title changed", change], ["one new Session", added]]) {
    const mine = one(act, () => slice(db, projection, "changes"));
    today.syncIndex();
    const theirs = one(act, () => today.syncIndex());
    slices(w);
    console.log(`  catching up, ${name}: today ${ms(theirs)}; prototype ${ms(mine)}`);
  }
  change(1);
  console.log(`  steps of catching up one: prototype ${n_(counted(() => slice(db, projection, "changes")))}; today ${n_(counted(() => today.syncIndex()))}`);
  const before = n + 1_000;
  const imported = timed(() => seed(db, before, 4_000));
  const answer = createReaders(db, { projection, catchUp: { budgetMs: 50, maxEntities: 50 } });
  const wait = timed(() => assert.equal(answer.recall({ q: "alpha", limit: 10 }).pending.reason, "behind"));
  const mine = slices(w);
  const theirs = timed(() => today.recall({ q: "alpha", limit: 10 }));
  console.log(`  after 5,000 new documents (written in ${ms(imported)}): first search today ${ms(theirs)}; prototype ${ms(wait)} and "behind", then ${ms(mine.total)} in slices (longest ${ms(mine.longest)})`);
  console.log(`  'optimize' ${ms(timed(() => db.exec("INSERT INTO p28_search_fts (p28_search_fts) VALUES ('optimize')")))}`);
  console.log(`  DELETE FROM the full-text table ${ms(timed(() => db.exec("BEGIN; DELETE FROM p28_search_fts; ROLLBACK")))}; 'delete-all' ${ms(timed(() => db.exec("BEGIN; INSERT INTO p28_search_fts (p28_search_fts) VALUES ('delete-all'); ROLLBACK")))}`);
  const names = all(db, "SELECT name FROM sqlite_master WHERE type = 'trigger' AND name LIKE 'trg_search_%'").map(({ name }) => `DROP TRIGGER ${name};`).join("");
  console.log(`  the migration (drop 12 triggers and four tables) ${ms(timed(() => db.exec(`BEGIN IMMEDIATE; ${names} DROP TABLE search_dirty; DROP TABLE search_chunks; DROP TABLE search_paths; DROP TABLE search_fts; COMMIT`)))}`);
};
/** The project renamed: every document of it again. Knowledge is walked by `expand`; the time for each tells whether it is linear. */
const rename = (n, every, walkIndex = false) => (w) => {
  w.projection = createSearch({ walkIndex });
  seed(w.db, 0, n, { every });
  slices(w);
  runImmediateTransaction(w.db, () => w.db.prepare("UPDATE projects SET name = 'q' WHERE id = 'p'").run());
  const { total, longest } = slices(w);
  const documents = n + Math.ceil(n / every);
  console.log(`  ${n_(n)} Sessions, ${n_(documents - n)} Knowledge records: ${ms(total)}, ${ms(total / documents)} each (longest slice ${ms(longest)})`);
};
const width = (W) => (w) => {
  const { db } = w;
  w.projection = createSearch({ W });
  seed(db, 0, 5_000);
  const times = [slices(w).total];
  for (let i = 0; i < 2; i += 1) {
    runImmediateTransaction(db, () => (resetProjection(db, w.projection), db.exec("SELECT 1")));
    times.push(slices(w).total);
  }
  db.exec("INSERT INTO p28_search_fts (p28_search_fts) VALUES ('optimize')");
  const { chunks, fts } = size(db, "p28_search");
  console.log(`  W = ${W}: full-text ${mb(fts)}, chunks ${mb(chunks)}, build ${times.map(ms).join(", ")}`);
};
const parts = {
  "1,000 Sessions": whole(1_000),
  "20,000 Sessions": whole(20_000),
  "rename 2,000 and 500": rename(2_000, 4),
  "rename 2,000 and 2,000": rename(2_000, 1),
  "rename 8,000 and 8,000": rename(8_000, 1),
  "rename 8,000 and 8,000, Knowledge read by the index of walk_seq": rename(8_000, 1, true),
  "rename 20,000 and 5,000": rename(20_000, 4),
  ...Object.fromEntries([4, 10, 12, 13, 16].map((W) => [`width ${W}`, width(W)])),
};
if (process.env.PART) {
  const w = world();
  try {
    parts[process.env.PART](w);
  } finally {
    w.store.close();
    rmSync(w.directory, { recursive: true, force: true });
  }
} else {
  const asked = process.argv.slice(2);
  for (const name of Object.keys(parts).filter((each) => asked.length === 0 || asked.some((part) => each.startsWith(part)))) {
    console.log(name);
    const child = spawn(process.execPath, [fileURLToPath(import.meta.url)], { env: { ...process.env, PART: name }, stdio: "inherit" });
    const code = await new Promise((resolve) => child.on("close", resolve));
    if (code) process.exitCode = 1;
  }
}
void settle;
