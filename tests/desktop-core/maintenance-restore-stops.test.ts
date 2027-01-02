import { describe, expect, it } from "vitest";
import { createMaintenance, maintenanceFailureOf } from "../../apps/desktop/src/main/maintenance.js";
import { maintenanceFailureText, maintenanceMessages } from "../../packages/desktop-core/src/shell/maintenance-i18n.js";
import { restoreFailureOf } from "../../packages/desktop-core/src/shell/restore-classify.js";
import { restoreMessages, runFailureText } from "../../packages/desktop-core/src/shell/restore-i18n.js";
import {
  DATABASE_INITIALIZATION_ERROR_CODES,
  type DatabaseInitializationErrorCode,
  type DesktopMaintainResultMessage,
} from "../../packages/schema/src/index.js";

const LOCALES = ["zh-TW", "en"] as const;
// Actions of the start-up entry, which neither of these two entries offers.
const OTHER_ENTRY = /啟動|選擇其他資料庫|更新資料庫|start (the )?(app|service)|another database|update the database/i;

type Words = readonly [zh: string, en: string];

const both = (zh: string, en: string) => ({ restore: [zh, en] as Words, maintain: [zh, en] as Words });

// Words that only the text of that cause holds; codes with one cause share them.
const CAUSE_WORDS: Record<DatabaseInitializationErrorCode, { readonly restore: Words; readonly maintain: Words }> = {
  DATABASE_SCHEMA_VERSION_TOO_NEW: both("較新版本", "newer version"),
  DATABASE_SCHEMA_VERSION_INVALID: both("版本記錄無效", "version record"),
  DATABASE_MIGRATION_BACKUP_FAILED: {
    restore: ["更新到目前版本", "brought to the current version"],
    maintain: ["需要的備份", "backup needed"],
  },
  DATABASE_MIGRATION_FAILED: {
    restore: ["更新到目前版本", "brought to the current version"],
    maintain: ["符合目前版本", "made to fit"],
  },
  DATABASE_UNREADABLE_TIMES: both("讀不出來的時間", "times that"),
  DATABASE_TEXT_ENCODING_UNSUPPORTED: both("文字編碼", "text encoding"),
  DATABASE_BUSY: both("正在使用", "is using"),
  DATABASE_READ_ONLY: { restore: ["暫存檔", "temporary file"], maintain: ["不能寫入", "cannot write"] },
  DATABASE_DISK_FULL: both("磁碟空間不足", "enough disk space"),
  DATABASE_UPGRADE_REVOKED: both("被中斷", "interrupted"),
  DATABASE_UPGRADE_UNCONFIRMED: both("被中斷", "interrupted"),
  DATABASE_FILE_MISSING: both("找不到", "was not found"),
  DATABASE_NEEDS_RECOVERY: {
    restore: ["沒寫完", "never finished"],
    maintain: ["沒有完成的變更", "unfinished change"],
  },
  NODE_SQLITE_UNSUPPORTED: both("執行環境", "runtime"),
};

/** One row per child status; the type fails when the protocol gains a status without one. */
const STATUS_ROWS: Record<
  Exclude<DesktopMaintainResultMessage["status"], "ok" | "stopped">,
  { readonly words: Words }
> = {
  "in-use": { words: ["其他程式使用", "Another program"] },
  missing: { words: ["找不到資料庫檔案", "was not found"] },
  invalid: { words: ["無法讀取", "could not be read"] },
  "read-only": { words: ["不能寫入", "cannot write"] },
  "integrity-failed": { words: ["完整性檢查沒有通過", "failed its integrity check"] },
  "backup-failed": { words: ["備份失敗", "backup before maintenance failed"] },
  "needs-recovery": { words: ["沒有完成的變更", "unfinished change"] },
  "needs-migration": { words: ["需要先更新", "needs an update"] },
  failed: { words: ["原因不明", "cause is unknown"] },
};

function expectOnlyOwnWords(text: string, own: string, all: readonly string[]): void {
  expect(text).toContain(own);
  for (const other of all.filter((word) => word !== own)) expect(text).not.toContain(other);
}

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

describe.each(LOCALES)("each cause keeps its own words in %s", (locale) => {
  const at = locale === "zh-TW" ? 0 : 1;

  it.each(DATABASE_INITIALIZATION_ERROR_CODES)("for the stop %s, in both entries", (code) => {
    for (const entry of ["restore", "maintain"] as const) {
      const table = entry === "restore" ? restoreMessages(locale).stopped : maintenanceMessages(locale).stopped;
      expectOnlyOwnWords(
        table[code],
        CAUSE_WORDS[code][entry][at],
        Object.values(CAUSE_WORDS).map((row) => row[entry][at]),
      );
    }
  });

  it.each(Object.entries(STATUS_ROWS))("from the child status %s to the sentence", (status, row) => {
    const reason = maintenanceFailureOf({ outcome: "checked", result: { status } } as never);
    expect(reason).toBe(status);
    const text = maintenanceFailureText(maintenanceMessages(locale), locale, {
      ok: false,
      mode: "maintain",
      reason: reason!,
      dataIntact: false,
      backendRunning: true,
    });
    expectOnlyOwnWords(
      text,
      row.words[at],
      Object.values(STATUS_ROWS).map((other) => other.words[at]),
    );
  });
});

describe("maintenance that storage stopped", () => {
  it.each([
    ["same", ["a", "a"], true],
    ["changed", ["a", "b"], false],
  ])("claims the data is intact only when the file is the %s one", async (_name, fingerprints, dataIntact) => {
    const result = await controllerAnswering("DATABASE_MIGRATION_FAILED", fingerprints).run("maintain");
    expect(result).toMatchObject({ ok: false, reason: "DATABASE_MIGRATION_FAILED", dataIntact });
  });
});
