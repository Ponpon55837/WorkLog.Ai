import { describe, expect, it } from "vitest";
import type { BackupInspectOutcome } from "../../packages/desktop-core/src/index.js";
import { inspectedItems, problemOf } from "../../packages/desktop-core/src/shell/restore-classify.js";
import {
  busyText,
  formatBackupSize,
  pickFailureText,
  restoreMessages,
  runFailureText,
  runSuccessText,
} from "../../packages/desktop-core/src/shell/restore-i18n.js";
import { maintenanceFailureText, maintenanceMessages } from "../../packages/desktop-core/src/shell/maintenance-i18n.js";
import type { RestoreFailureReason } from "../../packages/desktop-core/src/shell/restore-types.js";
import { formatMessage, shellMessages } from "../../packages/desktop-core/src/shell/i18n.js";
import { portMessages } from "../../packages/desktop-core/src/shell/port-i18n.js";

const LOCALES = ["zh-TW", "en"] as const;

describe("the Dashboard's running work", () => {
  it.each([
    ["zh-TW", ["匯入", "備份", "匯出", "刪除"]],
    ["en", ["importing", "backing up", "exporting", "deleting"]],
  ] as const)("is named in full by every busy sentence, a deletion too (%s)", (locale, kinds) => {
    const sentences = [
      shellMessages(locale).repairBusyActivity,
      restoreMessages(locale).busyActivity,
      portMessages(locale).busyActivity,
    ];
    for (const sentence of sentences) for (const kind of kinds) expect(sentence).toContain(kind);
  });
});

describe("restoreMessages", () => {
  it("has a non-empty string for every key in both languages and no command or terminal wording", () => {
    for (const locale of LOCALES) {
      const values = JSON.stringify(restoreMessages(locale));
      expect(values).not.toMatch(/terminal|command line|npx|pnpm|終端機|指令/i);
      const walk = (node: unknown): void => {
        if (typeof node === "string") expect(node.trim().length).toBeGreaterThan(0);
        else for (const child of Object.values(node as Record<string, unknown>)) walk(child);
      };
      walk(restoreMessages(locale));
    }
  });

  it("returns the zh-TW table for zh-TW and the English one otherwise", () => {
    expect(restoreMessages("zh-TW").heading).toBe("從備份還原");
    expect(restoreMessages("en").heading).toBe("Restore from backup");
  });
});

describe("formatBackupSize", () => {
  it.each([
    [0, "0 B"],
    [1023, "1023 B"],
    [1024, "1.0 KB"],
    [1536, "1.5 KB"],
    [150 * 1024, "150 KB"],
    [5 * 1024 * 1024, "5.0 MB"],
    [3 * 1024 ** 3, "3.0 GB"],
    [5000 * 1024 ** 3, "5000 GB"],
  ])("formats %d bytes as %s", (bytes, text) => {
    expect(formatBackupSize(bytes)).toBe(text);
  });
});

describe("busyText", () => {
  it.each(LOCALES)("names the real reason in %s", (locale) => {
    const m = restoreMessages(locale);
    expect(busyText(m, { source: "operation", operation: "restart" })).toContain(m.operations.restart);
    expect(busyText(m, { source: "activity", activities: ["import"] })).toBe(
      m.busyActivity.replace("{retry}", m.busyRetry),
    );
    expect(busyText(m, { source: "page-action" })).toBe(m.busyPageAction.replace("{retry}", m.busyRetry));
    expect(busyText(m, { source: "unknown" })).toBe(m.busyUnknown);
    expect(busyText(m, undefined)).toBe(m.busyOperation.replace("{retry}", m.busyRetry));
  });

  it.each([
    ["zh-TW", "再整理", "還原"],
    ["en", "then maintain the database", "restore"],
  ] as const)("says in %s to do again what was asked for, restore or maintenance", (locale, maintain, restore) => {
    const messages = maintenanceMessages(locale);
    for (const source of ["operation", "activity", "page-action", "none"] as const) {
      const busy = source === "none" ? undefined : ({ source, operation: "restart" } as never);
      const shown = maintenanceFailureText(messages, locale, {
        ok: false,
        mode: "maintain",
        reason: "busy",
        busy,
        dataIntact: true,
        backendRunning: true,
      });
      expect(shown).toContain(maintain);
      expect(shown).not.toContain(restore);
      expect(busyText(restoreMessages(locale), busy)).toContain(restore);
      expect(busyText(restoreMessages(locale), busy)).not.toContain("{retry}");
    }
  });

  it("fills the operation name into the sentence", () => {
    expect(busyText(restoreMessages("en"), { source: "operation", operation: "change-port" })).toBe(
      "The App is busy: changing the port. Wait for it to finish, then restore. Nothing was changed.",
    );
    expect(busyText(restoreMessages("zh-TW"), { source: "operation", operation: "change-port" })).toContain(
      "變更連接埠",
    );
  });
});

describe("pickFailureText", () => {
  it.each(LOCALES)("covers every refusal in %s", (locale) => {
    const m = restoreMessages(locale);
    expect(pickFailureText(m, { ok: false, reason: "newer-schema", schemaVersion: 99 })).toContain("99");
    expect(pickFailureText(m, { ok: false, reason: "newer-schema" })).toBe(m.problems["newer-schema"]);
    expect(pickFailureText(m, { ok: false, reason: "cancelled" })).toBe(m.pickCancelled);
    expect(pickFailureText(m, { ok: false, reason: "invalid" })).toBe(m.pickFailed);
    expect(pickFailureText(m, { ok: false, reason: "failed" })).toBe(m.pickFailed);
    expect(pickFailureText(m, { ok: false, reason: "corrupt" })).toBe(m.problems.corrupt);
    expect(pickFailureText(m, { ok: false, reason: "unreadable" })).toBe(m.problems.unreadable);
  });
});

describe("runFailureText", () => {
  const base = { ok: false, dataIntact: true, backendRunning: true } as const;
  const failure = (reason: RestoreFailureReason, extra: object = {}, running = true) =>
    ({ ...base, backendRunning: running, reason, ...extra }) as Parameters<typeof runFailureText>[1];

  it.each(LOCALES)("builds the sentence for every reason in %s", (locale) => {
    const m = restoreMessages(locale);
    expect(runFailureText(m, failure("expired"))).toBe(m.expired);
    expect(runFailureText(m, failure("cancelled"))).toBe(m.cancelled);
    expect(runFailureText(m, failure("busy", { busy: { source: "page-action" } }))).toBe(
      m.busyPageAction.replace("{retry}", m.busyRetry),
    );
    expect(runFailureText(m, failure("busy"))).toBe(m.busyOperation.replace("{retry}", m.busyRetry));
    expect(runFailureText(m, failure("agents-running"))).toBe(`${m.agentsRunning} ${m.dataIntact}`);
    expect(runFailureText(m, failure("locked"))).toBe(m.locked);
    expect(runFailureText(m, failure("no-space"))).toBe(m.noSpace);
    expect(runFailureText(m, failure("verify-failed"))).toBe(m.verifyFailed);
    expect(runFailureText(m, failure("same-file"))).toBe(m.sameFile);
    expect(runFailureText(m, failure("migration-blocked-by-storage"))).toBe(`${m.migrationBlocked} ${m.dataIntact}`);
    expect(runFailureText(m, failure("no-database"))).toBe(m.noDatabaseToRestore);
    for (const reason of ["newer-schema", "not-database", "corrupt", "missing"] as const) {
      expect(runFailureText(m, failure(reason))).toBe(`${m.problems[reason]} ${m.dataIntact}`);
    }
    expect(runFailureText(m, failure("outcome-unknown"))).toBe(m.outcomeUnknown);
    expect(runFailureText(m, failure("failed"))).toBe(m.failed);
    expect(runFailureText(m, failure("start-failed", { safetyBackup: "safe.sqlite" }, false))).toContain("safe.sqlite");
    expect(runFailureText(m, failure("start-failed"))).not.toContain("undefined");
  });

  it.each(LOCALES)("adds the not-running note only when the service is stopped (%s)", (locale) => {
    const m = restoreMessages(locale);
    for (const reason of [
      "agents-running",
      "locked",
      "no-space",
      "verify-failed",
      "corrupt",
      "outcome-unknown",
      "failed",
    ] as const) {
      expect(runFailureText(m, failure(reason, {}, true))).not.toContain(m.notRunning);
      expect(runFailureText(m, failure(reason, {}, false))).toContain(m.notRunning);
    }
  });
});

describe("restore texts where the previous database was kept under another name", () => {
  it.each(LOCALES)(
    "names where the files are when they could not go back, instead of calling them unchanged (%s)",
    (locale) => {
      const m = restoreMessages(locale);
      const kept = "work.sqlite.replaced-20260101T000000Z-0a1b2c3d";
      const text = runFailureText(m, {
        ok: false,
        reason: "locked",
        dataIntact: false,
        backendRunning: false,
        previousKeptAs: kept,
      });
      expect(text).toContain(kept);
      expect(text).not.toContain(m.locked);
      expect(text).not.toContain(m.dataIntact);
      expect(text).toContain(m.notRunning);
      // The location may hold files again (a leftover side file, or a new database an Agent made): never called empty.
      expect(text).not.toMatch(/目前沒有檔案|no file at the database's location/);
    },
  );

  it.each(LOCALES)("says only leftover files were there when no database file was (%s)", (locale) => {
    const m = restoreMessages(locale);
    const kept = "work.sqlite.replaced-20260101T000000Z-0a1b2c3d-journal";
    const done = runSuccessText(m, {
      ok: true,
      projects: 1,
      sessions: 2,
      previousKeptAs: kept,
    });
    expect(done).toContain(kept);
    expect(done).toBe(formatMessage(m.doneKeptSideFiles, { projects: "1", sessions: "2", kept }));
    const startFailed = runFailureText(m, {
      ok: false,
      reason: "start-failed",
      dataIntact: false,
      backendRunning: false,
      previousKeptAs: kept,
    });
    expect(startFailed).toBe(formatMessage(m.startFailedKeptSideFiles, { kept }));
    // The kept database file itself reads as a database file, from its name alone.
    const keptFile = kept.replace(/-journal$/, "");
    expect(runSuccessText(m, { ok: true, projects: 1, sessions: 2, previousKeptAs: keptFile })).toBe(
      formatMessage(m.doneKept, { projects: "1", sessions: "2", kept: keptFile }),
    );
  });

  it.each(LOCALES)("does not promise a backup of a database that cannot be read (%s)", (locale) => {
    const m = restoreMessages(locale);
    for (const text of [m.intro, m.confirmDetail, m.outcomeUnknown])
      expect(text).toMatch(/replaced-|改名|renames|renamed/);
    expect(m.outcomeUnknown).toContain(".replaced-");
  });
});

describe("runSuccessText", () => {
  it("names the counts and, when there is one, the safety backup", () => {
    const en = restoreMessages("en");
    expect(runSuccessText(en, { ok: true, projects: 3, sessions: 42, safetyBackup: "before.sqlite" })).toBe(
      "Restored: 3 projects, 42 sessions. The data from before the restore was backed up as “before.sqlite”.",
    );
    expect(runSuccessText(en, { ok: true, projects: 0, sessions: 0 })).toBe("Restored: 0 projects, 0 sessions.");
    const zh = restoreMessages("zh-TW");
    expect(runSuccessText(zh, { ok: true, projects: 3, sessions: 42, safetyBackup: "before.sqlite" })).toBe(
      "已還原：3 個專案、42 筆 Session。還原前的資料已備份為「before.sqlite」。",
    );
    expect(runSuccessText(zh, { ok: true, projects: 1, sessions: 2 })).toBe("已還原：1 個專案、2 筆 Session。");
  });
});

describe("restore classification helpers", () => {
  it("reads the inspected items only from a checked outcome", () => {
    const items = [{ path: "/a", fileName: "a", bytes: 1, status: "ok" }];
    const checked = { outcome: "checked", result: { type: "inspect-result", items, directoryReadable: true } };
    expect(inspectedItems(checked as unknown as BackupInspectOutcome)).toBe(items);
    expect(inspectedItems({ outcome: "failed", code: "X", detail: "y" } as unknown as BackupInspectOutcome)).toBeNull();
  });

  it("has no problem for an ok file and the status otherwise", () => {
    expect(problemOf({ status: "ok" })).toBeNull();
    expect(problemOf({ status: "corrupt" })).toBe("corrupt");
  });
});
