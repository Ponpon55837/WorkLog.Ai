import * as fs from "node:fs";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { makeTemporaryDirectory } from "../helpers/temporary-directory.js";

// A backup is a verified copy in a staging folder until it takes its name. Naming reads the backup folder (`readdirSync`
// with one argument) after the older backups it ranks out are held open; there these tests let it fail.
const held = new Set<number>();
let failNaming = false;
let listings = 0;
let heldWhenNaming = 0;
vi.mock("node:fs", async (importOriginal) => {
  const original = await importOriginal<typeof import("node:fs")>();
  return {
    ...original,
    openSync: (...args: Parameters<typeof original.openSync>) => {
      const fd = original.openSync(...args);
      if (/backups.*\.sqlite$/.test(String(args[0]))) held.add(fd);
      return fd;
    },
    closeSync: (fd: number) => {
      held.delete(fd);
      original.closeSync(fd);
    },
    readdirSync: (...args: Parameters<typeof original.readdirSync>) => {
      if (failNaming && args[1] === undefined && (listings += 1) === 2) {
        heldWhenNaming = held.size;
        throw Object.assign(new Error("EIO: i/o error, scandir"), { code: "EIO" });
      }
      return original.readdirSync(...args);
    },
  };
});

const { backupBeforeWrite, backupDatabase, stageBackup } = await import("../../packages/storage/src/backup.js");
const { WorkIntelligenceStore } = await import("../../packages/storage/src/store.js");

const stores: Array<InstanceType<typeof WorkIntelligenceStore>> = [];
const roots: string[] = [];

function place() {
  const root = makeTemporaryDirectory("work-intelligence-naming-");
  roots.push(root);
  const databasePath = join(root, "work-intelligence.sqlite");
  const store = new WorkIntelligenceStore(databasePath);
  stores.push(store);
  const options = { directory: join(root, "backups"), keep: 1, automaticKeep: 1 };
  return { databasePath, db: store.databaseHandle, options };
}

afterEach(() => {
  failNaming = false;
  listings = 0;
  held.clear();
  for (const store of stores.splice(0)) store.close();
  for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true });
});

describe("a backup taking its name", () => {
  it.each([
    ["a copy made before the lock", true],
    ["one made now", false],
  ])("tells the size of its file, for %s", (_name, before) => {
    const { databasePath, db, options } = place();
    const staged = before ? stageBackup(db, databasePath, options) : undefined;
    const written = backupBeforeWrite(db, databasePath, "import", { ...options, ...(staged ? { staged } : {}) });
    const size = fs.statSync(join(options.directory, written.fileName)).size;
    expect(size).toBeGreaterThan(0);
    expect(written.bytes).toBe(size);
    written.close();
  });

  it.each([
    ["a copy made before the lock", true],
    ["one made now", false],
  ])("lets go of the older backups and of its staging folder when it cannot, for %s", (_name, before) => {
    const { databasePath, db, options } = place();
    const old = backupBeforeWrite(db, databasePath, "import", options);
    old.keep();
    expect(held.size).toBe(0);
    const staged = before ? stageBackup(db, databasePath, options) : undefined;
    failNaming = true;
    expect(() => backupBeforeWrite(db, databasePath, "import", { ...options, ...(staged ? { staged } : {}) })).toThrow(
      "EIO",
    );
    expect(listings).toBe(2);
    expect(heldWhenNaming).toBe(1);
    expect(held.size).toBe(0);
    failNaming = false;
    expect(fs.readdirSync(options.directory)).toEqual([old.fileName]);
  });

  it("leaves no folder it made for a backup that could not take its name", () => {
    const { databasePath, db, options } = place();
    failNaming = true;
    expect(() => backupDatabase(db, databasePath, options)).toThrow("EIO");
    expect(fs.existsSync(options.directory)).toBe(false);
    expect(fs.existsSync(dirname(options.directory))).toBe(true);
  });
});
