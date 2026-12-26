// node measure.mjs <fixture.json> <base dist> <new dist>: the timeline's first page, as the product runs it, before and
// after: executions, rows, VM steps (Node 26), pages a cold connection reads, ms. The counts of the totals apart.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { performance } from "node:perf_hooks";
import { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";

const [fixture, base, next] = process.argv.slice(2);
const { before, after, projects } = JSON.parse(readFileSync(fixture, "utf8"));
const { CALENDAR_RANGE_RULES, resolveCalendarRange } = await import(
  pathToFileURL(resolve(import.meta.dirname, "../../../packages/core/dist/index.js")).href
);
const read = () => Number(/rchar: (\d+)/.exec(readFileSync("/proc/self/io", "utf8"))[1]);

/** The connection with every statement, its parameters and its returned rows recorded. */
export function recorded(database) {
  const calls = [];
  const proxy = new Proxy(database, {
    get(target, key) {
      const value = target[key];
      if (key !== "prepare") return typeof value === "function" ? value.bind(target) : value;
      return (sql) => {
        const statement = target.prepare(sql);
        const call = { sql, statement, parameters: [], rows: 0 };
        const start = (parameters) => (calls.push(call), (call.parameters = parameters));
        return {
          all: (...p) => (start(p), statement.all(...p)).map((row) => ((call.rows += 1), row)),
          get: (...p) => (start(p), (call.rows += 1), statement.get(...p)),
          run: (...p) => (start(p), statement.run(...p)),
          iterate: (...p) => {
            start(p);
            const inner = statement.iterate(...p);
            return {
              next: () => ((r) => ((call.rows += r.done ? 0 : 1), r))(inner.next()),
              return: () => inner.return?.() ?? { done: true, value: undefined },
              [Symbol.iterator]() {
                return this;
              },
            };
          },
        };
      };
    },
  });
  return { proxy, calls };
}

function cold(file, work) {
  const database = new DatabaseSync(file, { readOnly: true });
  database.exec("PRAGMA cache_size = -2000000; PRAGMA mmap_size = 0");
  database.prepare("SELECT COUNT(*) FROM sqlite_schema").get();
  const from = read();
  work(database);
  const pages = Math.floor((read() - from) / 4096);
  database.close();
  return pages;
}

const sum = (calls) => ({
  executions: calls.length,
  rows: calls.reduce((n, call) => n + call.rows, 0),
  steps: calls.reduce((n, call) => n + call.statement.stat("vmStep"), 0),
});
const text = ({ executions, rows, steps, pages, ms }) =>
  [executions, rows, steps, pages, ...(ms === undefined ? [] : [ms.toFixed(1)])].join(" · ");

const RANGES = [
  ["month 2026-03", "2026-03-01", "2026-03-31"],
  ["month 2023-03", "2023-03-01", "2023-03-31"],
  ["year 2026", "2026-01-01", "2026-12-31"],
  ["year 2023", "2023-01-01", "2023-12-31"],
];
for (const [scope, ids] of [
  ["largest", projects.slice(0, 1)],
  ["all", projects],
])
  for (const [name, from, to] of RANGES) {
    const range = resolveCalendarRange({ from, to }, "Asia/Taipei", CALENDAR_RANGE_RULES.timeline);
    const answers = [];
    for (const [label, file, dist] of [
      ["before", before, base],
      ["after", after, next],
    ]) {
      const { TimelineRepository } = await import(pathToFileURL(resolve(dist, "timeline-repository.js")).href);
      const options = { projectIds: ids, scope: "", range };
      const database = new DatabaseSync(file);
      new TimelineRepository(database).timeline(options);
      const { proxy, calls } = recorded(database);
      const at = performance.now();
      const answer = new TimelineRepository(proxy).timeline(options);
      const ms = performance.now() - at;
      answers.push(JSON.stringify({ ...answer, completeness: answer.completeness.state }));
      const whole = { ...sum(calls), ms, pages: cold(file, (db) => new TimelineRepository(db).timeline(options)) };
      const part = (pick) => {
        const own = calls.filter(({ sql }) => pick(sql));
        return { ...sum(own), pages: cold(file, (db) => own.forEach((c) => db.prepare(c.sql).all(...c.parameters))) };
      };
      const daily = part((sql) => sql.includes("GROUP BY place"));
      const late = part((sql) => sql.includes("AS inProgress") && !sql.includes("GROUP BY place"));
      const stream = part((sql) => sql.includes("'s' AS source,"));
      const n = answer.totals.days.reduce((total, day) => total + day.sessions, 0);
      console.log(
        `| ${scope} | ${name} | ${n}/${answer.totals.completedAfterRange.sessions} | ${label} | ${[whole, daily, late, stream].map(text).join(" | ")} |`,
      );
      database.close();
    }
    if (answers[0] !== answers[1]) throw new Error(`The answers differ: ${scope} ${name}`);
  }
