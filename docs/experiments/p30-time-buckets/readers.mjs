// The readers of each design. Every reader answers the same questions in the same shape:
//   daily(days)            Map date -> counts, only the days that have Sessions; one "day" may be any span, so a range
//                          total is the same read with one entry
//   crossing(at)           counts of the Sessions in progress at `at` (started before it, completed at or after it)
//   crossingPage(at, ...)  the same Sessions newest first, a page at a time
import { completionBounds, COMPLETION_INDEX, STARTED_BEFORE_SQL } from "./product.mjs";
import { TREE_LEVELS, treeTime } from "./designs.mjs";

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const LAST_INSTANT = Date.parse("9999-12-31T23:59:59.999Z");
const iso = (ms) => new Date(ms).toISOString();
export const FIELDS = ["sessions", "passed", "failed", "partial"];

/** Runs statements and adds up their executions, returned rows and VM steps (`StatementSync.stat`). */
export class Meter {
  constructor(database) {
    this.database = database;
    this.statements = [];
    this.reset();
  }
  reset() {
    this.executions = 0;
    this.returned = 0;
    this.steps = 0;
    this.statements = [];
  }
  all(sql, ...parameters) {
    const statement = this.database.prepare(sql);
    const rows = statement.all(...parameters);
    this.executions += 1;
    this.returned += rows.length;
    this.steps += statement.stat("vmStep");
    this.statements.push([sql, parameters]);
    return rows;
  }
}

/**
 * Cuts one span into whole UTC days (`useDays`), whole UTC hours and the exact ends, which are disjoint and cover it:
 * O(1). A span without a whole hour is one exact read.
 */
export function cut([, from, before], useDays, { roundIn = true } = {}) {
  const [start, end] = [Date.parse(from), Date.parse(before)];
  const up = (value, unit) => (roundIn ? Math.ceil(value / unit) : Math.floor(value / unit)) * unit;
  const [firstHour, endHour] = [up(start, HOUR), Math.floor(end / HOUR) * HOUR];
  if (firstHour >= endHour) return { exact: start < end ? [[from, before]] : [], hours: [], days: [] };
  const pieces = (...list) => list.filter(([a, b]) => a < b);
  const exact = pieces([start, firstHour], [endHour, end]).map((piece) => piece.map(iso));
  const [firstDay, endDay] = [up(firstHour, DAY), Math.floor(endHour / DAY) * DAY];
  const whole = useDays && firstDay < endDay;
  const hours = whole ? pieces([firstHour, firstDay], [endDay, endHour]) : [[firstHour, endHour]];
  return {
    exact,
    hours: hours.map((piece) => piece.map((ms) => iso(ms).slice(0, 13))),
    days: whole ? [[firstDay, endDay].map((ms) => iso(ms).slice(0, 10))] : [],
  };
}

const bucketSql = (table) => `SELECT day.value ->> 0 AS date, SUM(b.sessions) AS sessions, SUM(b.passed) AS passed,
    SUM(b.failed) AS failed, SUM(b.partial) AS partial
  FROM json_each(?) day CROSS JOIN json_each(?) scope_project CROSS JOIN ${table} b
    ON b.project_id = scope_project.value AND b.bucket >= day.value ->> 1 AND b.bucket < day.value ->> 2
  GROUP BY day.key ORDER BY day.key`;

function addRows(total, rows) {
  for (const row of rows) {
    const held = total.get(row.date);
    if (held) for (const field of FIELDS) held[field] += row[field];
    else total.set(row.date, Object.fromEntries(FIELDS.map((field) => [field, row[field]])));
  }
  return total;
}

/** (a) and (d): the product's statement; the design is only which index the database holds. */
export const dailyRows = (sql) => (meter, projects, days) =>
  addRows(new Map(), meter.all(sql.daily, JSON.stringify(days), JSON.stringify(projects)));

/** (b) and (c): at most three statements, one for each kind of piece that is there. */
export const dailyBuckets =
  (sql, { useDays = false, exactEnds = true, roundIn = true } = {}) =>
  (meter, projects, days) => {
    const pieces = { exact: [], hours: [], days: [] };
    for (const day of days) {
      const parts = cut(day, useDays, { roundIn });
      for (const kind of Object.keys(pieces)) for (const piece of parts[kind]) pieces[kind].push([day[0], ...piece]);
    }
    const total = new Map();
    const read = (text, list) =>
      list.length > 0 && addRows(total, meter.all(text, JSON.stringify(list), JSON.stringify(projects)));
    if (exactEnds) read(sql.daily, pieces.exact);
    read(bucketSql("p30_hour"), pieces.hours);
    read(bucketSql("p30_day"), pieces.days);
    return total;
  };

const plain = (row) => Object.fromEntries(FIELDS.map((field) => [field, row[field] ?? 0]));
const PAGE_COLUMNS = "s.id, s.completed_at, s.walk_seq";
const newestFirst = (a, b) =>
  a.completed_at === b.completed_at ? b.walk_seq - a.walk_seq : a.completed_at < b.completed_at ? 1 : -1;

/** One page of every project through the completion index, each at most `size` rows, merged. */
function pageByCompletion(meter, projects, at, cursor, size, beforeOf) {
  return projects
    .flatMap((project) => {
      const bounds = completionBounds({ from: at, before: beforeOf(project) }, cursor);
      return meter.all(
        `SELECT ${PAGE_COLUMNS} FROM sessions s INDEXED BY ${COMPLETION_INDEX}
         WHERE s.project_id = ? AND s.voided_at IS NULL AND ${STARTED_BEFORE_SQL("s")} ${bounds.sql}
         ORDER BY s.completed_at DESC, s.walk_seq DESC LIMIT ?`,
        ...[project, at, at, ...bounds.parameters, size],
      );
    })
    .sort(newestFirst)
    .slice(0, size);
}

/** (a): every live completion at or after `at`. */
export const crossingRows = (sql) => ({
  count: (meter, projects, at) => plain(meter.all(sql.after, JSON.stringify(projects), at, at, at)[0]),
  page: (meter, projects, at, cursor, size) => pageByCompletion(meter, projects, at, cursor, size, () => undefined),
});

/** (c): completions from `at` to `at` plus the longest any Session of the project lasted. */
export const crossingClamped = (sql, { share = 1 } = {}) => {
  // A Session in progress at `at` started before it, so it completed before `at` plus its own length.
  const limits = (meter, projects, at) =>
    new Map(
      meter
        .all(
          "SELECT l.project_id, l.ms FROM json_each(?) p CROSS JOIN p30_longest l ON l.project_id = p.value",
          JSON.stringify(projects),
        )
        .map(({ project_id, ms }) => {
          const before = Date.parse(at) + ms * share;
          return [project_id, before > LAST_INSTANT ? undefined : iso(before)];
        }),
    );
  // No instant sorts after "~": an unbounded project keeps one form of the statement.
  const text = `${sql.after.replace("json_each(?) scope_project", "json_each(?) scope_limit").replaceAll("scope_project.value", "scope_limit.value ->> 0")}
    AND s.completed_at < scope_limit.value ->> 1`;
  return {
    count: (meter, projects, at) => {
      const list = [...limits(meter, projects, at)].map(([project, before]) => [project, before ?? "~"]);
      return plain(meter.all(text, JSON.stringify(list), at, at, at)[0]);
    },
    page: (meter, projects, at, cursor, size) => {
      const limit = limits(meter, projects, at);
      const held = projects.filter((project) => limit.has(project));
      return pageByCompletion(meter, held, at, cursor, size, (project) => limit.get(project));
    },
  };
};

/** The nodes whose intervals can hold `at`, by side: 49 in all, whatever the data. */
export function stabNodes(at) {
  const point = BigInt(treeTime(at));
  const nodes = Array.from({ length: TREE_LEVELS }, (_, k) => ((point >> BigInt(k)) | 1n) << BigInt(k));
  const side = (keep) => JSON.stringify(nodes.filter(keep).map(Number));
  return [side((node) => node <= point), side((node) => node > point), Number(point)];
}

/** (b): at a node not after `at` the completion decides, at a later one the start; the Sessions found are read by id. */
export const crossingTree = ({ completedAt = ">=" } = {}) => {
  const found = `(SELECT t.session_id FROM json_each(?) p CROSS JOIN json_each(?) n CROSS JOIN p30_span t
        ON t.project_id = p.value AND t.node = n.value AND t.completed ${completedAt} ?
      UNION ALL SELECT t.session_id FROM json_each(?) p CROSS JOIN json_each(?) n
        CROSS JOIN p30_span t INDEXED BY p30_span_started
        ON t.project_id = p.value AND t.node = n.value AND t.started < ?) f
      CROSS JOIN sessions s INDEXED BY sqlite_autoindex_sessions_1 ON s.id = f.session_id`;
  const parameters = (projects, at) => {
    const [early, late, point] = stabNodes(at);
    const scope = JSON.stringify(projects);
    return [scope, early, point, scope, late, point];
  };
  return {
    count: (meter, projects, at, sql) => {
      const list = sql.after.slice(0, sql.after.indexOf(" FROM json_each"));
      return plain(meter.all(`${list} FROM ${found}`, ...parameters(projects, at))[0]);
    },
    page: (meter, projects, at, cursor, size) => {
      const bounds = completionBounds({}, cursor);
      return meter.all(
        `SELECT ${PAGE_COLUMNS} FROM ${found} WHERE true ${bounds.sql}
         ORDER BY s.completed_at DESC, s.walk_seq DESC LIMIT ?`,
        ...[...parameters(projects, at), ...bounds.parameters, size],
      );
    },
  };
};
