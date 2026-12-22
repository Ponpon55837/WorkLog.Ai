import { describe, expect, it } from "vitest";
import { createMaintenance, maintenanceFailureOf } from "../../apps/desktop/src/main/maintenance.js";
import { maintenanceFailureText, maintenanceMessages } from "../../packages/desktop-core/src/shell/maintenance-i18n.js";
import { restoreFailureOf } from "../../packages/desktop-core/src/shell/restore-classify.js";
import { restoreMessages, runFailureText } from "../../packages/desktop-core/src/shell/restore-i18n.js";
import { DATABASE_INITIALIZATION_ERROR_CODES } from "../../packages/schema/src/index.js";

const LOCALES = ["zh-TW", "en"] as const;
// Actions of the start-up entry, which neither of these two entries offers.
const OTHER_ENTRY = /啟動|選擇其他資料庫|更新資料庫|start (the )?(app|service)|another database|update the database/i;

function stopped(code: string): never {
  return { outcome: "checked", result: { status: "stopped", code } } as never;
}

describe.each(LOCALES)("what a storage stop says in %s", (locale) => {
  it.each(DATABASE_INITIALIZATION_ERROR_CODES)("restore speaks of the backup for %s", (code) => {
    const messages = restoreMessages(locale);
    const reason = restoreFailureOf(stopped(code));
    expect(reason).toBe(code);
    const text = runFailureText(messages, { ok: false, reason: reason!, dataIntact: true, backendRunning: true });
    expect(text).toBe(`${messages.stopped[code]} ${messages.dataIntact}`);
    // Only the entry's own last sentence speaks of the database in use.
    expect(messages.stopped[code]).not.toMatch(/資料庫|database/i);
    expect(messages.stopped[code]).not.toMatch(OTHER_ENTRY);
  });

  it.each(DATABASE_INITIALIZATION_ERROR_CODES)("maintenance states the cause of %s apart from the data", (code) => {
    const messages = maintenanceMessages(locale);
    const reason = maintenanceFailureOf(stopped(code));
    expect(reason).toBe(code);
    const shown = (dataIntact: boolean): string =>
      maintenanceFailureText(messages, locale, {
        ok: false,
        mode: "maintain",
        reason: reason!,
        dataIntact,
        backendRunning: true,
      });
    expect(shown(false)).toBe(messages.stopped[code]);
    expect(shown(true)).toBe(`${messages.stopped[code]} ${messages.dataIntact}`);
    expect(messages.stopped[code]).not.toContain(messages.dataIntact);
    expect(messages.stopped[code]).not.toMatch(OTHER_ENTRY);
  });
});

function controllerAnswering(code: string, fingerprints: readonly string[]) {
  let calls = 0;
  return createMaintenance({
    state: {
      busy: false,
      busyAction: null,
      databasePath: () => "/synthetic/work.sqlite",
      backupDirectory: () => null,
      touch: () => undefined,
    } as never,
    coordinator: { current: () => null },
    supervisor: {
      running: { port: 43_100 } as never,
      queryActivity: async () => ({ status: "known" as const, busy: [], pendingImport: false }),
      queryMaintenanceHint: async () => ({ status: "unknown" }) as never,
      maintainDatabase: async () => stopped(code),
    },
    backend: {
      maintainWhileStopped: (async (work: (context: unknown) => Promise<unknown>) => {
        await work({ markMigrationStarted: async () => undefined }).catch(() => undefined);
        return { ok: false as const, code: "REPAIR_REQUIRED" };
      }) as never,
      start: async () => ({ ok: true as const }),
      presenter: () => ({ clear: () => undefined, present: () => undefined }) as never,
      recovery: { cancel: () => undefined, handleFailure: () => undefined } as never,
    },
    agentsRunning: async () => false,
    confirm: async () => true,
    backupsChanged: () => undefined,
    changed: () => undefined,
    fingerprint: () => fingerprints[calls++]!,
    log: () => undefined,
  });
}

describe("maintenance that storage stopped", () => {
  it.each([
    ["same", ["a", "a"], true],
    ["changed", ["a", "b"], false],
  ])("claims the data is intact only when the file is the %s one", async (_name, fingerprints, dataIntact) => {
    const result = await controllerAnswering("DATABASE_MIGRATION_FAILED", fingerprints).run("maintain");
    expect(result).toMatchObject({ ok: false, reason: "DATABASE_MIGRATION_FAILED", dataIntact });
  });
});
