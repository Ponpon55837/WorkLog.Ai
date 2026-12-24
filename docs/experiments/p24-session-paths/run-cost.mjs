/*
 * node run-cost.mjs : bytes a row (dbstat), rebuild time, the longest slices, and what the tables add to a finalize.
 * Times are of this machine; bytes and VM steps are exact.
 */
import { rmSync } from "node:fs";
import { StatementSync } from "node:sqlite";
import { isProjectionCurrent } from "../../../packages/storage/dist/projector/projector.js";
import { runImmediateTransaction } from "../../../packages/storage/dist/sqlite-transaction.js";
import { createSessionPaths, purgeSession } from "./projection.mjs";
import { all, check, History, open, slice } from "./world.mjs";

const ms = (act) => {
  const started = process.hrtime.bigint();
  act();
  return Number(process.hrtime.bigint() - started) / 1e6;
};
/** As long as the ids of the product. */
const PROJECT = "11111111-0000-4000-8000-000000000000";
const path = (i) => `packages/module-${i % 23}/src/features/area-${i % 131}/component-${i}.ts`;

/** `sessions` of `files` paths each; `distinct` is the share of the paths no other Session has. */
function fill(db, sessions, files, distinct) {
  const at = new Date(0).toISOString();
  db.prepare(`INSERT INTO projects (id, name, root_path, status, created_at, updated_at) VALUES ('${PROJECT}', 'p', '/synthetic', 'tracked', ?, ?)`).run(at, at);
  const insert = db.prepare(`INSERT INTO sessions (id, project_id, idempotency_key, title, summary, status, completed_at,
    created_at, changed_files_json, changed_files_confirmed, verification_json)
    VALUES (?, '${PROJECT}', ?, 't', 's', 'finalized', ?, ?, ?, 1, '{"status":"passed"}')`);
  let own = 100_000;
  db.exec("BEGIN");
  for (let s = 0; s < sessions; s += 1) {
    const list = Array.from({ length: files }, (_, i) => path(i < files * distinct ? (own += 1) : (s * 7 + i) % 2_000));
    const time = new Date(Date.UTC(2026, 0, 1) + s * 60_000).toISOString();
    const id = `${String(s).padStart(8, "0")}-0000-4000-8000-000000000000`;
    insert.run(id, id, time, time, JSON.stringify(list));
  }
  db.exec("COMMIT");
}

function shape(name, sessions, files, distinct, K) {
  const world = open();
  const { db } = world;
  try {
    fill(db, sessions, files, distinct);
    const projection = createSessionPaths({ K });
    const slices = [];
    const total = ms(() => {
      while (!isProjectionCurrent(db, projection)) slices.push(ms(() => slice(db, projection, "walk", 500)));
    });
    db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
    const rows = all(db, "SELECT COUNT(*) AS n FROM session_paths")[0].n;
    const keys = all(db, "SELECT COUNT(*) AS n FROM path_stats")[0].n;
    const sizes = all(db, `SELECT name, SUM(pgsize) AS bytes FROM dbstat WHERE name IN (SELECT name FROM sqlite_master
      WHERE tbl_name IN ('session_paths', 'path_stats')) GROUP BY name`);
    const bytes = sizes.reduce((sum, { bytes: n }) => sum + n, 0);
    const { size } = all(db, "SELECT page_count * page_size AS size FROM pragma_page_count, pragma_page_size")[0];
    console.log(`\n${name}: ${rows} rows, ${keys} keys; rebuild ${total.toFixed(0)} ms, longest slice ${Math.max(...slices).toFixed(0)} ms`);
    console.log(`  ${(bytes / rows).toFixed(0)} bytes a row, ${((100 * bytes) / size).toFixed(1)}% of this file (Sessions without text)`);
    for (const each of sizes) console.log(`    ${each.name}: ${(each.bytes / rows).toFixed(0)}`);
  } finally {
    world.store.close();
    rmSync(world.directory, { recursive: true, force: true });
  }
}
shape("2,000 Sessions of 10 files, half of them distinct", 2_000, 10, 0.5, 800);
shape("2,000 Sessions of 10 files, all from 2,000 names", 2_000, 10, 0, 800);
shape("100 Sessions of 200 files", 100, 200, 0.5, 800);
shape("500 Sessions of 200 files: one walk slice of 500 owners", 500, 200, 0.5, 800);
shape("500 Sessions of 800 files: the same at K", 500, 800, 0.5, 800);

for (const [files, K] of [[20, 800], [200, 800], [2_000, 800], [2_000, 2_000]]) {
  const world = open();
  const { db } = world;
  try {
    fill(db, 1, files, 1);
    const projection = createSessionPaths({ K });
    const build = ms(() => slice(db, projection, "walk"));
    const [{ id }] = all(db, "SELECT id FROM sessions");
    const again = (sql) => {
      db.exec(sql);
      return ms(() => slice(db, projection, "changes")).toFixed(1);
    };
    const title = again("UPDATE sessions SET title = 'x'");
    const time = again("UPDATE sessions SET completed_at = '2026-02-01T00:00:00.000Z'");
    const rows = all(db, "SELECT COUNT(*) AS n FROM session_paths")[0].n;
    const purge = ms(() =>
      runImmediateTransaction(db, () => {
        db.prepare("DELETE FROM sessions WHERE id = ?").run(id);
        purgeSession(db, projection, id);
      }),
    );
    console.log(`\n1 Session of ${files} files, K = ${K}: ${rows} rows; first slice ${build.toFixed(1)} ms, title only ${title}, completed_at ${time}, permanent delete ${purge.toFixed(1)}`);
  } finally {
    world.store.close();
    rmSync(world.directory, { recursive: true, force: true });
  }
}

/** Statements run and their VM steps in one finalize, with or without the projection built. */
function finalizeCost(built) {
  const history = new History(1, { K: 800 });
  try {
    history.addProject();
    if (built) while (!isProjectionCurrent(history.db, history.projection)) slice(history.db, history.projection, "walk");
    else history.db.exec("DROP TABLE session_paths; DROP TABLE path_stats");
    // The first write after a schema change checks the schema again: it is not what is measured.
    history.finalize();
    const used = [];
    const patched = {};
    for (const method of ["run", "get", "all"]) {
      patched[method] = StatementSync.prototype[method];
      StatementSync.prototype[method] = function (...values) {
        const before = this.stat("vmStep");
        const result = patched[method].apply(this, values);
        used.push(this.stat("vmStep") - before);
        return result;
      };
    }
    try {
      history.store.finalizeSession({
        projectRoot: history.projects[0].root, idempotencyKey: "cost", title: "t", summary: "s",
        changedFiles: Array.from({ length: 200 }, (_, i) => path(i)), completedAt: "2026-01-01T00:00:00.000Z",
        verification: { status: "passed" },
      });
    } finally {
      Object.assign(StatementSync.prototype, patched);
    }
    if (built) {
      slice(history.db, history.projection, "changes");
      check(history.db, history.options);
    }
    return { statements: used.length, vmSteps: used.reduce((a, b) => a + b, 0) };
  } finally {
    history.close();
  }
}
console.log(`\nfinalize of 200 files without the tables ${JSON.stringify(finalizeCost(false))}, with them ${JSON.stringify(finalizeCost(true))}`);
