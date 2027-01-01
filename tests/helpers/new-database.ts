// A new database, as a file: built once in each test file and copied after that, as building one runs every migration
// (about half a second) and opening a copy does not.
import { randomBytes } from "node:crypto";
import { copyFileSync, mkdirSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterAll } from "vitest";
import { newVersionAuthor } from "../../packages/storage/src/row-versions.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { makeTemporaryDirectory } from "./temporary-directory.js";

let folder: string | undefined;

afterAll(() => {
  if (folder) rmSync(folder, { recursive: true, force: true });
});

function built(): string {
  if (!folder) {
    folder = makeTemporaryDirectory("wi-new-database-");
    new WorkIntelligenceStore(join(folder, "built.sqlite")).close();
  }
  return join(folder, "built.sqlite");
}

/** A store of its own at `path`: its ID and the author of its counts are new, as of a database built there. */
export function newDatabase(path: string): WorkIntelligenceStore {
  mkdirSync(dirname(path), { recursive: true });
  copyFileSync(built(), path);
  const db = new DatabaseSync(path);
  db.prepare("UPDATE change_revisions SET database_id = ?, author = ?").run(
    randomBytes(16).toString("hex"),
    newVersionAuthor(),
  );
  db.close();
  return new WorkIntelligenceStore(path);
}
