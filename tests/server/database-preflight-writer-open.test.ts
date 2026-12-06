import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it, vi } from "vitest";
import { preflightDatabase } from "../../apps/server/src/database-preflight.js";

/*
 * #672 fourth red team (S/redesign/redteam-672d.md, L1): the settled preflight's writer is opened by the factory, whose
 * settings read the schema, so on a rollback-journal file another writer's exclusive lock makes the open itself answer
 * SQLITE_BUSY after its wait. That is "not known yet", as a busy `BEGIN IMMEDIATE` is, never "cannot write". The race
 * needs another process to take the lock between the anchor's read and the writer's open; here the factory's first
 * writable open answers busy the way it does then, while a writer of this test holds an uncommitted version 57.
 */
const busyOnce = vi.hoisted(() => ({ armed: false, onBusy: () => undefined as void }));

vi.mock("@work-intelligence/storage", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@work-intelligence/storage")>();
  return {
    ...actual,
    openDatabaseConnection: (path: string, options: Parameters<typeof actual.openDatabaseConnection>[1] = {}) => {
      if (busyOnce.armed && !options.readOnly) {
        busyOnce.armed = false;
        busyOnce.onBusy();
        throw Object.assign(new Error("database is locked"), { errcode: 5, errstr: "database is locked" });
      }
      return actual.openDatabaseConnection(path, options);
    },
  };
});

const directories: string[] = [];

afterEach(() => {
  busyOnce.armed = false;
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true });
});

describe("the settled preflight's writable open", () => {
  it("waits on a busy open as on a busy lock: reads what the other writer then commits", async () => {
    const directory = realpathSync.native(mkdtempSync(join(tmpdir(), "wi-preflight-open-")));
    directories.push(directory);
    const path = join(directory, "busy-open.sqlite");
    const setup = new DatabaseSync(path);
    setup.exec(`PRAGMA journal_mode = WAL;
      CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY, name TEXT NOT NULL, applied_at TEXT NOT NULL);
      CREATE TABLE projects (id INTEGER PRIMARY KEY);
      INSERT INTO schema_migrations VALUES (46, 'm46', 'x');`);
    setup.close();
    const writer = new DatabaseSync(path);
    let committedAt = 0;
    busyOnce.onBusy = () => {
      writer.exec("BEGIN IMMEDIATE; INSERT INTO schema_migrations VALUES (57, 'm57', 'x');");
      setTimeout(() => {
        writer.exec("COMMIT");
        committedAt = Date.now();
      }, 300);
    };
    busyOnce.armed = true;
    try {
      const settled = await preflightDatabase(path, { supportedSchemaVersion: 57, settled: true, lockAttemptMs: 20 });
      expect(busyOnce.armed).toBe(false);
      expect(committedAt).toBeGreaterThan(0);
      expect(settled).toMatchObject({ status: "ok", schemaVersion: 57 });
    } finally {
      writer.close();
    }
  });
});
