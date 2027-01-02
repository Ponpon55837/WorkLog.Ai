// A new database of a test starts as a copy of one built before the run (database-template-build.ts): building one runs
// every migration, about half a second, and a copy a few milliseconds. The product is as it is: only what it runs to
// fill an empty database is replaced, so making the file, publishing it and opening it are the product's own.
// database-template.test.ts compares a copy with a database built from nothing, cell by cell.
import { readFileSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { expect, inject, vi } from "vitest";
import type * as Initialization from "../../packages/storage/src/database-initialization.js";
import { buildsFromNothing } from "./database-template-files.js";

/** The settings of a connection that go with the database it loses by `deserialize`. */
const CONNECTION_SETTINGS = ["cache_size", "synchronous", "journal_size_limit"];

function deserialize(db: DatabaseSync, bytes: Uint8Array): void {
  const settings = CONNECTION_SETTINGS.map((name) => {
    const [value] = Object.values(db.prepare(`PRAGMA ${name}`).get()!);
    return `PRAGMA ${name} = ${Number(value)}`;
  });
  db.deserialize(bytes);
  for (const setting of settings) db.exec(setting);
}

/** Fills an empty database: one in memory through its connection, a new file under the connection, which has read nothing of it. */
function fill(db: DatabaseSync, path: string, folder: string, author: string): void {
  if (path === ":memory:") deserialize(db, readFileSync(join(folder, "memory")));
  else writeFileSync(path, readFileSync(join(folder, "file")));
  // What no two builds have the same: the ID of the database, the author of its counts and when each migration ran.
  db.prepare("UPDATE change_revisions SET database_id = lower(hex(randomblob(16))), author = ?").run(author);
  db.prepare("UPDATE schema_migrations SET applied_at = ?").run(new Date().toISOString());
}

vi.mock("../../packages/storage/src/database-initialization.js", async (importOriginal) => {
  const actual = await importOriginal<typeof Initialization>();
  const folder = inject("databaseTemplates");
  if (folder === undefined || buildsFromNothing(expect.getState().testPath!)) return actual;
  // Here and not at the top: a product module loaded before the test file would not see what the test mocks.
  const { isOwnStagingDirectory } = await import("../../packages/shared/src/database-path.js");
  const { newVersionAuthor } = await import("../../packages/storage/src/row-versions.js");
  const initializeWorkIntelligenceDatabase: typeof actual.initializeWorkIntelligenceDatabase = (
    db,
    path,
    backup,
    options = {},
  ) => {
    const asked = Object.values(options).some((value) => typeof value === "function" || typeof value === "object");
    const own = path === ":memory:" || isOwnStagingDirectory(basename(dirname(path)));
    if (!asked && own && (db.prepare("PRAGMA page_count").get() as { page_count: number }).page_count === 0) {
      fill(db, path, folder, newVersionAuthor());
    } else actual.initializeWorkIntelligenceDatabase(db, path, backup, options);
  };
  return { ...actual, initializeWorkIntelligenceDatabase };
});
