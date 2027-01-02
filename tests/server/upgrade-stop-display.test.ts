import { parseDesktopChildMessage, type UpgradeStop } from "@work-intelligence/schema";
import {
  DatabaseInitializationError,
  WorkIntelligenceStore,
  type DatabaseInitializationErrorCode,
} from "@work-intelligence/storage";
import { readFileSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import { DesktopChild, type DesktopChildHost } from "../../apps/server/src/desktop-child.js";
import { StartApiError } from "../../apps/server/src/start-api.js";
import { errorMessageFor, shellMessages, type FailureOffer } from "../../packages/desktop-core/src/shell/i18n.js";
import type { ShellFailure } from "../../packages/desktop-core/src/shell/recent-errors.js";
import {
  buildRepairState,
  databaseStatusFor,
  type RepairDatabaseStatus,
} from "../../packages/desktop-core/src/shell/repair-state.js";
import { makeTemporaryDirectory } from "../helpers/temporary-directory.js";

/*
 * #677: one table from what storage reported to what the App shows. Each row is a state a user can reach (the issue's
 * table, rows A to J): the storage error with its facts (or, for A, the supervisor's own refusal), the `failed` message
 * the child sends, and the title, hint, database status and offered actions the App derives from it.
 */

const IDENTITY = { realPath: "/synthetic/work.sqlite", fileId: { device: "1", inode: "2" }, lineageId: "b".repeat(64) };
const START = {
  type: "start",
  runId: "synthetic-run-id-0123456789abcdef-child",
  port: 43_210,
  database: { path: "/synthetic/work.sqlite", identity: IDENTITY },
};

const UNCHANGED: UpgradeStop = { database: "unchanged", backup: "none" };
const UNCHANGED_KEPT: UpgradeStop = { database: "unchanged", backup: "kept" };
const UNCONFIRMED: UpgradeStop = { database: "unconfirmed", backup: "kept" };
const UPGRADED: UpgradeStop = { database: "upgraded", backup: "kept" };

interface Row {
  readonly row: string;
  /** The storage error; absent for A, which the supervisor refuses before any child opens the file. */
  readonly storage?: { readonly code: DatabaseInitializationErrorCode; readonly upgrade: UpgradeStop };
  readonly desktop: { readonly code: string; readonly upgrade?: UpgradeStop };
  readonly zhTitle: string;
  readonly offer: FailureOffer;
  readonly status: RepairDatabaseStatus;
  /** False where the hint is the code's own and adds no sentence about the database (not an upgrade stop). */
  readonly factsShown?: false;
}

const ROWS: readonly Row[] = [
  {
    row: "A not approved",
    desktop: { code: "SCHEMA_UPDATE_NOT_APPROVED", upgrade: UNCHANGED },
    zhTitle: "資料庫需要更新",
    offer: "update",
    status: "needs-migration",
  },
  {
    row: "B backup not written",
    storage: { code: "DATABASE_MIGRATION_BACKUP_FAILED", upgrade: UNCHANGED },
    desktop: { code: "SCHEMA_MIGRATION_BACKUP_FAILED", upgrade: UNCHANGED },
    zhTitle: "更新前的備份沒有寫成",
    offer: "update",
    status: "needs-migration",
  },
  {
    row: "C1 failed, rolled back",
    storage: { code: "DATABASE_MIGRATION_FAILED", upgrade: UNCHANGED },
    desktop: { code: "SCHEMA_MIGRATION_BLOCKED", upgrade: UNCHANGED },
    zhTitle: "資料庫更新失敗，已整個取消",
    offer: "update",
    status: "needs-migration",
  },
  {
    row: "C2 failed, rollback not shown",
    storage: { code: "DATABASE_MIGRATION_FAILED", upgrade: UNCONFIRMED },
    desktop: { code: "SCHEMA_MIGRATION_BLOCKED", upgrade: UNCONFIRMED },
    zhTitle: "資料庫更新失敗，無法確認是否已還原",
    offer: "retry",
    status: "update-unfinished",
  },
  {
    row: "C3 committed, WAL switch failed",
    storage: { code: "DATABASE_MIGRATION_FAILED", upgrade: UPGRADED },
    desktop: { code: "SCHEMA_MIGRATION_BLOCKED", upgrade: UPGRADED },
    zhTitle: "資料庫已是新版本，還沒完成最後一步",
    offer: "retry",
    status: "update-unfinished",
  },
  {
    row: "D unreadable times",
    storage: { code: "DATABASE_UNREADABLE_TIMES", upgrade: UNCHANGED },
    desktop: { code: "SCHEMA_TIMES_UNREADABLE", upgrade: UNCHANGED },
    zhTitle: "資料庫裡有這個版本讀不出來的時間",
    offer: "none",
    status: "unsupported-schema",
  },
  {
    row: "E text not UTF-8",
    storage: { code: "DATABASE_TEXT_ENCODING_UNSUPPORTED", upgrade: UNCHANGED },
    desktop: { code: "SCHEMA_TEXT_ENCODING_UNSUPPORTED", upgrade: UNCHANGED },
    zhTitle: "這個版本不支援這份資料庫的文字編碼",
    offer: "none",
    status: "unsupported-schema",
  },
  {
    row: "F revoked by start-up recovery",
    storage: { code: "DATABASE_UPGRADE_REVOKED", upgrade: UNCHANGED },
    desktop: { code: "SCHEMA_UPGRADE_REVOKED", upgrade: UNCHANGED },
    zhTitle: "這次資料庫更新已撤回",
    offer: "update",
    status: "needs-migration",
  },
  {
    row: "G journal unreadable",
    storage: { code: "DATABASE_UPGRADE_UNCONFIRMED", upgrade: UNCHANGED },
    desktop: { code: "SCHEMA_UPGRADE_UNCONFIRMED", upgrade: UNCHANGED },
    zhTitle: "無法確認這次資料庫更新是否仍要進行",
    offer: "update",
    status: "needs-migration",
  },
  {
    row: "H1 no space, refused before writing",
    storage: { code: "DATABASE_DISK_FULL", upgrade: UNCHANGED },
    desktop: { code: "DB_DISK_FULL", upgrade: UNCHANGED },
    zhTitle: "磁碟空間不夠，資料庫更新已整個取消",
    offer: "update",
    status: "needs-migration",
  },
  {
    row: "H2 no space mid-upgrade, rolled back, backup not removable",
    storage: { code: "DATABASE_DISK_FULL", upgrade: UNCHANGED_KEPT },
    desktop: { code: "DB_DISK_FULL", upgrade: UNCHANGED_KEPT },
    zhTitle: "磁碟空間不夠，資料庫更新已整個取消",
    offer: "update",
    status: "needs-migration",
  },
  {
    row: "H3 no space at COMMIT, rollback not shown",
    storage: { code: "DATABASE_DISK_FULL", upgrade: UNCONFIRMED },
    desktop: { code: "DB_DISK_FULL", upgrade: UNCONFIRMED },
    zhTitle: "磁碟空間不夠，無法確認資料庫更新是否已還原",
    offer: "retry",
    status: "update-unfinished",
  },
  {
    row: "H4 no space at the WAL switch",
    storage: { code: "DATABASE_DISK_FULL", upgrade: UPGRADED },
    desktop: { code: "DB_DISK_FULL", upgrade: UPGRADED },
    zhTitle: "磁碟空間不夠，資料庫已是新版本但還沒完成最後一步",
    offer: "retry",
    status: "update-unfinished",
  },
  {
    row: "I write lock not granted",
    storage: { code: "DATABASE_BUSY", upgrade: UNCHANGED },
    desktop: { code: "DB_BUSY", upgrade: UNCHANGED },
    zhTitle: "另一個程式鎖住了資料庫，更新已整個取消",
    offer: "update",
    status: "needs-migration",
  },
  {
    row: "J newer schema",
    storage: { code: "DATABASE_SCHEMA_VERSION_TOO_NEW", upgrade: UNCHANGED },
    desktop: { code: "SCHEMA_TOO_NEW", upgrade: UNCHANGED },
    zhTitle: "資料庫比這個版本新",
    offer: "none",
    status: "unsupported-schema",
    factsShown: false,
  },
];

/** Every way the App's text can say the database was left as it was; only the facts' `unchanged` sentence may. */
const NOT_CHANGED = [
  /沒有被改動/,
  /改動任何資料之前/,
  /沒有開始/,
  /not changed/i,
  /before changing anything/i,
  /did not start/i,
  /has not started/i,
];

/** Every desktop code the upgrade-stop table speaks for (`UPGRADE_STOPS` in i18n.ts). */
const UPGRADE_STOP_CODES = [
  "SCHEMA_UPDATE_NOT_APPROVED",
  "SCHEMA_MIGRATION_BACKUP_FAILED",
  "SCHEMA_MIGRATION_BLOCKED",
  "SCHEMA_UPGRADE_REVOKED",
  "SCHEMA_UPGRADE_UNCONFIRMED",
  "SCHEMA_TIMES_UNREADABLE",
  "SCHEMA_TEXT_ENCODING_UNSUPPORTED",
  "DB_DISK_FULL",
  "DB_BUSY",
] as const;

async function childFailure(storage: NonNullable<Row["storage"]>): Promise<ShellFailure> {
  // The storage message names sizes and could name a path: it must not reach the App.
  return childFailureOf(
    new DatabaseInitializationError(storage.code, "/synthetic/private/work.sqlite 12.00 GiB", {
      upgrade: storage.upgrade,
    }),
  );
}

async function childFailureOf(storeError: DatabaseInitializationError): Promise<ShellFailure> {
  const sent: unknown[] = [];
  const host: DesktopChildHost = {
    pid: 777,
    execPath: "/synthetic/node",
    send: (message, done) => {
      sent.push(message);
      done();
    },
    onMessage: () => undefined,
    onDisconnect: () => undefined,
    onSignal: () => undefined,
    exit: () => undefined,
    log: () => undefined,
  };
  const listening = Promise.reject(new StartApiError("store-open", "d", { storeError }));
  listening.catch(() => undefined);
  const child = new DesktopChild(host, {
    preflight: async () => ({ status: "ok", identity: IDENTITY, schemaVersion: 33 }),
    probePort: async () => ({ free: true }),
    startApi: () => ({ listening, shutdown: async () => undefined, activity: () => [], hasPendingImport: () => false }),
  });
  child.begin();
  await child.handle(START);
  const parsed = parseDesktopChildMessage(sent.at(-1));
  if (!parsed.ok || parsed.message.type !== "failed") throw new Error(`no failed message: ${JSON.stringify(sent)}`);
  expect(JSON.stringify(parsed.message)).not.toContain("/synthetic/private");
  return { code: parsed.message.code, ...(parsed.message.upgrade ? { upgrade: parsed.message.upgrade } : {}) };
}

function offersUpdate(failure: ShellFailure): boolean {
  const state = buildRepairState({
    platform: "linux",
    homeDirectory: "/synthetic/home",
    locale: "en",
    owner: "NEEDS_REPAIR",
    backend: "stopped",
    databasePath: "/synthetic/work.sqlite",
    databaseStatus: databaseStatusFor(false, failure),
    candidates: [],
    recentErrors: [{ ...failure, at: "2026-01-01T00:00:00.000Z" }],
    lastBackup: { status: "none" },
    retryOperationId: "00000000-0000-4000-8000-000000000000",
    busy: false,
  });
  return state.actions.some((action) => action.id === "approve-migration");
}

describe("an upgrade stop, from storage to the App window (#677)", () => {
  it.each(ROWS)("$row", async (row) => {
    const failure = row.storage ? await childFailure(row.storage) : row.desktop;
    expect(failure).toEqual(row.desktop);

    const zh = errorMessageFor(shellMessages("zh-TW"), failure);
    const en = errorMessageFor(shellMessages("en"), failure);
    expect(zh.title).toBe(row.zhTitle);
    expect(en.title.length).toBeGreaterThan(0);
    expect(zh.offer).toBe(row.offer);
    expect(en.offer).toBe(row.offer);
    expect(databaseStatusFor(false, failure)).toBe(row.status);
    expect(offersUpdate(failure)).toBe(row.offer === "update");

    const unchanged = failure.upgrade?.database === "unchanged";
    const text = `${zh.title} ${zh.hint} ${en.title} ${en.hint}`;
    if (!unchanged) for (const pattern of NOT_CHANGED) expect(text).not.toMatch(pattern);
    else if (row.factsShown !== false) expect(`${zh.hint} ${en.hint}`).toMatch(/沒有被改動.*not changed/s);
    const button = [shellMessages("zh-TW").actionApproveMigration, shellMessages("en").actionApproveMigration];
    if (row.offer !== "update") {
      expect(zh.hint).not.toContain(`按「${button[0]}」`);
      expect(en.hint).not.toContain(`Choose “${button[1]}”`);
    }
  });

  it.each(["zh-TW", "en"] as const)(
    "gives rows that leave the database in different states different titles (%s)",
    (locale) => {
      const messages = shellMessages(locale);
      for (const one of ROWS) {
        for (const other of ROWS) {
          if (one.desktop.upgrade?.database === other.desktop.upgrade?.database) continue;
          expect(errorMessageFor(messages, one.desktop).title).not.toBe(errorMessageFor(messages, other.desktop).title);
        }
      }
    },
  );

  it("reads a stop without facts as unconfirmed: no update offered, no claim that nothing changed", () => {
    for (const code of ["SCHEMA_MIGRATION_BLOCKED", "DB_DISK_FULL"]) {
      const message = errorMessageFor(shellMessages("zh-TW"), { code });
      expect(message.offer).toBe("retry");
      expect(message.hint).not.toMatch(/沒有被改動/);
      expect(offersUpdate({ code })).toBe(false);
    }
  });

  // #677 L2: the fixed text of a code never claims what state the database is in; only the facts' sentence does.
  it("claims the database was left as it was only when the facts say unchanged, for every code and locale", () => {
    const states: (UpgradeStop | undefined)[] = [
      undefined,
      UNCONFIRMED,
      UPGRADED,
      { database: "upgraded", backup: "none" },
    ];
    for (const locale of ["zh-TW", "en"] as const) {
      for (const code of UPGRADE_STOP_CODES) {
        for (const upgrade of states) {
          const message = errorMessageFor(shellMessages(locale), upgrade ? { code, upgrade } : { code });
          for (const pattern of NOT_CHANGED) expect(`${message.title} ${message.hint}`).not.toMatch(pattern);
        }
      }
    }
  });

  // #677 M2: a lock the upgrade waited for in vain is no read the App retries on its own.
  it("says an upgrade that could not get the lock was cancelled, and offers the update again; a plain busy read keeps its text", () => {
    for (const locale of ["zh-TW", "en"] as const) {
      const messages = shellMessages(locale);
      const upgrade = errorMessageFor(messages, { code: "DB_BUSY", upgrade: UNCHANGED });
      expect(upgrade.hint).not.toMatch(/自動再試|retries on its own/);
      expect(upgrade.hint).toContain(messages.upgradeStop.offers.update);
      expect(upgrade.hint).toContain(messages.upgradeStop.reasons.DB_BUSY);
      const read = errorMessageFor(messages, { code: "DB_BUSY" });
      expect(read).toEqual({ ...messages.errors.DB_BUSY, offer: "none" });
    }
    expect(databaseStatusFor(false, { code: "DB_BUSY" })).toBe("busy");
    expect(offersUpdate({ code: "DB_BUSY" })).toBe(false);
  });

  // #677 round 3, M2: the shape of red team probe busy-current-reserved.mjs. A current rollback-journal file (a restored
  // backup) needs only the switch to WAL; another program holding the write lock past the open's wait made the App say
  // "still at the earlier version" and offer the update. With no upgrade pending, the failure carries no facts.
  it("shows a lock on a current database as the plain busy read, with no update offered", async () => {
    const directory = makeTemporaryDirectory("wi-busy-current-");
    try {
      const path = join(directory, "work.sqlite");
      new WorkIntelligenceStore(path).close();
      const rollbackJournal = new DatabaseSync(path);
      rollbackJournal.exec("PRAGMA journal_mode = DELETE");
      rollbackJournal.close();
      const holder = new DatabaseSync(path);
      holder.exec("BEGIN IMMEDIATE");
      let storeError: unknown;
      try {
        new WorkIntelligenceStore(path).close();
      } catch (error) {
        storeError = error;
      } finally {
        holder.exec("ROLLBACK");
        holder.close();
      }
      expect(storeError).toBeInstanceOf(DatabaseInitializationError);
      const failure = await childFailureOf(storeError as DatabaseInitializationError);

      expect(failure).toEqual({ code: "DB_BUSY" });
      expect(databaseStatusFor(false, failure)).toBe("busy");
      expect(offersUpdate(failure)).toBe(false);
      for (const locale of ["zh-TW", "en"] as const) {
        const messages = shellMessages(locale);
        const shown = errorMessageFor(messages, failure);
        expect(shown).toEqual({ ...messages.errors.DB_BUSY, offer: "none" });
        expect(shown.hint).not.toMatch(/更新前的版本|earlier version/);
      }
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  }, 60_000);

  // #677 round 3, L2: in a rollback-journal file the lock can run out at the final save, after the migration ran; the
  // title of a stop shown unchanged says the update was cancelled, which holds either way, not that it never started.
  it("never says a stopped update did not start", () => {
    for (const locale of ["zh-TW", "en"] as const) {
      const titles = Object.values(shellMessages(locale).upgradeStop.titles).map((byState) => byState.unchanged);
      for (const title of titles) expect(title).not.toMatch(/沒有開始|did not start|has not started/);
    }
  });

  // #677 round 3, M3: the Status tab's red banner stands above every failure card, upgrade stops included, so it says
  // nothing of the data; only the facts' sentence on the card does.
  it("keeps the Status tab's banner and status names free of any claim that the data was not changed", () => {
    for (const locale of ["zh-TW", "en"] as const) {
      const messages = shellMessages(locale);
      for (const text of [messages.repairIntro, ...Object.values(messages.databaseStatuses)]) {
        for (const pattern of NOT_CHANGED) expect(text).not.toMatch(pattern);
      }
    }
  });

  // issue 677 round 4: a hot journal the checks leave alone. The card says which of three cases it is; only where the App
  // may let SQLite undo it is there a button, and no sentence claims the data was not changed or names a kept folder.
  it("names an unfinished change beside the database, offers no update and claims nothing about the data", () => {
    const failure = { code: "DB_NEEDS_RECOVERY" };
    expect(databaseStatusFor(false, failure)).toBe("needs-recovery");
    expect(offersUpdate(failure)).toBe(false);
    for (const locale of ["zh-TW", "en"] as const) {
      const messages = shellMessages(locale);
      const shown = errorMessageFor(messages, failure);
      expect(shown).toEqual({ ...messages.errors.DB_NEEDS_RECOVERY, offer: "none" });
      const texts = [
        shown.title,
        shown.hint,
        ...Object.values(messages.unfinishedChange),
        ...Object.values(messages.candidateUnfinishedChange),
      ];
      for (const text of texts) {
        for (const pattern of NOT_CHANGED) expect(text).not.toMatch(pattern);
        expect(text).not.toContain("before-recovery");
      }
      expect(messages.databaseStatuses["needs-recovery"]?.length).toBeGreaterThan(0);
    }
  });

  it.each([
    ["allowed", true],
    ["wal", false],
    ["location", false],
  ] as const)(
    "the database card on needs-recovery, %s: its own words, a button only where allowed",
    (verdict, button) => {
      const state = buildRepairState({
        platform: "linux",
        homeDirectory: "/synthetic/home",
        locale: "en",
        owner: "NEEDS_REPAIR",
        backend: "stopped",
        databasePath: "/synthetic/work.sqlite",
        databaseStatus: "needs-recovery",
        databaseUnfinishedChange: verdict,
        candidates: [],
        recentErrors: [{ code: "DB_NEEDS_RECOVERY", at: "2026-01-01T00:00:00.000Z" }],
        lastBackup: { status: "none" },
        retryOperationId: "00000000-0000-4000-8000-000000000000",
        busy: false,
      });
      expect(state.database.unfinishedChange).toBe(verdict);
      expect(state.actions.some((action) => action.id === "undo-unfinished-change")).toBe(button);
      for (const locale of ["zh-TW", "en"] as const) {
        const words = shellMessages(locale).unfinishedChange;
        // Each case has its own sentence; the one with a button warns about a file replaced by hand.
        expect(new Set(Object.values(words)).size).toBe(3);
        if (verdict === "allowed") expect(words.allowed).toMatch(locale === "en" ? /by hand/ : /手動換過/);
        expect(words[verdict]).toContain(locale === "en" ? "Restore from backup" : "從備份還原");
      }
    },
  );

  it("never offers the undo on a database whose status is not needs-recovery", () => {
    const state = buildRepairState({
      platform: "linux",
      homeDirectory: "/synthetic/home",
      locale: "en",
      owner: "NEEDS_REPAIR",
      backend: "stopped",
      databasePath: "/synthetic/work.sqlite",
      databaseStatus: "ok",
      databaseUnfinishedChange: "allowed",
      candidates: [],
      recentErrors: [],
      lastBackup: { status: "none" },
      retryOperationId: "00000000-0000-4000-8000-000000000000",
      busy: false,
    });
    expect(state.database.unfinishedChange).toBeUndefined();
    expect(state.actions.some((action) => action.id === "undo-unfinished-change")).toBe(false);
  });

  // #677 L7: where the storage forbids an update in place, the hint names the copy button the card shows instead.
  it("names the update button the App shows: the copy one where the file cannot be updated in place, or none", () => {
    for (const locale of ["zh-TW", "en"] as const) {
      const messages = shellMessages(locale);
      const failure = { code: "SCHEMA_UPDATE_NOT_APPROVED", upgrade: UNCHANGED };
      expect(errorMessageFor(messages, failure).hint).toContain(messages.upgradeStop.offers.update);
      const copy = errorMessageFor(messages, failure, "copy").hint;
      expect(copy).toContain(messages.upgradeStop.offers.copy);
      expect(copy).toContain(messages.actionCopyAndMigrate);
      expect(copy).not.toContain(messages.actionApproveMigration);
      const none = errorMessageFor(messages, failure, null).hint;
      expect(none).not.toContain(messages.actionApproveMigration);
      expect(none).not.toContain(messages.actionCopyAndMigrate);
      // A retry offer does not depend on the update button.
      const retry = { code: "SCHEMA_MIGRATION_BLOCKED", upgrade: UNCONFIRMED };
      expect(errorMessageFor(messages, retry, null).hint).toContain(messages.upgradeStop.offers.retry);
    }
  });

  // #677 L5, L6.
  it("points to a troubleshooting heading that exists, and names SQLite's temporary folder when the disk is full", () => {
    const guide = readFileSync(resolve(import.meta.dirname, "../../docs/troubleshooting.md"), "utf8");
    const headings = guide.split("\n").filter((line) => line.startsWith("### "));
    for (const locale of ["zh-TW", "en"] as const) {
      const hint = errorMessageFor(shellMessages(locale), { code: "SCHEMA_TIMES_UNREADABLE", upgrade: UNCHANGED }).hint;
      const named = /「(升級停在[^」]*「[^」]*」)」|“(升級停在[^”]*)”/.exec(hint);
      const title = (named?.[1] ?? named?.[2] ?? "").replace(" …", "");
      expect(title.length).toBeGreaterThan(0);
      expect(headings.some((heading) => heading.includes(title.replace(/」$/, "")))).toBe(true);
    }
    expect(shellMessages("zh-TW").errors.DB_DISK_FULL.hint).toContain("SQLite 暫存資料夾");
    expect(shellMessages("en").errors.DB_DISK_FULL.hint).toContain("SQLite's temporary folder");
  });
});
