import {
  DATABASE_INITIALIZATION_ERROR_CODES,
  parseDesktopChildMessage,
  type DatabaseInitializationErrorCode,
} from "@work-intelligence/schema";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { DatabaseMaintenanceErrorCode } from "@work-intelligence/storage";
import { restoreFromBackup } from "../../apps/server/src/backup-restore.js";
import { maintainForApp } from "../../apps/server/src/database-maintenance-app.js";
import { databaseName } from "../../packages/shared/src/database-path.js";

const stop = vi.hoisted(() => ({ code: "", maintenance: "" }));

vi.mock("@work-intelligence/storage", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@work-intelligence/storage")>();
  const stops = (): never => {
    throw new actual.DatabaseInitializationError(stop.code as DatabaseInitializationErrorCode, "synthetic");
  };
  const refuses = (): never => {
    if (!stop.maintenance) stops();
    throw new actual.DatabaseMaintenanceError(stop.maintenance as DatabaseMaintenanceErrorCode, "synthetic");
  };
  return { ...actual, restoreDatabase: stops, maintainDatabase: refuses };
});

const absent = join(tmpdir(), "wi-no-such-database-for-stops.sqlite");
// The statuses an entry already had for a stop; every code not named here goes up as `stopped` with the code.
const RESTORE: Partial<Record<DatabaseInitializationErrorCode, string>> = {
  DATABASE_SCHEMA_VERSION_TOO_NEW: "newer-schema",
  DATABASE_DISK_FULL: "no-space",
  DATABASE_FILE_MISSING: "missing",
};
const MAINTAIN: Partial<Record<DatabaseInitializationErrorCode, string>> = {
  DATABASE_READ_ONLY: "read-only",
  DATABASE_FILE_MISSING: "missing",
  DATABASE_NEEDS_RECOVERY: "needs-recovery",
};

// A status is its code's name; a row says so (null) or names the answer that differs. Every code needs a row.
const MAINTENANCE_CODES: Record<DatabaseMaintenanceErrorCode, "failed" | null> = {
  DATABASE_MISSING: null,
  DATABASE_IN_USE: null,
  DATABASE_INVALID: null,
  DATABASE_NEEDS_MIGRATION: null,
  DATABASE_INTEGRITY_FAILED: null,
  DATABASE_BACKUP_FAILED: null,
  DATABASE_MAINTENANCE_FAILED: "failed",
  TIME_READING_NOT_LISTED: "failed",
  TIME_READING_INVALID: "failed",
  TIME_READING_CONFLICT: "failed",
};

afterEach(() => {
  stop.maintenance = "";
});

describe("a maintenance refusal keeps its cause on the way to the App", () => {
  it.each(Object.entries(MAINTENANCE_CODES))("maintenance answers %s", async (code, differs) => {
    stop.maintenance = code;
    const status = differs ?? code.slice("DATABASE_".length).toLowerCase().replaceAll("_", "-");
    const answer = await maintainForApp({ mode: "maintain", databasePath: absent });
    expect(answer).toEqual({ mode: "maintain", status });
    expect(parseDesktopChildMessage({ type: "maintain-result", ...answer }).ok).toBe(true);
  });
});

describe("a storage stop keeps its code on the way to the App", () => {
  it.each(DATABASE_INITIALIZATION_ERROR_CODES)("restore answers %s", (code) => {
    stop.code = code;
    const answer = restoreFromBackup({ source: absent, databasePath: absent, upgradeAllowedAt: databaseName(absent) });
    expect(answer).toMatchObject(RESTORE[code] ? { status: RESTORE[code] } : { status: "stopped", code });
    expect(parseDesktopChildMessage({ type: "restore-result", ...answer }).ok).toBe(true);
  });

  it.each(DATABASE_INITIALIZATION_ERROR_CODES)("maintenance answers %s", async (code) => {
    stop.code = code;
    const answer = await maintainForApp({ mode: "maintain", databasePath: absent });
    expect(answer).toEqual({
      mode: "maintain",
      ...(MAINTAIN[code] ? { status: MAINTAIN[code] } : { status: "stopped", code }),
    });
    expect(parseDesktopChildMessage({ type: "maintain-result", ...answer }).ok).toBe(true);
  });

  it("refuses a stop without its code, and a code beside another status", () => {
    for (const message of [
      { type: "restore-result", status: "stopped" },
      { type: "maintain-result", mode: "maintain", status: "stopped" },
      { type: "restore-result", status: "failed", code: "DATABASE_BUSY" },
    ]) {
      expect(parseDesktopChildMessage(message).ok).toBe(false);
    }
  });
});
