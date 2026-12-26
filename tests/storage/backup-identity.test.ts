import { copyFileSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { initializeWorkIntelligenceDatabase } from "../../packages/storage/src/database-initialization.js";
import { openDatabaseConnection } from "../../packages/storage/src/database-connection.js";
import { addsNoViolation, foreignKeyViolations } from "../../packages/storage/src/foreign-key-violations.js";

const FIXTURE = join(import.meta.dirname, "../fixtures/upgrade/schema-46.sqlite");
const LOCK_BYTE = 2 ** 30;
const directories: string[] = [];

afterEach(() => {
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true });
});

function oldFile() {
  const root = mkdtempSync(join(tmpdir(), "backup-identity-"));
  directories.push(root);
  const databasePath = join(root, "work.sqlite");
  copyFileSync(FIXTURE, databasePath);
  return { databasePath, directory: join(root, "backups") };
}

type Old = ReturnType<typeof oldFile>;

/** An upgrade whose first statement after its backup fails; answers with the backups then in the folder. */
function failedUpgrade({ databasePath, directory }: Old): string[] {
  const db = openDatabaseConnection(databasePath);
  const exec = db.exec.bind(db);
  db.exec = (sql: string) => {
    if (sql.includes("CREATE TABLE IF NOT EXISTS sessions")) throw new Error("injected migration failure");
    exec(sql);
  };
  try {
    expect(() => initializeWorkIntelligenceDatabase(db, databasePath, { directory })).toThrow(
      expect.objectContaining({ code: "DATABASE_MIGRATION_FAILED" }),
    );
  } finally {
    db.close();
  }
  return readdirSync(directory).sort();
}

const edit = ({ databasePath }: Old, sql: string) => {
  const db = new DatabaseSync(databasePath);
  db.exec(sql);
  db.close();
};

describe("an upgrade uses the backup of the same state again (#676)", () => {
  it.each(["WAL", "DELETE"])("writes one backup for any number of attempts on an unchanged file (%s)", (mode) => {
    const old = oldFile();
    edit(old, `PRAGMA journal_mode = ${mode}`);
    const first = failedUpgrade(old);
    expect(first).toHaveLength(1);
    const { mtimeMs } = statSync(join(old.directory, first[0]!));
    expect(failedUpgrade(old)).toEqual(first);
    expect(failedUpgrade(old)).toEqual(first);
    expect(statSync(join(old.directory, first[0]!)).mtimeMs).toBe(mtimeMs);
  });

  it("writes another when only the WAL holds the change", () => {
    const old = oldFile();
    edit(old, "PRAGMA journal_mode = WAL");
    const reader = new DatabaseSync(old.databasePath, { readOnly: true });
    try {
      reader.exec("BEGIN");
      reader.prepare("SELECT count(*) FROM projects").get();
      edit(old, "UPDATE projects SET name = 'one'");
      expect(failedUpgrade(old)).toHaveLength(1);
      edit(old, "UPDATE projects SET name = 'two'");
      expect(failedUpgrade(old)).toHaveLength(2);
    } finally {
      reader.close();
    }
  });

  it("writes another when a stored letter of the backup changed, which quick_check cannot see", () => {
    const old = oldFile();
    const [name] = failedUpgrade(old);
    const file = join(old.directory, name!);
    const bytes = readFileSync(file);
    const at = bytes.lastIndexOf("Synthetic alpha");
    bytes[at] = bytes[at]! ^ 1;
    writeFileSync(file, bytes);
    const damaged = new DatabaseSync(file, { readOnly: true });
    expect(damaged.prepare("PRAGMA quick_check").get()).toEqual({ quick_check: "ok" });
    damaged.close();
    expect(failedUpgrade(old)).toHaveLength(2);
  });

  /*
   * Past 1 GiB the file has the lock-byte page, which another handle cannot read on Windows while the lock is held. Runs
   * on the Windows check (and with WI_LARGE_DATABASE=1): about 2.2 GiB of temporary disk and 1.1 GiB of memory.
   */
  it.runIf(process.platform === "win32" || process.env.WI_LARGE_DATABASE === "1")(
    "names the state of a file past the lock-byte page",
    () => {
      const old = oldFile();
      const db = new DatabaseSync(old.databasePath);
      db.exec("PRAGMA journal_mode = OFF; PRAGMA synchronous = OFF; CREATE TABLE padding (x)");
      const pad = db.prepare("INSERT INTO padding VALUES (zeroblob(?))");
      for (let part = 0; part < 5; part += 1) pad.run(210 * 2 ** 20);
      db.exec("PRAGMA journal_mode = DELETE");
      db.close();
      expect(statSync(old.databasePath).size).toBeGreaterThan(LOCK_BYTE);
      const first = failedUpgrade(old);
      expect(statSync(join(old.directory, first[0]!)).size % 4096, "the seal").toBeGreaterThan(0);
      expect(failedUpgrade(old)).toEqual(first);
    },
    300_000,
  );
});

describe("violations are named by what they say, not by where they are (#665)", () => {
  const violationsOf = (sql: string) => {
    const db = new DatabaseSync(":memory:", { enableForeignKeyConstraints: false });
    try {
      db.exec(
        `CREATE TABLE p (id TEXT PRIMARY KEY); CREATE TABLE c (id TEXT PRIMARY KEY, p TEXT REFERENCES p(id)); ${sql}`,
      );
      return foreignKeyViolations(db);
    } finally {
      db.close();
    }
  };
  const before = violationsOf("INSERT INTO c VALUES ('a', 'x'), ('b', 'y')");

  it.each([
    ["the same rows in another order", "INSERT INTO c VALUES ('b', 'y'), ('a', 'x')", true],
    ["one repaired", "INSERT INTO c VALUES ('b', 'y')", true],
    ["two exchanged", "INSERT INTO c VALUES ('a', 'y'), ('b', 'x')", false],
    ["one gone and one new", "INSERT INTO c VALUES ('a', 'x'), ('d', 'y')", false],
    ["one more", "INSERT INTO c VALUES ('a', 'x'), ('b', 'y'), ('d', 'z')", false],
  ])("%s", (_name, sql, accepted) => {
    expect(addsNoViolation(before, violationsOf(sql))).toBe(accepted);
  });
});
