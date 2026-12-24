// The upgrade from schema 75: how long migration 76 holds the write lock on a database with rows, and what two processes
// that open the same old database at once see. Run after `pnpm build`.
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import console from "node:console";
import process from "node:process";
import { performance } from "node:perf_hooks";
import { DatabaseSync } from "node:sqlite";
import { DATABASE_SCHEMA } from "../../../packages/storage/dist/database-schema.js";
import { applySchemaMigrations, getAppliedSchemaVersions } from "../../../packages/storage/dist/schema-migrations.js";
import { WorkIntelligenceStore } from "../../../packages/storage/dist/store.js";

const SESSIONS = 100_000;
const TIME = "2026-01-01T00:00:00.000Z";

if (process.argv[2] === "open") {
  const started = performance.now();
  const store = new WorkIntelligenceStore(process.argv[3]);
  const elapsed = performance.now() - started;
  store.close();
  console.log(JSON.stringify({ milliseconds: Math.round(elapsed) }));
} else {
  const folder = mkdtempSync(join(tmpdir(), "p26-upgrade-"));
  try {
    const path = join(folder, "work.sqlite");
    const db = new DatabaseSync(path);
    db.exec("PRAGMA journal_mode = WAL");
    db.exec(DATABASE_SCHEMA);
    db.exec("CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY, name TEXT NOT NULL, applied_at TEXT NOT NULL)");
    db.exec("INSERT INTO schema_migrations VALUES (76, 'held back', '')");
    db.exec("BEGIN IMMEDIATE");
    applySchemaMigrations(db, { timeHashes: null });
    db.exec("DELETE FROM schema_migrations WHERE version = 76; COMMIT");
    db.exec("BEGIN");
    db.prepare(
      `INSERT INTO projects (id, name, root_path, status, created_at, updated_at)
       VALUES ('p1', 'p', '/fictional/p', 'tracked', ?, ?)`,
    ).run(TIME, TIME);
    const session = db.prepare(
      `INSERT INTO sessions (id, project_id, idempotency_key, title, summary, completed_at, status, created_at)
       VALUES (?, 'p1', ?, 'Title', 'Saved', ?, 'finalized', ?)`,
    );
    for (let index = 0; index < SESSIONS; index++) session.run(`s${index}`, `k${index}`, TIME, TIME);
    db.exec("COMMIT");
    db.exec("PRAGMA wal_checkpoint(TRUNCATE)");

    // Under the lock: the migration alone, then rolled back so that the two processes find the old schema.
    const locked = [];
    for (let run = 0; run < 5; run++) {
      const started = performance.now();
      db.exec("BEGIN IMMEDIATE");
      applySchemaMigrations(db, { timeHashes: null });
      locked.push(performance.now() - started);
      db.exec("ROLLBACK");
    }
    console.log(`sessions: ${SESSIONS}`);
    console.log(`migration 76 under the write lock, ms (5 runs): ${locked.map((ms) => ms.toFixed(1)).join(", ")}`);
    db.close();

    const open = () =>
      new Promise((resolve) => {
        const child = spawn(process.execPath, ["--no-warnings", import.meta.filename, "open", path]);
        let output = "";
        child.stdout.on("data", (chunk) => (output += chunk));
        child.stderr.on("data", (chunk) => (output += chunk));
        child.on("close", (code) => resolve(`exit ${code} ${output.trim()}`));
      });
    const results = await Promise.all([open(), open()]);
    console.log(`two processes opening at once: ${results.join(" | ")}`);
    const after = new DatabaseSync(path);
    console.log(`schema after: ${Math.max(...getAppliedSchemaVersions(after))}`);
    console.log(`queue rows after the upgrade: ${after.prepare("SELECT COUNT(*) AS c FROM record_changes").get().c}`);
    console.log(`integrity: ${after.prepare("PRAGMA integrity_check").get().integrity_check}`);
    after.close();
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}
