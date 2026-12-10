import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it, vi } from "vitest";
import { LATEST_SCHEMA_VERSION, WorkIntelligenceStore } from "@work-intelligence/storage";
import {
  preflightDatabase,
  revalidateBeforeCommit,
  UNFINISHED_CHANGE_DETAIL,
  type DatabaseIdentity,
  type DatabasePreflightResult,
} from "../../apps/server/src/database-preflight.js";
import { maintainForApp } from "../../apps/server/src/database-maintenance-app.js";
import { startApi } from "../../apps/server/src/start-api.js";
import type { DbProbe, DbProbeResult } from "../../packages/desktop-core/src/db-source/types.js";

const directories: string[] = [];

function tempDir(): string {
  // Real path: macOS tmpdir() is under /var, a symlink to /private/var, and preflight reports resolved paths.
  const directory = realpathSync.native(mkdtempSync(join(tmpdir(), "wi-preflight-")));
  directories.push(directory);
  return directory;
}

/** Zeroes an index root page on a table the preflight never reads, so only `PRAGMA quick_check` finds the damage. */
function corruptUnrelatedIndexPage(path: string): void {
  const database = new DatabaseSync(path);
  const pageSize = Number((database.prepare("PRAGMA page_size").get() as { page_size: number | bigint }).page_size);
  const index = database
    .prepare(
      `SELECT rootpage FROM sqlite_master WHERE type = 'index' AND sql IS NOT NULL
         AND tbl_name NOT IN ('projects', 'schema_migrations') AND rootpage > 1 ORDER BY rootpage DESC LIMIT 1`,
    )
    .get() as { rootpage: number | bigint } | undefined;
  database.close();
  if (!index) throw new Error("the synthetic store has no index to damage");
  const bytes = readFileSync(path);
  bytes.fill(0, (Number(index.rootpage) - 1) * pageSize, (Number(index.rootpage) - 1) * pageSize + 16);
  writeFileSync(path, bytes);
}

function createDatabase(
  path: string,
  options: { versions?: number[]; appliedAt?: string; projects?: number; wal?: boolean } = {},
): DatabaseSync {
  const database = new DatabaseSync(path);
  if (options.wal) {
    database.exec("PRAGMA journal_mode = WAL; PRAGMA wal_autocheckpoint = 0");
  }
  database.exec(
    "CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY, name TEXT NOT NULL, applied_at TEXT NOT NULL)",
  );
  for (const version of options.versions ?? [LATEST_SCHEMA_VERSION]) {
    database
      .prepare("INSERT INTO schema_migrations (version, name, applied_at) VALUES (?, ?, ?)")
      .run(version, `m${version}`, options.appliedAt ?? "2026-01-01T00:00:00.000Z");
  }
  database.exec("CREATE TABLE projects (id INTEGER PRIMARY KEY)");
  for (let index = 0; index < (options.projects ?? 0); index += 1) {
    database.prepare("INSERT INTO projects (id) VALUES (?)").run(index + 1);
  }
  return database;
}

function sha256(path: string): string {
  return createHash("sha256").update(readFileSync(path)).digest("hex");
}

function requireIdentity(result: DatabasePreflightResult): DatabaseIdentity {
  if (!result.identity) throw new Error("expected an identity");
  return result.identity;
}

afterEach(() => {
  vi.restoreAllMocks();
  process.exitCode = undefined;
  for (const directory of directories.splice(0)) {
    try {
      chmodSync(directory, 0o755);
    } catch {
      // Already removed.
    }
    rmSync(directory, { recursive: true, force: true });
  }
});

describe("DbProbe contract", () => {
  it("preflightDatabase is assignable to desktop-core's DbProbe, and its result to DbProbeResult", async () => {
    const probe: DbProbe = preflightDatabase;
    const result: DbProbeResult = await probe(join(tempDir(), "absent.sqlite"));
    expect(result.status).toBe("missing");
  });
});

describe("preflightDatabase statuses", () => {
  it("reports missing without creating the file", async () => {
    const path = join(tempDir(), "absent.sqlite");
    const result = await preflightDatabase(path);
    expect(result.status).toBe("missing");
    expect(result.identity).toBeUndefined();
    expect(existsSync(path)).toBe(false);
  });

  it("reports ok for a current schema with a project count, composite identity and sidecar evidence", async () => {
    const path = join(tempDir(), "ok.sqlite");
    createDatabase(path, { projects: 3 }).close();
    const result = await preflightDatabase(path);
    expect(result).toMatchObject({
      status: "ok",
      schemaVersion: LATEST_SCHEMA_VERSION,
      compatibility: "current",
      projectCount: 3,
    });
    const identity = requireIdentity(result);
    expect(identity.realPath).toBe(resolve(path));
    expect(identity.fileId).toEqual({ device: expect.any(String), inode: expect.any(String) });
    expect(identity.lineageId).toMatch(/^[0-9a-f]{64}$/);
    expect(result.sidecars?.before).toEqual({ wal: { exists: false, size: 0 }, shm: { exists: false, size: 0 } });
  });

  it("opens a database created by the real store as ok at the latest schema", async () => {
    const path = join(tempDir(), "real.sqlite");
    new WorkIntelligenceStore(path).close();
    const result = await preflightDatabase(path);
    expect(result).toMatchObject({ status: "ok", compatibility: "current", projectCount: 0, projectNames: [] });
  });

  it("runs quick_check only on request, and an intact database stays ok", async () => {
    const path = join(tempDir(), "intact.sqlite");
    new WorkIntelligenceStore(path).close();
    const checked = await preflightDatabase(path, { quickCheck: true });
    expect(checked).toMatchObject({ status: "ok", compatibility: "current", projectCount: 0 });
    expect(checked.detail).toBeUndefined();
  });

  it("reports a database whose pages are damaged as unreadable only when quick_check is requested", async () => {
    const path = join(tempDir(), "damaged.sqlite");
    new WorkIntelligenceStore(path).close();
    corruptUnrelatedIndexPage(path);

    const plain = await preflightDatabase(path);
    expect(plain).toMatchObject({ status: "ok", compatibility: "current" });
    expect(plain.detail).toBeUndefined();

    const checked = await preflightDatabase(path, { quickCheck: true });
    expect(checked).toMatchObject({
      status: "unreadable",
      detail: "quick_check failed",
      compatibility: "current",
      schemaVersion: LATEST_SCHEMA_VERSION,
    });
    expect(checked.identity?.lineageId).toMatch(/^[0-9a-f]{64}$/);
  });

  it("leaves a damaged database byte for byte unchanged by the quick_check", async () => {
    const path = join(tempDir(), "damaged-readonly.sqlite");
    new WorkIntelligenceStore(path).close();
    corruptUnrelatedIndexPage(path);
    const before = readFileSync(path);
    await preflightDatabase(path, { quickCheck: true });
    expect(readFileSync(path).equals(before)).toBe(true);
  });

  it("shows up to five project names, most recently updated first, without writing anything", async () => {
    const path = join(tempDir(), "named.sqlite");
    const store = new WorkIntelligenceStore(path);
    for (let index = 1; index <= 7; index += 1) {
      const root = join(tempDir(), `虛構專案-${index}`);
      mkdirSync(root);
      store.addProject(`虛構專案 ${index}`, root);
    }
    store.close();
    const before = readFileSync(path);
    const result = await preflightDatabase(path);
    expect(result.projectCount).toBe(7);
    expect(result.projectNames).toHaveLength(5);
    const all = Array.from({ length: 7 }, (_, index) => `虛構專案 ${index + 1}`);
    for (const name of result.projectNames ?? []) expect(all).toContain(name);
    expect(readFileSync(path).equals(before)).toBe(true);
  });

  it("shows no names for a projects table without them, and still reports ok", async () => {
    const path = join(tempDir(), "unnamed.sqlite");
    createDatabase(path, { projects: 2 }).close();
    const result = await preflightDatabase(path);
    expect(result).toMatchObject({ status: "ok", projectCount: 2 });
    expect(result.projectNames).toBeUndefined();
  });

  it("derives the lineage from the oldest migration row, so copies share it and other histories do not", async () => {
    const directory = tempDir();
    createDatabase(join(directory, "a.sqlite"), { versions: [1, 2, 3] }).close();
    writeFileSync(join(directory, "copy.sqlite"), readFileSync(join(directory, "a.sqlite")));
    createDatabase(join(directory, "other.sqlite"), {
      versions: [1, 2, 3],
      appliedAt: "2026-02-02T00:00:00.000Z",
    }).close();
    const [a, copy, other] = await Promise.all(
      ["a", "copy", "other"].map((name) => preflightDatabase(join(directory, `${name}.sqlite`))),
    );
    expect(requireIdentity(a!).lineageId).toBe(requireIdentity(copy!).lineageId);
    expect(requireIdentity(a!).fileId).not.toEqual(requireIdentity(copy!).fileId);
    expect(requireIdentity(a!).lineageId).not.toBe(requireIdentity(other!).lineageId);
  });

  it("reports an older schema as ok with older-needs-migration", async () => {
    const path = join(tempDir(), "old.sqlite");
    createDatabase(path, { versions: [1] }).close();
    const result = await preflightDatabase(path, { supportedSchemaVersion: 5 });
    expect(result).toMatchObject({ status: "ok", schemaVersion: 1, compatibility: "older-needs-migration" });
  });

  it("treats a legacy Work Intelligence database without schema_migrations as schema 0 needing migration", async () => {
    const path = join(tempDir(), "legacy.sqlite");
    const legacy = new DatabaseSync(path);
    legacy.exec("CREATE TABLE projects (id INTEGER PRIMARY KEY); CREATE TABLE sessions (id INTEGER PRIMARY KEY)");
    legacy.close();
    const result = await preflightDatabase(path);
    expect(result).toMatchObject({
      status: "ok",
      schemaVersion: 0,
      compatibility: "older-needs-migration",
      projectCount: 0,
    });
    expect(requireIdentity(result).lineageId).toBeNull();
  });

  it("reports an empty database file as ok with compatibility empty", async () => {
    const path = join(tempDir(), "empty.sqlite");
    new DatabaseSync(path).close();
    const result = await preflightDatabase(path);
    expect(result).toMatchObject({ status: "ok", schemaVersion: 0, compatibility: "empty" });
    expect(requireIdentity(result).lineageId).toBeNull();
  });

  it("rejects another application's database as unsupported-schema not-work-intelligence", async () => {
    const path = join(tempDir(), "foreign.sqlite");
    const foreign = new DatabaseSync(path);
    foreign.exec("CREATE TABLE unrelated (id INTEGER); CREATE TABLE projects (id INTEGER)");
    foreign.close();
    const result = await preflightDatabase(path);
    expect(result).toMatchObject({ status: "unsupported-schema", detail: "not-work-intelligence" });
    expect(result.compatibility).toBeUndefined();
  });

  it("reports unsupported-schema when the version is newer than supported", async () => {
    const path = join(tempDir(), "newer.sqlite");
    createDatabase(path, { versions: [1, LATEST_SCHEMA_VERSION + 1] }).close();
    const result = await preflightDatabase(path);
    expect(result).toMatchObject({
      status: "unsupported-schema",
      schemaVersion: LATEST_SCHEMA_VERSION + 1,
      compatibility: "newer-unsupported",
    });
    expect(result.detail).toContain("newer");
  });

  it("reports unreadable for a file that is not a database", async () => {
    const path = join(tempDir(), "garbage.sqlite");
    writeFileSync(path, Buffer.from("this is definitely not a sqlite database ".repeat(200)));
    const before = sha256(path);
    const result = await preflightDatabase(path);
    expect(result.status).toBe("unreadable");
    expect(requireIdentity(result).lineageId).toBeNull();
    expect(sha256(path)).toBe(before);
  });

  it("reports unreadable for a damaged schema_migrations version", async () => {
    const path = join(tempDir(), "damaged.sqlite");
    createDatabase(path, { versions: [1] }).close();
    const raw = new DatabaseSync(path);
    raw.exec("UPDATE schema_migrations SET version = -4");
    raw.close();
    const result = await preflightDatabase(path);
    expect(result.status).toBe("unreadable");
  });

  it("reports unreadable (not missing) when the path is a directory", async () => {
    const result = await preflightDatabase(tempDir());
    expect(result.status).toBe("unreadable");
  });

  it.skipIf(process.platform === "win32" || process.getuid?.() === 0)(
    "reports denied for a file the user cannot read",
    async () => {
      const path = join(tempDir(), "locked.sqlite");
      createDatabase(path).close();
      chmodSync(path, 0o000);
      const result = await preflightDatabase(path);
      expect(result.status).toBe("denied");
    },
  );

  it.skipIf(process.platform === "win32" || process.getuid?.() === 0)(
    "reports denied when a parent directory blocks access",
    async () => {
      const directory = tempDir();
      const inner = join(directory, "inner");
      mkdirSync(inner);
      createDatabase(join(inner, "db.sqlite")).close();
      chmodSync(inner, 0o000);
      try {
        const result = await preflightDatabase(join(inner, "db.sqlite"));
        expect(result.status).toBe("denied");
      } finally {
        chmodSync(inner, 0o755); // afterEach only restores the temp root, so rmSync could not enter `inner`
      }
    },
  );
});

describe("revalidateBeforeCommit", () => {
  async function approved(path: string): Promise<DatabaseIdentity> {
    return requireIdentity(await preflightDatabase(path));
  }

  it("is ok for an unchanged file", async () => {
    const path = join(tempDir(), "db.sqlite");
    createDatabase(path).close();
    const identity = await approved(path);
    expect(revalidateBeforeCommit(path, identity)).toEqual({ ok: true, identity });
  });

  it("stays ok when business rows change but the history does not", async () => {
    const path = join(tempDir(), "db.sqlite");
    createDatabase(path).close();
    const identity = await approved(path);
    const writer = new DatabaseSync(path);
    writer.exec("INSERT INTO projects (id) VALUES (1)");
    writer.close();
    expect(revalidateBeforeCommit(path, identity).ok).toBe(true);
  });

  it("reports missing and never creates the file", async () => {
    const path = join(tempDir(), "db.sqlite");
    createDatabase(path).close();
    const identity = await approved(path);
    rmSync(path);
    expect(revalidateBeforeCommit(path, identity)).toMatchObject({ ok: false, reason: "missing" });
    expect(existsSync(path)).toBe(false);
  });

  it("reports file-replaced when a different database is swapped in at the same path", async () => {
    const directory = tempDir();
    const path = join(directory, "db.sqlite");
    createDatabase(path, { appliedAt: "2026-01-01T00:00:00.000Z" }).close();
    const identity = await approved(path);
    const replacement = join(directory, "replacement.sqlite");
    createDatabase(replacement, { appliedAt: "2026-03-03T00:00:00.000Z" }).close();
    renameSync(replacement, path);
    expect(revalidateBeforeCommit(path, identity)).toMatchObject({ ok: false, reason: "file-replaced" });
  });

  it("reports lineage-changed when the same file is rewritten with another history", async () => {
    const path = join(tempDir(), "db.sqlite");
    createDatabase(path).close();
    const identity = await approved(path);
    const raw = new DatabaseSync(path);
    raw.exec("UPDATE schema_migrations SET applied_at = '2027-07-07T00:00:00.000Z'");
    raw.close();
    expect(revalidateBeforeCommit(path, identity)).toMatchObject({ ok: false, reason: "lineage-changed" });
  });

  it.skipIf(process.platform === "win32")(
    "reports path-replaced when a symlink is re-pointed at another database",
    async () => {
      const directory = tempDir();
      createDatabase(join(directory, "one.sqlite"), { appliedAt: "2026-01-01T00:00:00.000Z" }).close();
      createDatabase(join(directory, "two.sqlite"), { appliedAt: "2026-04-04T00:00:00.000Z" }).close();
      const link = join(directory, "link.sqlite");
      symlinkSync(join(directory, "one.sqlite"), link);
      const identity = await approved(link);
      expect(identity.realPath).toBe(join(directory, "one.sqlite"));
      rmSync(link);
      symlinkSync(join(directory, "two.sqlite"), link);
      expect(revalidateBeforeCommit(link, identity)).toMatchObject({ ok: false, reason: "path-replaced" });
    },
  );

  it("reports unreadable when the file turned into garbage", async () => {
    const path = join(tempDir(), "db.sqlite");
    createDatabase(path).close();
    const identity = await approved(path);
    writeFileSync(path, Buffer.from("garbage ".repeat(1000)));
    expect(revalidateBeforeCommit(path, identity)).toMatchObject({ ok: false, reason: "unreadable" });
  });

  it("accepts a lineage that appears in the same file after the first migration, but not in a copy", async () => {
    const directory = tempDir();
    const path = join(directory, "fresh.sqlite");
    new DatabaseSync(path).close();
    const identity = await approved(path);
    expect(identity.lineageId).toBeNull();
    new WorkIntelligenceStore(path).close();
    const result = revalidateBeforeCommit(path, identity);
    expect(result.ok).toBe(true);
    expect(result.ok && result.identity.lineageId).toMatch(/^[0-9a-f]{64}$/);

    const copyPath = join(directory, "other.sqlite");
    createDatabase(copyPath).close();
    renameSync(copyPath, path);
    expect(revalidateBeforeCommit(path, identity)).toMatchObject({ ok: false, reason: "file-replaced" });
  });

  it("reports lineage-changed when a null-lineage identity has no file id and the lineage appears", async () => {
    const path = join(tempDir(), "fresh.sqlite");
    new DatabaseSync(path).close();
    const identity = { ...(await approved(path)), fileId: null };
    new WorkIntelligenceStore(path).close();
    expect(revalidateBeforeCommit(path, identity)).toMatchObject({ ok: false, reason: "lineage-changed" });
  });

  it("reports lineage-changed when a known lineage disappears from the same file", async () => {
    const path = join(tempDir(), "db.sqlite");
    createDatabase(path).close();
    const identity = await approved(path);
    const raw = new DatabaseSync(path);
    raw.exec("DROP TABLE schema_migrations");
    raw.close();
    expect(revalidateBeforeCommit(path, identity)).toMatchObject({ ok: false, reason: "lineage-changed" });
  });

  it("compares a null file id by lineage alone", async () => {
    const path = join(tempDir(), "db.sqlite");
    createDatabase(path).close();
    const identity = { ...(await approved(path)), fileId: null };
    expect(revalidateBeforeCommit(path, identity).ok).toBe(true);
  });
});

describe("sidecar side effects of the read-only probe", () => {
  it("leaves a live -wal/-shm untouched and sees rows that exist only in the WAL", async () => {
    const directory = tempDir();
    const path = join(directory, "live.sqlite");
    const writer = createDatabase(path, { wal: true, projects: 4 });
    try {
      const wal = `${path}-wal`;
      const shm = `${path}-shm`;
      expect(statSync(wal).size).toBeGreaterThan(0);
      const snapshot = {
        wal: { hash: sha256(wal), size: statSync(wal).size, ino: statSync(wal).ino },
        shm: { size: statSync(shm).size, ino: statSync(shm).ino },
        main: { hash: sha256(path), mtime: statSync(path).mtimeMs },
      };

      const result = await preflightDatabase(path);

      expect(result).toMatchObject({ status: "ok", projectCount: 4 });
      expect(sha256(wal)).toBe(snapshot.wal.hash);
      expect(statSync(wal)).toMatchObject({ size: snapshot.wal.size, ino: snapshot.wal.ino });
      expect(statSync(shm)).toMatchObject({ size: snapshot.shm.size, ino: snapshot.shm.ino });
      expect(sha256(path)).toBe(snapshot.main.hash);
      expect(statSync(path).mtimeMs).toBe(snapshot.main.mtime);
      expect(result.sidecars?.before.wal.exists).toBe(true);
      expect(result.sidecars?.after.wal).toEqual(result.sidecars?.before.wal);
    } finally {
      writer.close();
    }
  });

  // A read-only open of a cleanly closed WAL database creates -shm and -wal beside it (the Node.js bundled SQLite), so "read-only" is not "0 writes": assert main file bytes, mtime and business rows unchanged, and only SQLite sidecars may appear.
  it("keeps main-file bytes and business data unchanged when probing a cleanly closed WAL database", async () => {
    const directory = tempDir();
    const path = join(directory, "closed.sqlite");
    createDatabase(path, { wal: true, projects: 2 }).close();
    expect(readdirSync(directory)).toEqual(["closed.sqlite"]);
    const main = { hash: sha256(path), mtime: statSync(path).mtimeMs };

    const result = await preflightDatabase(path);

    expect(result).toMatchObject({ status: "ok", projectCount: 2 });
    expect(sha256(path)).toBe(main.hash);
    expect(statSync(path).mtimeMs).toBe(main.mtime);
    // The name's lock file (#659 p1x6 rule R2: the read holds S from before it opens the file) is empty and stays.
    const left = readdirSync(directory).filter(
      (name) => name !== "closed.sqlite" && name !== "closed.sqlite.name-lock",
    );
    expect(readFileSync(join(directory, "closed.sqlite.name-lock")).length).toBe(0);
    for (const name of left) {
      expect(["closed.sqlite-wal", "closed.sqlite-shm"]).toContain(name);
    }
    expect(result.sidecars?.before).toEqual({ wal: { exists: false, size: 0 }, shm: { exists: false, size: 0 } });
    expect(result.sidecars?.after.wal.exists).toBe(left.includes("closed.sqlite-wal"));
    expect(result.sidecars?.after.shm.exists).toBe(left.includes("closed.sqlite-shm"));
    const reread = new DatabaseSync(path);
    expect(reread.prepare("SELECT COUNT(*) AS total FROM projects").get()).toEqual({ total: 2 });
    reread.close();
  });

  it.skipIf(process.platform === "win32" || process.getuid?.() === 0)(
    "returns ok or a clear denied/unreadable (never a crash) in a read-only directory",
    async () => {
      const directory = tempDir();
      const path = join(directory, "ro.sqlite");
      createDatabase(path, { projects: 1 }).close();
      chmodSync(directory, 0o555);
      const result = await preflightDatabase(path);
      expect(["ok", "denied", "unreadable"]).toContain(result.status);
      if (result.status === "ok") {
        expect(result.projectCount).toBe(1);
      }
    },
  );

  it("never opens a database as immutable", () => {
    const source = readFileSync(resolve(import.meta.dirname, "../../apps/server/src/database-preflight.ts"), "utf8");
    const withoutComments = source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
    expect(withoutComments).not.toMatch(/immutable/i);
    expect(withoutComments).not.toMatch(/file:/);
  });
});

describe("the settled preflight (M-1)", () => {
  it("waits for a writer's transaction without a limit, reads what it committed, and writes nothing", async () => {
    const directory = tempDir();
    const path = join(directory, "busy.sqlite");
    createDatabase(path, { wal: true, versions: [46], projects: 1 }).close();
    const writer = new DatabaseSync(path);
    writer.exec("BEGIN IMMEDIATE");
    writer.prepare("INSERT INTO schema_migrations (version, name, applied_at) VALUES (?, ?, ?)").run(57, "m57", "x");
    let committedAt = 0;
    setTimeout(() => {
      writer.exec("COMMIT");
      writer.exec("PRAGMA wal_checkpoint(TRUNCATE)");
      committedAt = Date.now();
    }, 400);

    const unsettled = await preflightDatabase(path, { supportedSchemaVersion: 57 });
    expect(unsettled).toMatchObject({ status: "ok", schemaVersion: 46 });
    const settled = await preflightDatabase(path, { supportedSchemaVersion: 57, settled: true, lockAttemptMs: 20 });
    expect(committedAt).toBeGreaterThan(0);
    expect(settled).toMatchObject({ status: "ok", schemaVersion: 57 });

    const before = { hash: sha256(path), mtime: statSync(path).mtimeMs, wal: sha256(`${path}-wal`) };
    expect(await preflightDatabase(path, { supportedSchemaVersion: 57, settled: true })).toMatchObject({
      schemaVersion: 57,
    });
    expect({ hash: sha256(path), mtime: statSync(path).mtimeMs, wal: sha256(`${path}-wal`) }).toEqual(before);
    writer.close();
  });

  // S-1 (B32 round 3): the last connection to close checkpoints the whole WAL under the database file's exclusive lock,
  // and a reader opening then gets SQLITE_BUSY. That is "not known yet", as a busy write lock is: the settled read waits.
  it("a writer that took the file's exclusive lock (as a closing writer's checkpoint does): waits, then reads 57", async () => {
    const path = join(tempDir(), "exclusive.sqlite");
    createDatabase(path, { wal: true, versions: [46], projects: 1 }).close();
    const writer = new DatabaseSync(path);
    writer.exec("PRAGMA locking_mode = EXCLUSIVE; BEGIN IMMEDIATE");
    writer.prepare("INSERT INTO schema_migrations (version, name, applied_at) VALUES (?, ?, ?)").run(57, "m57", "x");
    writer.exec("COMMIT");
    let releasedAt = 0;
    setTimeout(() => {
      writer.close();
      releasedAt = Date.now();
    }, 400);
    const settled = await preflightDatabase(path, { supportedSchemaVersion: 57, settled: true, lockAttemptMs: 20 });
    expect(releasedAt).toBeGreaterThan(0);
    expect(settled).toMatchObject({ status: "ok", schemaVersion: 57 });
  });

  // #659 p1x6 A10: a restore holds X on the name (here a connection of this process on the lock file): every product
  // open waits on S, so the settled read waits it out and reads, never answering that the file cannot be written.
  it("a restore holding the name's lock (X): waits, then reads the file as it is", async () => {
    const path = join(tempDir(), "named.sqlite");
    createDatabase(path, { wal: true, versions: [46], projects: 1 }).close();
    const exclusive = new DatabaseSync(`${path}.name-lock`);
    exclusive.exec("BEGIN EXCLUSIVE");
    let releasedAt = 0;
    setTimeout(() => {
      exclusive.exec("ROLLBACK");
      exclusive.close();
      releasedAt = Date.now();
    }, 400);
    const settled = await preflightDatabase(path, { supportedSchemaVersion: 57, settled: true, lockAttemptMs: 20 });
    expect(releasedAt).toBeGreaterThan(0);
    expect(settled).toMatchObject({ status: "ok", schemaVersion: 46, projectCount: 1 });
  });

  it("an orphan commits, then its close checkpoints the WAL: the settled read during it ends on 57, not unreadable", async () => {
    const path = join(tempDir(), "closing.sqlite");
    const script = `
      const { DatabaseSync } = require("node:sqlite");
      const db = new DatabaseSync(${JSON.stringify(path)});
      db.exec("PRAGMA journal_mode = WAL; PRAGMA wal_autocheckpoint = 0");
      db.exec("CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY, name TEXT NOT NULL, applied_at TEXT NOT NULL); CREATE TABLE projects (id INTEGER PRIMARY KEY); CREATE TABLE ballast (b BLOB)");
      db.exec("INSERT INTO schema_migrations VALUES (46, 'm46', 'x')");
      db.exec("BEGIN IMMEDIATE");
      const insert = db.prepare("INSERT INTO ballast VALUES (randomblob(1048576))");
      for (let i = 0; i < 160; i++) insert.run();
      db.exec("INSERT INTO schema_migrations VALUES (57, 'm57', 'x'); COMMIT");
      process.stdout.write("committed\\n");
      process.stdin.once("data", () => { process.stdout.write("closing\\n"); db.close(); process.exit(0); });`;
    const closer = spawn(process.execPath, ["-e", script], { stdio: ["pipe", "pipe", "inherit"] });
    const exited = new Promise((resolveExit) => closer.on("exit", resolveExit));
    let output = "";
    const settled = await new Promise<DatabasePreflightResult>((resolveRead) => {
      closer.stdout.on("data", (chunk) => {
        output += String(chunk);
        if (output.includes("committed") && !output.includes("closing")) closer.stdin.write("x");
        if (output.includes("closing") && !output.includes("@")) {
          output += "@";
          void preflightDatabase(path, { supportedSchemaVersion: 57, settled: true, lockAttemptMs: 20 }).then(
            resolveRead,
          );
        }
      });
    });
    await exited;
    expect(settled).toMatchObject({ status: "ok", schemaVersion: 57 });
  }, 60_000);

  it("does not create a missing file and answers as the ordinary preflight does", async () => {
    const path = join(tempDir(), "absent.sqlite");
    expect(await preflightDatabase(path, { settled: true })).toMatchObject({ status: "missing" });
    expect(existsSync(path)).toBe(false);
  });
});

/*
 * issue 677: a writer stopped mid-transaction in a rollback-journal file leaves a hot journal. A read-only connection may
 * not undo it (SQLITE_READONLY_ROLLBACK); the preflight once read that as "denied". SQLite cannot tell whether a journal
 * belongs to the file beside it, so every check writes nothing and answers `needs-recovery`. Only the read under the
 * write lock (`settled`), which the App asks for where it may decide, lets SQLite undo it, as any writable open would.
 */
describe("a hot rollback journal beside the database (issue 677)", () => {
  const FIXTURE_46 = resolve(import.meta.dirname, "../fixtures/upgrade/schema-46.sqlite");

  /** Runs `sql` in a child that is killed inside its transaction, leaving a hot journal beside `path`. */
  function cutOffWrite(path: string, sql: string): void {
    const script = `
      const { DatabaseSync } = require("node:sqlite");
      const db = new DatabaseSync(${JSON.stringify(path)});
      db.exec("PRAGMA cache_size = 2; BEGIN IMMEDIATE");
      db.exec(${JSON.stringify(sql)});
      process.kill(process.pid, "SIGKILL");`;
    const killed = spawnSync(process.execPath, ["-e", script]);
    // Killed, not exited: POSIX reports the signal, Windows (TerminateProcess) only an exit code of 1.
    expect(killed.signal ?? killed.status).toBe(process.platform === "win32" ? 1 : "SIGKILL");
    expect(existsSync(`${path}-journal`)).toBe(true);
  }

  /** A pre-upgrade backup (VACUUM INTO writes a rollback-journal header) restored, then an upgrade on it killed mid-way. */
  function restoredBackupWithHotJournal(directory: string): string {
    const original = join(directory, "original.sqlite");
    copyFileSync(FIXTURE_46, original);
    const path = join(directory, "restored.sqlite");
    const source = new DatabaseSync(original);
    source.prepare("VACUUM INTO ?").run(path);
    source.close();
    const header = readFileSync(path).subarray(18, 20);
    expect([...header]).toEqual([1, 1]);
    cutOffWrite(
      path,
      "INSERT INTO schema_migrations (version, name, applied_at) VALUES (47, 'm47', 'x'); CREATE TABLE half_done (v BLOB);" +
        " WITH RECURSIVE c(x) AS (SELECT 1 UNION ALL SELECT x + 1 FROM c WHERE x < 3000) INSERT INTO half_done SELECT randomblob(600) FROM c",
    );
    return path;
  }

  function tablesOf(path: string): string[] {
    const database = new DatabaseSync(path, { readOnly: true });
    try {
      return (database.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as { name: string }[]).map(
        (row) => row.name,
      );
    } finally {
      database.close();
    }
  }

  function integrityOf(path: string): string {
    const database = new DatabaseSync(path, { readOnly: true });
    try {
      return (database.prepare("PRAGMA integrity_check").all() as { integrity_check: string }[])
        .map((row) => row.integrity_check)
        .join("|");
    } finally {
      database.close();
    }
  }

  it("a check writes nothing: it answers needs-recovery and leaves the file and the journal as they were", async () => {
    const directory = tempDir();
    const path = restoredBackupWithHotJournal(directory);
    const file = readFileSync(path);
    const journal = readFileSync(`${path}-journal`);

    for (const options of [{}, { quickCheck: true }]) {
      const result = await preflightDatabase(path, options);
      expect(result).toMatchObject({
        status: "needs-recovery",
        detail: UNFINISHED_CHANGE_DETAIL,
        identity: { realPath: path, lineageId: null },
      });
      expect(result.schemaVersion).toBeUndefined();
    }
    expect(readFileSync(path).equals(file)).toBe(true);
    expect(readFileSync(`${path}-journal`).equals(journal)).toBe(true);
    // Nothing is kept anywhere: no folder beside the file or in a backups folder; only the name's empty lock file.
    expect(readdirSync(directory).sort()).toEqual([
      "original.sqlite",
      "restored.sqlite",
      "restored.sqlite-journal",
      "restored.sqlite.name-lock",
    ]);
  }, 60_000);

  it("the read under the write lock undoes it: the version from before, the cut-off write gone, nothing kept", async () => {
    const directory = tempDir();
    const path = restoredBackupWithHotJournal(directory);

    const result = await preflightDatabase(path, { settled: true, lockAttemptMs: 20 });

    expect(result).toMatchObject({ status: "ok", schemaVersion: 46, compatibility: "older-needs-migration" });
    expect(existsSync(`${path}-journal`)).toBe(false);
    expect(tablesOf(path)).not.toContain("half_done");
    expect(integrityOf(path)).toBe("ok");
    expect(readdirSync(directory).sort()).toEqual(["original.sqlite", "restored.sqlite", "restored.sqlite.name-lock"]);
  }, 60_000);

  it("after the undo the file passes the check before commit and the next update completes", async () => {
    const directory = tempDir();
    const path = restoredBackupWithHotJournal(directory);
    const identity = requireIdentity(await preflightDatabase(path, { settled: true, lockAttemptMs: 20 }));

    expect(revalidateBeforeCommit(path, identity)).toMatchObject({ ok: true });
    new WorkIntelligenceStore(path, { backup: { directory: join(directory, "backups") } }).close();
    expect(await preflightDatabase(path)).toMatchObject({ status: "ok", schemaVersion: LATEST_SCHEMA_VERSION });
  }, 60_000);

  // A writer cut off between the check and the store's open: the check before commit gives the check's answer, not
  // "permission" (SQLITE_READONLY_ROLLBACK has the primary code of READONLY).
  it("the check before commit answers needs-recovery for a journal left after the first check", async () => {
    const directory = tempDir();
    const original = join(directory, "original.sqlite");
    copyFileSync(FIXTURE_46, original);
    const path = join(directory, "plain.sqlite");
    const source = new DatabaseSync(original);
    source.prepare("VACUUM INTO ?").run(path);
    source.close();
    const identity = requireIdentity(await preflightDatabase(path));
    cutOffWrite(
      path,
      "CREATE TABLE half_done (v BLOB); INSERT INTO half_done SELECT randomblob(600) FROM schema_migrations",
    );

    expect(revalidateBeforeCommit(path, identity)).toEqual({
      ok: false,
      reason: "needs-recovery",
      detail: UNFINISHED_CHANGE_DETAIL,
    });
  }, 60_000);

  // 「整理資料庫」 opened the file to write and so let SQLite undo a journal that the App had refused to undo; with a
  // "-wal" beside it, the commits only that WAL held were lost (round-four red team M1). It reads first and stops there.
  it.each(["maintain", "check"] as const)(
    "the App's %s writes nothing: the file, the journal and the WAL stay byte for byte",
    async (mode) => {
      const directory = tempDir();
      const path = restoredBackupWithHotJournal(directory);
      writeFileSync(`${path}-wal`, Buffer.alloc(4096, 3));
      const before = ["", "-journal", "-wal"].map((suffix) => readFileSync(`${path}${suffix}`));

      const backups = join(directory, "backups");
      expect(await maintainForApp({ mode, databasePath: path, backupDirectory: backups })).toEqual({
        mode,
        status: "needs-recovery",
      });

      expect(["", "-journal", "-wal"].map((suffix) => readFileSync(`${path}${suffix}`))).toEqual(before);
      expect(existsSync(backups)).toBe(false);
    },
    60_000,
  );
});

/*
 * B32 round 4 (graph red team M1): another process holding the file's exclusive lock, as the last connection to close
 * does while it checkpoints the WAL, or a writer in exclusive locking mode. The plain preflight (ordinary start, first-run
 * preview, the preview before an approved upgrade) waits a bounded time for it, and past that answers "busy", which
 * the App retries: never "unreadable", which it treats as a file problem.
 */
describe("the plain preflight while another process holds the file's exclusive lock", () => {
  /** A process that commits version 57 under the file's exclusive lock and keeps it `holdMs`, then closes. */
  function holdExclusive(path: string, holdMs: number) {
    const script = `
      const { DatabaseSync } = require("node:sqlite");
      const db = new DatabaseSync(${JSON.stringify(path)});
      db.exec("PRAGMA locking_mode = EXCLUSIVE; BEGIN IMMEDIATE");
      db.exec("INSERT INTO schema_migrations VALUES (57, 'm57', 'x'); COMMIT");
      process.stdout.write("held\\n");
      setTimeout(() => { db.close(); process.exit(0); }, ${holdMs});`;
    const holder = spawn(process.execPath, ["-e", script], { stdio: ["ignore", "pipe", "inherit"] });
    const exited = new Promise((resolveExit) => holder.on("exit", resolveExit));
    const held = new Promise<void>((resolveHeld) => holder.stdout.on("data", () => resolveHeld()));
    return { held, exited };
  }

  it("waits for a lock held 300 ms and reads what was committed", async () => {
    const path = join(tempDir(), "held.sqlite");
    createDatabase(path, { wal: true, versions: [46], projects: 1 }).close();
    const holder = holdExclusive(path, 300);
    await holder.held;
    const result = await preflightDatabase(path, { supportedSchemaVersion: 57 });
    await holder.exited;
    expect(result).toMatchObject({ status: "ok", schemaVersion: 57 });
  }, 30_000);

  it("past its bound answers busy, and so does the check before commit: never unreadable", async () => {
    const path = join(tempDir(), "kept.sqlite");
    createDatabase(path, { wal: true, versions: [46], projects: 1 }).close();
    const identity = requireIdentity(await preflightDatabase(path, { supportedSchemaVersion: 57 }));
    const holder = holdExclusive(path, 1_500);
    await holder.held;
    const result = await preflightDatabase(path, { supportedSchemaVersion: 57, busyTimeoutMs: 50 });
    const revalidated = revalidateBeforeCommit(path, identity, { busyTimeoutMs: 50 });
    await holder.exited;
    expect(result).toMatchObject({ status: "busy" });
    expect(revalidated).toMatchObject({ ok: false, reason: "busy" });
  }, 30_000);
});

describe("startApi with an injected database", () => {
  async function verified(path: string): Promise<{ path: string; identity: DatabaseIdentity }> {
    return { path, identity: requireIdentity(await preflightDatabase(path)) };
  }

  it("refuses to start, and creates nothing, when the verified database has disappeared", async () => {
    const path = join(tempDir(), "gone.sqlite");
    createDatabase(path).close();
    const database = await verified(path);
    rmSync(path);
    const messages = vi.spyOn(console, "error").mockImplementation(() => undefined);

    startApi({ database });

    expect(process.exitCode).toBe(1);
    expect(messages.mock.calls.flat().join("\n")).toContain("missing");
    expect(existsSync(path)).toBe(false);
    // The name lock file stays: it is permanent and holds no data (#659 M-r2).
    expect(readdirSync(resolve(path, ".."))).toEqual(["gone.sqlite.name-lock"]);
  });

  it("refuses to start when another database now sits at the path, leaving that file untouched", async () => {
    const directory = tempDir();
    const path = join(directory, "db.sqlite");
    createDatabase(path, { appliedAt: "2026-01-01T00:00:00.000Z" }).close();
    const database = await verified(path);
    const replacement = join(directory, "replacement.sqlite");
    createDatabase(replacement, { appliedAt: "2026-05-05T00:00:00.000Z" }).close();
    renameSync(replacement, path);
    const before = sha256(path);
    const messages = vi.spyOn(console, "error").mockImplementation(() => undefined);

    startApi({ database });

    expect(process.exitCode).toBe(1);
    expect(messages.mock.calls.flat().join("\n")).toContain("file-replaced");
    expect(sha256(path)).toBe(before);
    expect(readdirSync(directory).sort()).toEqual(["db.sqlite", "db.sqlite.name-lock"]);
  });
});
