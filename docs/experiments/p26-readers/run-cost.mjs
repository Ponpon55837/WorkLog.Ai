/*
 * node run-cost.mjs [part ...] : VM steps (exact) and milliseconds (this machine, median of 5) of each statement, and the
 * product's readers of today on the same data. Each part is a process of its own; two at a time.
 */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { performance } from "node:perf_hooks";
import { StatementSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { CaseWorld, DAY, START } from "./case-world.mjs";
import { h48 } from "./projection.mjs";

/** Steps by statement: the prototype of every statement counts while `counted` is set. */
let counted;
const { run, get, all, iterate } = StatementSync.prototype;
const note = (statement, before) => {
  const steps = statement.stat("vmStep") - before;
  const text = statement.sourceSQL;
  counted.set(text, (counted.get(text) ?? 0) + steps);
};
for (const [name, act] of Object.entries({ run, get, all }))
  StatementSync.prototype[name] = function (...values) {
    if (!counted) return act.apply(this, values);
    const before = this.stat("vmStep");
    try {
      return act.apply(this, values);
    } finally {
      note(this, before);
    }
  };
StatementSync.prototype.iterate = function* (...values) {
  const before = counted && this.stat("vmStep");
  try {
    yield* iterate.apply(this, values);
  } finally {
    if (counted) note(this, before);
  }
};
const KINDS = [
  ["totals", /GROUP BY sp\.verification_status/], ["spellings", /GROUP BY path_exact/], ["attention", /IN \('failed', 'not_run'\)/],
  ["detail", /file_count FROM session_paths/], ["rank", /SELECT \* FROM path_stats/], ["period", /WITH touched/],
  ["direct files", /SELECT path_key FROM path_stats/], ["heads", /verification_status FROM session_paths INDEXED BY idx_session_paths_narrow/],
];
function measure(act) {
  const steps = new Map();
  counted = steps;
  let value;
  try {
    value = act();
  } finally {
    counted = undefined;
  }
  const times = Array.from({ length: 5 }, () => {
    const started = performance.now();
    act();
    return performance.now() - started;
  }).sort((a, b) => a - b);
  const of = {};
  let total = 0;
  for (const [text, n] of steps) {
    total += n;
    const kind = KINDS.find(([, pattern]) => pattern.test(text))?.[0];
    if (kind) of[kind] = (of[kind] ?? 0) + n;
  }
  return { value, total, ms: times[2], of };
}
const n_ = (n) => n.toLocaleString("en-US");
const line = (name, { total, ms, of }) => console.log(`  ${name}: ${n_(total)} steps, ${ms.toFixed(ms < 10 ? 2 : 0)} ms ${Object.entries(of).map(([kind, n]) => `${kind} ${n_(n)}`).join("; ")}`);

/** `n` Sessions that touch src/hot.ts, each with four files of 2,000 others. `items` open items of each Session. */
function fill(w, project, n, { status = () => "passed", decisions = false, items = 0 } = {}) {
  const pool = (i) => `src/m${i % 40}/file-${i % 2_000}.ts`;
  w.db.exec("BEGIN");
  for (let s = 0; s < n; s += 1)
    w.session(project, ["src/hot.ts", ...[0, 1, 2, 3].map((i) => pool(s * 4 + i))], { at: Math.floor((s * 60 * DAY) / n), status: status(s) });
  if (decisions) w.db.exec(`UPDATE sessions SET work_summary_json = '{"decisions":["d","e","f"]}'`);
  if (items > 0) {
    const insert = w.db.prepare(`INSERT INTO outstanding_items (id, project_id, source_session_id, position, text, status, created_at, updated_at)
      SELECT s.id || '-' || ?1, s.project_id, s.id, ?1, 't', 'pending', s.completed_at, s.completed_at FROM sessions s`);
    for (let i = 0; i < items; i += 1) insert.run(i);
  }
  w.db.exec("COMMIT");
  w.settle();
  w.db.exec("ANALYZE");
}
const pages = (ask, key) => {
  const results = {};
  for (const [name, after] of [["next", 5], ["deep", 900]]) {
    let cursor;
    for (let seen = 0; seen < after; ) {
      const page = ask(cursor, Math.min(100, after - seen));
      seen += key(page).items.length;
      cursor = key(page).completeness.nextCursor;
    }
    results[name] = measure(() => ask(cursor, 5));
  }
  return results;
};
const list = (answer) => answer.files?.[0].recent ?? answer;

const history = (n) => (w) => {
  const p = w.project("p");
  fill(w, p, n, { status: (s) => (s === 0 ? "failed" : "passed") });
  const readers = w.readers();
  const steps = {};
  for (const match of ["key", "exact"]) {
    const ask = (cursor, limit = 5) => readers.fileHistory({ project: p, paths: ["src/hot.ts"], match, limit, cursor });
    const all_ = { first: measure(() => ask()), ...pages(ask, list) };
    for (const [name, result] of Object.entries(all_)) {
      line(`${match} ${name}`, result);
      steps[`${match} ${name}`] = result.of.detail;
    }
    console.log(`    totals ${(all_.first.of.totals / n).toFixed(1)} a Session; the bound 35n + 500: ${all_.first.of.totals <= 35 * n + 500 ? "held" : "NOT held"}`);
    assert.equal(all_.next.of.totals ?? all_.next.of.spellings ?? all_.next.of.attention, undefined, "a next page ran more than the detail");
  }
  const ask = (cursor, limit = 5) => w.store.getFileHistory({ projectRoot: p.rootPath, paths: ["src/hot.ts"], limit, cursor });
  assert.equal(ask().files[0].totals.sessions, n);
  line("today, first", measure(() => ask()));
  for (const [name, result] of Object.entries(pages(ask, list))) line(`today, ${name}`, result);
  console.log(`DETAIL ${JSON.stringify(steps)}`);
};
const hot = (n) => (w) => {
  const p = w.project("p");
  fill(w, p, n);
  const readers = w.readers();
  const since = START + 30 * DAY;
  // Fills the search index that the readers of today need.
  w.store.getHotspots({ timeZone: "UTC" });
  const hints = [readers.hints({ project: p, paths: ["src/hot.ts"], since }), w.store.hotspots.hints("p", ["src/hot.ts"], since + 30 * DAY)];
  assert.equal(hints[0].items[0].sessionCount, hints[1][0].sessionCount);
  line("hints of one path", measure(() => readers.hints({ project: p, paths: ["src/hot.ts"], since })));
  line("hints of one path, today", measure(() => w.store.hotspots.hints("p", ["src/hot.ts"], since + 30 * DAY)));
  const period = { from: "2026-01-20", to: "2026-02-10", timeZone: "UTC" };
  const range = { from: Date.UTC(2026, 0, 20), before: Date.UTC(2026, 1, 11) };
  const [{ rows }] = [w.db.prepare("SELECT COUNT(*) AS rows FROM session_paths WHERE completed_at >= ? AND completed_at < ?").get(range.from, range.before)];
  for (const groupBy of ["file", "directory"])
    for (const [name, mine, theirs] of [["all time", {}, {}], ["22 days", { range }, period]]) {
      const ours = measure(() => readers.hotspots({ projectId: p.id, groupBy, limit: 20, ...mine }));
      const today = measure(() => w.store.getHotspots({ projectId: p.id, groupBy, limit: 20, timeZone: "UTC", ...theirs }));
      line(`${groupBy}, ${name}`, ours);
      line(`${groupBy}, ${name}, today`, today);
      assert.deepEqual(ours.value.items.map((each) => each.sessionCount), today.value.items.map((each) => each.sessionCount), "the same counts");
      if (ours.of.period) console.log(`    ${(ours.of.period / (mine.range ? rows : n * 5)).toFixed(1)} steps a row read`);
    }
};
const parts = {
  "history 1,000": history(1_000),
  "history 20,000": history(20_000),
  "hotspots 1,000": hot(1_000),
  "hotspots 20,000": hot(20_000),
  "totals of Sessions with decisions and open items": (w) => {
    const p = w.project("p");
    fill(w, p, 1_000, { decisions: true, items: 3 });
    for (let i = 0; i < 1; i += 1) {
      const { of } = measure(() => w.readers().fileHistory({ project: p, paths: ["src/hot.ts"] }));
      console.log(`  1,000 Sessions, 3 decisions and 3 open items each: totals ${n_(of.totals)} steps, ${(of.totals / 1_000).toFixed(1)} a Session; the bound 35n + 500 is ${n_(35_500)}: ${of.totals <= 35_500 ? "held" : "NOT held"}`);
    }
  },
  "attention, ranking": (w) => {
    const p = w.project("p");
    fill(w, p, 2_000, { status: (s) => (s === 0 ? "failed" : "passed") });
    const { of } = measure(() => w.readers().fileHistory({ project: p, paths: ["src/hot.ts"] }));
    console.log(`  2,000 Sessions, the only failed one the oldest: attention ${n_(of.attention)} steps`);
    const insert = w.db.prepare("INSERT INTO path_stats (project_id, path_key, session_count, failed_count, not_run_count, last_changed_at) VALUES (?, ?, ?, 0, 0, ?)");
    for (const size of [1_000, 10_000, 100_000])
      for (const order of ["equal", "rising"]) {
        w.db.exec("BEGIN; DELETE FROM path_stats");
        for (let i = 0; i < size; i += 1) insert.run("p", `src/${String(i).padStart(6, "0")}.ts`, order === "equal" ? 1 : i + 1, START);
        w.db.exec("COMMIT");
        const result = measure(() => w.readers({ catchUp: false }).hotspots({ projectId: "p", limit: 20 }));
        console.log(`  ranking ${n_(size)} paths, counts ${order}: ${n_(result.of.rank)} steps (${(result.of.rank / size).toFixed(1)} a path), ${result.ms.toFixed(1)} ms`);
      }
  },
  "directory of 20,000 and 20,001 files": (w) => {
    const p = w.project("p");
    w.db.exec("BEGIN");
    for (let s = 0; s < 1_000; s += 1) w.session(p, Array.from({ length: 20 }, (_, i) => `src/f${s * 20 + i}.ts`), { at: s });
    w.db.exec("COMMIT");
    w.settle();
    const ask = (cursor) => w.readers().members({ projectId: "p", groupBy: "directory", key: "src", limit: 20, cursor });
    const at = measure(() => ask());
    line(`|P| = 20,000 (${at.value.driver})`, at);
    const bound = 26 * 20_000 + 26 * 20 * 21;
    console.log(`    the bound 26|P| + 26*20*(page + 1) is ${n_(bound)}: ${at.total <= bound ? "held" : "NOT held"}`);
    const next = ask(at.value.completeness.nextCursor);
    w.session(p, ["src/one-more.ts"], { at: 2_000 });
    w.settle();
    const over = measure(() => ask());
    line(`|P| = 20,001 (${over.value.driver})`, over);
    const again = ask(at.value.completeness.nextCursor);
    assert.deepEqual([next.driver, again.driver], ["merge", "sessions"]);
    assert.deepEqual(again.items, next.items, "the cursor of one way goes on in the other");
  },
  "one file and 60,000 subdirectories": (w) => {
    const p = w.project("p");
    w.session(p, ["src/a.ts"]);
    w.settle();
    const insert = w.db.prepare("INSERT INTO path_stats (project_id, path_key, session_count, failed_count, not_run_count, last_changed_at) VALUES ('p', ?, 1, 0, 0, ?)");
    for (const size of [0, 20_000, 60_000]) {
      w.db.exec("BEGIN; DELETE FROM path_stats WHERE path_key LIKE 'src/d%'");
      for (let i = 0; i < size; i += 1) insert.run(`src/d${i}/x.ts`, START);
      w.db.exec("COMMIT");
      const ask = (fault) => measure(() => w.readers({ catchUp: false, fault }).members({ projectId: "p", groupBy: "directory", key: "src" }));
      const written = ask("as-written:subdirectories-uncounted");
      const mine = ask();
      console.log(`  ${n_(size)} subdirectories, |P| = 1: as written ${n_(written.total)} steps, ${written.ms.toFixed(1)} ms (the bound is ${n_(26 + 26 * 20 * 21)}); every seek counted ${n_(mine.total)} steps, ${mine.ms.toFixed(1)} ms (${mine.value.driver})`);
      assert.deepEqual(mine.value.items, written.value.items);
    }
  },
};
const DIR = "CASE WHEN instr(sp.path_key, '/') > 0 THEN rtrim(rtrim(sp.path_key, replace(sp.path_key, '/', '')), '/') ELSE '.' END";
/** Other ways to write the two statements whose bounds do not hold, to tell the rule's cost from this prototype's. */
Object.assign(parts, {
  "totals written in other ways": (w) => {
    const p = w.project("p");
    const n = 2_000;
    fill(w, p, n, { decisions: true, items: 3 });
    const at = "session_paths sp INDEXED BY idx_session_paths_key WHERE sp.key_hash = ? AND sp.key_head = 1 AND sp.project_id = ? AND sp.path_key = ?";
    const plain = "COUNT(*), SUM(sp.file_count > 20), MIN(sp.completed_at), MAX(sp.completed_at)";
    const decided = `SUM((SELECT CASE WHEN json_valid(s.work_summary_json) THEN COALESCE(json_array_length(s.work_summary_json, '$.decisions'), 0) > 0 ELSE 0 END
      FROM sessions s INDEXED BY sqlite_autoindex_sessions_1 WHERE s.id = sp.session_id))`;
    const cheap = `SUM((SELECT json_extract(s.work_summary_json, '$.decisions[0]') IS NOT NULL FROM sessions s INDEXED BY sqlite_autoindex_sessions_1 WHERE s.id = sp.session_id))`;
    const open_ = `SUM((SELECT COUNT(*) FROM outstanding_items i INDEXED BY idx_outstanding_items_project_status
      WHERE i.project_id = sp.project_id AND i.status = 'pending' AND i.source_session_id = sp.session_id))`;
    for (const [name, sql] of [
      ["the counts alone, grouped", `SELECT sp.verification_status, ${plain} FROM ${at} GROUP BY 1`],
      ["the counts alone, one row", `SELECT ${plain}, SUM(sp.verification_status = 'failed'), SUM(sp.verification_status = 'not_run') FROM ${at}`],
      ["+ decisions", `SELECT sp.verification_status, ${plain}, ${decided} FROM ${at} GROUP BY 1`],
      ["+ decisions, without json_valid", `SELECT sp.verification_status, ${plain}, ${cheap} FROM ${at} GROUP BY 1`],
      ["+ open items (3 each)", `SELECT sp.verification_status, ${plain}, ${open_} FROM ${at} GROUP BY 1`],
      ["+ both", `SELECT sp.verification_status, ${plain}, ${decided}, ${open_} FROM ${at} GROUP BY 1`],
    ]) {
      const { total, ms } = measure(() => w.db.prepare(sql).all(h48("p", "src/hot.ts"), "p", "src/hot.ts"));
      console.log(`  ${name}: ${(total / n).toFixed(1)} steps a Session, ${ms.toFixed(2)} ms`);
    }
  },
  "a period written in other ways": (w) => {
    const p = w.project("p");
    fill(w, p, 20_000);
    const [from, before] = [Date.UTC(2026, 0, 20), Date.UTC(2026, 1, 11)];
    const { n } = w.db.prepare("SELECT COUNT(*) AS n FROM session_paths WHERE completed_at >= ? AND completed_at < ?").get(from, before);
    const source = `sessions s INDEXED BY idx_sessions_project_voided_completed CROSS JOIN session_paths sp INDEXED BY sqlite_autoindex_session_paths_1 ON sp.session_id = s.id
      WHERE s.project_id = 'p' AND s.voided_at IS NULL AND s.completed_at >= ? AND s.completed_at < ? AND sp.key_head = 1 AND sp.role = 'changed' AND sp.file_count <= 20`;
    const counts = "COUNT(*) AS n, SUM(verification_status = 'failed') AS f, SUM(verification_status = 'not_run') AS r, MAX(completed_at) AS last";
    const order = "ORDER BY n DESC, f DESC, last DESC, k LIMIT 20";
    const range = [new Date(from).toISOString(), new Date(before).toISOString()];
    const tell = (name, { total, ms }) => console.log(`  ${name}: ${n_(total)} steps, ${(total / n).toFixed(1)} a row, ${ms.toFixed(0)} ms`);
    console.log(`  ${n_(n)} rows in the period`);
    tell("read the rows alone", measure(() => w.db.prepare(`SELECT COUNT(*) FROM ${source}`).all(...range)));
    tell("file: counts alone", measure(() => w.db.prepare(`SELECT sp.path_key AS k, COUNT(*) AS n, SUM(sp.verification_status = 'failed') AS f, SUM(sp.verification_status = 'not_run') AS r, MAX(sp.completed_at) AS last FROM ${source} GROUP BY 1 ${order}`).all(...range)));
    const newest = `SELECT session_id, completed_at, session_walk_seq, verification_status, path_exact FROM session_paths INDEXED BY idx_session_paths_narrow
      WHERE key_hash = ? AND key_head = 1 AND role = 'changed' AND file_count <= 20 AND project_id = 'p' AND path_key = ? AND completed_at < ? AND completed_at >= ? ORDER BY completed_at DESC, session_walk_seq DESC LIMIT 5`;
    tell("file: counts, then each preview by its own index", measure(() => {
      const top = w.db.prepare(`SELECT sp.path_key AS k, COUNT(*) AS n, SUM(sp.verification_status = 'failed') AS f, SUM(sp.verification_status = 'not_run') AS r, MAX(sp.completed_at) AS last FROM ${source} GROUP BY 1 ${order}`).all(...range);
      const statement = w.db.prepare(newest);
      return top.map(({ k }) => statement.all(h48("p", k), k, before, from));
    }));
    tell("directory: counts alone", measure(() => w.db.prepare(`SELECT k, ${counts} FROM (SELECT DISTINCT ${DIR} AS k, sp.session_id, sp.verification_status, sp.completed_at FROM ${source}) GROUP BY k ${order}`).all(...range)));
    tell("directory: DISTINCT within a Session, by a window of one Session", measure(() => w.db.prepare(`SELECT k, ${counts} FROM (SELECT ${DIR} AS k, sp.session_id, sp.verification_status, sp.completed_at FROM ${source} GROUP BY s.completed_at, s.walk_seq, 1) GROUP BY k ${order}`).all(...range)));
  },
});
if (process.env.PART) {
  const w = new CaseWorld();
  try {
    parts[process.env.PART](w);
  } finally {
    w.close();
  }
} else {
  const asked = process.argv.slice(2);
  const names = Object.keys(parts).filter((name) => asked.length === 0 || asked.some((each) => name.includes(each)));
  const outputs = new Map();
  await Promise.all([0, 1].map(async () => {
    while (names.length > 0) {
      const name = names.shift();
      const code = await new Promise((resolve) => {
        const child = spawn(process.execPath, [fileURLToPath(import.meta.url)], { env: { ...process.env, PART: name } });
        let output = "";
        for (const stream of [child.stdout, child.stderr]) stream.on("data", (data) => (output += data));
        child.on("close", (value) => (outputs.set(name, output), resolve(value)));
      });
      console.log(`${name}${code ? " FAILED" : ""}\n${outputs.get(name)}`);
      if (code) process.exitCode = 1;
    }
  }));
  const details = ["history 1,000", "history 20,000"].map((name) => /DETAIL (.*)/.exec(outputs.get(name) ?? "")?.[1]);
  if (details.every(Boolean)) {
    assert.equal(...details);
    console.log("detail: the same steps at 1,000 and 20,000 Sessions");
  }
}
