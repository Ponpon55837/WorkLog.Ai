// VM steps of a timeline page under a hub of ineligible neighbours (#659 scale goal 7), at two sizes past what one page
// may decide (LINK_CANDIDATE_METER), on a database without planner statistics. The newest Session of the page is
// linked, over all four link ranges, to Sessions the page passes over: in another project, completed after the range,
// or older than the hub. With the page size fixed, the page's work must not grow with them. The page measured is the
// second one, after a newer Session listed alone on a page of limit 1: the first page's totals cover the whole range (a
// phase 3 read, measured by the scale bench), and the cursor at a Session also runs the cursor Session's own link read.
// The read probe counts the steps of every statement the page executes (`StatementSync.stat`, Node 26.8 and later), the
// three writes of the page's anchor list included. The relations checked (review F3b 1.6, C): the page, and the writes
// of its list, take the same steps at both sizes; twice the anchors take at most twice the steps to write. The plans of
// the link reads are in tests/storage/timeline-links.test.ts.
// Usage (after building core and storage): node packages/storage/bench/vmsteps/timeline-links.mjs
import console from "node:console";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import process from "node:process";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { isDeepStrictEqual } from "node:util";
import { copier, templateRow } from "../lib/synthetic-scale.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const dist = resolve(here, "..", "..", "dist");
const { WorkIntelligenceStore } = await import(pathToFileURL(join(dist, "index.js")).href);
const { vmStepsAvailable, withReadProbe } = await import(pathToFileURL(join(dist, "query", "read-probe.js")).href);
const { openDatabaseConnection } = await import(pathToFileURL(join(dist, "database-connection.js")).href);
const { PAGE_ANCHORS, withPageAnchors } = await import(pathToFileURL(join(dist, "query", "page-anchors.js")).href);
const { LINK_CANDIDATE_METER } = await import(pathToFileURL(join(dist, "query", "link-candidates.js")).href);

const LIMIT = 20;
// Below the meter a page reads every candidate it passes over, so only past it is its work the same at every size.
const SIZES = [2 * LINK_CANDIDATE_METER, 10 * LINK_CANDIDATE_METER];
const GROUPS = ["other-project", "after-range", "older"];
const RANGE = { from: "2031-03-01", to: "2031-03-31", timeZone: "UTC" };
const minute = (index) => new Date(Date.UTC(2031, 2, 2) + index * 60_000).toISOString();
const RELATIONS = ["continues", "related"];
// The exact totals of the range visit every Session in it: their cost is a formula of scale-answer-costs.json.
const isTotals = (sql) => sql.startsWith("SELECT date, COUNT(*) AS sessions");
const isLinkRead = (sql) => sql.includes("session_links l");
const [, anchorTable] = PAGE_ANCHORS.split(".");
const isAnchorWrite = (sql) =>
  /^(?:CREATE TEMP TABLE|DELETE FROM|INSERT INTO)\b/.test(sql) && sql.includes(anchorTable);

const stepsOf = (totals, wanted) =>
  [...totals.bySql].reduce((sum, [sql, { vmSteps }]) => sum + (wanted(sql) ? vmSteps : 0), 0);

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
    work: {
      executions: totals.executions,
      rows: totals.rows,
      bytes: totals.bytes,
      steps: stepsOf(totals, (sql) => !isTotals(sql)),
      linkSteps: stepsOf(totals, isLinkRead),
      anchorSteps: stepsOf(totals, isAnchorWrite),
    },
    page: {
      sessions: page.sessions.map((session) => session.id),
      links: page.links.length,
      completeness: page.completeness.state === "partial" ? page.completeness.reason : "complete",
    },
  };
  store.close();
  return measured;
}

/** Steps of writing an anchor list of `count` entries. */
function anchorListSteps(count) {
  const db = openDatabaseConnection(":memory:");
  const entries = Array.from({ length: count }, (_, index) => [`session-${String(index).padStart(8, "0")}`, index % 3]);
  try {
    db.exec("BEGIN");
    return withReadProbe(db, () => withPageAnchors(db, entries, () => undefined)).totals.vmSteps;
  } finally {
    db.close();
  }
}

if (!vmStepsAvailable()) throw new Error(`Node ${process.version} has no StatementSync.stat: VM steps need Node 26.8.`);
const directory = mkdtempSync(join(tmpdir(), "work-intelligence-timeline-vmsteps-"));
try {
  const cases = GROUPS.flatMap((group) => SIZES.map((size) => build(directory, group, size)));
  let failed = false;
  for (const group of GROUPS) {
    const measured = cases.filter((entry) => entry.group === group);
    for (const { size, work, page } of measured)
      console.log(
        `${group}: ${size} neighbours: executions ${work.executions}, rows ${work.rows}, bytes ${work.bytes}, VM steps ${work.steps} (${work.linkSteps} in link reads, ${work.anchorSteps} to write the anchor list); page ${page.sessions.length} Sessions, ${page.links} links, ${page.completeness}`,
      );
    const [reference] = measured;
    if (reference.page.sessions.length === 0 || Object.values(reference.work).includes(0)) {
      console.log(`FAIL: ${group}: nothing to compare`);
      failed = true;
    }
    if (
      measured.some(
        ({ work, page }) => !isDeepStrictEqual(work, reference.work) || !isDeepStrictEqual(page, reference.page),
      )
    ) {
      console.log(`FAIL: ${group}: the page's work or the rows it lists change with the neighbours`);
      failed = true;
    }
  }
  for (const count of [20, 100, 500]) {
    const [single, double] = [anchorListSteps(count), anchorListSteps(2 * count)];
    console.log(`anchor list of ${count} and ${2 * count}: ${single} and ${double} VM steps to write`);
    if (single === 0 || double > 2 * single) {
      console.log(`FAIL: twice the anchors cost more than twice the steps to write (${count})`);
      failed = true;
    }
  }
  if (!failed) console.log("ok: a page's work, its anchor list's included, does not grow with ineligible neighbours");
  process.exitCode = failed ? 1 : 0;
} finally {
  rmSync(directory, { recursive: true, force: true });
}
