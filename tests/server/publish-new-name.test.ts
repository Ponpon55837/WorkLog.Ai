import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it, vi } from "vitest";
import { initializeWorkIntelligenceDatabase, restoreDatabase, WorkIntelligenceStore } from "@work-intelligence/storage";

// A new database is published only to a free name, and the identity it is answered with is the one of the file this run
// published (#666): real files, with what another program does in between stood in for at the two moments that matter.

const after = vi.hoisted(() => ({ publish: undefined as ((path: string) => "unreadable" | void) | undefined }));
vi.mock("../../apps/server/src/database-preflight.js", async (original) => {
  const real = await original<typeof import("../../apps/server/src/database-preflight.js")>();
  return {
    ...real,
    preflightDatabase: async (path: string) =>
      after.publish?.(path) === "unreadable" ? { status: "unreadable" as const } : real.preflightDatabase(path),
  };
});

const { restoreFromBackup } = await import("../../apps/server/src/backup-restore.js");
const { copyDatabaseConsistently, removeMadeDatabase } = await import("../../apps/server/src/database-copy.js");

const FIXTURE = join(import.meta.dirname, "..", "fixtures", "upgrade", "schema-46.sqlite");
const directories: string[] = [];

afterEach(() => {
  after.publish = undefined;
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true });
});

function place() {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), "wi-publish-new-")));
  directories.push(root);
  mkdirSync(join(root, "data"));
  const backup = join(root, "backup.sqlite");
  const store = new WorkIntelligenceStore(join(root, "live.sqlite"));
  store.exportTo(backup);
  store.close();
  const target = join(root, "data", "work.sqlite");
  return { root, backup, target, listing: () => readdirSync(join(root, "data")).sort() };
}

/** What a folder holds once a name was refused: the other side's files, and the name's lock. */
const unchanged = (path: string, text: string) => expect(readFileSync(path, "utf8")).toBe(text);

describe("a restore to a new database (T10)", () => {
  it.each([
    ["a database", ["", "-wal"]],
    ["only side files left", ["-wal", "-shm"]],
  ])("is refused when %s appeared at the name while it was built, and moves nothing", (_what, suffixes) => {
    const at = place();
    expect(() =>
      restoreDatabase({
        source: at.backup,
        databasePath: at.target,
        upgradeAllowedAt: null,
        targetMustBeNew: true,
        initializeStaging: (database) => {
          initializeWorkIntelligenceDatabase(database, ":memory:");
          for (const suffix of suffixes) writeFileSync(`${at.target}${suffix}`, `theirs${suffix}`);
        },
      }),
    ).toThrow(expect.objectContaining({ code: "RESTORE_TARGET_EXISTS" }));
    for (const suffix of suffixes) unchanged(`${at.target}${suffix}`, `theirs${suffix}`);
    expect(at.listing().filter((name) => !name.endsWith(".name-lock"))).toEqual(
      suffixes.map((suffix) => `work.sqlite${suffix}`).sort(),
    );
  });

  it("answers with the identity of the database it published", () => {
    const at = place();
    const result = restoreFromBackup({
      source: at.backup,
      databasePath: at.target,
      upgradeAllowedAt: null,
      targetMustBeNew: true,
    });
    expect(result).toMatchObject({ status: "ok", identity: { realPath: at.target, lineageId: expect.any(String) } });
    expect(removeMadeDatabase(at.target, result.identity!)).toBe("removed");
  });

  it("leaves nothing at the name when the backup is refused, so it can be copied there as it is", () => {
    const at = place();
    const damaged = join(at.root, "damaged.sqlite");
    copyFileSync(FIXTURE, damaged);
    const db = new DatabaseSync(damaged);
    db.exec(
      "UPDATE projects SET created_at = '2026-02-30T12:00:00.000Z' WHERE rowid = (SELECT MIN(rowid) FROM projects)",
    );
    db.close();
    const result = restoreFromBackup({
      source: damaged,
      databasePath: at.target,
      upgradeAllowedAt: at.target,
      targetMustBeNew: true,
    });
    expect(result).toMatchObject({ status: "stopped", code: "DATABASE_UNREADABLE_TIMES" });
    for (const suffix of ["", "-wal", "-shm", "-journal"]) expect(existsSync(`${at.target}${suffix}`)).toBe(false);
  });
});

describe("a copy whose name changed hands after it was published (T11)", () => {
  /** Another program moves the copy away and puts a file of its own at the name. */
  function takeName(target: string): void {
    renameSync(target, `${target}.moved`);
    writeFileSync(target, "theirs");
  }

  it("answers with its own identity, so the other file is never removed", async () => {
    const at = place();
    after.publish = (path) => {
      const bytes = readFileSync(path);
      renameSync(path, `${path}.moved`);
      writeFileSync(path, bytes);
    };
    const result = await copyDatabaseConsistently(at.backup, at.target);
    expect(result.status).toBe("ok");
    expect(removeMadeDatabase(at.target, result.identity!)).toBe("kept");
    expect(existsSync(at.target)).toBe(true);
  });

  it.each([
    ["removes its own file when it cannot be read back", false],
    ["leaves another's file when it cannot be read back", true],
  ])("%s", async (_name, taken) => {
    const at = place();
    after.publish = (path) => {
      if (taken) takeName(path);
      return "unreadable";
    };
    expect(await copyDatabaseConsistently(at.backup, at.target)).toMatchObject({ status: "integrity-failed" });
    if (taken) unchanged(at.target, "theirs");
    else expect(existsSync(at.target)).toBe(false);
  });
});
