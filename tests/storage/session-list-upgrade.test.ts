import { copyFileSync, mkdtempSync, rmSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { undoSchemaMigration } from "../helpers/schema-migration-fixture.js";

// The indexes of the Sessions list after an upgrade are those of a database created today: from the oldest layouts
// that never had migration 80's, and from the schema just before it.

const directory = mkdtempSync(join(tmpdir(), "wi-session-list-upgrade-"));
afterAll(() => rmSync(directory, { recursive: true, force: true }));

function open(path: string): void {
  new WorkIntelligenceStore(path, { backup: { directory: join(directory, "backups") } }).close();
}

function sessionIndexes(path: string): unknown[] {
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    return db
      .prepare("SELECT name, sql FROM sqlite_schema WHERE type = 'index' AND tbl_name = 'sessions' ORDER BY name")
      .all()
      .map((row) => ({ name: row.name, sql: row.sql === null ? null : String(row.sql).replaceAll(/\s+/g, " ") }));
  } finally {
    db.close();
  }
}

describe("the Sessions list indexes after an upgrade", () => {
  it("are those of a fresh database, from schema 46 and from schema 78", { timeout: 60_000 }, () => {
    const fresh = join(directory, "fresh.sqlite");
    open(fresh);
    const expected = sessionIndexes(fresh);

    const released = join(directory, "schema-46.sqlite");
    for (const suffix of ["", "-wal", "-shm"])
      copyFileSync(join(import.meta.dirname, `../fixtures/upgrade/schema-46.sqlite${suffix}`), released + suffix);
    open(released);
    expect(sessionIndexes(released)).toEqual(expected);

    const before = join(directory, "schema-78.sqlite");
    open(before);
    const db = new DatabaseSync(before);
    undoSchemaMigration(db, 80);
    db.close();
    expect(sessionIndexes(before)).not.toEqual(expected);
    open(before);
    expect(sessionIndexes(before)).toEqual(expected);
  });
});
