// VM steps of a timeline page under a hub of ineligible neighbours (#659 scale goal 7), at two sizes past what one page
// may decide (LINK_CANDIDATE_METER), on a database without planner statistics. The newest Session of the page is
// linked, over all four link ranges, to Sessions the page passes over: in another project, completed after the range,
// or older than the hub. With the page size fixed, the page's work must not grow with them. The page measured is the
// second one, after a newer Session listed alone on a page of limit 1: the first page's totals cover the whole range (a
// phase 3 read, measured by the scale bench), and the cursor at a Session also runs the cursor Session's own link read.
// node:sqlite exposes no statement counters, so this traces every statement the page executes (text, values, rows
// pulled, and its plan where it was run), including the three writes of the page's anchor list, with the production
// repository; checks executions, rows and bytes in Node; and runs timeline-links.py, which replays the trace with
// Python's sqlite3 and counts the steps through its progress handler.
// Usage (after building core and storage): node packages/storage/bench/vmsteps/timeline-links.mjs
import { spawnSync } from "node:child_process";
import console from "node:console";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import process from "node:process";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { copier, templateRow } from "../lib/synthetic-scale.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const dist = resolve(here, "..", "..", "dist");
const { WorkIntelligenceStore } = await import(pathToFileURL(join(dist, "index.js")).href);
const { withReadProbe } = await import(pathToFileURL(join(dist, "query", "read-probe.js")).href);
const { LINK_CANDIDATE_METER } = await import(pathToFileURL(join(dist, "query", "link-candidates.js")).href);

const LIMIT = 20;
// Below the meter a page reads every candidate it passes over, so only past it is its work the same at every size.
const SIZES = [2 * LINK_CANDIDATE_METER, 10 * LINK_CANDIDATE_METER];
const GROUPS = ["other-project", "after-range", "older"];
const RANGE = { from: "2031-03-01", to: "2031-03-31", timeZone: "UTC" };
const minute = (index) => new Date(Date.UTC(2031, 2, 2) + index * 60_000).toISOString();
const RELATIONS = ["continues", "related"];

function build(directory, group, size) {
  // Equal lengths at both sizes, so the project rows weigh the same bytes.
  const name = `${group}-${String(size).padStart(6, "0")}`;
  const root = join(directory, `main-${name}`);
  const otherRoot = join(directory, `other-${name}`);
  mkdirSync(root, { recursive: true });
  mkdirSync(otherRoot, { recursive: true });
  const path = join(directory, `${group}-${size}.sqlite`);
  const store = new WorkIntelligenceStore(path);
  const main = store.addProject("Main", root);
  store.updateProject(main.id, { status: "tracked" });
  const other = store.addProject("Other", otherRoot);
  store.updateProject(other.id, { status: "tracked" });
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
  const addLink = copier(db, "session_links", {
    id: "",
    session_id: "",
    related_session_id: "",
    relation: "related",
    source: "web",
    created_at: "2031-03-01T00:00:00.000Z",
  });
  const hub = "hub-00000";
  db.exec("BEGIN");
  for (let index = 0; index < 40; index += 1) {
    const id = `s-${String(index).padStart(5, "0")}`;
    addSession({ id, idempotency_key: id, project_id: main.id, completed_at: minute(index), started_at: null });
  }
  addSession({ id: hub, idempotency_key: hub, project_id: main.id, completed_at: minute(25_000), started_at: null });
  addSession({
    id: "top-00000",
    idempotency_key: "top",
    project_id: main.id,
    completed_at: minute(40_000),
    started_at: null,
  });
  for (let index = 0; index < size; index += 1) {
    const id = `o-${String(index).padStart(5, "0")}`;
    const completed =
      group === "after-range"
        ? "2031-04-05T00:00:00.000Z"
        : group === "older"
          ? minute(100 + Math.floor(index / 20))
          : minute(30_000);
    addSession({
      id,
      idempotency_key: id,
      project_id: group === "other-project" ? other.id : main.id,
      completed_at: completed,
      started_at: null,
    });
    const made = index % 2 === 0;
    addLink({
      id: `l-${String(index).padStart(5, "0")}`,
      session_id: made ? hub : id,
      related_session_id: made ? id : hub,
      relation: RELATIONS[(index >> 1) % 2],
    });
  }
  db.exec("COMMIT");
  const head = store.getTimeline({ ...RANGE, projectId: main.id, limit: 1 });
  const query = { ...RANGE, projectId: main.id, limit: LIMIT, cursor: head.completeness.nextCursor };
  const { value: page, totals } = withReadProbe(db, () => store.getTimeline(query));
  const measured = {
    group,
    size,
    path,
    executions: trace(db, () => store.getTimeline(query)),
    node: { executions: totals.executions, rows: totals.rows, bytes: totals.bytes },
    page: {
      sessions: page.sessions.map((session) => session.id),
      links: page.links.length,
      completeness: page.completeness.state === "partial" ? page.completeness.reason : "complete",
    },
  };
  store.close();
  return measured;
}

/**
 * Every statement `action` executes: its text, its values, the rows pulled from it, and the plan SQLite chose for
 * those values at that moment (a read of the anchor list can only be planned while the list's table exists).
 */
function trace(db, action) {
  const executions = [];
  const prepare = db.prepare.bind(db);
  const planOf = (sql, args) =>
    /^\s*(SELECT|WITH|INSERT|DELETE)/i.test(sql)
      ? prepare(`EXPLAIN QUERY PLAN ${sql}`)
          .all(...args)
          .map((row) => row.detail)
      : [];
  db.prepare = (sql) => {
    const statement = prepare(sql);
    return new Proxy(statement, {
      get(target, property) {
        if (property === "iterate")
          return function* (...args) {
            const entry = { sql, args, pulled: 0, all: false, plan: planOf(sql, args) };
            executions.push(entry);
            for (const row of target.iterate(...args)) {
              entry.pulled += 1;
              yield row;
            }
            entry.all = true;
          };
        if (property === "all" || property === "get" || property === "run")
          return (...args) => {
            const plan = planOf(sql, args);
            const result = target[property](...args);
            const pulled = property === "all" ? result.length : property === "get" && result !== undefined ? 1 : 0;
            executions.push({ sql, args, pulled, all: true, plan });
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

const directory = mkdtempSync(join(tmpdir(), "work-intelligence-timeline-vmsteps-"));
try {
  const cases = GROUPS.flatMap((group) => SIZES.map((size) => build(directory, group, size)));
  let failed = false;
  for (const group of GROUPS) {
    const measured = cases.filter((entry) => entry.group === group);
    for (const entry of measured)
      console.log(
        `${group}: ${entry.size} neighbours: executions ${entry.node.executions}, rows ${entry.node.rows}, bytes ${entry.node.bytes}; page ${entry.page.sessions.length} Sessions, ${entry.page.links} links, ${entry.page.completeness}`,
      );
    const reference = measured[0];
    if (reference.page.sessions.length === 0 || reference.node.rows === 0) {
      console.log(`FAIL: ${group}: the page lists nothing to compare`);
      failed = true;
    }
    if (
      measured.some(
        (entry) =>
          JSON.stringify(entry.node) !== JSON.stringify(reference.node) ||
          JSON.stringify(entry.page) !== JSON.stringify(reference.page),
      )
    ) {
      console.log(`FAIL: ${group}: the page's executions, rows, bytes or rows listed change with the neighbours`);
      failed = true;
    }
  }
  const manifest = join(directory, "manifest.json");
  writeFileSync(manifest, JSON.stringify({ groups: GROUPS, sizes: SIZES, cases }));
  const run = spawnSync("python3", [join(here, "timeline-links.py"), manifest], { stdio: "inherit" });
  process.exitCode = failed ? 1 : (run.status ?? 1);
} finally {
  rmSync(directory, { recursive: true, force: true });
}
