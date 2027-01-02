// Migrations 89 to 99 in one upgrade: a link of each pair, the status `elsewhere`, the record of deletions, the indexes
// of the reads that pass no row outside their answer, the key a Session was made under, a row for each update request,
// the status of an item its newer version hides, the counts of each row's changes, what is left of a decision, a count
// that cannot be read, and the evidence of a cleanup verdict.
import { copyFileSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { LATEST_SCHEMA_VERSION, SCHEMA_MIGRATION_VERSIONS } from "../../packages/storage/src/schema-migrations.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { fingerprintDatabase } from "../helpers/database-fingerprint.js";
import { makeTemporaryDirectory } from "../helpers/temporary-directory.js";

/** The newest sample, schema 46, which 1.7.36 wrote. */
const SAMPLE = resolve(import.meta.dirname, "../fixtures/upgrade/schema-46.sqlite");
const STACKED = [89, 90, 91, 92, 93, 94, 95, 96, 97, 98, 99];
const folders: string[] = [];

afterEach(() => {
  for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true });
});

function place(): string {
  const folder = makeTemporaryDirectory("wi-stacked-upgrade-");
  folders.push(folder);
  return join(folder, "work.sqlite");
}

function sample(): string {
  const path = place();
  copyFileSync(SAMPLE, path);
  return path;
}

const upgrade = (path: string) => new WorkIntelligenceStore(path).close();

function within<Result>(path: string, read: (db: DatabaseSync) => Result): Result {
  const db = new DatabaseSync(path);
  try {
    return read(db);
  } finally {
    db.close();
  }
}

/** Every object of the schema with its text as stored. */
const schemaOf = (path: string) =>
  within(path, (db) => db.prepare("SELECT type, name, tbl_name, sql FROM sqlite_master ORDER BY type, name").all());

describe("migrations 89 to 99 in one upgrade", () => {
  it("run in this order, after every other", () => {
    expect(SCHEMA_MIGRATION_VERSIONS.slice(-STACKED.length)).toEqual(STACKED);
  });

  it("give a 1.7.36 database, word for word, the schema of a new one", () => {
    const [old, made] = [sample(), place()];
    upgrade(old);
    upgrade(made);
    expect(schemaOf(old)).toEqual(schemaOf(made));
  });

  it.each(STACKED)("leave the database as it was when the upgrade stops at %i, and finish the next time", (version) => {
    const path = sample();
    const reference = sample();
    upgrade(reference);
    within(path, (db) =>
      db.exec(`CREATE TRIGGER stop_here BEFORE INSERT ON schema_migrations WHEN NEW.version = ${version}
        BEGIN SELECT RAISE(ABORT, 'stopped here'); END`),
    );
    const before = { schema: schemaOf(path), rows: fingerprintDatabase(path) };
    expect(() => upgrade(path)).toThrow(
      expect.objectContaining({ cause: expect.objectContaining({ message: "stopped here" }) }),
    );
    expect({ schema: schemaOf(path), rows: fingerprintDatabase(path) }).toEqual(before);

    within(path, (db) => db.exec("DROP TRIGGER stop_here"));
    upgrade(path);
    expect(within(path, (db) => db.prepare("SELECT MAX(version) AS version FROM schema_migrations").get())).toEqual({
      version: LATEST_SCHEMA_VERSION,
    });
    expect(schemaOf(path)).toEqual(schemaOf(reference));
  });
});
