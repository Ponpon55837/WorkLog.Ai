// node attack.mjs <fixture.json> <new dist>: what the design costs a write and the file against the one it replaces and
// against the longest-length index of the brief, one very long Session, unreadable rows, and the proposed page bound
// on the product's statements and on two wrong versions.
import { copyFileSync, readFileSync, rmSync, statSync } from "node:fs";
import { resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";

const [fixture, dist] = process.argv.slice(2);
const { before, after, projects } = JSON.parse(readFileSync(fixture, "utf8"));
const load = (path) => import(pathToFileURL(resolve(dist, path)).href);
const { NAMED_READ_INDEXES } = await load("database-schema.js");
const { TimelineRepository } = await load("timeline-repository.js");
const { WorkIntelligenceStore } = await load("index.js");
const { CALENDAR_RANGE_RULES, resolveCalendarRange } = await import(
  pathToFileURL(resolve(import.meta.dirname, "../../../packages/core/dist/index.js")).href
);
const work = `${before}.attack`;
const LENGTH = "CASE WHEN started_at < completed_at THEN COALESCE((unixepoch(completed_at) - unixepoch(started_at)) * 1000, 9e15) ELSE 0 END";
const DESIGNS = {
  base: "",
  "state + long (this)": `DROP INDEX idx_sessions_project_voided_completed; ${NAMED_READ_INDEXES.idx_sessions_project_voided_completed.sql}; ${NAMED_READ_INDEXES.idx_sessions_long_completed.sql}`,
  "state + longest (brief)": `DROP INDEX idx_sessions_project_voided_completed; ${NAMED_READ_INDEXES.idx_sessions_project_voided_completed.sql}; CREATE INDEX longest ON sessions(project_id, voided_at, ${LENGTH} DESC)`,
};
const pagesOf = (db) =>
  db.prepare("SELECT SUM(pgsize) AS bytes FROM dbstat WHERE name IN ('idx_sessions_project_voided_completed', 'idx_sessions_long_completed', 'longest')").get().bytes;
console.log("## writes: VM steps of the statement with its triggers; WAL pages of 100 inserts; index bytes per Session");
for (const [name, sql] of Object.entries(DESIGNS)) {
  copyFileSync(before, work);
  const db = new DatabaseSync(work);
  // Both designs' indexes built in one go, the base's too, so the bytes compare.
  const old = db.prepare("SELECT sql FROM sqlite_schema WHERE name = 'idx_sessions_project_voided_completed'").get().sql;
  db.exec(sql || `DROP INDEX idx_sessions_project_voided_completed; ${old}`);
  const sessions = db.prepare("SELECT COUNT(*) AS n FROM sessions").get().n;
  const bytes = pagesOf(db) / sessions;
  const row = db.prepare("SELECT * FROM sessions WHERE id = 's-0-500'").get();
  for (const stamp of ["walk_seq", "change_seq", "content_seq"]) delete row[stamp];
  const columns = Object.keys(row);
  const insert = `INSERT INTO sessions (${columns}) VALUES (${columns.map(() => "?")})`;
  const steps = (text, ...values) => {
    const statement = db.prepare(text);
    statement.run(...values);
    return statement.stat("vmStep");
  };
  const add = (id, started) => steps(insert, ...columns.map((c) => (c === "id" || c === "idempotency_key" ? id : c === "started_at" ? started : c === "completed_at" ? "2026-12-02T00:00:00.000Z" : row[c])));
  const costs = {
    insert: add("n1", "2026-12-01T22:00:00.000Z"),
    "insert long": add("n2", "2026-11-01T22:00:00.000Z"),
    state: steps(`UPDATE sessions SET verification_json = '{"status":"failed"}' WHERE id = 'n1'`),
    start: steps("UPDATE sessions SET started_at = '2026-12-01T21:00:00.000Z' WHERE id = 'n1'"),
    void: steps("UPDATE sessions SET voided_at = '2026-12-03T00:00:00.000Z' WHERE id = 'n1'"),
    restore: steps("UPDATE sessions SET voided_at = NULL WHERE id = 'n1'"),
  };
  db.exec("PRAGMA wal_checkpoint(TRUNCATE); BEGIN");
  for (let index = 0; index < 100; index += 1) add(`m${index}`, "2026-12-01T22:00:00.000Z");
  db.exec("COMMIT");
  console.log(name, JSON.stringify(costs), "WAL pages/100:", Math.round((statSync(`${work}-wal`).size - 32) / 4120), "bytes/Session:", bytes.toFixed(1));
  db.close();
}

const readBytes = () => Number(/rchar: (\d+)/.exec(readFileSync("/proc/self/io", "utf8"))[1]);
function run(file, from, to, ids, change = (sql) => sql) {
  const db = new DatabaseSync(file, { readOnly: true });
  db.exec("PRAGMA cache_size = -2000000; PRAGMA mmap_size = 0");
  db.prepare("SELECT 1 FROM sqlite_schema").get();
  const seen = [];
  const proxy = new Proxy(db, {
    get: (target, key) =>
      key === "prepare"
        ? (sql) => {
            const statement = target.prepare(sql);
            const { get, all } = statement;
            statement.get = (...p) => (seen.push([sql, p]), get.apply(statement, p));
            statement.all = (...p) => (seen.push([sql, p]), all.apply(statement, p));
            return statement;
          }
        : typeof target[key] === "function"
          ? target[key].bind(target)
          : target[key],
  });
  const range = resolveCalendarRange({ from, to }, "Asia/Taipei", CALENDAR_RANGE_RULES.timeline);
  const { totals } = new TimelineRepository(proxy).timeline({ projectIds: ids, scope: "", range, limit: 1 });
  db.close();
  const cost = (pick) => {
    const [sql, parameters] = seen.find(([text]) => pick(text));
    const cold = new DatabaseSync(file, { readOnly: true });
    cold.exec("PRAGMA cache_size = -2000000; PRAGMA mmap_size = 0");
    cold.prepare("SELECT 1 FROM sqlite_schema").get();
    const changed = change(sql);
    const statement = cold.prepare(changed);
    const start = readBytes();
    statement.all(...parameters);
    const pages = Math.floor((readBytes() - start) / 4096);
    const steps = statement.stat("vmStep");
    cold.close();
    return { pages, steps };
  };
  return {
    n: totals.days.reduce((sum, day) => sum + day.sessions, 0),
    crossing: totals.completedAfterRange.sessions,
    range,
    daily: cost((sql) => sql.includes("GROUP BY place")),
    late: cost((sql) => sql.includes("AS inProgress") && !sql.includes("GROUP BY place")),
  };
}

console.log("## one live Session of two years, completed long before the range end");
copyFileSync(after, work);
{
  const db = new DatabaseSync(work);
  const one = db.prepare("SELECT id, completed_at FROM sessions WHERE project_id = ? AND voided_at IS NULL AND completed_at < '2023-02-01' LIMIT 1").get(projects[0]);
  db.prepare("UPDATE sessions SET started_at = ? WHERE id = ?").run(new Date(Date.parse(one.completed_at) - 730 * 86_400_000).toISOString(), one.id);
  db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
  const end = "2023-03-31T16:00:00.000Z";
  const inRange = (to) => db.prepare("SELECT COUNT(*) AS n FROM sessions WHERE project_id = ? AND voided_at IS NULL AND completed_at >= ? AND completed_at < ?").get(projects[0], end, to).n;
  console.log("candidates: longest clamp", inRange(new Date(Date.parse(end) + 730 * 86_400_000).toISOString()), "| near + long", inRange("2023-04-01T16:00:00.000Z"), "+", db.prepare("SELECT COUNT(*) AS n FROM sessions INDEXED BY idx_sessions_long_completed WHERE voided_at IS NULL AND started_at < completed_at AND COALESCE(unixepoch(completed_at) - unixepoch(started_at), 86400) >= 86400 AND completed_at >= ?").get("2023-04-01T16:00:00.000Z").n);
  db.close();
  console.log("late count:", JSON.stringify(run(work, "2023-03-01", "2023-03-31", projects.slice(0, 1)).late));
}

console.log("## page bound: daily <= 8 + 3P + 1.5 n/e; late <= 8 + 4P + 1.5 near + long / e2 + 2 crossing");
const { cells, pages } = new DatabaseSync(after).prepare("SELECT SUM(ncell) AS cells, COUNT(*) AS pages FROM dbstat WHERE name = 'idx_sessions_project_voided_completed'").get();
const e = cells / pages;
const own = new DatabaseSync(after).prepare("SELECT SUM(ncell) AS cells, COUNT(*) AS pages FROM dbstat WHERE name = 'idx_sessions_long_completed'").get();
const e2 = own.cells / own.pages;
// Wrong version 1: the old index, so every counted Session is read from the table. Wrong version 2: no day bound.
const everyDay = (sql) => sql.replace(/s\.completed_at >= day\.value ->> 1 AND s\.completed_at < day\.value ->> 2/, "+s.completed_at >= day.value ->> 1 AND +s.completed_at < day.value ->> 2");
const noClamp = (sql) => sql.replace("AND s.completed_at < ?\n", "AND +s.completed_at < ?\n").replace(/(completed_at < \?\) AND s\.completed_at >= \? AND )s\.completed_at < \?/, "$1+s.completed_at < ?");
const plain = new DatabaseSync(after);
{
  copyFileSync(after, work);
  const db = new DatabaseSync(work);
  const old = new DatabaseSync(before).prepare("SELECT sql FROM sqlite_schema WHERE name = 'idx_sessions_project_voided_completed'").get().sql;
  db.exec(`DROP INDEX idx_sessions_project_voided_completed; ${old}; PRAGMA wal_checkpoint(TRUNCATE)`);
  db.close();
}
for (const [scope, ids] of [["largest", projects.slice(0, 1)], ["all", projects]])
  for (const [from, to] of [["2023-03-01", "2023-03-31"], ["2023-01-01", "2023-12-31"]]) {
    const right = run(after, from, to, ids);
    const table = run(work, from, to, ids);
    const day = run(after, from, to, ids, everyDay);
    const open = run(after, from, to, ids, noClamp);
    const list = JSON.stringify(ids);
    const day1 = new Date(Date.parse(right.range.end) + 86_400_000).toISOString();
    const near = plain.prepare("SELECT COUNT(*) AS n FROM sessions WHERE project_id IN (SELECT value FROM json_each(?)) AND voided_at IS NULL AND completed_at >= ? AND completed_at < ?").get(list, right.range.end, day1).n;
    const long = plain.prepare("SELECT COUNT(*) AS n FROM sessions WHERE voided_at IS NULL AND completed_at >= ? AND unixepoch(completed_at) - unixepoch(started_at) >= 86400").get(day1).n;
    const P = ids.length;
    const dailyBound = Math.floor(8 + 3 * P + (1.5 * right.n) / e);
    const lateBound = Math.floor(8 + 4 * P + 1.5 * near + long / e2 + 2 * right.crossing);
    const verdict = (value, bound) => `${value}${value <= bound ? " ok" : " RED"}`;
    console.log(`${scope} ${from}..${to} n=${right.n} near=${near} long=${long} | daily bound ${dailyBound}: product ${verdict(right.daily.pages, dailyBound)}, table reads ${verdict(table.daily.pages, dailyBound)}, whole history ${verdict(day.daily.pages, dailyBound)} | late bound ${lateBound}: product ${verdict(right.late.pages, lateBound)}, no clamp ${verdict(open.late.pages, lateBound)}`);
  }

console.log("## unreadable rows at the upgrade");
for (const [name, sql] of [
  ["broken JSON", "UPDATE sessions SET verification_json = '{broken' WHERE id = 's-0-1'"],
  ["start 'now', triggers dropped", "DROP TRIGGER trg_instant_sessions_update; DROP TRIGGER trg_instant_sessions_insert; UPDATE sessions SET started_at = 'now' WHERE id = 's-0-1'"],
  ["start 'now', triggers there", "UPDATE sessions SET started_at = 'now' WHERE id = 's-0-1'"],
]) {
  for (const suffix of ["", "-wal", "-shm"]) rmSync(work + suffix, { force: true });
  copyFileSync(before, work);
  const db = new DatabaseSync(work);
  try {
    db.exec(sql);
    db.close();
    new WorkIntelligenceStore(work).close();
    console.log(name, "=> opens");
  } catch (error) {
    console.log(name, "=>", error.code ?? "", error.message.slice(0, 160));
  }
}
for (const suffix of ["", "-wal", "-shm"]) rmSync(work + suffix, { force: true });
