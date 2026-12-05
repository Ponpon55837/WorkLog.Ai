// VM steps of a timeline month in a long history (#659, review F3b 2.2 and 2.3): the range is March 2031 (UTC, end E on
// 1 April), with 500 Sessions before it, 200 in it, 3 that cross E (completed 1, 10 and 200 days after it), and N
// Sessions completed after E that never started before it (a third with no start), N = 0, 1,000 and 20,000, with no
// planner statistics and after ANALYZE. Two of the timeline's reads cannot bound their work by an index today: the
// Session source of the first page walks back from the newest Session to E, and `completedAfterRange` counts every
// Session completed after E; both check each such Session's effective start (phase 3 of #659). The other three are
// bounded.
// This bench pins both facts: it traces the first page (limit 100) and the next one (its cursor is a Session, so the
// cursor Session is looked up again) with the production repository, checks the pages in Node, and runs
// timeline-range-in-history.py, which replays the trace with Python's sqlite3 and counts the steps of each read.
// Usage (after building core and storage): node packages/storage/bench/vmsteps/timeline-range-in-history.mjs
import { spawnSync } from "node:child_process";
import console from "node:console";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import process from "node:process";
import { dirname, join, resolve } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { fileURLToPath, pathToFileURL } from "node:url";
import { copier, mulberry32, templateRow } from "../lib/synthetic-scale.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const dist = resolve(here, "..", "..", "dist");
const { WorkIntelligenceStore } = await import(pathToFileURL(join(dist, "index.js")).href);

const LIMIT = 100;
const SIZES = [0, 1_000, 20_000];
const RANGE = { from: "2031-03-01", to: "2031-03-31", timeZone: "UTC" };
const END = Date.UTC(2031, 3, 1);
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const at = (ms) => new Date(ms).toISOString();
const CROSSING = [
  { id: "cross-200d", started: END - 2 * HOUR, completed: END + 200 * DAY },
  { id: "cross-10d", started: END - 20 * DAY, completed: END + 10 * DAY },
  { id: "cross-1d", started: END - 5 * HOUR, completed: END + 1 * DAY },
];

function build(directory, size) {
  const root = join(directory, `main-${String(size).padStart(6, "0")}`);
  mkdirSync(root, { recursive: true });
  const path = join(directory, `history-${size}.sqlite`);
  const store = new WorkIntelligenceStore(path);
  const main = store.addProject("Main", root);
  store.updateProject(main.id, { status: "tracked" });
  const first = store.finalizeSession({
    projectRoot: root,
    idempotencyKey: "template",
    title: "template",
    summary: "Synthetic template.",
    completedAt: "2030-01-01T00:00:00.000Z",
    changedFiles: [],
    verification: { status: "passed" },
  });
  const db = store.db;
  const addSession = copier(db, "sessions", templateRow(db, "SELECT * FROM sessions WHERE id = ?", first.session.id));
  const rnd = mulberry32(659);
  const add = (id, completed, started) =>
    addSession({
      id,
      idempotency_key: id,
      project_id: main.id,
      completed_at: at(completed),
      started_at: started === null ? null : at(started),
    });
  const march = Date.UTC(2031, 2, 1);
  db.exec("BEGIN");
  for (let index = 0; index < 500; index += 1) {
    const completed = march - 1 - Math.floor(rnd() * 400 * DAY);
    add(`before-${String(index).padStart(5, "0")}`, completed, index % 3 === 0 ? null : completed - HOUR);
  }
  for (let index = 0; index < 200; index += 1) {
    const completed = march + Math.floor(rnd() * (END - march));
    add(`in-${String(index).padStart(5, "0")}`, completed, index % 3 === 0 ? null : completed - HOUR);
  }
  for (const session of CROSSING) add(session.id, session.completed, session.started);
  for (let index = 0; index < size; index += 1) {
    const started = END + Math.floor(rnd() * 600 * DAY);
    add(`after-${String(index).padStart(5, "0")}`, started + HOUR, index % 3 === 0 ? null : started);
  }
  db.exec("COMMIT");
  const measure = (state, statePath) => {
    const firstPage = store.getTimeline({ ...RANGE, limit: LIMIT });
    const query = { ...RANGE, limit: LIMIT, cursor: firstPage.completeness.nextCursor };
    const nextPage = store.getTimeline(query);
    return {
      size,
      state,
      path: statePath,
      first: trace(db, () => store.getTimeline({ ...RANGE, limit: LIMIT })),
      next: trace(db, () => store.getTimeline(query)),
      pages: [firstPage, nextPage].map((page) => ({
        sessions: page.sessions.map((session) => session.id),
        completeness: page.completeness.state === "partial" ? page.completeness.reason : "complete",
        totals: page.totals,
      })),
    };
  };
  const nonePath = join(directory, `history-${size}-none.sqlite`);
  db.exec(`VACUUM INTO '${nonePath}'`);
  const none = measure("none", nonePath);
  db.exec("ANALYZE");
  const analyzed = measure("analyzed", path);
  store.close();
  return [none, analyzed];
}

/** Every statement `action` executes: its text, its values and the rows pulled from it. */
function trace(db, action) {
  const executions = [];
  const prepare = db.prepare.bind(db);
  db.prepare = (sql) => {
    const statement = prepare(sql);
    return new Proxy(statement, {
      get(target, property) {
        if (property === "iterate")
          return function* (...args) {
            const entry = { sql, args, pulled: 0, all: false };
            executions.push(entry);
            for (const row of target.iterate(...args)) {
              entry.pulled += 1;
              yield row;
            }
            entry.all = true;
          };
        if (property === "all" || property === "get" || property === "run")
          return (...args) => {
            const result = target[property](...args);
            const pulled = property === "all" ? result.length : property === "get" && result !== undefined ? 1 : 0;
            executions.push({ sql, args, pulled, all: true });
            return result;
          };
        const value = Reflect.get(target, property, target);
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
  };
  try {
    action();
  } finally {
    delete db.prepare;
  }
  return executions;
}

const directory = mkdtempSync(join(tmpdir(), "work-intelligence-range-in-history-"));
try {
  const cases = SIZES.flatMap((size) => build(directory, size));
  let failed = false;
  const reference = cases[0].pages;
  for (const entry of cases) {
    const [firstPage, nextPage] = entry.pages;
    console.log(
      `N ${entry.size}, ${entry.state}: first page ${firstPage.sessions.length} Sessions (${firstPage.completeness}), next page ${nextPage.sessions.length} (${nextPage.completeness}), completedAfterRange ${firstPage.totals.completedAfterRange.sessions}`,
    );
    // 1. The crossing Sessions first, newest completion first, then the range's own; three after the range.
    if (
      !isDeepStrictEqual(
        firstPage.sessions.slice(0, 3),
        CROSSING.map((session) => session.id),
      ) ||
      !firstPage.sessions.slice(3).every((id) => id.startsWith("in-")) ||
      firstPage.totals.completedAfterRange.sessions !== CROSSING.length
    ) {
      console.log(`FAIL: N ${entry.size}, ${entry.state}: the first page does not list the crossing Sessions first`);
      failed = true;
    }
    if (!isDeepStrictEqual(entry.pages, reference)) {
      console.log(`FAIL: N ${entry.size}, ${entry.state}: the pages differ from N 0 without statistics`);
      failed = true;
    }
  }
  const manifest = join(directory, "manifest.json");
  writeFileSync(manifest, JSON.stringify({ sizes: SIZES, states: ["none", "analyzed"], cases }));
  const run = spawnSync("python3", [join(here, "timeline-range-in-history.py"), manifest], { stdio: "inherit" });
  process.exitCode = failed ? 1 : (run.status ?? 1);
} finally {
  rmSync(directory, { recursive: true, force: true });
}
