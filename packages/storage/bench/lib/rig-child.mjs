// One process of the scale rig: it opens the database as the App or an MCP client does and does one thing at a time.
// Every mark is on the machine's monotonic clock (rig-clock.mjs), so the rig subtracts its own marks from them.
import process from "node:process";
import { setTimeout as sleep } from "node:timers/promises";
import { isDatabaseBusyError, PROJECTIONS, WorkIntelligenceStore } from "../../dist/index.js";
import { isProjectionCurrent } from "../../dist/projector/projector.js";
import { now } from "./rig-clock.mjs";
import { rigQuestions } from "./rig-questions.mjs";
import { plantTargets } from "./scale-targets.mjs";
import { generateScaleDatabase } from "./synthetic-scale.mjs";

const FOUND_WITHIN_MS = 60_000;
let store;
let project;
let questions;

const wordOf = (id) => `stamped${id.replaceAll("-", "x")}q`;

function rowsOf(id) {
  return store.databaseHandle.prepare("SELECT count(*) AS n FROM sessions WHERE idempotency_key = ?").get(id).n;
}

/** The moment the transaction that holds the Session of `id` was committed, while `write` runs. */
async function committedAt(id, write) {
  const database = store.databaseHandle;
  const exec = database.exec;
  let committedMs;
  database.exec = function (statement) {
    exec.call(database, statement);
    if (committedMs !== undefined || statement.trim().toUpperCase() !== "COMMIT") return;
    const at = now();
    if (rowsOf(id) > 0) committedMs = at;
  };
  try {
    return { result: await write(), committedMs };
  } finally {
    delete database.exec;
  }
}

/** One ordinary Session, as an Agent that is done sends it. */
function ordinaryWork(id) {
  return {
    projectRoot: project.root,
    idempotencyKey: id,
    title: `Rig write ${wordOf(id)}`,
    summary: "Synthetic work the rig saves.",
    changedFiles: Array.from({ length: 20 }, (_, file) => `src/area-${file}/mod-3/file-${file}.ts`),
    verification: { status: "passed" },
    workSummary: { outcomes: [], scope: [], decisions: [], verification: [], nextSteps: [] },
    events: Array.from({ length: 10 }, (_, event) => ({
      type: "execution",
      summary: `Step ${event}`,
      occurredAt: new Date().toISOString(),
    })),
  };
}

const operations = {
  async generate({ options }) {
    const {
      refs,
      stats,
      databasePath,
      store: made,
    } = await generateScaleDatabase({
      ...options,
      extra: plantTargets,
      log: (message) => process.send({ log: message }),
    });
    made.close();
    return { project: refs.projects[0], stats, databasePath };
  },
  open({ databasePath, project: asked, sweep }) {
    store = new WorkIntelligenceStore(databasePath);
    project = asked;
    if (sweep) store.startProjectionSweep();
    return { openedMs: now() };
  },
  rows() {
    const database = store.databaseHandle;
    const tables = database
      .prepare(
        "SELECT name FROM pragma_table_list WHERE schema = 'main' AND type = 'table' AND name NOT LIKE 'sqlite_%'",
      )
      .all()
      .map(({ name }) => [name, database.prepare(`SELECT count(*) AS n FROM "${name}"`).get().n]);
    return Object.fromEntries(tables.filter(([, rows]) => rows > 0).sort(([left], [right]) => (left < right ? -1 : 1)));
  },
  ask({ id }) {
    questions ??= new Map(rigQuestions({ store, project }).map((question) => [question.id, question]));
    const { ask, ...question } = questions.get(id);
    const started = now();
    const found = ask();
    const answeredMs = now();
    return { ...question, found, answeredMs, ms: answeredMs - started };
  },
  /** What the App reads most while work is saved: the newest page of the Sessions list. */
  page() {
    const answer = store.listSessionsPage({ projectId: project.id, page: 1, pageSize: 20 });
    return { outcome: answer.items.length === 20 ? "succeeded" : "failed" };
  },
  async save({ id }) {
    const { result, committedMs } = await committedAt(id, () =>
      store.enterWrite(() => store.finalizeSession(ordinaryWork(id))),
    );
    return { outcome: result.outcome === "finalized" ? "succeeded" : "failed", committedMs };
  },
  /** When another process sees the Session, when the background has caught up with it, and whether a search finds it. */
  async watch({ id }) {
    const until = now() + FOUND_WITHIN_MS;
    const database = store.databaseHandle;
    const reached = async (seen) => {
      while (!seen()) {
        if (now() > until) throw new Error(`${id} was not found within ${FOUND_WITHIN_MS} ms`);
        await sleep(1);
      }
      return now();
    };
    const readMs = await reached(() => rowsOf(id) > 0);
    const caughtUpMs = await reached(() =>
      PROJECTIONS.every((projection) => isProjectionCurrent(database, projection)),
    );
    const found = store.listSessionsPage({ projectId: project.id, query: wordOf(id), page: 1, pageSize: 20 });
    const recalled = store.recall({ projectRoot: project.root, q: wordOf(id), limit: 5, types: ["session"] });
    return { readMs, caughtUpMs, found: found.pageInfo.total, recalled: recalled.hits.length };
  },
  rowsOf: ({ ids }) => ids.map(rowsOf),
  backup() {
    const { created } = store.createBackup();
    return { bytes: created.bytes };
  },
  close() {
    store.close();
  },
};

process.on("message", async ({ id, op, input }) => {
  try {
    process.send({ id, result: (await operations[op](input ?? {})) ?? {} });
  } catch (error) {
    process.send({ id, error: String(error?.stack ?? error), busy: isDatabaseBusyError(error) });
  }
});
process.send({ readyMs: now() });
