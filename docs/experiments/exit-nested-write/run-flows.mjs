// node docs/experiments/exit-nested-write/run-flows.mjs [--candidate <storage dist>]
// The two product loops that catch the error of one item and go on, inside the transaction every MCP write runs in
// (apps/mcp/src/server.ts: store.withCompatibleSchema(schemaVersion, () => definition.run(...))). A trigger refuses
// one write of the second item: ABORT undoes that statement, ROLLBACK the whole transaction.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { at, fromDist, Report } from "./report.mjs";

const { WorkIntelligenceStore } = await fromDist("index.js");
const { LATEST_SCHEMA_VERSION } = await fromDist("schema-migrations.js");
const report = new Report("flows");
const REFUSED = "synthetic refusal";
const NAMES = ["First", "Second", "Third"];

/** A tracked synthetic project in its own folder, with a second connection that injects and reads. */
function withWorld(use) {
  const folder = mkdtempSync(join(tmpdir(), "wi-nested-flows-"));
  let store;
  let db;
  try {
    const root = join(folder, "project");
    mkdirSync(join(root, ".openspec/handoffs"), { recursive: true });
    store = new WorkIntelligenceStore(join(folder, "data.db"));
    db = new DatabaseSync(join(folder, "data.db"));
    const project = store.addProject("Synthetic orchard", root);
    store.updateProject(project.id, { status: "tracked" });
    const all = (sql, ...values) =>
      db
        .prepare(sql)
        .all(...values)
        .map((row) => ({ ...row }));
    /** Answers the call as the MCP server makes it: its result, or the message it throws. */
    const call = (run) => {
      try {
        return { result: store.withCompatibleSchema(LATEST_SCHEMA_VERSION, run) };
      } catch (error) {
        return { error: error.message };
      }
    };
    use({ store, db, root, project, all, call });
  } finally {
    db?.close();
    store?.close();
    rmSync(folder, { recursive: true, force: true });
  }
}

function handoffs(action) {
  withWorld(({ store, db, root, all, call }) => {
    const label = `handoffs, ${action}`;
    at(label);
    const sourcePaths = NAMES.map((name) => `.openspec/handoffs/${name.toLowerCase()}.md`);
    NAMES.forEach((name, index) =>
      writeFileSync(
        join(root, sourcePaths[index]),
        `# ${name}\n\nStatus: complete\nRecorded date: 2026-09-14\n\n## Summary\nPruned the synthetic cache.\n`,
      ),
    );
    db.exec(`CREATE TRIGGER refuse BEFORE INSERT ON work_events
      WHEN (SELECT title FROM sessions WHERE id = NEW.session_id) = 'Second'
      BEGIN SELECT RAISE(${action}, '${REFUSED}'); END`);
    const titles = () => all("SELECT title FROM sessions ORDER BY title").map((row) => row.title);
    const run = () => call(() => store.importHandoffs({ projectRoot: root, sourcePaths }));

    const { result, error } = run();
    const kept = action === "ABORT" ? ["First", "Third"] : [];
    if (action === "ABORT")
      report.check(`${label}: the call names the failed file`, result?.failures[0]?.detail === REFUSED, {
        result,
        error,
      });
    else report.check(`${label}: the call throws the reason`, error === REFUSED, { error, failures: result?.failures });
    report.check(`${label}: only whole Sessions stay`, titles().join() === kept.join(), titles());
    const empty = all(
      "SELECT title FROM sessions s WHERE NOT EXISTS (SELECT 1 FROM work_events e WHERE e.session_id = s.id)",
    );
    report.check(`${label}: no Session without events`, empty.length === 0, empty);

    db.exec("DROP TRIGGER refuse");
    const retry = run();
    report.check(
      `${label}: a retry imports what is missing`,
      retry.result?.imported.map((session) => session.title).join() ===
        NAMES.filter((name) => !kept.includes(name)).join() && retry.result.failures.length === 0,
      {
        error: retry.error,
        imported: retry.result?.imported.map((session) => session.title),
        skipped: retry.result?.skipped.map((item) => `${item.sourcePath} ${item.reason}`),
      },
    );
    const events = all(
      "SELECT s.title, COUNT(e.id) AS events FROM sessions s LEFT JOIN work_events e ON e.session_id = s.id GROUP BY s.id ORDER BY s.title",
    );
    report.check(
      `${label}: every file ends with its two events`,
      events.length === 3 && events.every((row) => row.events === 2),
      events,
    );
  });
}

function backfill(action) {
  withWorld(({ store, db, root, project, all, call }) => {
    const label = `metadata backfill, ${action}`;
    at(label);
    const ids = NAMES.map(
      (title) =>
        store.finalizeSession({ projectRoot: root, idempotencyKey: `key-${title}`, title, summary: "Synthetic work." })
          .session.id,
    );
    const { request } = store.createMetadataBackfillRequest({ projectId: project.id });
    const second = () => ({
      session: all("SELECT * FROM sessions WHERE id = ?", ids[1]),
      events: all("SELECT * FROM work_events WHERE session_id = ? ORDER BY id", ids[1]),
      updates: all("SELECT * FROM session_verification_updates WHERE session_id = ?", ids[1]),
    });
    const statuses = () =>
      ids.map(
        (id) =>
          JSON.parse(all("SELECT verification_json AS v FROM sessions WHERE id = ?", id)[0].v ?? "{}").status ?? "none",
      );
    const before = { second: JSON.stringify(second()), statuses: statuses() };
    // The Session's new verification is written before the history row this refuses.
    db.exec(`CREATE TRIGGER refuse BEFORE INSERT ON session_verification_updates WHEN NEW.session_id = '${ids[1]}'
      BEGIN SELECT RAISE(${action}, '${REFUSED}'); END`);
    const input = {
      requestId: request.id,
      updates: ids.map((sessionId) => ({
        sessionId,
        changedFiles: ["src/orchard.ts"],
        verification: { status: "passed", commands: [{ command: "synthetic check", status: "passed" }] },
      })),
    };
    const run = () => {
      const observed = store.observeMetadataBackfill(input);
      return call(() => store.applyMetadataBackfill(input, observed));
    };

    const { result, error } = run();
    if (action === "ABORT")
      report.check(`${label}: the call names the failed Session`, result?.failures[0]?.reason === REFUSED, {
        result,
        error,
      });
    else report.check(`${label}: the call throws the reason`, error === REFUSED, { error, failures: result?.failures });
    report.check(
      `${label}: the failed Session keeps its old values`,
      JSON.stringify(second()) === before.second,
      statuses(),
    );
    const others = action === "ABORT" ? "passed" : before.statuses[0];
    report.check(
      `${label}: the others are ${action === "ABORT" ? "written" : "untouched"}`,
      statuses()[0] === others && statuses()[2] === others,
      statuses(),
    );

    db.exec("DROP TRIGGER refuse");
    const retry = run();
    const history = all("SELECT session_id FROM session_verification_updates WHERE session_id = ?", ids[1]).length;
    report.check(
      `${label}: a retry fills the rest, with its history`,
      statuses().every((status) => status === "passed") && history === 1 && retry.result?.failures.length === 0,
      { error: retry.error, statuses: statuses(), history },
    );
    report.check(
      `${label}: the request completes after the retry`,
      retry.result?.request?.status === "completed",
      retry.result?.request,
    );
  });
}

/**
 * The boundary the candidate names, at the two places the product can reach it: a statement of the loop that runs
 * outside any nested write (reads only, where SQLite rolls back on SQLITE_IOERR, SQLITE_NOMEM or SQLITE_FULL). The loss
 * is injected at that read of the last item, on the store's own connection.
 */
function lostOutside(label, reads, prepare) {
  withWorld((world) => {
    at(label);
    const { store, db, all, call } = world;
    db.exec(`CREATE TABLE synthetic_loss (x);
      CREATE TRIGGER synthetic_loss_insert BEFORE INSERT ON synthetic_loss BEGIN SELECT RAISE(ROLLBACK, '${REFUSED}'); END`);
    const { run, lastRead } = prepare(world);
    const rows = () =>
      JSON.stringify([all("SELECT * FROM sessions ORDER BY id"), all("SELECT * FROM work_events ORDER BY id")]);
    const before = rows();
    const read = store[reads].bind(store);
    let lost = false;
    store[reads] = (...input) => {
      if (!lost && lastRead(...input) && store.db.isTransaction) {
        lost = true;
        store.db.exec("INSERT INTO synthetic_loss VALUES (1)");
      }
      return read(...input);
    };
    const { result, error } = call(run);
    if (!lost) throw new Error(`${label}: the read was not reached.`);
    report.check(`${label}: the call does not report success`, error !== undefined, result);
    report.check(`${label}: nothing stays`, rows() === before);
    report.check(
      `${label}: the call throws the reason`,
      error === REFUSED,
      `  expected ${REFUSED}\n  seen     ${error}`,
    );
  });
}

/**
 * What the import reads for its items is read before its transaction, each item in a snapshot of its own, so a read
 * between two items has no transaction to lose: another connection commits between two of them, and the import ends as
 * it does alone.
 */
withWorld(({ store, db, root, project, all, call }) => {
  const label = "handoffs, a read between two items";
  at(label);
  const sourcePaths = NAMES.map((name) => `.openspec/handoffs/${name.toLowerCase()}.md`);
  NAMES.forEach((name, index) =>
    writeFileSync(join(root, sourcePaths[index]), `# ${name}\n\nStatus: complete\n\n## Summary\nSynthetic.\n`),
  );
  const observe = store.observeFinalize.bind(store);
  const reads = [];
  store.observeFinalize = (input, context) => {
    const seen = store.getProjectById(project.id).name;
    reads.push({ title: input.title, seen, inTransaction: store.db.isTransaction });
    db.prepare("UPDATE projects SET name = ? WHERE id = ?").run(`After ${input.title}`, project.id);
    return observe(input, context);
  };
  const { result, error } = call(() => store.importHandoffs({ projectRoot: root, sourcePaths }));
  report.check(`${label}: the call completes`, error === undefined && result.imported.length === 3, { error, result });
  report.check(`${label}: no read stands in a transaction`, reads.every((read) => !read.inTransaction), reads);
  report.check(
    `${label}: each read sees what was committed before it`,
    reads.map((read) => read.seen).join() === "Synthetic orchard,After First,After Second",
    reads,
  );
  const titles = all("SELECT title FROM sessions ORDER BY title").map((row) => row.title);
  report.check(`${label}: every item stays`, titles.join() === NAMES.join(), titles);
});
lostOutside("metadata backfill, lost by the read after the last item", "getSessionById", ({ store, root, project }) => {
  const ids = NAMES.map(
    (title) =>
      store.finalizeSession({ projectRoot: root, idempotencyKey: `key-${title}`, title, summary: "Synthetic." }).session
        .id,
  );
  const { request } = store.createMetadataBackfillRequest({ projectId: project.id });
  const input = {
    requestId: request.id,
    updates: ids.map((sessionId) => ({ sessionId, verification: { status: "passed" } })),
  };
  const observed = store.observeMetadataBackfill(input);
  return { run: () => store.applyMetadataBackfill(input, observed), lastRead: (id) => id === ids[2] };
});

for (const action of ["ABORT", "ROLLBACK"]) {
  handoffs(action);
  backfill(action);
}
report.finish();
