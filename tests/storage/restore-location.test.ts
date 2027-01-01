import { createHash } from "node:crypto";
import {
  copyFileSync,
  existsSync,
  linkSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { databaseName } from "../../packages/shared/src/database-path.js";
import { createStorageRiskClassifier, upgradeAllowedAt } from "../../packages/shared/src/storage-risk-node.js";
import { inspectDatabaseBackup, restoreDatabase } from "../../packages/storage/src/backup.js";
import { LATEST_SCHEMA_VERSION } from "../../packages/storage/src/schema-migrations.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { DATABASE_NAME, initializeStaging } from "../helpers/restore-world.js";
import { appendToRootSql } from "../helpers/project-rows.js";

/*
 * #666: refused <=> U(backup) and T(p) != a, where a is the name the caller found, at that moment, that a database may
 * be upgraded at (null: nowhere). A refusal leaves every file as it was and makes none.
 */
const OLD = 46;
const directories: string[] = [];

afterEach(() => {
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true });
});

interface Place {
  readonly here: string;
  readonly databasePath: string;
  readonly old: string;
  readonly current: string;
}

function backupOf(directory: string, project: string): string {
  const live = join(directory, `${project}-live.sqlite`);
  const store = new WorkIntelligenceStore(live);
  const path = join(directory, `${project}.sqlite`);
  try {
    store.addProject(project, join(directory, project));
    store.exportTo(path);
  } finally {
    store.close();
  }
  return path;
}

/** A folder with an old database in it, and beside that folder a backup of an old version and one of this version. */
function place(): Place {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), "wi-location-")));
  directories.push(root);
  const here = join(root, "here");
  const backups = join(root, "backups");
  mkdirSync(here);
  mkdirSync(backups);
  const fixture = join(import.meta.dirname, "..", "fixtures", "upgrade", `schema-${OLD}.sqlite`);
  const databasePath = join(here, DATABASE_NAME);
  const old = join(backups, "old.sqlite");
  copyFileSync(fixture, databasePath);
  copyFileSync(fixture, old);
  return { here, databasePath, old, current: backupOf(backups, "Current") };
}

/** Every name in the folder with what it holds: "nothing changed" is equality of two of these. */
function tree(folder: string): string[] {
  return readdirSync(folder, { recursive: true, encoding: "utf8" })
    .sort()
    .map((name) => {
      const path = join(folder, name);
      const info = lstatSync(path);
      if (info.isSymbolicLink()) return `${name} -> ${readlinkSync(path)}`;
      if (info.isDirectory()) return `${name}/`;
      return `${name} ${createHash("sha256").update(readFileSync(path)).digest("hex")}`;
    });
}

function restore(source: string, databasePath: string, allowedAt: string | null) {
  return restoreDatabase({ source, databasePath, upgradeAllowedAt: allowedAt, initializeStaging });
}

function codeOf(run: () => unknown): unknown {
  try {
    run();
  } catch (error) {
    return (error as { code?: unknown }).code;
  }
  return "done";
}

function versionOf(path: string): number {
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    return (db.prepare("SELECT MAX(version) AS version FROM schema_migrations").get() as { version: number }).version;
  } finally {
    db.close();
  }
}

describe("a restore and the location it would upgrade at", () => {
  it("an old backup where no upgrade is allowed: refused before any file is made or a dead restore's folder removed", () => {
    const { here, databasePath, old } = place();
    const left = join(here, ".wi-999999999-00000000-0000-4000-8000-000000000000.tmp");
    mkdirSync(left);
    writeFileSync(join(left, DATABASE_NAME), "synthetic leftover");
    const before = tree(here);
    expect(codeOf(() => restore(old, databasePath, null))).toBe("RESTORE_UPGRADE_NOT_ALLOWED");
    expect(tree(here)).toEqual(before);
  });

  it("the same backup where it is allowed is restored at this version", () => {
    const { databasePath, old } = place();
    expect(restore(old, databasePath, databaseName(databasePath)).schemaVersion).toBe(LATEST_SCHEMA_VERSION);
    expect(versionOf(databasePath)).toBe(LATEST_SCHEMA_VERSION);
  });

  it("a backup of this version is restored where no upgrade is allowed, over an old database too", () => {
    const { databasePath, current } = place();
    expect(restore(current, databasePath, null)).toMatchObject({ projects: 1, schemaVersion: LATEST_SCHEMA_VERSION });
  });

  it("an approval of one place is none for another", () => {
    const { here, databasePath, old } = place();
    const other = join(here, "other.sqlite");
    const before = tree(here);
    expect(codeOf(() => restore(old, other, databaseName(databasePath)))).toBe("RESTORE_UPGRADE_NOT_ALLOWED");
    expect(tree(here)).toEqual(before);
  });

  it("the version, a damaged file and a foreign file are said before the location", () => {
    const { here, databasePath, old, current } = place();
    const newer = join(here, "newer.sqlite");
    copyFileSync(current, newer);
    const db = new DatabaseSync(newer);
    db.prepare("UPDATE schema_migrations SET version = ? WHERE version = ?").run(
      LATEST_SCHEMA_VERSION + 1,
      LATEST_SCHEMA_VERSION,
    );
    db.close();
    const foreign = join(here, "foreign.sqlite");
    writeFileSync(foreign, "synthetic text ".repeat(100));
    expect(codeOf(() => restore(newer, databasePath, null))).toBe("RESTORE_SCHEMA_TOO_NEW");
    expect(codeOf(() => restore(foreign, databasePath, null))).toBe("RESTORE_NOT_DATABASE");
    expect(codeOf(() => restore(join(here, "gone"), databasePath, null))).toBe("RESTORE_SOURCE_MISSING");
    expect(codeOf(() => restore(databasePath, databasePath, null))).toBe("RESTORE_SAME_FILE");
    expect(inspectDatabaseBackup(old)).toMatchObject({ status: "ok", schemaVersion: OLD, needsMigration: true });
    expect(inspectDatabaseBackup(current)).toMatchObject({ status: "ok", needsMigration: false });
  });

  it("a backup of this version whose opening only tidies a project folder is no upgrade", () => {
    const { databasePath, current } = place();
    const db = new DatabaseSync(current);
    db.exec(appendToRootSql("/"));
    db.close();
    expect(inspectDatabaseBackup(current)).toMatchObject({ needsMigration: false });
    expect(restore(current, databasePath, null).projects).toBe(1);
  });

  it("one classifier: allowed, then refused once the file has a second name, then allowed when that is gone", async () => {
    const { here, databasePath, old } = place();
    const classify = createStorageRiskClassifier();
    const allowed = () => upgradeAllowedAt(databasePath, classify);
    expect(await allowed()).toBe(databaseName(databasePath));
    const second = join(here, "second.sqlite");
    linkSync(databasePath, second);
    const before = tree(here);
    const refused = await allowed();
    expect(refused).toBeNull();
    expect(codeOf(() => restore(old, databasePath, refused))).toBe("RESTORE_UPGRADE_NOT_ALLOWED");
    expect(tree(here)).toEqual(before);
    rmSync(second);
    restore(old, databasePath, await allowed());
    expect(versionOf(databasePath)).toBe(LATEST_SCHEMA_VERSION);
  });

  it.skipIf(process.platform === "win32")(
    "a link that points elsewhere after the approval: refused, both files as they were",
    async () => {
      const { here, databasePath, old } = place();
      const elsewhere = join(here, "elsewhere.sqlite");
      copyFileSync(databasePath, elsewhere);
      const link = join(here, "link.sqlite");
      symlinkSync(databasePath, link);
      const allowed = await upgradeAllowedAt(link, createStorageRiskClassifier());
      expect(allowed).toBe(databasePath);
      rmSync(link);
      symlinkSync(elsewhere, link);
      const before = tree(here);
      expect(codeOf(() => restore(old, link, allowed))).toBe("RESTORE_UPGRADE_NOT_ALLOWED");
      expect(tree(here)).toEqual(before);
    },
  );

  it.skipIf(process.platform === "win32")("links that go round name no place: refused, not thrown", async () => {
    const { here } = place();
    const [first, second] = [join(here, "first.sqlite"), join(here, "second.sqlite")];
    symlinkSync(second, first);
    symlinkSync(first, second);
    expect(await upgradeAllowedAt(first, createStorageRiskClassifier())).toBeNull();
  });

  it.skipIf(process.platform === "win32")(
    "a link to nothing is judged where the file would be made, not where the link is",
    async () => {
      const { here } = place();
      const cloud = join(here, "Library", "CloudStorage", "Provider");
      mkdirSync(cloud, { recursive: true });
      const link = join(here, "link.sqlite");
      symlinkSync(join(cloud, DATABASE_NAME), link);
      const classify = createStorageRiskClassifier({ platform: "darwin", homeDirectory: here });
      expect((await classify(link)).risk).not.toBe("cloud-sync");
      expect(await upgradeAllowedAt(link, classify)).toBeNull();
      expect(existsSync(join(cloud, DATABASE_NAME))).toBe(false);
    },
  );
});
