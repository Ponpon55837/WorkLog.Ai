import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it, vi } from "vitest";
import { announceLongWrite } from "../../packages/storage/src/database-open.js";
import {
  DATABASE_BUSY_MESSAGE,
  DatabaseInitializationError,
  LongWriteInProgressError,
  SAVE_WAIT_MS,
  type WorkIntelligenceStore,
} from "../../packages/storage/src/index.js";
import { isTransientStartupFailure, McpStoreAccess } from "../../apps/mcp/src/store-access.js";

const directory = mkdtempSync(join(tmpdir(), "store-access-"));
/** No database is here: what `open` answers stands in for it, and nobody announced a long write on it. */
const databasePath = join(directory, "none.sqlite");
const AT_START = { lockTimeoutMs: 0, deferUpgrade: true };
/** What a call opens with, each time it tries. */
const AT_CALL = { lockTimeoutMs: 0 };
/** The deadline of a call that has `ms` left to wait for a lock nobody announced. */
const due = (ms: number) => performance.now() + SAVE_WAIT_MS - 5_000 + ms;

afterAll(() => rmSync(directory, { recursive: true, force: true }));

function fakeStore(): WorkIntelligenceStore {
  return { close: vi.fn() } as unknown as WorkIntelligenceStore;
}

function failing(code: ConstructorParameters<typeof DatabaseInitializationError>[0]): () => never {
  return () => {
    throw new DatabaseInitializationError(code, `${code} message`);
  };
}

function manualClock(): { now: () => number; advance: (ms: number) => void } {
  let current = 1_000_000;
  return { now: () => current, advance: (ms) => (current += ms) };
}

describe("MCP store access", () => {
  it("opens the store once and reuses it", async () => {
    const store = fakeStore();
    const open = vi.fn(() => store);
    const access = new McpStoreAccess(databasePath, open);

    expect(access.startupFailure).toBeUndefined();
    expect(await access.resolve()).toEqual({ store });
    expect(await access.resolve()).toEqual({ store });
    expect(open).toHaveBeenCalledTimes(1);
    access.close();
    expect(store.close).toHaveBeenCalledTimes(1);
  });

  it("retries a busy startup on a later call and then keeps the opened store", async () => {
    const clock = manualClock();
    const store = fakeStore();
    const open = vi.fn<() => WorkIntelligenceStore>().mockImplementationOnce(failing("DATABASE_BUSY"));
    open.mockImplementation(() => store);
    const onFailure = vi.fn();
    const access = new McpStoreAccess(databasePath, open, { now: clock.now, onFailure });

    expect(access.startupFailure).toEqual({ code: "DATABASE_BUSY", message: "DATABASE_BUSY message" });
    expect(onFailure).toHaveBeenCalledTimes(1);
    clock.advance(1000);
    expect(await access.resolve()).toEqual({ store });
    expect(await access.resolve()).toEqual({ store });
    expect(open).toHaveBeenCalledTimes(2);
  });

  it("bounds retries to one wait per call and per retry interval, and opens without waiting", async () => {
    const clock = manualClock();
    const open = vi.fn<(opening: object) => WorkIntelligenceStore>(failing("DATABASE_BUSY"));
    const access = new McpStoreAccess(databasePath, open, { now: clock.now, retryIntervalMs: 1000 });

    // The start waited for nothing, so its failure answers no call: the first call tries at once.
    for (let call = 0; call < 5; call += 1) {
      expect(await access.resolve(due(0))).toEqual({
        failure: { code: "DATABASE_BUSY", message: "DATABASE_BUSY message" },
      });
    }
    expect(open.mock.calls).toEqual([[AT_START], [AT_CALL]]);

    for (let call = 0; call < 3; call += 1) {
      clock.advance(1000);
      await access.resolve(due(0));
    }
    expect(open.mock.calls).toHaveLength(5);
  });

  it("lets the calls a lock holds up wait side by side, and answers the next one with their failure", async () => {
    const clock = manualClock();
    const open = vi.fn<(opening: object) => WorkIntelligenceStore>(failing("DATABASE_BUSY"));
    const access = new McpStoreAccess(databasePath, open, { now: clock.now, retryIntervalMs: 1000 });
    const started = performance.now();
    const answers = await Promise.all(Array.from({ length: 4 }, () => access.resolve(due(600))));
    expect(performance.now() - started).toBeGreaterThan(500);
    expect(performance.now() - started).toBeLessThan(1_200);
    expect(answers.map((answer) => "failure" in answer && answer.failure.code)).toEqual(
      Array.from({ length: 4 }, () => "DATABASE_BUSY"),
    );
    expect(new Set(open.mock.calls.slice(1).map(([opening]) => JSON.stringify(opening)))).toEqual(
      new Set([JSON.stringify(AT_CALL)]),
    );
    const tried = open.mock.calls.length;
    await access.resolve();
    expect(open).toHaveBeenCalledTimes(tried);
  });

  it("opens again, without waiting inside an open, while a long write is announced, until the caller's deadline", async () => {
    const announced = join(directory, "announced.sqlite");
    const other = announceLongWrite(announced, 0);
    const store = fakeStore();
    const open = vi.fn<(opening: object) => WorkIntelligenceStore>(failing("DATABASE_BUSY"));
    const access = new McpStoreAccess(announced, open, { retryIntervalMs: 0 });
    try {
      const started = performance.now();
      expect(await access.resolve(started + 450)).toMatchObject({
        failure: { code: "DATABASE_BUSY", message: new LongWriteInProgressError().message },
      });
      expect(performance.now() - started).toBeGreaterThan(400);
      expect(performance.now() - started).toBeLessThan(2_000);
      expect(open.mock.calls.length).toBeGreaterThan(3);
      expect(new Set(open.mock.calls.slice(1).map(([opening]) => JSON.stringify(opening)))).toEqual(
        new Set([JSON.stringify(AT_CALL)]),
      );
      // Two calls wait together, and the store that one of them opens is the other's too.
      const both = Promise.all([access.resolve(), access.resolve()]);
      setTimeout(() => open.mockImplementation(() => store), 200);
      expect(await both).toEqual([{ store }, { store }]);
      expect(open.mock.results.filter(({ type }) => type === "return")).toHaveLength(1);
    } finally {
      other?.close();
    }
  });

  it.each<[string, () => Error, string]>([
    [
      "SQLite's own error",
      () => Object.assign(new Error("database is locked"), { code: "ERR_SQLITE_ERROR", errcode: 5 }),
      DATABASE_BUSY_MESSAGE,
    ],
    [
      "the end of a wait for a long write",
      () => new LongWriteInProgressError(),
      new LongWriteInProgressError().message,
    ],
    [
      "an error around either",
      () =>
        new DatabaseInitializationError("DATABASE_MIGRATION_FAILED", "around it", {
          cause: Object.assign(new Error("synthetic"), { code: "ERR_SQLITE_ERROR", errcode: 261 }),
        }),
      "around it",
    ],
  ])("is busy, and is tried again, when the open fails with %s", async (_name, error, message) => {
    const store = fakeStore();
    const open = vi
      .fn<() => WorkIntelligenceStore>(() => store)
      .mockImplementationOnce(() => {
        throw error();
      });
    const access = new McpStoreAccess(databasePath, open);
    expect(access.startupFailure).toEqual({ code: "DATABASE_BUSY", message });
    expect(await access.resolve()).toEqual({ store });
    expect(access.startupFailure).toBeUndefined();
  });

  it("retries read-only, disk-full and unfinished-change startups, which the user can fix without a restart", async () => {
    // An unfinished change is undone or restored in the desktop App while the Agent stays open.
    for (const code of ["DATABASE_READ_ONLY", "DATABASE_DISK_FULL", "DATABASE_NEEDS_RECOVERY"] as const) {
      const clock = manualClock();
      const store = fakeStore();
      const open = vi.fn<() => WorkIntelligenceStore>().mockImplementationOnce(failing(code));
      open.mockImplementation(() => store);
      const access = new McpStoreAccess(databasePath, open, { now: clock.now });
      expect(access.startupFailure?.code).toBe(code);
      clock.advance(1000);
      expect(await access.resolve()).toEqual({ store });
    }
  });

  it("keeps permanent startup failures until the process restarts", async () => {
    for (const code of [
      "DATABASE_SCHEMA_VERSION_TOO_NEW",
      "DATABASE_SCHEMA_VERSION_INVALID",
      "DATABASE_MIGRATION_FAILED",
      "DATABASE_MIGRATION_BACKUP_FAILED",
    ] as const) {
      const clock = manualClock();
      const open = vi.fn(failing(code));
      const access = new McpStoreAccess(databasePath, open, { now: clock.now });
      clock.advance(60_000);
      expect(await access.resolve()).toEqual({ failure: { code, message: `${code} message` } });
      expect(open).toHaveBeenCalledTimes(1);
      expect(isTransientStartupFailure({ code, message: "" })).toBe(false);
    }
  });

  it("answers an unclassified open failure with fixed text and keeps it", async () => {
    const clock = manualClock();
    const open = vi.fn(() => {
      throw new Error("SQLITE_NOTADB: file is not a database at /fiction/private/path.sqlite");
    });
    const access = new McpStoreAccess(databasePath, open, { now: clock.now });
    clock.advance(60_000);
    const resolution = await access.resolve();

    expect(resolution).toEqual({
      failure: {
        code: "DATABASE_INITIALIZATION_FAILED",
        message: "Work Intelligence 資料庫無法開啟，請檢查資料庫檔案、目錄與權限。",
      },
    });
    expect(JSON.stringify(resolution)).not.toMatch(/sqlite|fiction/i);
    expect(open).toHaveBeenCalledTimes(1);
    expect(() => access.close()).not.toThrow();
  });
});
