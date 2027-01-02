// VM steps of a timeline month in a long history (#659, review F3b 2.2 and 2.3): the range is March 2031 (UTC, end E on
// 1 April), with 500 Sessions before it, 200 in it, 3 that cross E (completed 1, 10 and 200 days after it), and N
// Sessions completed after E that never started before it (a third with no start), N = 0, 1,000 and 20,000, on a
// database without planner statistics. It checks the first page (limit 100) and the next one (its cursor is a Session, so
// the cursor Session is looked up again), and the read probe counts the VM steps of each of their five reads
// (`StatementSync.stat`, Node 26.8 and later). None grows with N: two also read the Sessions completed within a day after
// the range (`overlapWalks`), at most PER_ROW steps each.
// Usage (after building core and storage): node packages/storage/bench/vmsteps/timeline-range-in-history.mjs
import console from "node:console";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import process from "node:process";
import { dirname, join, resolve } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { fileURLToPath, pathToFileURL } from "node:url";
import { copier, mulberry32, templateRow } from "../lib/synthetic-scale.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const dist = resolve(here, "..", "..", "dist");
const { WorkIntelligenceStore } = await import(pathToFileURL(join(dist, "index.js")).href);

const { vmStepsAvailable, withReadProbe } = await import(pathToFileURL(join(dist, "query", "read-probe.js")).href);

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
// A row costs 7 steps to reach, check (`STARTED_BEFORE_SQL`) and reject; computing its effective start with a `CASE` cost
// 8.7 (red team timeline2, L1), and a second bound on the column or a second read of the row costs tens.
const PER_ROW = 7;
const READS = [
  { name: "cursor Session", page: "next", sql: /WHERE s\.walk_seq = \?/, dayAfter: false },
  { name: "day buckets", page: "first", sql: /FROM json_each\(\?\) day/, dayAfter: false },
  { name: "completedAfterRange", page: "first", sql: /^SELECT COUNT\(\*\) AS sessions/, dayAfter: true },
  { name: "Session source, first page", page: "first", sql: /AS source, 3 AS source_rank/, dayAfter: true },
  { name: "Session source, next page", page: "next", sql: /AS source, 3 AS source_rank/, dayAfter: false },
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
  let dayAfter = 0;
  for (let index = 0; index < size; index += 1) {
    const started = END + Math.floor(rnd() * 600 * DAY);
    add(`after-${String(index).padStart(5, "0")}`, started + HOUR, index % 3 === 0 ? null : started);
    if (started + HOUR < END + DAY) dayAfter += 1;
  }
  db.exec("COMMIT");
  const firstRead = withReadProbe(db, () => store.getTimeline({ ...RANGE, limit: LIMIT }));
  const cursor = firstRead.value.completeness.nextCursor;
  const nextRead = withReadProbe(db, () => store.getTimeline({ ...RANGE, limit: LIMIT, cursor }));
  const probed = { first: firstRead.totals, next: nextRead.totals };
  const measured = {
    size,
    dayAfter,
    steps: READS.map(({ page, sql }) =>
      [...probed[page].bySql].reduce((sum, [text, { vmSteps }]) => sum + (sql.test(text) ? vmSteps : 0), 0),
    ),
    pages: [firstRead.value, nextRead.value].map((page) => ({
      sessions: page.sessions.map((session) => session.id),
      completeness: page.completeness.state === "partial" ? page.completeness.reason : "complete",
      totals: page.totals,
    })),
  };
  store.close();
  return measured;
}

if (!vmStepsAvailable()) throw new Error(`Node ${process.version} has no StatementSync.stat: VM steps need Node 26.8.`);
const directory = mkdtempSync(join(tmpdir(), "work-intelligence-range-in-history-"));
try {
  const cases = SIZES.map((size) => build(directory, size));
  let failed = false;
  const reference = cases[0].pages;
  for (const entry of cases) {
    const [firstPage, nextPage] = entry.pages;
    console.log(
      `N ${entry.size}: first page ${firstPage.sessions.length} Sessions (${firstPage.completeness}), next page ${nextPage.sessions.length} (${nextPage.completeness}), completedAfterRange ${firstPage.totals.completedAfterRange.sessions}`,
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
      console.log(`FAIL: N ${entry.size}: the first page does not list the crossing Sessions first`);
      failed = true;
    }
    if (firstPage.sessions.length !== LIMIT || nextPage.sessions.length === 0) {
      console.log(`FAIL: N ${entry.size}: a page lists too few Sessions to compare`);
      failed = true;
    }
    if (!isDeepStrictEqual(entry.pages, reference)) {
      console.log(`FAIL: N ${entry.size}: the pages differ from N 0`);
      failed = true;
    }
  }
  for (const [index, { name, dayAfter }] of READS.entries()) {
    const steps = cases.map((entry) => entry.steps[index]);
    const limits = cases.map((entry) => steps[0] + (dayAfter ? PER_ROW * entry.dayAfter : 0));
    console.log(`${name}: ${steps.join(", ")} VM steps at N ${SIZES.join(", ")}, at most ${limits.join(", ")}`);
    if (steps.includes(0) || steps.some((count, at) => count > limits[at])) {
      console.log(`FAIL: ${name}: ${steps.includes(0) ? "not measured" : "over its limit"}`);
      failed = true;
    }
  }
  if (!failed) console.log("ok: no read grows with the Sessions completed after the range");
  process.exitCode = failed ? 1 : 0;
} finally {
  rmSync(directory, { recursive: true, force: true });
}
