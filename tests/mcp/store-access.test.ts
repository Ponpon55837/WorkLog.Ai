import { describe, expect, it, vi } from "vitest";
import { DatabaseInitializationError, type WorkIntelligenceStore } from "../../packages/storage/src/index.js";
import { McpStoreAccess } from "../../apps/mcp/src/store-access.js";
import { PROCESS_TEXT } from "../../apps/mcp/src/process-text.js";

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
  it("opens the store at the first resolve, not when made, and reuses it", () => {
    const store = fakeStore();
    const open = vi.fn(() => store);
    const access = new McpStoreAccess(open);

    expect(open).not.toHaveBeenCalled();
    expect(access.resolve()).toEqual({ store });
    expect(access.resolve()).toEqual({ store });
    expect(open).toHaveBeenCalledTimes(1);
    access.close();
    expect(store.close).toHaveBeenCalledTimes(1);
  });

  it.each([
    "DATABASE_BUSY",
    "DATABASE_READ_ONLY",
    "DATABASE_DISK_FULL",
    "DATABASE_NEEDS_RECOVERY",
    "DATABASE_SCHEMA_VERSION_INVALID",
    "DATABASE_MIGRATION_FAILED",
    "DATABASE_MIGRATION_BACKUP_FAILED",
  ] as const)("tries %s again at a later call, so fixing it needs no reconnect", (code) => {
    const clock = manualClock();
    const store = fakeStore();
    const open = vi.fn<() => WorkIntelligenceStore>().mockImplementationOnce(failing(code));
    open.mockImplementation(() => store);
    const onFailure = vi.fn();
    const access = new McpStoreAccess(open, { now: clock.now, onFailure });

    expect(access.resolve()).toEqual({ failure: { code, message: `${code} message` } });
    expect(onFailure).toHaveBeenCalledTimes(1);
    clock.advance(1000);
    expect(access.resolve()).toEqual({ store });
    expect(access.resolve()).toEqual({ store });
    expect(open).toHaveBeenCalledTimes(2);
  });

  it("waits by a clock that a change of the computer's time does not move", () => {
    let elapsed = 5_000;
    vi.spyOn(performance, "now").mockImplementation(() => elapsed);
    const wall = vi.spyOn(Date, "now").mockReturnValue(1_800_000_000_000);
    try {
      const open = vi.fn<() => WorkIntelligenceStore>(failing("DATABASE_BUSY"));
      const access = new McpStoreAccess(open);
      access.resolve();
      wall.mockReturnValue(1_900_000_000_000);
      access.resolve();
      expect(open).toHaveBeenCalledTimes(1);
      wall.mockReturnValue(1_700_000_000_000);
      elapsed += 1_000;
      access.resolve();
      expect(open).toHaveBeenCalledTimes(2);
    } finally {
      vi.restoreAllMocks();
    }
  });

  it("tells the Agent to reconnect when the database is newer than this process", () => {
    const access = new McpStoreAccess(failing("DATABASE_SCHEMA_VERSION_TOO_NEW"));

    expect(access.resolve()).toEqual({
      failure: {
        code: "DATABASE_SCHEMA_VERSION_TOO_NEW",
        message: `DATABASE_SCHEMA_VERSION_TOO_NEW message ${PROCESS_TEXT.reconnectAfterUpdate["zh-TW"]()}`,
      },
    });
  });

  it.each([
    { took: 0, wait: 1000 },
    { took: 1000, wait: 1000 },
    { took: 40_000, wait: 40_000 },
  ])(
    "after an open that failed in $took ms, tries again $wait ms after it ended, not 1 ms sooner",
    ({ took, wait }) => {
      const clock = manualClock();
      const open = vi.fn<() => WorkIntelligenceStore>(() => {
        clock.advance(took);
        return failing("DATABASE_MIGRATION_FAILED")();
      });
      const access = new McpStoreAccess(open, { now: clock.now, retryIntervalMs: 1000 });

      // The second round shows the wait follows the latest attempt, counted from its end again.
      for (const attempts of [1, 2]) {
        const answer = access.resolve();
        expect(open).toHaveBeenCalledTimes(attempts);
        clock.advance(wait - 1);
        expect(access.resolve()).toEqual(answer);
        expect(open).toHaveBeenCalledTimes(attempts);
        clock.advance(1);
      }
      access.resolve();
      expect(open).toHaveBeenCalledTimes(3);
    },
  );

  it("waits no longer once an open succeeds, however long the failed one took", () => {
    const clock = manualClock();
    const store = fakeStore();
    const open = vi.fn<() => WorkIntelligenceStore>().mockImplementationOnce(() => {
      clock.advance(40_000);
      return failing("DATABASE_MIGRATION_FAILED")();
    });
    open.mockImplementation(() => store);
    const access = new McpStoreAccess(open, { now: clock.now });

    access.resolve();
    clock.advance(40_000);
    expect(access.resolve()).toEqual({ store });
    expect(access.resolve()).toEqual({ store });
    expect(open).toHaveBeenCalledTimes(2);
  });

  it("answers an unclassified open failure with fixed text", () => {
    const open = vi.fn(() => {
      throw new Error("SQLITE_NOTADB: file is not a database at /fiction/private/path.sqlite");
    });
    const access = new McpStoreAccess(open);
    const resolution = access.resolve();

    expect(resolution).toEqual({
      failure: {
        code: "DATABASE_INITIALIZATION_FAILED",
        message: "Work Intelligence 資料庫無法開啟，請檢查資料庫檔案、目錄與權限。",
      },
    });
    expect(JSON.stringify(resolution)).not.toMatch(/sqlite|fiction/i);
    expect(() => access.close()).not.toThrow();
  });
});
