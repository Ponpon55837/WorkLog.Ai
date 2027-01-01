// Migration 90: the CHECK of three request tables takes one more status, by its stored text alone.
import { rmSync } from "node:fs";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { REQUEST_STATUS_LEVELS, type RequestTable } from "../../packages/core/src/index.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/index.js";
import { allowElsewhereStatus } from "../../packages/storage/src/request-status-migration.js";
import { copySample } from "../helpers/sample-copy.js";
import { undoSchemaMigration } from "../helpers/schema-migration-fixture.js";
import { insertShared } from "../helpers/shared-request.js";
import { makeTemporaryDirectory } from "../helpers/temporary-directory.js";

const WIDENED = ["agent_review_requests", "outstanding_cleanup_requests", "knowledge_candidate_requests"];
const TABLES = Object.keys(REQUEST_STATUS_LEVELS) as RequestTable[];
const AT = "2030-01-01T00:00:00.000Z";
const undo: Array<() => void> = [];
afterEach(() => {
  for (const step of undo.splice(0).reverse()) step();
});

const master = (db: DatabaseSync) =>
  db.prepare("SELECT type, name, tbl_name, rootpage, sql FROM sqlite_master ORDER BY rowid").all() as Array<{
    name: string;
    sql: string | null;
  }>;
const problems = (db: DatabaseSync) => ({
  integrity: db.prepare("PRAGMA integrity_check").all(),
  keys: db.prepare("PRAGMA foreign_key_check").all(),
});
const SOUND = { integrity: [{ integrity_check: "ok" }], keys: [] };

/** The real current schema as it was before the migration, with one request of each kind and its child rows. */
function before(): { path: string; db: DatabaseSync } {
  const directory = makeTemporaryDirectory("wi-elsewhere-");
  undo.push(() => rmSync(directory, { recursive: true, force: true }));
  const path = join(directory, "work.sqlite");
  const store = new WorkIntelligenceStore(path, { backup: { directory: join(directory, "backups") } });
  const projectId = store.addProject("Fictional Orchard", directory).id;
  store.close();
  const db = new DatabaseSync(path);
  undo.push(() => db.isOpen && db.close());
  const own = { project_id: projectId, requested_at: AT, created_at: AT, item_count: 1 };
  const add = (table: string, row: object) => insertShared(db, table, [{ ...own, ...row }]);
  add("agent_review_requests", { id: "r", idempotency_key: "r", status: "failed" });
  add("outstanding_cleanup_requests", { id: "c", idempotency_key: "c", status: "awaiting_review" });
  add("outstanding_cleanup_submissions", { id: "s", request_id: "c", idempotency_key: "s", payload_hash: "h" });
  add("knowledge_candidate_requests", { id: "k", status: "pending" });
  undoSchemaMigration(db, 90);
  return { path, db };
}

const upgrade = (path: string) => {
  new WorkIntelligenceStore(path, { backup: { directory: `${path}.backups` } }).close();
  const db = new DatabaseSync(path);
  undo.push(() => db.isOpen && db.close());
  return db;
};

/** Which request tables take `status` in a row, each tried and taken back. */
function accepting(db: DatabaseSync, status: string): string[] {
  return TABLES.filter((table) => {
    db.exec("BEGIN; PRAGMA defer_foreign_keys = ON");
    try {
      insertRequest(db, table, status);
      return true;
    } catch (error) {
      expect(String(error)).toContain("CHECK constraint failed: status IN");
      return false;
    } finally {
      db.exec("ROLLBACK");
    }
  });
}

function insertRequest(db: DatabaseSync, table: string, status: string): void {
  const columns = db.prepare(`PRAGMA table_info(${table})`).all() as Array<Record<string, string | number | null>>;
  const required = columns.filter((column) => column.notnull && column.dflt_value === null && column.name !== "id");
  const row: Record<string, string | number> = { id: "probe-row" };
  for (const { name, type } of required) row[String(name)] = type === "INTEGER" ? 0 : AT;
  Object.assign(row, { status, project_id: "probe" });
  if ("scope_type" in row) row.scope_type = "project";
  if ("period" in row) Object.assign(row, { period: "day", calendar_key: "k", calendar_json: "[0,1]" });
  const names = Object.keys(row);
  db.prepare(`INSERT INTO ${table} (${names.join(", ")}) VALUES (${names.map(() => "?").join(", ")})`).run(
    ...Object.values(row),
  );
}

describe("migration 90", () => {
  it("changes the text of three tables and nothing else in the schema or the rows", () => {
    const { path, db } = before();
    const old = master(db);
    const rows = [...WIDENED, "outstanding_cleanup_submissions"].map((table) =>
      db.prepare(`SELECT * FROM ${table}`).all(),
    );
    expect(accepting(db, "elsewhere")).toEqual([]);
    db.close();

    const upgraded = upgrade(path);
    const now = master(upgraded);
    expect(
      now
        .filter((row, index) => row.sql !== old[index]!.sql)
        .map((row) => row.name)
        .sort(),
    ).toEqual([...WIDENED].sort());
    expect(now.map((row) => ({ ...row, sql: row.sql?.replace(", 'elsewhere'))", "))") ?? null }))).toEqual(old);
    expect(
      [...WIDENED, "outstanding_cleanup_submissions"].map((table) => upgraded.prepare(`SELECT * FROM ${table}`).all()),
    ).toEqual(rows);
    expect(rows.every((found) => found.length === 1)).toBe(true);
    expect(problems(upgraded)).toEqual(SOUND);
    expect(accepting(upgraded, "elsewhere").sort()).toEqual([...WIDENED].sort());
    expect(accepting(upgraded, "pending")).toEqual(TABLES);
    expect(accepting(upgraded, "nonsense")).toEqual([]);
  });

  it("brings the schema of the last release to the one a new database has", () => {
    const { databasePath } = copySample(resolve(import.meta.dirname, "../fixtures/upgrade/schema-46.sqlite"));
    const released = upgrade(databasePath);
    expect(problems(released)).toEqual(SOUND);
    expect(accepting(released, "elsewhere").sort()).toEqual([...WIDENED].sort());
  });

  it("leaves the connection defended, and other connections reading the new text", () => {
    const { path, db } = before();
    const other = new DatabaseSync(path);
    undo.push(() => other.close());
    expect(accepting(other, "elsewhere")).toEqual([]);
    allowElsewhereStatus(db);
    expect(() => db.exec("PRAGMA writable_schema = ON; DELETE FROM sqlite_master")).toThrow("may not be modified");
    expect(accepting(other, "elsewhere").sort()).toEqual([...WIDENED].sort());
  });

  it("leaves everything as it was when the transaction is taken back", () => {
    const { db } = before();
    const old = master(db);
    db.exec("BEGIN IMMEDIATE");
    allowElsewhereStatus(db);
    expect(master(db)).not.toEqual(old);
    db.exec("ROLLBACK");
    expect(master(db)).toEqual(old);
    expect(accepting(db, "elsewhere")).toEqual([]);
    expect(problems(db)).toEqual(SOUND);
  });

  it("stops on a table that does not hold the CHECK it changes, before writing any", () => {
    const { db } = before();
    allowElsewhereStatus(db);
    const old = master(db);
    expect(() => allowElsewhereStatus(db)).toThrow("agent_review_requests does not hold the status CHECK");
    expect(master(db)).toEqual(old);
  });
});
