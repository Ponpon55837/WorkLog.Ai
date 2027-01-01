import { createHash } from "node:crypto";
import { readFileSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { LATEST_SCHEMA_VERSION, WorkIntelligenceStore } from "@work-intelligence/storage";
import { preflightDatabase } from "../../apps/server/src/database-preflight.js";
import { lockTestFolder, removeLockTestFolder, withoutWriteAccessTo } from "../helpers/without-write-access.js";

/*
 * Rule W keeps the read: the settled preflight's write lock (`openWriteLock`) is refused on a database this user cannot
 * write (a database on read-only media, a file another user owns), and the preflight then answers its plain read, which
 * is a supported use. tests/helpers/without-write-access.ts says how each platform is made unable to write.
 */

const folders: string[] = [];

afterEach(() => {
  for (const folder of folders.splice(0)) removeLockTestFolder(folder);
});

const sha256 = (path: string): string => createHash("sha256").update(readFileSync(path)).digest("hex");

describe("the settled preflight on a database this user cannot write", () => {
  it.each(["DELETE", "WAL"] as const)("answers the plain read and leaves the file as it was (%s)", async (mode) => {
    const directory = realpathSync.native(lockTestFolder("wi-preflight-unwritable-"));
    folders.push(directory);
    const path = join(directory, "work-intelligence.sqlite");
    new WorkIntelligenceStore(path).close();
    const db = new DatabaseSync(path);
    db.exec(`PRAGMA journal_mode = ${mode}`);
    db.close();
    const before = sha256(path);
    const result = await withoutWriteAccessTo(directory, [path], () =>
      preflightDatabase(path, { settled: true, lockAttemptMs: 20 }),
    );
    expect(result).toMatchObject({ status: "ok", schemaVersion: LATEST_SCHEMA_VERSION });
    expect(sha256(path)).toBe(before);
  });
});
