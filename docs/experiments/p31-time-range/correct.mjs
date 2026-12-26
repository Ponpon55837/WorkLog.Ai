// node correct.mjs <new dist> [groups] [seed]: random groups against a hand count, then each wrong version, which must
// differ or throw. The hand count works on calendar dates of a clock in the zone and knows no index and no SQL.
import { mkdtempSync, mkdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { DatabaseSync } from "node:sqlite";
import { copier, mulberry32, templateRow } from "../../../packages/storage/bench/lib/synthetic-scale.mjs";

const [dist, groups = "2400", seed = "1"] = process.argv.slice(2);
const load = (path) => import(pathToFileURL(resolve(dist, path)).href);
const { WorkIntelligenceStore } = await load("index.js");
const { TimelineRepository } = await load("timeline-repository.js");
const { NAMED_READ_INDEXES } = await load("database-schema.js");
const { CALENDAR_RANGE_RULES, resolveCalendarRange } = await import(
  pathToFileURL(resolve(import.meta.dirname, "../../../packages/core/dist/index.js")).href
);

const DAY = 86_400_000;
const LAST = Date.parse("9999-12-31T23:59:59.999Z");
const CASES = [
  ["UTC", "2026-03-01"],
  ["Asia/Taipei", "2026-06-10"],
  ["America/New_York", "2026-03-06"],
  ["America/New_York", "2026-10-30"],
  ["Australia/Lord_Howe", "2026-04-03"],
  ["Asia/Kathmandu", "2026-01-01"],
  ["Pacific/Apia", "2011-12-28"],
  ["America/Sao_Paulo", "2018-11-02"],
  ["UTC", "9999-12-27"],
];
const GOOD = [
  '{"status":"passed"}',
  '{"status":"passed","gaps":[]}',
  '{"status":"passed","gaps":["a"]}',
  '{"status":"passed","gaps":{"a":1}}',
  '{"status":"failed","gaps":["a"]}',
  '{"status":"in_progress"}',
  '{"status":"not_run"}',
  '{"status":"other"}',
  '{"status":7}',
  '{"status":null}',
  "[]",
  "null",
  '"passed"',
  null,
];
const BAD = ["", "{", "{status:'passed'}", '{"status":"in_progress"'];

const directory = mkdtempSync(join(tmpdir(), "p31-"));
const file = join(directory, "a.sqlite");
const store = new WorkIntelligenceStore(file);
const ids = ["a", "b", "paused"].map((name) => {
  const root = join(directory, name);
  mkdirSync(root);
  const { id } = store.addProject(name, root);
  store.updateProject(id, { status: "tracked" });
  store.finalizeSession({ projectRoot: root, idempotencyKey: name, title: name, summary: name, completedAt: "2001-01-01T00:00:00.000Z" });
  return id;
});
store.updateProject(ids[2], { status: "paused" });
store.close();
const db = new DatabaseSync(file);
db.exec("PRAGMA synchronous = OFF");
const add = copier(db, "sessions", templateRow(db, "SELECT * FROM sessions WHERE project_id = ?", ids[0]));
db.exec("DELETE FROM sessions");

const clocks = new Map();
function dateIn(zone, instant) {
  if (!clocks.has(zone))
    clocks.set(zone, new Intl.DateTimeFormat("en-CA", { timeZone: zone, year: "numeric", month: "2-digit", day: "2-digit" }));
  const parts = Object.fromEntries(clocks.get(zone).formatToParts(new Date(instant)).map((p) => [p.type, p.value]));
  return `${parts.year}-${parts.month}-${parts.day}`;
}
function stateOf(text) {
  let value;
  try {
    value = JSON.parse(text);
  } catch {
    return "not_supplied";
  }
  const status = value?.status;
  if (status === "passed") return Array.isArray(value.gaps) && value.gaps.length > 0 ? "partial" : "passed";
  return ["failed", "in_progress", "not_run"].includes(status) ? status : "not_supplied";
}
const countOf = (rows) => {
  const states = rows.map((row) => stateOf(row.verification_json));
  const n = (...of) => states.filter((state) => of.includes(state)).length;
  const inProgress = n("in_progress");
  return { sessions: rows.length, passed: n("passed", "partial"), failed: n("failed"), partial: n("partial"), ...(inProgress ? { inProgress } : {}) };
};
function truth(rows, scope, zone, from, to) {
  const live = rows.filter((row) => row.voided_at === null && scope.includes(row.project_id));
  const facts = live.map((row) => ({
    row,
    done: dateIn(zone, row.completed_at),
    began: dateIn(zone, row.started_at !== null && row.started_at < row.completed_at ? row.started_at : row.completed_at),
  }));
  const days = new Map();
  for (const { row, done } of facts) if (done >= from && done <= to) days.set(done, [...(days.get(done) ?? []), row]);
  const late = facts.filter(({ done, began }) => done > to && began <= to).map(({ row }) => row);
  const listed = facts.filter(({ done, began }) => done >= from && began <= to).map(({ row }) => row);
  listed.sort((x, y) => (x.completed_at === y.completed_at ? y.walk_seq - x.walk_seq : x.completed_at < y.completed_at ? 1 : -1));
  return JSON.stringify({
    days: [...days].sort(([x], [y]) => (x < y ? -1 : 1)).map(([date, own]) => ({ date, ...countOf(own) })),
    late: countOf(late),
    ids: listed.map(({ id }) => id),
  });
}
function answer(connection, scope, range, limit) {
  const repository = new TimelineRepository(connection);
  let cursor;
  let totals;
  const listed = [];
  do {
    const page = repository.timeline({ projectIds: scope, scope: "", range, cursor, limit });
    totals ??= page.totals;
    listed.push(...page.sessions.map(({ id }) => id));
    cursor = page.completeness.nextCursor;
  } while (cursor);
  return JSON.stringify({
    days: totals.days.map(({ date, sessions, passed, failed, partial, inProgress }) => ({ date, sessions, passed, failed, partial, ...(inProgress ? { inProgress } : {}) })),
    late: (({ sessions, passed, failed, partial, inProgress }) => ({ sessions, passed, failed, partial, ...(inProgress ? { inProgress } : {}) }))(totals.completedAfterRange),
    ids: listed,
  });
}

let serial = 0;
function group(random, { bad = true } = {}) {
  const pick = (list) => list[Math.floor(random() * list.length)];
  const [zone, first] = pick(CASES);
  const length = Math.floor(random() * 4);
  const from = first;
  const to = new Date(Date.parse(first) + length * DAY).toISOString().slice(0, 10);
  const range = resolveCalendarRange({ from, to }, zone, CALENDAR_RANGE_RULES.timeline);
  const [start, end] = [Date.parse(range.start), Date.parse(range.end)];
  const near = () => pick([start, end, end + DAY, start + Math.floor(random() * (end - start)), end + Math.floor(random() * 3 * DAY)]) + pick([-1, 0, 0, 1]);
  const iso = (ms) => new Date(Math.min(ms, LAST)).toISOString();
  const texts = bad ? [...GOOD, ...BAD] : GOOD;
  db.exec("BEGIN; DELETE FROM sessions");
  const made = [];
  const count = pick([0, 1, 20, 30]);
  for (let index = 0; index < count; index += 1) {
    const completed = iso(near());
    const lasted = pick([0, 1, 3_600_000, DAY - 1, DAY, DAY + 1, DAY + 999, 2 * DAY, 800 * DAY, -5_000]);
    const started = pick([null, iso(Date.parse(completed) - lasted), iso(Date.parse(completed) - lasted), iso(near())]);
    const id = `r${++serial}`;
    made.push(id);
    add({ id, idempotency_key: id, project_id: pick(ids), completed_at: completed, started_at: started, voided_at: random() < 0.15 ? completed : null, verification_json: pick(texts) });
  }
  // Later writes: void, restore, a corrected time or state.
  const change = (sql, ...values) => db.prepare(`UPDATE sessions SET ${sql} WHERE id = ?`).run(...values, pick(made));
  for (let index = 0; index < (count > 1 ? 6 : 0); index += 1) {
    pick([
      () => change("voided_at = ?", iso(start)),
      () => change("voided_at = NULL"),
      () => change("started_at = ?", iso(near())),
      () => change("completed_at = ?", iso(near())),
      () => change("verification_json = ?", pick(texts)),
    ])();
  }
  db.exec("COMMIT");
  const rows = db.prepare("SELECT * FROM sessions").all();
  const scope = pick([[ids[0]], [ids[0], ids[1]], [ids[1]]]);
  return { scope, range, limit: pick([1, 3, 500]), expected: truth(rows, scope, zone, from, to), label: `${zone} ${from}..${to}` };
}

const random = mulberry32(Number(seed));
let compared = 0;
let crossing = 0;
for (; compared < Number(groups); compared += 1) {
  const { scope, range, limit, expected, label } = group(random);
  const got = answer(db, scope, range, limit);
  if (got !== expected) throw new Error(`Group ${compared} ${label}\n${got}\n${expected}`);
  if (JSON.parse(expected).late.sessions > 0) crossing += 1;
}
console.log(`${compared} groups, ${crossing} with Sessions across the end, differences 0; integrity ${db.prepare("PRAGMA integrity_check").get().integrity_check}`);

/** A connection that writes `change(sql)` for each product statement. */
const wrong = (change) =>
  new Proxy(db, {
    get: (target, key) => (key === "prepare" ? (sql) => target.prepare(change(sql)) : typeof target[key] === "function" ? target[key].bind(target) : target[key]),
  });
const totalsOnly = (change) => (sql) => (sql.includes("AS inProgress") && !sql.includes("GROUP BY place") ? change(sql) : sql);
const daily = (change) => (sql) => (sql.includes("GROUP BY place") ? change(sql) : sql);
/** A change to one side of the `UNION ALL`: the near part, or the long Sessions. */
const near = (change) => (sql) => sql.split("UNION ALL").map((part, index) => (index === 0 ? change(part) : part)).join("UNION ALL");
const long = (change) => (sql) => sql.split("UNION ALL").map((part, index) => (index === 1 ? change(part) : part)).join("UNION ALL");
const list = (change) => (sql) => (sql.startsWith("SELECT 's' AS source") ? change(sql) : sql);
const { sql: longIndex } = NAMED_READ_INDEXES.idx_sessions_long_completed;
const threshold = (text) => (sql) => sql.replaceAll(">= 86400", text);
const VERSIONS = {
  "W1 count without the long Sessions": { sql: totalsOnly(long((sql) => sql.replace("scope_project.value", "scope_project.value || '-none'"))) },
  "W2 list without the long Sessions": { sql: list(long((sql) => sql.replace("s.project_id = ?", "s.project_id = ? || '-none'"))) },
  "W3 list near part includes its end": { sql: list(near((sql) => sql.replace("s.completed_at >= ? AND s.completed_at < ?", "s.completed_at >= ? AND s.completed_at <= ?"))) },
  "W4 long from two days, near part still one": { sql: threshold(">= 172800"), index: true },
  "W5 near part includes its end": { sql: totalsOnly((sql) => sql.replace("s.completed_at < ?\n", "s.completed_at <= ?\n").replace(/(AND s\.completed_at >= \? AND s\.completed_at) < \?/, "$1 <= ?")) },
  "W6 completion on the end left out": { sql: totalsOnly((sql) => sql.replaceAll("s.completed_at >= ?", "s.completed_at > ?")) },
  "W7 a start on the end counts": { sql: totalsOnly((sql) => sql.replaceAll("s.started_at < ?", "s.started_at <= ?")) },
  "W8 long Sessions of every project": { sql: totalsOnly(long((sql) => sql.replace("ON s.project_id = scope_project.value", ""))) },
  "W9 voided Sessions count on their day": { sql: daily((sql) => sql.replace("s.voided_at IS NULL AND", "")) },
  "W10 a pass with gaps is a pass": { sql: daily((sql) => sql.replaceAll("'partial' ELSE", "'passed' ELSE")) },
  "W11 the state without json_valid": { sql: daily((sql) => sql.replaceAll(/WHEN json_valid\([\w.]+\) THEN/g, "WHEN 1 THEN")) },
  "W12 a day bucket includes its end": { sql: daily((sql) => sql.replace("s.completed_at < day", "s.completed_at <= day")) },
};
for (const [name, { sql, index }] of Object.entries(VERSIONS)) {
  if (index) db.exec(`DROP INDEX idx_sessions_long_completed; ${sql(longIndex)}`);
  const again = mulberry32(77);
  let found;
  for (let turn = 1; turn <= 600 && !found; turn += 1) {
    const { scope, range, limit, expected } = group(again);
    try {
      if (answer(wrong(sql), scope, range, limit) !== expected) found = `differs at group ${turn}`;
    } catch (error) {
      found = `throws at group ${turn}: ${error.message}`;
    }
  }
  console.log(`${found ? "red" : "GREEN (not caught)"}  ${name}: ${found ?? ""}`);
  if (!found) process.exitCode = 1;
  if (index) db.exec(`DROP INDEX idx_sessions_long_completed; ${longIndex}`);
}
db.close();
rmSync(directory, { recursive: true, force: true });
